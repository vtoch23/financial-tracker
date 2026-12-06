terraform {
  required_version = ">= 1.6.0"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
    time = {
      source  = "hashicorp/time"
      version = "~> 0.9"
    }
  }
}

provider "azurerm" {
  features {}
  # v4 defaults to auto-registering a batch of resource providers on first use, which can look
  # like a hang (no progress output) and takes minutes. We register providers ourselves via
  # `az provider register`, so skip it.
  resource_provider_registrations = "none"
}

resource "azurerm_resource_group" "main" {
  name     = "rg-finance-tracker-dev"
  location = var.location
}

resource "azurerm_servicebus_namespace" "main" {
  name                = "sb-finance-tracker-dev"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
  sku                 = "Standard"
}

resource "azurerm_servicebus_topic" "actions" {
  name         = "finance-actions"
  namespace_id = azurerm_servicebus_namespace.main.id
}

# Both created out-of-band (ACR via `az acr build`, Key Vault via the portal) — referenced
# read-only here rather than imported, so Terraform doesn't take over their lifecycle.
data "azurerm_container_registry" "main" {
  name                = var.container_registry_name
  resource_group_name = azurerm_resource_group.main.name
}

data "azurerm_key_vault" "main" {
  name                = var.key_vault_name
  resource_group_name = azurerm_resource_group.main.name
}

# Created by hand: `az servicebus namespace authorization-rule create ... --name job-trigger`
# then `az keyvault secret set --name servicebus-trigger-connection`. Must exist before `plan`.
data "azurerm_key_vault_secret" "servicebus_trigger" {
  name         = "servicebus-trigger-connection"
  key_vault_id = data.azurerm_key_vault.main.id
}

# --- Database: the actual store for Month/MonthEntry/MonthBalance/Account/User data ---

resource "random_password" "postgres_admin" {
  length  = 24
  special = false
}

resource "azurerm_postgresql_flexible_server" "main" {
  name                   = "psql-finance-tracker-${var.environment}"
  resource_group_name    = azurerm_resource_group.main.name
  location               = var.location
  version                = "15" # matches docker-compose.yml's postgres:15-alpine
  administrator_login    = "financeadmin"
  administrator_password = random_password.postgres_admin.result
  sku_name               = "B_Standard_B1ms"
  storage_mb             = 32768
  backup_retention_days  = 7
  zone                   = "1" # Azure auto-assigned this; pinned so plan doesn't try to clear it

  public_network_access_enabled = true
}

# The special 0.0.0.0-0.0.0.0 range is Azure's documented toggle for "allow any Azure service
# (e.g. Container Apps) to reach this server" without opening it to the public internet at
# large. Tighten with VNet integration/a private endpoint as part of the encryption follow-up.
resource "azurerm_postgresql_flexible_server_firewall_rule" "azure_services" {
  name             = "AllowAzureServices"
  server_id        = azurerm_postgresql_flexible_server.main.id
  start_ip_address = "0.0.0.0"
  end_ip_address   = "0.0.0.0"
}

resource "azurerm_postgresql_flexible_server_database" "main" {
  name      = "finance_tracker"
  server_id = azurerm_postgresql_flexible_server.main.id
  collation = "en_US.utf8"
  charset   = "UTF8"
}

resource "azurerm_key_vault_secret" "database_url" {
  name         = "database-url"
  key_vault_id = data.azurerm_key_vault.main.id
  value        = "postgresql+psycopg://${azurerm_postgresql_flexible_server.main.administrator_login}:${random_password.postgres_admin.result}@${azurerm_postgresql_flexible_server.main.fqdn}:5432/${azurerm_postgresql_flexible_server_database.main.name}?sslmode=require"
}

resource "random_password" "jwt_secret" {
  length  = 48
  special = false
}

resource "azurerm_key_vault_secret" "jwt_secret" {
  name         = "jwt-secret"
  key_vault_id = data.azurerm_key_vault.main.id
  value        = random_password.jwt_secret.result
}

# --- Shared identity for all compute (API + jobs + relay) ---
#
# A Container App/Job tries to pull its image and resolve Key Vault secret references as part of
# provisioning its very first revision. If that identity's permissions are only granted *after*
# the app/job exists (the natural order when each resource gets its own identity, since the role
# assignment has to reference the identity's computed principal_id), the first revision fails
# with "Operation expired" because the grant doesn't exist yet when the platform tries to use it.
# A shared identity created and granted access up front — with time to propagate — avoids that.
resource "azurerm_user_assigned_identity" "workers" {
  name                = "id-finance-tracker-workers-${var.environment}"
  resource_group_name = azurerm_resource_group.main.name
  location            = var.location
}

