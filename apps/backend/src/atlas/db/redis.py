"""Async Redis client lifecycle and health check."""

from redis.asyncio import Redis

from atlas.core.config import get_settings

_redis_client: Redis | None = None


def init_redis(redis_url: str | None = None) -> Redis:
    """Initialize global async Redis client."""
    global _redis_client
    url = redis_url or get_settings().redis_url
    _redis_client = Redis.from_url(
        url,
        decode_responses=True,
        socket_connect_timeout=2.0,
        socket_timeout=2.0,
    )
    return _redis_client


async def close_redis() -> None:
    """Close global async Redis client."""
    global _redis_client
    if _redis_client is not None:
        await _redis_client.aclose()
    _redis_client = None


def get_redis_client() -> Redis | None:
    """Return active global Redis client if initialized."""
    return _redis_client


async def check_redis_health(
    client: Redis | None = None, *, allow_global_fallback: bool = True
) -> tuple[bool, str | None]:
    """Ping Redis to verify connectivity."""
    target = client if (client is not None or not allow_global_fallback) else _redis_client
    if target is None:
        return False, "Redis client not initialized"
    try:
        pong = await target.ping()
        return bool(pong), None if pong else "Redis ping returned falsy"
    except Exception as exc:
        return False, str(exc)
