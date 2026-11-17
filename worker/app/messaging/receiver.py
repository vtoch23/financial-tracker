class ServiceBusReceiver:
    """Placeholder service bus receiver for the first scaffold."""

    def __init__(self, connection_string: str, topic_name: str):
        self.connection_string = connection_string
        self.topic_name = topic_name

    async def start(self) -> None:
        # Placeholder implementation: actual SDK integration comes in Phase 3.
        return None
