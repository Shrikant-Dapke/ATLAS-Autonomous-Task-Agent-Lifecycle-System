"""SSRF protection and public-URL validation for remote web and browser tools."""

import asyncio
import ipaddress
import socket
import typing
from collections.abc import Awaitable, Callable, Sequence
from urllib.parse import urlparse

import httpcore
import httpx

from atlas.core.errors import PolicyDeniedError

ResolverFn = Callable[[str, int], Awaitable[Sequence[str]]]

_BLOCKED_HOSTNAMES = frozenset({"localhost", "localhost.localdomain", "metadata.google.internal"})
_BLOCKED_SUFFIXES = (".localhost", ".local", ".internal", ".arpa")
_ULA_NETWORK = ipaddress.IPv6Network("fc00::/7")
_CARRIER_GRADE_NAT = ipaddress.IPv4Network("100.64.0.0/10")
_NAT64_WELL_KNOWN = ipaddress.IPv6Network("64:ff9b::/96")
_NAT64_LOCAL = ipaddress.IPv6Network("64:ff9b:1::/48")


def _unwrap_ip(raw_ip: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    parsed = ipaddress.ip_address(raw_ip.split("%", 1)[0])
    if isinstance(parsed, ipaddress.IPv6Address) and parsed.ipv4_mapped is not None:
        return parsed.ipv4_mapped
    return parsed


def is_public_ip(raw_ip: str) -> bool:
    """Return True only if `raw_ip` is a globally routable public IP address."""
    try:
        ip_obj = _unwrap_ip(raw_ip)
    except ValueError:
        return False

    if (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    ):
        return False

    if isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj in _CARRIER_GRADE_NAT:
        return False
    if isinstance(ip_obj, ipaddress.IPv6Address):
        if ip_obj in _ULA_NETWORK or ip_obj in _NAT64_WELL_KNOWN or ip_obj in _NAT64_LOCAL:
            return False
        if ip_obj.sixtofour is not None and not is_public_ip(str(ip_obj.sixtofour)):
            return False
        if ip_obj.teredo is not None and (
            not is_public_ip(str(ip_obj.teredo[0])) or not is_public_ip(str(ip_obj.teredo[1]))
        ):
            return False

    return bool(ip_obj.is_global)


async def default_async_dns_resolver(hostname: str, port: int) -> list[str]:
    """Resolve `hostname` using the event loop's non-blocking getaddrinfo."""
    loop = asyncio.get_running_loop()
    infos = await loop.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    ips: list[str] = []
    for info in infos:
        sockaddr = info[4]
        if sockaddr and isinstance(sockaddr[0], str):
            ips.append(sockaddr[0])
    return ips


async def validate_safe_public_url(
    raw_url: str,
    *,
    resolver: ResolverFn = default_async_dns_resolver,
) -> tuple[str, list[str]]:
    """Validate an http/https URL against SSRF rules and return `(normalized_url, resolved_ips)`."""
    cleaned = raw_url.strip()
    if not cleaned or len(cleaned) > 2048:
        raise PolicyDeniedError(
            message="URL must be non-empty and at most 2048 characters.",
            code="SSRF_TARGET_BLOCKED",
        )

    parsed = urlparse(cleaned)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        raise PolicyDeniedError(
            message="Only http:// and https:// URLs are permitted.",
            code="SSRF_TARGET_BLOCKED",
            details={"scheme": scheme},
        )
    if parsed.username is not None or parsed.password is not None:
        raise PolicyDeniedError(
            message="URLs with embedded credentials are not permitted.",
            code="SSRF_TARGET_BLOCKED",
        )
    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise PolicyDeniedError(
            message="URL must include a valid hostname.",
            code="SSRF_TARGET_BLOCKED",
        )
    if hostname in _BLOCKED_HOSTNAMES or any(hostname.endswith(sfx) for sfx in _BLOCKED_SUFFIXES):
        raise PolicyDeniedError(
            message="Target hostname is restricted by SSRF policy.",
            code="SSRF_TARGET_BLOCKED",
            details={"hostname": hostname},
        )

    port = parsed.port or (443 if scheme == "https" else 80)

    # Direct IP literal check before DNS resolution
    try:
        _unwrap_ip(hostname)
    except ValueError:
        pass
    else:
        if not is_public_ip(hostname):
            raise PolicyDeniedError(
                message="Target IP address is restricted by SSRF policy.",
                code="SSRF_TARGET_BLOCKED",
                details={"ip": hostname},
            )
        return cleaned, [hostname]

    try:
        resolved_ips = list(await resolver(hostname, port))
    except OSError as exc:
        raise PolicyDeniedError(
            message="Target hostname could not be resolved.",
            code="SSRF_TARGET_BLOCKED",
            details={"hostname": hostname},
        ) from exc

    if not resolved_ips:
        raise PolicyDeniedError(
            message="Target hostname resolved to zero addresses.",
            code="SSRF_TARGET_BLOCKED",
            details={"hostname": hostname},
        )

    for ip_str in resolved_ips:
        if not is_public_ip(ip_str):
            raise PolicyDeniedError(
                message="Target hostname resolved to a restricted internal/private IP.",
                code="SSRF_TARGET_BLOCKED",
                details={"hostname": hostname},
            )

    return cleaned, resolved_ips


def _pin_key_from_url(raw_url: str) -> tuple[str, int]:
    parsed = urlparse(raw_url)
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
    return host, port


def extract_pin_entry(
    normalized_url: str, resolved_ips: list[str]
) -> tuple[tuple[str, int], list[str]]:
    """Return `(host, port) -> resolved_ips` entry for SSRF socket pinning."""
    return _pin_key_from_url(normalized_url), resolved_ips


class PinnedPublicIPBackend(httpcore.AsyncNetworkBackend):
    """Async network backend that dials only pre-validated pinned public IPs."""

    def __init__(
        self,
        pinned_ips: dict[tuple[str, int], list[str]],
        *,
        inner: httpcore.AsyncNetworkBackend | None = None,
    ) -> None:
        self._pinned_ips = pinned_ips
        self._inner = inner or httpcore.AnyIOBackend()

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: typing.Iterable[typing.Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        key = (host.strip().lower().rstrip("."), int(port))
        candidates = self._pinned_ips.get(key)
        if not candidates:
            raise PolicyDeniedError(
                message="Unpinned hostname or port blocked by SSRF policy.",
                code="SSRF_TARGET_BLOCKED",
                details={"host": key[0], "port": key[1]},
            )
        target_ip = next((ip for ip in candidates if is_public_ip(ip)), None)
        if target_ip is None:
            raise PolicyDeniedError(
                message="Pinned address is not a globally routable public IP.",
                code="SSRF_TARGET_BLOCKED",
                details={"host": key[0], "port": key[1]},
            )
        return await self._inner.connect_tcp(
            target_ip,
            port,
            timeout=timeout,
            local_address=local_address,
            socket_options=socket_options,
        )

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: typing.Iterable[typing.Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        raise PolicyDeniedError(
            message="Unix domain sockets are prohibited by SSRF policy.",
            code="SSRF_TARGET_BLOCKED",
        )

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


class PinnedSSRFTransport(httpx.AsyncHTTPTransport):
    """HTTPX AsyncTransport enforcing IP pinning against DNS rebinding attacks."""

    def __init__(self, pinned_ips: dict[tuple[str, int], list[str]]) -> None:
        super().__init__(verify=True, trust_env=False)
        self._pool._network_backend = PinnedPublicIPBackend(pinned_ips)  # type: ignore[attr-defined]