resource "azurerm_role_assignment" "workers_acr_pull" {
  scope                = data.azurerm_container_registry.main.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.workers.principal_id
}

# Key Vault is in access-policy mode (enableRbacAuthorization = false), not Azure RBAC.
resource "azurerm_key_vault_access_policy" "workers_secrets" {
  key_vault_id = data.azurerm_key_vault.main.id
  tenant_id    = azurerm_user_assigned_identity.workers.tenant_id
  object_id    = azurerm_user_assigned_identity.workers.principal_id

  secret_permissions = ["Get"]
}

resource "azurerm_role_assignment" "workers_servicebus_receiver" {
  scope                = azurerm_servicebus_namespace.main.id
  role_definition_name = "Azure Service Bus Data Receiver"
  principal_id         = azurerm_user_assigned_identity.workers.principal_id
}

# Only the relay actually sends; granting it on the shared identity trades a little
# least-privilege precision for not hitting this exact propagation bug a second time. Worth
# splitting into per-role identities as part of the encryption-hardening follow-up.
resource "azurerm_role_assignment" "workers_servicebus_sender" {
  scope                = azurerm_servicebus_namespace.main.id
  role_definition_name = "Azure Service Bus Data Sender"
  principal_id         = azurerm_user_assigned_identity.workers.principal_id
}

resource "time_sleep" "workers_rbac_propagation" {
  depends_on = [
    azurerm_role_assignment.workers_acr_pull,
    azurerm_key_vault_access_policy.workers_secrets,
    azurerm_role_assignment.workers_servicebus_receiver,
    azurerm_role_assignment.workers_servicebus_sender,
  ]
  create_duration = "90s"
}

locals {
  # Keys here are JobSpec.subscription (backend/app/jobs/__init__.py's JOBS dict) — the
  # subscription name AND the Container App Job name both derive from this key, so it must match.
  action_jobs = {
    month-save = {
      action      = "month.save"
      feature_env = "FEATURE_MONTH_SAVE_ENABLED"
    }
    user-register = {
      action      = "user.registered"
      feature_env = "FEATURE_USER_REGISTERED_ENABLED"
    }
    user-login = {
      action      = "user.logged_in"
      feature_env = "FEATURE_USER_LOGGED_IN_ENABLED"
    }
  }
}

resource "azurerm_servicebus_subscription" "actions" {
  for_each                              = local.action_jobs
  name                                  = each.key
  topic_id                              = azurerm_servicebus_topic.actions.id
  max_delivery_count                    = 10
  dead_lettering_on_message_expiration = true
}

# SQL filters live on a separate rule resource, not inline on the subscription itself.
resource "azurerm_servicebus_subscription_rule" "actions" {
  for_each        = local.action_jobs
  name            = "${each.key}-filter"
  subscription_id = azurerm_servicebus_subscription.actions[each.key].id
  filter_type     = "SqlFilter"
  sql_filter      = "sys.Label = '${each.value.action}'"
}

resource "azurerm_log_analytics_workspace" "jobs" {
  name                = "law-finance-tracker-${var.environment}"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
  sku                 = "PerGB2018"
  retention_in_days   = 30
}

resource "azurerm_container_app_environment" "jobs" {
  name                       = "cae-finance-tracker-${var.environment}"
  location                   = var.location
  resource_group_name        = azurerm_resource_group.main.name
  log_analytics_workspace_id = azurerm_log_analytics_workspace.jobs.id
}

locals {
  enabled_action_jobs = { for name, enabled in var.enabled_jobs : name => enabled if enabled }
}

