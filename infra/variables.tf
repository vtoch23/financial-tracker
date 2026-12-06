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
