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

resource "azurerm_servicebus_queue" "replies" {
  name         = "finance-replies"
  namespace_id = azurerm_servicebus_namespace.main.id
}

locals {
  action_jobs = {
    user-register = {
      action       = "user.registered"
      entry_module = "app.jobs.user_register"
      feature_env  = "FEATURE_USER_REGISTER_ENABLED"
    }
    user-login = {
      action       = "user.logged_in"
      entry_module = "app.jobs.user_login"
      feature_env  = "FEATURE_USER_LOGIN_ENABLED"
    }
    budget-save = {
      action       = "budget.save"
      entry_module = "app.jobs.budget_save"
      feature_env  = "FEATURE_BUDGET_SAVE_ENABLED"
    }
    bill-add = {
      action       = "bill.add"
      entry_module = "app.jobs.bill_add"
      feature_env  = "FEATURE_BILL_ADD_ENABLED"
    }
    credit-card-payment = {
      action       = "creditcard.payment"
      entry_module = "app.jobs.credit_card_payment"
      feature_env  = "FEATURE_CREDIT_CARD_PAYMENT_ENABLED"
    }
    savings-add = {
      action       = "savings.add"
      entry_module = "app.jobs.savings_add"
      feature_env  = "FEATURE_SAVINGS_ADD_ENABLED"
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
      command = ["python", "-m", local.action_jobs[each.key].entry_module]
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
        name  = "REPLY_QUEUE"
        value = azurerm_servicebus_queue.replies.name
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
