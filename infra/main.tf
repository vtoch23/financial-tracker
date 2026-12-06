terraform {
  required_version = ">= 1.6.0"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
  }
}

provider "azurerm" {
  features {}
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

  filter_type = "SqlFilter"
  sql_filter  = "sys.Label = '${local.action_jobs[each.key].action}'"
}

resource "azurerm_container_app_environment" "jobs" {
  name                = "cae-finance-tracker-${var.environment}"
  location            = var.location
  resource_group_name = azurerm_resource_group.main.name
}

resource "azurerm_container_app_job" "actions" {
  for_each                     = { for name, enabled in var.enabled_jobs : name => enabled if enabled }
  name                         = "caj-${each.key}-${var.environment}"
  location                     = var.location
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.jobs.id

  replica_timeout_in_seconds = 300
  replica_retry_limit        = 3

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
    name  = "servicebus-connection"
    value = "configure-via-key-vault-or-deployment"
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
        name  = "ACTION_TOPIC"
        value = azurerm_servicebus_topic.actions.name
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
