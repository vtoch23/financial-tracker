"""`run_job`'s Service Bus receive loop: session-acquisition timeout handling.

`process_message` itself is exercised through `test_month_save.py`; these tests stub the Service
Bus client to cover the loop around it, in particular the "no session available yet" path that
used to crash the whole container process (see runner.py's `run_job`).
"""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest
from azure.servicebus.exceptions import OperationTimeoutError

from app.jobs.runner import JobSpec, run_job


def _noop_handle(db, *, message_id, user_id, payload) -> None:
    raise AssertionError("handler should never be reached in these tests")


@pytest.fixture()
def _stub_build_client(monkeypatch):
    """Patches `app.messaging.servicebus.build_client` as imported inside `run_job`."""

    def _patch(client: MagicMock) -> None:
        monkeypatch.setattr("app.messaging.servicebus.build_client", lambda: client)

    return _patch


def _client_whose_receiver_raises(exc: Exception) -> MagicMock:
    client = MagicMock()
    client.__enter__.return_value = client
    client.__exit__.return_value = False
    client.get_subscription_receiver.side_effect = exc
    return client


def test_session_acquisition_timeout_is_treated_as_idle_exit(_stub_build_client):
    """A session-enabled job whose session acquisition times out exits cleanly (return 0),
    exactly like finding no messages, instead of letting the exception crash the process."""
    spec = JobSpec("month.save", "month-save", "feature_month_save_enabled", _noop_handle, True)
    client = _client_whose_receiver_raises(OperationTimeoutError())
    _stub_build_client(client)

    assert run_job(spec) == 0
    client.get_subscription_receiver.assert_called_once()


def test_non_session_job_does_not_swallow_the_same_timeout(_stub_build_client):
    """The non-session path (session_id=None) can't legitimately hit this timeout the same way;
    if it somehow does, it must still propagate rather than being silently treated as idle."""
    spec = JobSpec(
        "user.registered", "user-register", "feature_user_registered_enabled", _noop_handle, False
    )
    client = _client_whose_receiver_raises(OperationTimeoutError())
    _stub_build_client(client)

    with pytest.raises(OperationTimeoutError):
        run_job(spec)
