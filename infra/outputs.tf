output "resource_group_name" {
  value = azurerm_resource_group.main.name
}

output "servicebus_namespace_name" {
  value = azurerm_servicebus_namespace.main.name
}

output "action_topic_name" {
  value = azurerm_servicebus_topic.actions.name
}

output "reply_queue_name" {
  value = azurerm_servicebus_queue.replies.name
}
