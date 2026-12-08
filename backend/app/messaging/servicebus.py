"""Thin Azure Service Bus adapters. Local dev uses the emulator connection string; Azure uses
managed identity (DefaultAzureCredential) via `servicebus_fully_qualified_namespace`.

NOTE: not yet exercised against the emulator or Azure; see README "Verification status".
"""

from __future__ import annotations

from azure.servicebus import ServiceBusClient, ServiceBusMessage

from app.config import settings


def build_client() -> ServiceBusClient:
    if settings.servicebus_fully_qualified_namespace:
        from azure.identity import DefaultAzureCredential

        return ServiceBusClient(
            settings.servicebus_fully_qualified_namespace,
            credential=DefaultAzureCredential(
                managed_identity_client_id=settings.azure_client_id
            ),
        )
    return ServiceBusClient.from_connection_string(settings.servicebus_connection_string)


class TopicSender:
    """Publishes outbox rows to the actions topic. Implements `outbox.MessageSender`."""

    def __init__(self, client: ServiceBusClient | None = None) -> None:
        self._client = client or build_client()

    def send(
        self, *, subject: str, body: str, message_id: str, session_id: str | None = None
    ) -> None:
        with self._client.get_topic_sender(settings.action_topic) as sender:
            sender.send_messages(
                ServiceBusMessage(
                    body,
                    subject=subject,
                    message_id=message_id,
                    session_id=session_id,
                    content_type="application/json",
                )
            )
