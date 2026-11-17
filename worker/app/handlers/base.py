from dataclasses import dataclass


@dataclass
class ActionContext:
    action: str
    correlation_id: str
    user_id: str | None = None
    payload: dict | None = None


class BaseHandler:
    action_name: str = "base"

    async def handle(self, context: ActionContext) -> dict:
        return {"status": "ok", "action": context.action, "correlation_id": context.correlation_id}
