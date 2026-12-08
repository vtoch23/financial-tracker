# Pins worker_image/frontend_image to the real ACR images instead of variables.tf's
# placeholder defaults (mcr.microsoft.com/azuredocs/containerapps-helloworld:latest).
# *.auto.tfvars is loaded automatically by `terraform apply`/`plan` with no -var needed —
# a bare `terraform apply` silently reverting live jobs to the placeholder image (as happened
# on 2026-12-08) is exactly what this file prevents. Not secret, so it's committed as plain
# tfvars rather than *.tfvars.secret.

worker_image   = "acrfinancetrackerdev.azurecr.io/finance-tracker-backend:latest"
frontend_image = "acrfinancetrackerdev.azurecr.io/finance-tracker-frontend:latest"
