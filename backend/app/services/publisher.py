from uuid import uuid4

from app.config import settings


async def publish_action(action: str, payload: dict, *, user_id: str | None = None) -> dict:
    """Placeholder publisher used until the real Azure Service Bus implementation is added."""
    correlation_id = str(uuid4())

    return {
        "status": "accepted",
        "action": action,
        "correlation_id": correlation_id,
        "user_id": user_id,
        "topic": settings.action_topic,
        "payload": payload,
    }
