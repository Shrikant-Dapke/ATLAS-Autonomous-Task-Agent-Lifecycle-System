"""Redis-backed fixed-window rate limiter for authentication and API protection."""

from redis.asyncio import Redis

from atlas.core.errors import RateLimitError, ServiceUnavailableError
from atlas.core.logging import get_logger

logger = get_logger(__name__)


class RateLimiter:
    """Enforces per-key request budgets using atomic Redis transactions."""

    def __init__(
        self, redis: Redis | None, enabled: bool = True, fail_closed: bool = False
    ) -> None:
        self._redis = redis
        self._enabled = enabled
        self._fail_closed = fail_closed

    async def check(self, key: str, limit: int, window_seconds: int) -> None:
        """Atomically increment counter for `key` and raise RateLimitError if `limit` exceeded."""
        if not self._enabled:
            return
        if self._redis is None:
            if self._fail_closed:
                raise ServiceUnavailableError(
                    message="Rate limiting service temporarily unavailable.",
                    code="RATE_LIMITER_UNAVAILABLE",
                )
            return

        namespaced_key = f"rl:{key}"
        try:
            # Atomic initialization + increment inside MULTI/EXEC avoids windowless keys if
            # a client crashes mid-request and runs identically on real Redis and FakeRedis.
            async with self._redis.pipeline(transaction=True) as pipe:
                pipe.set(namespaced_key, 0, ex=window_seconds, nx=True)
                pipe.incr(namespaced_key)
                pipe.ttl(namespaced_key)
                _, count, ttl = await pipe.execute()

            if ttl is None or int(ttl) < 0:
                await self._redis.expire(namespaced_key, window_seconds)
                ttl = window_seconds

            if int(count) > limit:
                retry_after = max(1, int(ttl))
                raise RateLimitError(retry_after=retry_after)
        except RateLimitError:
            raise
        except Exception as exc:
            logger.warning(
                "rate_limiter_degraded",
                key=namespaced_key,
                fail_closed=self._fail_closed,
                error=str(exc),
            )
            if self._fail_closed:
                raise ServiceUnavailableError(
                    message="Rate limiting service temporarily unavailable.",
                    code="RATE_LIMITER_UNAVAILABLE",
                ) from exc
