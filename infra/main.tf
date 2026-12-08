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

# Created out-of-band (`az acr build`) — referenced read-only here rather than imported, so
# Terraform doesn't take over its lifecycle.
data "azurerm_container_registry" "main" {
  name                = var.container_registry_name
  resource_group_name = azurerm_resource_group.main.name
}

data "azurerm_client_config" "current" {}

# Previously a hand-created Key Vault left in eastus while everything else is in uksouth.
# Key Vault location can't be changed in place, so this is now Terraform-managed from scratch
# in the right region — the old one must be deleted+purged first (see infra/README/commands).
resource "azurerm_key_vault" "main" {
  name                       = var.key_vault_name
  location                   = var.location
  resource_group_name        = azurerm_resource_group.main.name
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  rbac_authorization_enabled = false
  soft_delete_retention_days = 7
}

# Lets whichever identity runs `terraform apply` manage secrets below — mirrors the `workers`
# access policy further down, but with write access instead of read-only.
resource "azurerm_key_vault_access_policy" "deployer" {
  key_vault_id = azurerm_key_vault.main.id
  tenant_id    = data.azurerm_client_config.current.tenant_id
  object_id    = data.azurerm_client_config.current.object_id

  secret_permissions = ["Get", "List", "Set", "Delete", "Purge"]
}

# Previously a hand-set secret Terraform only read; now fully managed so there's no untracked
# value sitting in the vault. The connection string itself can't be derived from anything else
# in this config (it's an auth rule created by hand against the pre-existing namespace), so it
# comes in via TF_VAR_servicebus_trigger_connection_string at apply time.
resource "azurerm_key_vault_secret" "servicebus_trigger" {
  name         = "servicebus-trigger-connection"
  key_vault_id = azurerm_key_vault.main.id
  value        = var.servicebus_trigger_connection_string
  depends_on   = [azurerm_key_vault_access_policy.deployer]
}

# --- Networking: Postgres is only reachable from inside this VNet. The Container Apps
# environment is injected into it (see infrastructure_subnet_id below), so only the app's
# own compute — not the public internet, not other Azure services — can reach the database. ---

resource "azurerm_virtual_network" "main" {
  name                = "vnet-finance-tracker-${var.environment}"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
  address_space       = ["10.20.0.0/16"]
}

