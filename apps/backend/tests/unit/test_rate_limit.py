"""Unit tests for Redis-backed rate limiter."""

import fakeredis.aioredis
import pytest

from atlas.core.errors import RateLimitError
from atlas.core.rate_limit import RateLimiter


@pytest.mark.asyncio
async def test_rate_limiter_allows_then_blocks() -> None:
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    limiter = RateLimiter(redis=redis, enabled=True)

    await limiter.check("login:127.0.0.1", limit=2, window_seconds=60)
    await limiter.check("login:127.0.0.1", limit=2, window_seconds=60)

    with pytest.raises(RateLimitError) as exc_info:
        await limiter.check("login:127.0.0.1", limit=2, window_seconds=60)

    assert exc_info.value.status_code == 429
    assert exc_info.value.code == "RATE_LIMIT_EXCEEDED"
    assert int(exc_info.value.headers["Retry-After"]) >= 1
    await redis.aclose()
