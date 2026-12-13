"""Redis-backed fixed-window rate limiter for authentication and API protection."""

from redis.asyncio import Redis

from atlas.core.errors import RateLimitError
from atlas.core.logging import get_logger

logger = get_logger(__name__)


class RateLimiter:
    """Enforces per-key request budgets using Redis counters."""

    def __init__(self, redis: Redis | None, enabled: bool = True) -> None:
        self._redis = redis
        self._enabled = enabled

    async def check(self, key: str, limit: int, window_seconds: int) -> None:
        """Increment counter for `key` and raise RateLimitError if `limit` exceeded."""
        if not self._enabled or self._redis is None:
            return

        namespaced_key = f"rl:{key}"
        try:
            async with self._redis.pipeline(transaction=True) as pipe:
                pipe.incr(namespaced_key)
                pipe.ttl(namespaced_key)
                count, ttl = await pipe.execute()

            if ttl is None or ttl < 0:
                await self._redis.expire(namespaced_key, window_seconds)
                ttl = window_seconds

            if int(count) > limit:
                retry_after = max(1, int(ttl))
                raise RateLimitError(retry_after=retry_after)
        except RateLimitError:
            raise
        except Exception as exc:
            logger.warning("rate_limiter_degraded", key=namespaced_key, error=str(exc))
