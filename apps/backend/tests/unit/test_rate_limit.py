"""Unit tests for Redis-backed rate limiter."""

import fakeredis.aioredis
import pytest

from atlas.core.errors import RateLimitError, ServiceUnavailableError
from atlas.core.rate_limit import RateLimiter


@pytest.mark.asyncio
async def test_rate_limiter_allows_then_blocks_and_sets_ttl() -> None:
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    limiter = RateLimiter(redis=redis, enabled=True)

    await limiter.check("login:127.0.0.1", limit=2, window_seconds=60)
    ttl = await redis.ttl("rl:login:127.0.0.1")
    assert 0 < ttl <= 60

    await limiter.check("login:127.0.0.1", limit=2, window_seconds=60)

    with pytest.raises(RateLimitError) as exc_info:
        await limiter.check("login:127.0.0.1", limit=2, window_seconds=60)

    assert exc_info.value.status_code == 429
    assert exc_info.value.code == "RATE_LIMIT_EXCEEDED"
    assert int(exc_info.value.headers["Retry-After"]) >= 1
    await redis.aclose()


@pytest.mark.asyncio
async def test_rate_limiter_fail_closed_vs_fail_open_on_redis_error() -> None:
    class BrokenRedis:
        def pipeline(self, transaction: bool = True):  # noqa: ARG002
            raise ConnectionError("redis down")

    fail_open = RateLimiter(redis=BrokenRedis(), enabled=True, fail_closed=False)  # type: ignore[arg-type]
    await fail_open.check("login:127.0.0.1", limit=2, window_seconds=60)

    fail_closed = RateLimiter(redis=BrokenRedis(), enabled=True, fail_closed=True)  # type: ignore[arg-type]
    with pytest.raises(ServiceUnavailableError) as exc_info:
        await fail_closed.check("login:127.0.0.1", limit=2, window_seconds=60)
    assert exc_info.value.code == "RATE_LIMITER_UNAVAILABLE"