resource "azurerm_container_app_job" "actions" {
  for_each                     = local.enabled_action_jobs
  name                         = "caj-${each.key}-${var.environment}"
  location                     = var.location
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.jobs.id

  replica_timeout_in_seconds = 300
  replica_retry_limit        = 3

  depends_on = [time_sleep.workers_rbac_propagation]

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.workers.id]
  }

  registry {
    server   = data.azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.workers.id
  }

  event_trigger_config {
    parallelism              = 1
    replica_completion_count = 1

    scale {
      max_executions              = 10
      min_executions              = var.feature_job_execution_enabled && each.value ? 0 : 0
      polling_interval_in_seconds = 30

      rules {
        name             = "servicebus-${each.key}"
        custom_rule_type = "azure-servicebus"
        metadata = {
          topicName         = azurerm_servicebus_topic.actions.name
          subscriptionName  = each.key
          namespace         = azurerm_servicebus_namespace.main.name
          messageCount      = "1"
          connectionFromEnv = "SERVICEBUS_CONNECTION_STRING"
        }
      }
    }
  }

  secret {
    name                = "servicebus-connection"
    key_vault_secret_id = data.azurerm_key_vault_secret.servicebus_trigger.id
    identity            = azurerm_user_assigned_identity.workers.id
  }

  secret {
    name                = "database-url"
    key_vault_secret_id = azurerm_key_vault_secret.database_url.id
    identity            = azurerm_user_assigned_identity.workers.id
  }

  template {
    container {
      name    = "worker-${each.key}"
      image   = var.worker_image
      command = ["python", "-m", "app.jobs", local.action_jobs[each.key].action]
      cpu     = 0.25
      memory  = "0.5Gi"

      env {
        name        = "SERVICEBUS_CONNECTION_STRING"
        secret_name = "servicebus-connection"
      }
      env {
        name        = "DATABASE_URL"
        secret_name = "database-url"
      }
      env {
        name  = "ACTION_TOPIC"
        value = azurerm_servicebus_topic.actions.name
      }
      env {
        # Makes build_client() (backend/app/messaging/servicebus.py) use DefaultAzureCredential
        # against this job's own managed identity instead of a connection string.
        name  = "SERVICEBUS_FULLY_QUALIFIED_NAMESPACE"
        value = "${azurerm_servicebus_namespace.main.name}.servicebus.windows.net"
      }
      env {
        name  = "FEATURE_JOB_EXECUTION_ENABLED"
        value = tostring(var.feature_job_execution_enabled)
      }
      env {
        name  = local.action_jobs[each.key].feature_env
        value = tostring(each.value)
      }
    }
  }
}

# --- The API itself (backend/app/main.py) — what the Angular frontend actually talks to. ---

resource "azurerm_container_app" "api" {
  name                         = "ca-finance-tracker-api-${var.environment}"
  container_app_environment_id = azurerm_container_app_environment.jobs.id
  resource_group_name          = azurerm_resource_group.main.name
  revision_mode                = "Single"

  depends_on = [time_sleep.workers_rbac_propagation]

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.workers.id]
  }

  registry {
    server   = data.azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.workers.id
  }

  secret {
    name                = "database-url"
    key_vault_secret_id = azurerm_key_vault_secret.database_url.id
    identity            = azurerm_user_assigned_identity.workers.id
  }

  secret {
    name                = "jwt-secret"
    key_vault_secret_id = azurerm_key_vault_secret.jwt_secret.id
    identity            = azurerm_user_assigned_identity.workers.id
  }

  ingress {
    external_enabled = true
    target_port      = 8000
    transport        = "auto"

    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    container {
      name   = "api"
      image  = var.worker_image
      cpu    = 0.5
      memory = "1Gi"

      env {
        name        = "DATABASE_URL"
        secret_name = "database-url"
      }
      env {
        name        = "JWT_SECRET"
        secret_name = "jwt-secret"
      }
      env {
        # The API only ever writes outbox rows to Postgres — the separate `relay` job is what
        # talks to Service Bus — but "servicebus" mode must still be set so main.py doesn't try
        # to run deliver_pending() in-process (that's the "inprocess"/local-dev-only path).
        name  = "MESSAGING_MODE"
        value = "servicebus"
      }
    }
  }
}

# --- The relay: publishes committed outbox rows to the topic (ARCHITECTURE.md's "relay" step).
# Schedule-triggered rather than Service-Bus-triggered, since it's what feeds the topic rather
# than consuming from it.

resource "azurerm_container_app_job" "relay" {
  name                         = "caj-relay-${var.environment}"
  location                     = var.location
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.jobs.id

  replica_timeout_in_seconds = 120
  replica_retry_limit        = 3

  depends_on = [time_sleep.workers_rbac_propagation]

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.workers.id]
  }

  registry {
    server   = data.azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.workers.id
  }

  schedule_trigger_config {
    cron_expression          = "*/1 * * * *"
    parallelism               = 1
    replica_completion_count  = 1
  }

  secret {
    name                = "database-url"
    key_vault_secret_id = azurerm_key_vault_secret.database_url.id
    identity            = azurerm_user_assigned_identity.workers.id
  }

  template {
    container {
      name    = "relay"
      image   = var.worker_image
      command = ["python", "-m", "app.jobs", "relay"]
      cpu     = 0.25
      memory  = "0.5Gi"

      env {
        name        = "DATABASE_URL"
        secret_name = "database-url"
      }
      env {
        name  = "ACTION_TOPIC"
        value = azurerm_servicebus_topic.actions.name
      }
      env {
        name  = "SERVICEBUS_FULLY_QUALIFIED_NAMESPACE"
        value = "${azurerm_servicebus_namespace.main.name}.servicebus.windows.net"
      }
    }
  }
}
