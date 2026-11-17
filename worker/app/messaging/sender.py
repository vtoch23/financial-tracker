class ServiceBusSender:
    """Placeholder service bus sender for reply publishing."""

    def __init__(self, connection_string: str, queue_name: str):
        self.connection_string = connection_string
        self.queue_name = queue_name

    async def send(self, payload: dict) -> dict:
        return {"status": "queued", "payload": payload}
