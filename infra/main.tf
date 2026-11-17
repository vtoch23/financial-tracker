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
