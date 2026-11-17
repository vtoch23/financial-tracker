class AppError(Exception):
    """Base application error with a safe message payload."""

    def __init__(self, message: str, *, details: dict | None = None, status_code: int = 500):
        super().__init__(message)
        self.message = message
        self.details = details or {}
        self.status_code = status_code


class ValidationError(AppError):
    def __init__(self, message: str, *, details: dict | None = None):
        super().__init__(message, details=details, status_code=400)


class MessagingError(AppError):
    def __init__(self, message: str, *, details: dict | None = None):
        super().__init__(message, details=details, status_code=502)


class RepositoryError(AppError):
    def __init__(self, message: str, *, details: dict | None = None):
        super().__init__(message, details=details, status_code=500)


class ExternalServiceError(AppError):
    def __init__(self, message: str, *, details: dict | None = None):
        super().__init__(message, details=details, status_code=503)
