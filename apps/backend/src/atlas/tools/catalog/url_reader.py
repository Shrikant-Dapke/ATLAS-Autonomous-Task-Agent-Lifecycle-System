"""SSRF-hardened remote web.url_reader tool implementation."""

import re
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urljoin

import httpx

from atlas.core.errors import ExecutionTimeoutError, PolicyDeniedError, ToolProviderUnavailableError
from atlas.tools.base import BaseTool, ToolDefinition, ToolExecutionContext, ToolExecutionOutput
from atlas.tools.catalog.definitions import BUILTIN_TOOL_DEFINITION_MAP
from atlas.tools.ssrf import (
    PinnedSSRFTransport,
    ResolverFn,
    default_async_dns_resolver,
    extract_pin_entry,
    validate_safe_public_url,
)

_MAX_REDIRECTS = 3
_WS_RE = re.compile(r"\s+")


class _HTMLTextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._in_title = False
        self.title_parts: list[str] = []
        self.text_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        if lower in ("script", "style", "noscript"):
            self._skip_depth += 1
        elif lower == "title":
            self._in_title = True

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        if lower in ("script", "style", "noscript") and self._skip_depth > 0:
            self._skip_depth -= 1
        elif lower == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._in_title:
            self.title_parts.append(data)
        self.text_parts.append(data)


def _extract_title_and_text(raw_text: str, content_type: str) -> tuple[str | None, str]:
    if "html" not in content_type.lower():
        return None, _WS_RE.sub(" ", raw_text).strip()
    parser = _HTMLTextExtractor()
    parser.feed(raw_text)
    parser.close()
    title = _WS_RE.sub(" ", "".join(parser.title_parts)).strip() or None
    text = _WS_RE.sub(" ", " ".join(parser.text_parts)).strip()
    return title, text


class UrlReaderTool(BaseTool):
    """Executor for `web.url_reader@1.0.0` with per-hop SSRF validation."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("web.url_reader", "1.0.0")]

    def __init__(
        self,
        *,
        resolver: ResolverFn = default_async_dns_resolver,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._resolver = resolver
        self._transport = transport

    async def validate(self, arguments: dict[str, Any]) -> dict[str, Any]:
        url = str(arguments["url"]).strip()
        max_bytes = int(arguments.get("max_bytes", 65_536))
        return {"url": url, "max_bytes": max_bytes}

    async def execute(
        self, arguments: dict[str, Any], context: ToolExecutionContext
    ) -> ToolExecutionOutput:
        if context.resolved_target not in self.definition.allowed_targets:
            raise PolicyDeniedError(
                message=(
                    f"Tool '{self.definition.name}' cannot run on target "
                    f"'{context.resolved_target.value}'."
                ),
                code="TARGET_NOT_ALLOWED",
            )
        normalized = await self.validate(arguments)
        initial_url = normalized["url"]
        max_bytes = min(int(normalized["max_bytes"]), context.max_output_bytes)
        current_url, resolved_ips = await validate_safe_public_url(
            initial_url, resolver=self._resolver
        )
        pinned_ips: dict[tuple[str, int], list[str]] = {}
        pin_key, pin_addrs = extract_pin_entry(current_url, resolved_ips)
        pinned_ips[pin_key] = pin_addrs

        client_kwargs: dict[str, Any] = {
            "follow_redirects": False,
            "trust_env": False,
            "timeout": httpx.Timeout(float(context.timeout_seconds)),
            "headers": {"User-Agent": "ATLAS-UrlReader/1.0"},
            "transport": (
                self._transport
                if self._transport is not None
                else PinnedSSRFTransport(pinned_ips)
            ),
        }

        async with httpx.AsyncClient(**client_kwargs) as client:
            response: httpx.Response | None = None
            for hop in range(_MAX_REDIRECTS + 1):
                try:
                    req = client.build_request("GET", current_url)
                    res = await client.send(req, stream=True)
                except httpx.TimeoutException as exc:
                    raise ExecutionTimeoutError(
                        message="Remote URL request timed out.",
                        code="EXECUTION_TIMEOUT",
                    ) from exc
                except httpx.HTTPError as exc:
                    raise ToolProviderUnavailableError(
                        message=f"Failed to fetch target URL: {type(exc).__name__}",
                        code="TOOL_PROVIDER_UNAVAILABLE",
                    ) from exc

                if res.is_redirect:
                    location = res.headers.get("location")
                    await res.aclose()
                    if not location or hop >= _MAX_REDIRECTS:
                        raise PolicyDeniedError(
                            message="Exceeded maximum allowed HTTP redirects.",
                            code="SSRF_TARGET_BLOCKED",
                        )
                    next_url = urljoin(current_url, location)
                    current_url, hop_ips = await validate_safe_public_url(
                        next_url, resolver=self._resolver
                    )
                    hop_key, hop_addrs = extract_pin_entry(current_url, hop_ips)
                    pinned_ips[hop_key] = hop_addrs
                    continue

                response = res
                break

            assert response is not None
            try:
                chunks: list[bytes] = []
                total = 0
                truncated = False
                async for chunk in response.aiter_bytes():
                    remaining = max_bytes - total
                    if remaining <= 0:
                        truncated = True
                        break
                    if len(chunk) > remaining:
                        chunks.append(chunk[:remaining])
                        total += remaining
                        truncated = True
                        break
                    chunks.append(chunk)
                    total += len(chunk)
            finally:
                await response.aclose()

        raw_bytes = b"".join(chunks)
        content_type = response.headers.get("content-type", "text/plain")
        decoded = raw_bytes.decode("utf-8", errors="replace")
        title, extracted = _extract_title_and_text(decoded, content_type)
        if len(extracted.encode("utf-8")) > max_bytes:
            extracted = extracted.encode("utf-8")[:max_bytes].decode("utf-8", errors="ignore")
            truncated = True

        return ToolExecutionOutput(
            status="completed",
            output={
                "url": initial_url,
                "final_url": current_url,
                "status_code": response.status_code,
                "content_type": content_type,
                "title": title,
                "text": extracted,
                "truncated": truncated,
            },
        )
