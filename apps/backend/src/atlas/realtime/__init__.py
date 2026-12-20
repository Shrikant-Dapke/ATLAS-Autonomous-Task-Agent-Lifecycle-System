"""M5 Realtime task-event ticket issuance, Origin validation, and WebSocket relay."""

from atlas.realtime.relay import (
    EVENT_DRAIN_BATCH_SIZE,
    MAX_REALTIME_FRAME_BYTES,
    PERMANENTLY_TERMINAL_TASK_STATUSES,
    DrainResult,
    run_task_event_relay,
    validate_session_and_drain_events,
)
from atlas.realtime.schemas import (
    ConsumedRealtimeTicket,
    RealtimeTicketRequest,
    RealtimeTicketResponse,
    TaskStreamAuthFrame,
    TaskStreamPingFrame,
)
from atlas.realtime.tickets import (
    REALTIME_TICKET_PREFIX,
    RealtimeConnectionRegistry,
    RealtimeTicketService,
    is_origin_allowed,
    normalize_origin,
)

__all__ = [
    "ConsumedRealtimeTicket",
    "DrainResult",
    "EVENT_DRAIN_BATCH_SIZE",
    "MAX_REALTIME_FRAME_BYTES",
    "PERMANENTLY_TERMINAL_TASK_STATUSES",
    "REALTIME_TICKET_PREFIX",
    "RealtimeConnectionRegistry",
    "RealtimeTicketRequest",
    "RealtimeTicketResponse",
    "RealtimeTicketService",
    "TaskStreamAuthFrame",
    "TaskStreamPingFrame",
    "is_origin_allowed",
    "normalize_origin",
    "run_task_event_relay",
    "validate_session_and_drain_events",
]
