"""Security and fail-closed tests for SSRF protection and remote tools."""

import uuid

import httpx
import pytest

from atlas.core.config import Settings
from atlas.core.errors import PolicyDeniedError, ToolProviderUnavailableError
from atlas.tools.base import ToolExecutionContext
from atlas.tools.catalog.browser_tool import BrowserFetchTool, MockBrowserDriver
from atlas.tools.catalog.url_reader import UrlReaderTool
from atlas.tools.catalog.web_search import MockSearchProvider, WebSearchTool
from atlas.tools.enums import ExecutionTarget
from atlas.tools.ssrf import PinnedPublicIPBackend, validate_safe_public_url


async def _public_dns_resolver(hostname: str, port: int) -> list[str]:
    if hostname == "internal-rebind.example":
        return ["127.0.0.1"]
    return ["93.184.216.34"]


@pytest.mark.asyncio
async def test_ssrf_blocks_private_loopback_metadata_and_bad_schemes() -> None:
    blocked_urls = [
        "file:///etc/passwd",
        "ftp://example.com/file",
        "http://user:pass@example.com/",
        "http://localhost:8000/api/v1/health",
        "http://127.0.0.1:5433/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/admin",
        "http://172.16.0.5/",
        "http://192.168.1.1/",
        "http://[::1]:8000/",
        "http://[::ffff:127.0.0.1]/",
        "http://[fd00::1]/",
        "http://[2002:7f00:0001::1]/",
        "http://[64:ff9b::127.0.0.1]/",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://internal-rebind.example/secret",
    ]
    for bad_url in blocked_urls:
        with pytest.raises(PolicyDeniedError) as exc_info:
            await validate_safe_public_url(bad_url, resolver=_public_dns_resolver)
        assert exc_info.value.code == "SSRF_TARGET_BLOCKED"

    normalized, ips = await validate_safe_public_url(
        "https://example.com/article", resolver=_public_dns_resolver
    )
    assert normalized == "https://example.com/article"
    assert ips == ["93.184.216.34"]


@pytest.mark.asyncio
async def test_url_reader_blocks_redirect_to_localhost_and_extracts_html() -> None:
    def _handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == "https://example.com/redirect-ssrf":
            return httpx.Response(302, headers={"location": "http://127.0.0.1:8000/secret"})
        if str(request.url) == "https://example.com/page":
            return httpx.Response(
                200,
                headers={"content-type": "text/html; charset=utf-8"},
                text=(
                    "<html><head><title>ATLAS Docs</title><script>evil()</script></head>"
                    "<body><h1>Hello</h1><p>World</p></body></html>"
                ),
            )
        return httpx.Response(404, text="Not found")

    tool = UrlReaderTool(
        resolver=_public_dns_resolver,
        transport=httpx.MockTransport(_handler),
    )
    ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=Settings(app_env="test"),
        resolved_target=ExecutionTarget.REMOTE,
        timeout_seconds=10,
        max_output_bytes=65_536,
    )

    with pytest.raises(PolicyDeniedError) as exc_info:
        await tool.execute({"url": "https://example.com/redirect-ssrf"}, ctx)
    assert exc_info.value.code == "SSRF_TARGET_BLOCKED"

    res = await tool.execute({"url": "https://example.com/page"}, ctx)
    assert res.status == "completed"
    assert res.output["title"] == "ATLAS Docs"
    assert "Hello World" in res.output["text"]
    assert "evil()" not in res.output["text"]


