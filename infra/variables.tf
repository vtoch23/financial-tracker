variable "location" {
  description = "Azure region for resources"
  type        = string
  default     = "uksouth"
}

variable "environment" {
  description = "Deployment environment name"
  type        = string
  default     = "dev"
}

variable "worker_image" {
  description = "Worker container image used for each action job"
  type        = string
  default     = "mcr.microsoft.com/azuredocs/containerapps-helloworld:latest"
}

variable "frontend_image" {
  description = "Frontend (nginx + built Angular app) container image"
  type        = string
  default     = "mcr.microsoft.com/azuredocs/containerapps-helloworld:latest"
}

variable "container_registry_name" {
  description = "Name of the existing Azure Container Registry holding the worker image"
  type        = string
  default     = "acrfinancetrackerdev"
}

variable "key_vault_name" {
  description = "Name of the existing Key Vault holding deployment secrets"
  type        = string
  default     = "kv-finance-tracker-dev"
}

variable "feature_job_execution_enabled" {
  description = "Global job execution kill switch"
  type        = bool
  default     = true
}

variable "enabled_jobs" {
  description = "Per-subscription Container App Job feature flags"
  type        = map(bool)
  default = {
    month-save    = true
    user-register = true
    user-login    = true
  }
}

# No default on purpose: this must be supplied via TF_VAR_servicebus_trigger_connection_string
# at apply time, never written into a committed .tfvars file.
variable "servicebus_trigger_connection_string" {
  description = "Connection string for the Service Bus 'job-trigger' auth rule, stored into Key Vault as the servicebus-trigger-connection secret the action jobs scale on."
  type        = string
  sensitive   = true
}