# Must be delegated solely to Postgres Flexible Server — Azure requires the subnet be
# dedicated, nothing else can share it.
resource "azurerm_subnet" "postgres" {
  name                 = "snet-postgres"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = ["10.20.1.0/24"]

  delegation {
    name = "postgres-flexible-server"
    service_delegation {
      name    = "Microsoft.DBforPostgreSQL/flexibleServers"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

# /23 is comfortably over Azure's minimum for a Container Apps environment's infrastructure
# subnet. Must be delegated to Microsoft.App/environments — Azure rejects the environment
# create otherwise.
resource "azurerm_subnet" "container_apps" {
  name                 = "snet-container-apps"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = ["10.20.2.0/23"]

  delegation {
    name = "container-apps-environment"
    service_delegation {
      name    = "Microsoft.App/environments"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

resource "azurerm_private_dns_zone" "postgres" {
  name                = "privatelink.postgres.database.azure.com"
  resource_group_name = azurerm_resource_group.main.name
}

resource "azurerm_private_dns_zone_virtual_network_link" "postgres" {
  name                  = "pdnslink-postgres"
  resource_group_name   = azurerm_resource_group.main.name
  private_dns_zone_name = azurerm_private_dns_zone.postgres.name
  virtual_network_id    = azurerm_virtual_network.main.id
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

  # Must be explicit: Azure rejects the create if this is left at its implicit default
  # while delegated_subnet_id/private_dns_zone_id are also set.
  public_network_access_enabled = false
  delegated_subnet_id           = azurerm_subnet.postgres.id
  private_dns_zone_id           = azurerm_private_dns_zone.postgres.id

  depends_on = [azurerm_private_dns_zone_virtual_network_link.postgres]
}

resource "azurerm_postgresql_flexible_server_database" "main" {
  name      = "finance_tracker"
  server_id = azurerm_postgresql_flexible_server.main.id
  collation = "en_US.utf8"
  charset   = "UTF8"
}

resource "azurerm_key_vault_secret" "database_url" {
  name         = "database-url"
  key_vault_id = azurerm_key_vault.main.id
  value        = "postgresql+psycopg://${azurerm_postgresql_flexible_server.main.administrator_login}:${random_password.postgres_admin.result}@${azurerm_postgresql_flexible_server.main.fqdn}:5432/${azurerm_postgresql_flexible_server_database.main.name}?sslmode=require"
  depends_on   = [azurerm_key_vault_access_policy.deployer]
}

resource "random_password" "jwt_secret" {
  length  = 48
  special = false
}

resource "azurerm_key_vault_secret" "jwt_secret" {
  name         = "jwt-secret"
  key_vault_id = azurerm_key_vault.main.id
  value        = random_password.jwt_secret.result
  depends_on   = [azurerm_key_vault_access_policy.deployer]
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
  key_vault_id = azurerm_key_vault.main.id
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
    # requires_session must match app.jobs.JobSpec.sessions (backend/app/jobs/__init__.py) —
    # month.save is the one job that needs per-account ordering, so it's the one subscription
    # that must be created with session support. A session-enabled receive against a
    # subscription where this is false (or vice versa) fails outright, it isn't a soft mismatch.
    month-save = {
      action           = "month.save"
      feature_env      = "FEATURE_MONTH_SAVE_ENABLED"
      requires_session = true
    }
    user-register = {
      action           = "user.registered"
      feature_env      = "FEATURE_USER_REGISTERED_ENABLED"
      requires_session = false
    }
    user-login = {
      action           = "user.logged_in"
      feature_env      = "FEATURE_USER_LOGGED_IN_ENABLED"
      requires_session = false
    }
  }
}

resource "azurerm_servicebus_subscription" "actions" {
  for_each                             = local.action_jobs
  name                                 = each.key
  topic_id                             = azurerm_servicebus_topic.actions.id
  max_delivery_count                   = 10
  dead_lettering_on_message_expiration = true
  requires_session                     = each.value.requires_session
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

  # Puts the API/jobs/relay inside the VNet so they can resolve and reach Postgres over its
  # private DNS zone. infrastructure_subnet_id forces replacement — can't be added to an
  # existing environment — so this recreates the environment and everything under it.
  infrastructure_subnet_id = azurerm_subnet.container_apps.id

  # Azure always provisions the implicit Consumption profile on a profile-less environment;
  # declaring it explicitly (rather than omitting it) keeps `terraform plan` matching reality
  # instead of trying to null it out on every plan.
  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
    minimum_count         = 0
    maximum_count         = 0
  }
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
  workload_profile_name        = "Consumption"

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
      max_executions = 10
      min_executions = var.feature_job_execution_enabled && each.value ? 0 : 0
      # The API now kicks the relay immediately after a save (see save_month's background task
      # in main.py), so the only thing left on this clock is KEDA noticing the message exists.
      # 30s on top of an otherwise-instant save made every save feel slow; 5s is Azure's floor.
      polling_interval_in_seconds = 5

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
    key_vault_secret_id = azurerm_key_vault_secret.servicebus_trigger.id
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
        # Without this, DefaultAzureCredential's ManagedIdentityCredential step can't
        # disambiguate which identity to use for a *user-assigned* identity and fails
        # ("invalid_scope") instead of authenticating as azurerm_user_assigned_identity.workers.
        name  = "AZURE_CLIENT_ID"
        value = azurerm_user_assigned_identity.workers.client_id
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
  workload_profile_name        = "Consumption"

  depends_on = [time_sleep.workers_rbac_propagation]

  # deploy.yml rolls the API onto a commit-SHA-tagged image directly via `az containerapp
  # update` after CI passes, bypassing Terraform so a plain `terraform apply` can't accidentally
  # redeploy stale code. Terraform still owns everything else about this resource.
  lifecycle {
    ignore_changes = [template[0].container[0].image]
  }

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
    # Without an explicit min, Azure defaults to 0 and the API scales down after 5 minutes
    # idle (cooldownPeriod) — the next request then pays a full cold start (image pull +
    # FastAPI boot) instead of just hitting a warm replica.
    min_replicas = 1
    max_replicas = 10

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
      env {
        name  = "ALLOWED_ORIGINS"
        value = "https://${azurerm_container_app.frontend.ingress[0].fqdn}"
      }
      env {
        # Lets the API's post-save background task (main.py's eager relay kick) publish straight
        # to Service Bus itself, instead of waiting for caj-relay-dev's once-a-minute cron tick.
        # Same managed identity the relay/action jobs already use to send/receive, just reused
        # here rather than granted separately.
        name  = "SERVICEBUS_FULLY_QUALIFIED_NAMESPACE"
        value = "${azurerm_servicebus_namespace.main.name}.servicebus.windows.net"
      }
      env {
        name  = "AZURE_CLIENT_ID"
        value = azurerm_user_assigned_identity.workers.client_id
      }
    }
  }
}

# --- The frontend: nginx serving the built Angular app, same environment as the API so it
# shares its default domain suffix. No secrets/DB access needed — the API URL is baked in at
# build time (frontend/src/environments/environment.prod.ts), not injected at runtime.

resource "azurerm_container_app" "frontend" {
  name                         = "ca-finance-tracker-frontend-${var.environment}"
  container_app_environment_id = azurerm_container_app_environment.jobs.id
  resource_group_name          = azurerm_resource_group.main.name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"

  depends_on = [time_sleep.workers_rbac_propagation]

  # Same out-of-band SHA-pinned rollout as the api app — see its lifecycle block.
  lifecycle {
    ignore_changes = [template[0].container[0].image]
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.workers.id]
  }

  registry {
    server   = data.azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.workers.id
  }

  ingress {
    external_enabled = true
    target_port      = 80
    transport        = "auto"

    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    container {
      name   = "frontend"
      image  = var.frontend_image
      cpu    = 0.25
      memory = "0.5Gi"
    }
  }
}

# --- Migrations: deploy.yml triggers this manually after pushing a new backend image and before
# rolling the API onto it, so schema changes land before the code that depends on them starts.
# Has to run as a job inside this environment (same as the api/action-job/relay containers above)
# rather than from the CI runner directly — the Postgres flexible server has no public network
# access, only the VNet the Container Apps environment is injected into can reach it.

resource "azurerm_container_app_job" "migrate" {
  name                         = "caj-migrate-${var.environment}"
  location                     = var.location
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.jobs.id
  workload_profile_name        = "Consumption"

  replica_timeout_in_seconds = 120
  # Unlike the action jobs/relay, no automatic retry: a failed migration retried blindly could
  # mask a real schema problem rather than surfacing it to the deploy.
  replica_retry_limit = 0

  depends_on = [time_sleep.workers_rbac_propagation]

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.workers.id]
  }

  registry {
    server   = data.azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.workers.id
  }

  manual_trigger_config {
    parallelism              = 1
    replica_completion_count = 1
  }

  secret {
    name                = "database-url"
    key_vault_secret_id = azurerm_key_vault_secret.database_url.id
    identity            = azurerm_user_assigned_identity.workers.id
  }

  template {
    container {
      name    = "migrate"
      image   = var.worker_image
      command = ["python", "-m", "alembic", "upgrade", "head"]
      cpu     = 0.25
      memory  = "0.5Gi"

      env {
        name        = "DATABASE_URL"
        secret_name = "database-url"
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
  workload_profile_name        = "Consumption"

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
    parallelism              = 1
    replica_completion_count = 1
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
      env {
        # See the matching env block on azurerm_container_app_job.actions above.
        name  = "AZURE_CLIENT_ID"
        value = azurerm_user_assigned_identity.workers.client_id
      }
    }
  }
}
