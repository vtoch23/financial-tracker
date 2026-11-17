from worker.app.handlers.base import ActionContext, BaseHandler


class UserRegisteredHandler(BaseHandler):
    action_name = "user.registered"

    async def handle(self, context: ActionContext) -> dict:
        return {
            "status": "processed",
            "action": context.action,
            "correlation_id": context.correlation_id,
            "message": "user registration event received",
        }