@pytest.mark.asyncio
async def test_search_and_browser_fail_closed_outside_test_and_when_unconfigured() -> None:
    dev_cfg = Settings(app_env="development", web_search_provider="none", browser_driver="none")
    test_cfg = Settings(app_env="test", web_search_provider="none", browser_driver="none")
    test_mock_cfg = Settings(app_env="test", web_search_provider="mock", browser_driver="mock")

    dev_ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=dev_cfg,
        resolved_target=ExecutionTarget.REMOTE,
        timeout_seconds=15,
        max_output_bytes=65_536,
    )
    test_ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=test_cfg,
        resolved_target=ExecutionTarget.REMOTE,
        timeout_seconds=15,
        max_output_bytes=65_536,
    )
    test_mock_ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=test_mock_cfg,
        resolved_target=ExecutionTarget.REMOTE,
        timeout_seconds=15,
        max_output_bytes=65_536,
    )

    search_tool = WebSearchTool()
    browser_tool = BrowserFetchTool(resolver=_public_dns_resolver)

    # Unconfigured provider/driver fails explicitly (even in test when set to "none")
    with pytest.raises(ToolProviderUnavailableError) as err1:
        await search_tool.execute({"query": "atlas"}, test_ctx)
    assert err1.value.code == "TOOL_PROVIDER_UNAVAILABLE"

    with pytest.raises(ToolProviderUnavailableError) as err2:
        await browser_tool.execute(
            {"url": "https://example.com", "operation": "extract_text"}, dev_ctx
        )
    assert err2.value.code == "BROWSER_DRIVER_UNAVAILABLE"

    # Mock drivers cannot even be instantiated in development/production
    with pytest.raises(ToolProviderUnavailableError):
        MockSearchProvider(dev_cfg)
    with pytest.raises(ToolProviderUnavailableError):
        MockBrowserDriver(dev_cfg)

    # Even injected mock fails closed when runtime context is non-test
    injected_search = WebSearchTool(provider=MockSearchProvider(test_mock_cfg))
    with pytest.raises(ToolProviderUnavailableError):
        await injected_search.execute({"query": "atlas"}, dev_ctx)

    # Deterministic mock works strictly in APP_ENV="test" when explicitly configured
    ok_search = await search_tool.execute({"query": "atlas"}, test_mock_ctx)
    assert ok_search.output["provider"] == "mock"
    assert len(ok_search.output["results"]) == 3

    ok_browser = await browser_tool.execute(
        {"url": "https://example.com", "operation": "extract_links"}, test_mock_ctx
    )
    assert ok_browser.output["operation"] == "extract_links"
    assert ok_browser.output["links"][0]["href"] == "https://example.com"

    # Disallowed execution target rejected explicitly on remote tools
    local_ctx = ToolExecutionContext(
        execution_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        settings=test_mock_cfg,
        resolved_target=ExecutionTarget.LOCAL_DESKTOP,
        timeout_seconds=15,
        max_output_bytes=65_536,
    )
    with pytest.raises(PolicyDeniedError) as target_err:
        await search_tool.execute({"query": "atlas"}, local_ctx)
    assert target_err.value.code == "TARGET_NOT_ALLOWED"


@pytest.mark.asyncio
async def test_pinned_public_ip_backend_prevents_dns_rebinding_and_unix_sockets() -> None:
    dialed: list[tuple[str, int]] = []

    class _FakeInnerBackend:
        async def connect_tcp(self, host: str, port: int, **_kwargs: object) -> object:
            dialed.append((host, port))
            return object()

        async def sleep(self, seconds: float) -> None:
            return None

    backend = PinnedPublicIPBackend(
        {("rebind.example", 443): ["93.184.216.34"]},
        inner=_FakeInnerBackend(),  # type: ignore[arg-type]
    )
    await backend.connect_tcp("rebind.example", 443)
    assert dialed == [("93.184.216.34", 443)]

    with pytest.raises(PolicyDeniedError) as unpinned_err:
        await backend.connect_tcp("evil.example", 443)
    assert unpinned_err.value.code == "SSRF_TARGET_BLOCKED"

    private_pin = PinnedPublicIPBackend(
        {("internal.example", 80): ["127.0.0.1"]},
        inner=_FakeInnerBackend(),  # type: ignore[arg-type]
    )
    with pytest.raises(PolicyDeniedError) as priv_err:
        await private_pin.connect_tcp("internal.example", 80)
    assert priv_err.value.code == "SSRF_TARGET_BLOCKED"

    with pytest.raises(PolicyDeniedError) as unix_err:
        await backend.connect_unix_socket("/var/run/docker.sock")
    assert unix_err.value.code == "SSRF_TARGET_BLOCKED"
