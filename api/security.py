"""Security helpers — API auth, path allowlists, audit logging, rate limits."""

from __future__ import annotations

import http.client
import ipaddress
import json
import os
import os.path
import secrets
import socket
import ssl
import threading
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlparse
from urllib.request import HTTPRedirectHandler, HTTPSHandler, build_opener

from fastapi import HTTPException, Request

from api.path_logic import (
    collapse_logical_path,
    is_logical_path_under,
    logical_path_from_parts,
    logical_path_parts,
)
from api import accounts
from api.paths import report_dir
from audiotheca.config import ROOT_DIR as DEFAULT_LIBRARY_ROOT

from audiotheca.run_identity import STAMP_RE
TOKEN_PATH = report_dir() / ".api_token"
ROOTS_CONFIG_PATH = report_dir() / ".library_roots.json"
AUDIT_LOG_PATH = report_dir() / "security_audit.jsonl"

LOCALHOST_ADDRS = frozenset({"127.0.0.1", "::1", "localhost"})

# RFC1918, link-local, loopback, CGNAT, metadata-ish ranges
_BLOCKED_NETS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.0.0.0/24"),
    ipaddress.ip_network("192.0.2.0/24"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("198.18.0.0/15"),
    ipaddress.ip_network("198.51.100.0/24"),
    ipaddress.ip_network("203.0.113.0/24"),
    ipaddress.ip_network("224.0.0.0/4"),
    ipaddress.ip_network("240.0.0.0/4"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
)
# IPv6 forms that carry an IPv4 address: NAT64 (well-known and local-use) and 6to4.
_NAT64_NETS = (ipaddress.ip_network("64:ff9b::/96"), ipaddress.ip_network("64:ff9b:1::/48"))
_SIXTOFOUR_NET = ipaddress.ip_network("2002::/16")


def _embedded_ipv4(ip: ipaddress.IPv6Address) -> ipaddress.IPv4Address | None:
    if ip.ipv4_mapped is not None:
        return ip.ipv4_mapped
    if any(ip in net for net in _NAT64_NETS):
        return ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
    if ip in _SIXTOFOUR_NET:
        return ip.sixtofour
    return None


def _address_blocked(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """True for loopback, private, link-local and other non-public addresses.

    ``::ffff:127.0.0.1`` and similar IPv6 spellings of an IPv4 address are judged
    by the IPv4 address they reach.
    """
    if isinstance(ip, ipaddress.IPv6Address):
        inner = _embedded_ipv4(ip)
        if inner is not None:
            return _address_blocked(inner)
    if any(ip in net for net in _BLOCKED_NETS):
        return True
    return not ip.is_global

PUBLIC_HTTP_PATHS = frozenset(
    {
        "/api/health",
        "/api/auth/token",
        "/api/auth/session",
        "/api/auth/state",
        "/api/auth/login",
        "/api/auth/logout",
        "/api/auth/setup",
    }
)

# Paths under these prefixes authenticate themselves (for example with a secret in the path).
PUBLIC_HTTP_PREFIXES = ("/api/integrations/noctiflux/callback/",)


def is_public_path(path: str) -> bool:
    return path in PUBLIC_HTTP_PATHS or path.startswith(PUBLIC_HTTP_PREFIXES)


SESSION_COOKIE = "audiotheca_session"
PROXY_SECRET_HEADER = "x-audiotheca-proxy-secret"

# Short-lived URL tickets for WS / media / file downloads (avoid long-lived bearer in query strings).
_TICKET_TTL_S = float(os.environ.get("AUDIOTHECA_TICKET_TTL_S", "300"))
_SESSION_TTL_S = float(os.environ.get("AUDIOTHECA_SESSION_TTL_S", str(60 * 60 * 24 * 30)))
# ticket -> {expires, scope, single_use, resource}
_tickets: dict[str, dict[str, object]] = {}
# Opaque session id -> expiry (monotonic). Cookie never holds the long-lived API token.
_sessions: dict[str, float] = {}
# Anonymous sessions minted for the local owner (desktop / dev on loopback, not via
# the web proxy). They keep working after accounts are set up; proxy-minted
# anonymous sessions do not, so web visitors have to sign in.
_local_sessions: set[str] = set()
_ticket_lock = threading.Lock()
_session_lock = threading.Lock()


_TRUSTED_HOSTNAMES = frozenset({"localhost", "127.0.0.1", "::1", "tauri.localhost"})


def _extra_allowed_hosts() -> set[str]:
    raw = os.environ.get("AUDIOTHECA_ALLOWED_HOSTS", "")
    return {part.strip().lower().rstrip(".") for part in raw.split(",") if part.strip()}


def host_header_ok(request: Request) -> bool:
    """Reject DNS-rebinding requests addressed to an attacker-controlled hostname.

    A rebinding page reaches the API from the victim's own browser, so the TCP
    peer is loopback (or a trusted LAN address) while the Host header names the
    attacker's domain. Loopback names, ``*.localhost``, IP literals (rebinding
    needs a DNS name) and hosts listed in ``AUDIOTHECA_ALLOWED_HOSTS`` are
    accepted. Only enforced while token bootstrap is possible; Docker/LAN
    installs disable bootstrap and authenticate through the proxy secret.
    """
    if os.environ.get("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP") == "1":
        return True
    extra = _extra_allowed_hosts()
    if "*" in extra:
        return True
    raw = (request.headers.get("host") or "").strip()
    if not raw:
        # HTTP/1.0 clients without Host cannot be rebinding browsers.
        return True
    hostname, _port = _split_host_port(raw)
    hostname = hostname.rstrip(".")
    if not hostname:
        return False
    if hostname in _TRUSTED_HOSTNAMES or hostname.endswith(".localhost") or hostname in extra:
        return True
    try:
        ipaddress.ip_address(hostname)
        return True
    except ValueError:
        return False


def proxy_secret_expected() -> str:
    return os.environ.get("AUDIOTHECA_PROXY_SECRET", "").strip()


def has_proxy_secret(request: Request) -> bool:
    expected = proxy_secret_expected()
    if not expected:
        return False
    got = request.headers.get(PROXY_SECRET_HEADER, "")
    if not got:
        return False
    return secrets.compare_digest(got, expected)


def _normalize_ticket_scope(scope: str) -> str:
    text = str(scope or "").strip()
    if len(text) > 1:
        text = text.rstrip("/")
    return text


def validate_ticket_scope(scope: str) -> str:
    """Require a non-empty /api/... scope that is not a bare /api wildcard."""
    scope_text = _normalize_ticket_scope(scope)
    if not scope_text.startswith("/api/"):
        raise ValueError("Ticket scope must be an /api/... path")
    parts = [part for part in scope_text.split("/") if part]
    # Reject /api alone (parts == ["api"]) — that would authorize every API route.
    if len(parts) < 2:
        raise ValueError("Ticket scope is too broad")
    return scope_text


def issue_access_ticket(
    *,
    scope: str = "",
    single_use: bool = False,
    resource: str = "",
    ttl_s: float | None = None,
) -> dict[str, object]:
    """Create a short-lived ticket, path-scoped and optionally resource-bound / single-use."""
    scope_text = validate_ticket_scope(scope)
    resource_text = str(resource or "").strip()
    # Any /api/media… scope can authorize /api/media/stream via nesting — require bind.
    if scope_text == "/api/media" or scope_text.startswith("/api/media/"):
        if not resource_text:
            raise ValueError("Media tickets require a resource path")
    ttl = float(ttl_s if ttl_s is not None else _TICKET_TTL_S)
    ttl = max(30.0, min(ttl, 3600.0))
    now = time.monotonic()
    with _ticket_lock:
        expired = [key for key, meta in _tickets.items() if float(meta.get("expires", 0)) <= now]
        for key in expired:
            _tickets.pop(key, None)
        ticket = secrets.token_urlsafe(24)
        _tickets[ticket] = {
            "expires": now + ttl,
            "scope": scope_text,
            "single_use": bool(single_use),
            "resource": resource_text,
            # Requests made with the ticket act as whoever asked for it.
            "identity": accounts.current_identity_var.get(),
        }
    audit(
        "access_ticket_issued",
        ttl_s=ttl,
        scope=scope_text,
        single_use=bool(single_use),
        resource=bool(resource_text),
    )
    return {
        "ticket": ticket,
        "expires_in": int(ttl),
        "scope": scope_text,
        "single_use": bool(single_use),
        "resource": resource_text,
    }


def _path_matches_ticket_scope(path: str, scope: str) -> bool:
    """True when path equals scope or is a nested path under scope (not a prefix sibling)."""
    path_n = _normalize_ticket_scope(path)
    scope_n = _normalize_ticket_scope(scope)
    if not scope_n:
        return False
    if path_n == scope_n:
        return True
    return path_n.startswith(f"{scope_n}/")


def verify_access_ticket(
    ticket: str | None,
    *,
    path: str | None = None,
    resource: str | None = None,
    consume: bool | None = None,
) -> bool:
    """Validate a ticket. When scoped, path must equal or nest under the ticket scope.

    Single-use tickets are retired on successful verification unless ``consume=False``
    (peek). Reusable tickets are never removed here — only TTL expiry retires them.
    """
    if not ticket:
        return False
    now = time.monotonic()
    with _ticket_lock:
        meta = _tickets.get(ticket)
        if meta is None:
            return False
        expires = float(meta.get("expires", 0))
        if expires <= now:
            _tickets.pop(ticket, None)
            return False
        scope = str(meta.get("scope") or "")
        if not scope or not path or not _path_matches_ticket_scope(path, scope):
            return False
        expected_resource = str(meta.get("resource") or "")
        if expected_resource:
            got = str(resource or "")
            if not got or not secrets.compare_digest(got, expected_resource):
                return False
        # Only single-use tickets are ever consumed; consume=False allows a peek.
        if bool(meta.get("single_use")) and consume is not False:
            _tickets.pop(ticket, None)
        return True


def create_session(*, local: bool = False) -> str:
    """Mint an opaque session id (not the long-lived API token)."""
    now = time.monotonic()
    ttl = max(300.0, _SESSION_TTL_S)
    sid = secrets.token_urlsafe(32)
    with _session_lock:
        expired = [key for key, exp in _sessions.items() if float(exp) <= now]
        for key in expired:
            _sessions.pop(key, None)
            _local_sessions.discard(key)
        _sessions[sid] = now + ttl
        if local:
            _local_sessions.add(sid)
    return sid


def resolve_session(session_id: str | None) -> bool:
    if not session_id:
        return False
    now = time.monotonic()
    with _session_lock:
        expires = _sessions.get(session_id)
        if expires is None:
            return False
        if float(expires) <= now:
            _sessions.pop(session_id, None)
            _local_sessions.discard(session_id)
            return False
        is_local = session_id in _local_sessions
    if not is_local and accounts.login_required():
        return False
    return True


def _ticket_identity(ticket: str | None) -> "accounts.Identity | None":
    if not ticket:
        return None
    with _ticket_lock:
        meta = _tickets.get(ticket)
        if meta is None:
            return None
        identity = meta.get("identity")
    return identity if isinstance(identity, accounts.Identity) else None


def request_identity(request: Request) -> "accounts.Identity | None":
    """Who an already-authenticated request is from (see AuthMiddleware)."""
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer ") and verify_token(auth[7:].strip()):
        return accounts.LOCAL_OWNER
    cookie_token = request.cookies.get(SESSION_COOKIE)
    if cookie_token:
        user = accounts.resolve_session(cookie_token)
        if user is not None:
            return user
        if resolve_session(cookie_token) or verify_token(cookie_token):
            return accounts.LOCAL_OWNER
    ticket = request.query_params.get("ticket")
    if ticket:
        identity = _ticket_identity(ticket)
        if identity is not None:
            return identity
        if not accounts.login_required():
            return accounts.LOCAL_OWNER
        return None
    if request.query_params.get("token") and query_token_allowed():
        return accounts.LOCAL_OWNER
    return None


def extract_bearer_token(request: Request, *, consume_tickets: bool = True) -> str | None:
    """Resolve auth credentials for HTTP requests.

    When ``?ticket=`` is present it is always verified (and single-use tickets are
    consumed when ``consume_tickets`` is true) even if a session cookie or Bearer
    header is also valid — otherwise browser downloads with cookies would never
    retire single-use tickets.
    """
    ticket = request.query_params.get("ticket")
    ticket_ok = False
    if ticket:
        ticket_ok = verify_access_ticket(
            ticket,
            path=request.url.path,
            resource=request.query_params.get("path"),
            consume=True if consume_tickets else False,
        )

    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        bearer = auth[7:].strip()
        if verify_token(bearer):
            return bearer
        if ticket_ok:
            return get_api_token()
        # Invalid bearer must not shadow a missing/failed ticket.

    cookie_token = request.cookies.get(SESSION_COOKIE)
    if cookie_token:
        if resolve_session(cookie_token):
            return get_api_token()
        if accounts.resolve_session(cookie_token) is not None:
            return get_api_token()
        # Legacy: older builds stored the API token itself in the cookie.
        if verify_token(cookie_token):
            return cookie_token
        if ticket_ok:
            return get_api_token()

    if ticket_ok:
        return get_api_token()
    # Legacy ?token= puts the long-lived credential in access logs, history and
    # Referer headers. Access tickets replace it; opt back in only if needed.
    legacy = request.query_params.get("token")
    if legacy and query_token_allowed():
        audit("legacy_query_token_used", path=request.url.path)
        return legacy
    return None


def query_token_allowed() -> bool:
    return os.environ.get("AUDIOTHECA_ALLOW_QUERY_TOKEN", "").strip().lower() in {"1", "true", "yes"}


def verify_token(token: str | None) -> bool:
    if not token:
        return False
    expected = get_api_token()
    return secrets.compare_digest(token, expected)


def verify_ws_credential(credential: str | None, *, path: str | None = None) -> bool:
    """Accept either a short-lived ticket or the long-lived API token (legacy)."""
    if not credential:
        return False
    if verify_access_ticket(credential, path=path, consume=False):
        return True
    return verify_token(credential)


def _split_host_port(value: str) -> tuple[str, str]:
    """Split Host / Origin netloc into (hostname, port). Port is '' if omitted."""
    parsed = urlparse(f"//{value.strip()}")
    hostname = (parsed.hostname or "").lower()
    port = str(parsed.port) if parsed.port is not None else ""
    return hostname, port


def _csrf_host_candidates(request: Request) -> list[str]:
    """Public Host values the browser used — prefer X-Forwarded-Host (nginx / reverse proxy)."""
    hosts: list[str] = []
    for key in ("x-forwarded-host", "host"):
        raw = request.headers.get(key) or ""
        for part in raw.split(","):
            part = part.strip().lower()
            if part and part not in hosts:
                hosts.append(part)
    return hosts


def _netloc_matches_hosts(netloc: str, hosts: list[str]) -> bool:
    origin_host, origin_port = _split_host_port(netloc)
    if not origin_host:
        return False
    for host in hosts:
        cand_host, cand_port = _split_host_port(host)
        if cand_host and cand_host == origin_host and origin_port == cand_port:
            return True
    return False


def cookie_csrf_ok(request: Request) -> bool:
    """Reject cross-origin mutating requests authenticated only by session cookie."""
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return True
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        # Only a *valid* bearer skips the cookie CSRF check.
        if verify_token(auth[7:].strip()):
            return True
    if not request.cookies.get(SESSION_COOKIE):
        return True
    candidates = _csrf_host_candidates(request)
    for header in ("origin", "referer"):
        raw = request.headers.get(header) or ""
        if not raw:
            continue
        try:
            netloc = urlparse(raw).netloc.lower()
        except ValueError:
            continue
        if not netloc:
            continue
        if _netloc_matches_hosts(netloc, candidates):
            return True
        return False
    # No Origin/Referer: allow loopback (Tauri / local tools); block LAN cookie CSRF.
    return is_localhost(request)


class RateLimiter:
    """Simple in-memory sliding-window rate limiter."""

    def __init__(self) -> None:
        self._hits: dict[str, list[float]] = defaultdict(list)
        # Sync endpoints run on worker threads, so checks can overlap.
        self._lock = threading.Lock()

    def check(self, key: str, *, limit: int, window_s: float) -> None:
        now = time.monotonic()
        window_start = now - window_s
        with self._lock:
            hits = [ts for ts in self._hits[key] if ts >= window_start]
            allowed = len(hits) < limit
            if allowed:
                hits.append(now)
            self._hits[key] = hits
        if not allowed:
            audit("rate_limit_exceeded", key=key, limit=limit, window_s=window_s)
            raise HTTPException(status_code=429, detail=f"Rate limit exceeded for {key}")


rate_limiter = RateLimiter()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_api_token() -> str:
    env = os.environ.get("AUDIOTHECA_API_TOKEN", "").strip()
    if env:
        return env
    if TOKEN_PATH.is_file():
        return TOKEN_PATH.read_text(encoding="utf-8").strip()
    TOKEN_PATH.parent.mkdir(parents=True, exist_ok=True)
    token = secrets.token_urlsafe(32)
    # Create the file owner-only from the start (never briefly world-readable), and
    # exclusively, so two requests racing at first launch end up with the same token.
    try:
        fd = os.open(TOKEN_PATH, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return TOKEN_PATH.read_text(encoding="utf-8").strip()
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(token)
    audit("api_token_created", path=str(TOKEN_PATH))
    return token


def require_token(request: Request) -> str:
    token = extract_bearer_token(request)
    if not verify_token(token):
        audit("auth_failed", path=str(request.url.path), client=_client_host(request))
        raise HTTPException(status_code=401, detail="Invalid or missing API token")
    return token


def is_localhost(request: Request) -> bool:
    host = _client_host(request)
    return host in LOCALHOST_ADDRS


def can_bootstrap_token(request: Request) -> bool:
    """Allow unauthenticated token bootstrap only from trusted clients.

    Localhost is always allowed (desktop / Vite / Tauri) unless explicitly disabled.
    Docker LAN installs should disable bootstrap and establish an HttpOnly session
    via the UI nginx proxy secret instead of baking the token into JS.
    """
    if os.environ.get("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP") == "1":
        return False
    if is_localhost(request):
        return True
    if os.environ.get("AUDIOTHECA_ALLOW_REMOTE_TOKEN_BOOTSTRAP") == "1":
        return True
    # Opt-in only — do not enable by default in published Docker compose.
    if os.environ.get("AUDIOTHECA_TRUST_INTERNAL_NETWORK") == "1":
        host = _client_host(request)
        try:
            addr = ipaddress.ip_address(host)
        except ValueError:
            return False
        return addr.is_private or addr.is_loopback
    return False


def can_establish_session(request: Request) -> bool:
    """Allow HttpOnly session cookie creation for trusted reverse proxy or local/dev.

    When token bootstrap is disabled (Docker/LAN), TCP localhost alone is not
    enough — all-in-one nginx always connects to the API on loopback, which would
    otherwise let any LAN client mint a session via the UI proxy.
    """
    if has_proxy_secret(request):
        return True
    if os.environ.get("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP") == "1":
        return False
    if is_localhost(request):
        return True
    return can_bootstrap_token(request)


def _client_host(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return ""


def _trusted_proxy_networks() -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
    networks = []
    for part in os.environ.get("AUDIOTHECA_TRUSTED_PROXIES", "").replace(";", ",").split(","):
        part = part.strip()
        if not part:
            continue
        try:
            networks.append(ipaddress.ip_network(part, strict=False))
        except ValueError:
            continue
    return networks


def _in_networks(address: str, networks: list) -> bool:
    try:
        addr = ipaddress.ip_address(address)
    except ValueError:
        return False
    return any(addr in net for net in networks)


def client_address(request: Request) -> str:
    """The visitor's address, for sign-in limits and the audit log.

    Behind the bundled nginx every request reaches the API from loopback, so
    the address nginx saw (X-Real-IP) is used, but only when the request also
    carries the proxy secret. When that address is a reverse proxy listed in
    AUDIOTHECA_TRUSTED_PROXIES (for example Nginx Proxy Manager), the nearest
    X-Forwarded-For entry that is not a trusted proxy is used instead.
    Never used for access decisions: those stay on the TCP peer.
    """
    peer = _client_host(request)
    if not has_proxy_secret(request):
        return peer
    address = (request.headers.get("x-real-ip") or "").strip() or peer
    networks = _trusted_proxy_networks()
    if networks and _in_networks(address, networks):
        forwarded = [p.strip() for p in (request.headers.get("x-forwarded-for") or "").split(",") if p.strip()]
        for hop in reversed(forwarded):
            if not _in_networks(hop, networks):
                try:
                    return str(ipaddress.ip_address(hop))
                except ValueError:
                    break
    return address


def validate_stamp(stamp: str) -> str:
    try:
        return normalize_stamp(stamp)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def normalize_stamp(stamp: str) -> str:
    stamp = stamp.strip()
    if not STAMP_RE.match(stamp):
        raise ValueError(f"Invalid run stamp: {stamp!r}")
    return stamp


def canonical_path(path: Path) -> Path:
    """Resolve symlinks via realpath when the path exists; otherwise resolve logically."""
    try:
        if path.exists() or path.is_symlink():
            return Path(os.path.realpath(path))
    except OSError:
        pass
    try:
        return path.expanduser().resolve()
    except OSError:
        return path.expanduser()


def is_canonical_path_under(child: Path, parent: Path) -> bool:
    """True only when the resolved (symlink-followed) child is under parent."""
    try:
        canonical_path(child).relative_to(canonical_path(parent))
        return True
    except (OSError, ValueError):
        return False


def is_path_under(child: Path, parent: Path) -> bool:
    if is_canonical_path_under(child, parent):
        return True
    return is_logical_path_under(child, parent)


def library_roots() -> list[Path]:
    env = os.environ.get("AUDIOTHECA_LIBRARY_ROOTS", "").strip()
    if env:
        roots = [Path(part.strip()) for part in env.split(",") if part.strip()]
    elif ROOTS_CONFIG_PATH.is_file():
        try:
            data = json.loads(ROOTS_CONFIG_PATH.read_text(encoding="utf-8"))
            roots = [Path(str(item)) for item in data.get("roots", []) if str(item).strip()]
        except (OSError, json.JSONDecodeError):
            roots = []
    else:
        roots = []
    if not roots:
        roots = [Path(DEFAULT_LIBRARY_ROOT)]
    resolved: list[Path] = []
    for root in roots:
        resolved.append(canonical_path(root.expanduser()))
    return resolved


def _nearest_existing_ancestor(path: Path) -> Path | None:
    """Return the nearest existing path or symlink walking up from path.

    Windows-style paths on POSIX hosts keep backslashes inside a single Path
    component, so Path.parent collapses to '.' — walk logical parts instead.
    """
    text = str(path)
    if "\\" in text or (len(text) >= 2 and text[1] == ":"):
        parts = logical_path_parts(path)
        while len(parts) > 1:
            parts = parts[:-1]
            candidate = logical_path_from_parts(parts)
            try:
                if candidate.exists() or candidate.is_symlink():
                    return candidate
            except OSError:
                return None
        return None

    cursor = path
    for _ in range(256):
        try:
            if cursor.exists() or cursor.is_symlink():
                return cursor
        except OSError:
            return None
        parent = cursor.parent
        if parent == cursor:
            return None
        cursor = parent
    return None


def _validate_library_path(raw: str, *, must_exist: bool = False, label: str = "path") -> Path:
    if not raw or not str(raw).strip():
        raise ValueError(f"{label} is required")
    raw_path = Path(str(raw)).expanduser()
    # Collapse . / .. before any ancestor walk so library/nope/../../etc is rejected.
    try:
        collapsed = collapse_logical_path(raw_path)
    except ValueError as exc:
        audit("library_path_denied", path=str(raw_path), label=label, reason="dotdot_escape")
        raise ValueError(f"{label} must be under a configured library root") from exc

    path = canonical_path(collapsed)
    roots = library_roots()
    try:
        exists_or_link = collapsed.exists() or collapsed.is_symlink()
    except OSError:
        exists_or_link = False
    if exists_or_link:
        # Existing paths / symlinks must be canonically under a root (no symlink escape).
        allowed = any(is_canonical_path_under(path, root) for root in roots)
    else:
        # Non-existent destinations: block symlink-ancestor escapes, and require the
        # collapsed path itself to remain under a configured root (no .. escape).
        nearest = _nearest_existing_ancestor(collapsed)
        collapsed_under_root = any(
            is_canonical_path_under(path, root)
            or is_logical_path_under(collapsed, root)
            or is_logical_path_under(path, root)
            for root in roots
        )
        if nearest is not None:
            nearest_ok = any(is_canonical_path_under(nearest, root) for root in roots)
            allowed = nearest_ok and collapsed_under_root
        else:
            allowed = collapsed_under_root
    if not allowed:
        audit("library_path_denied", path=str(path), label=label)
        raise ValueError(f"{label} must be under a configured library root")
    if must_exist and not path.exists():
        raise ValueError(f"{label} not found: {path}")
    return path


def ensure_library_path(raw: str, *, must_exist: bool = False, label: str = "path") -> Path:
    """Validate a path against library roots — raises ValueError (for execute modules)."""
    return _validate_library_path(raw, must_exist=must_exist, label=label)


def assert_library_path(raw: str, *, must_exist: bool = False, label: str = "path") -> Path:
    try:
        return _validate_library_path(raw, must_exist=must_exist, label=label)
    except ValueError as exc:
        status = 404 if "not found" in str(exc) else 400 if "required" in str(exc) else 403
        raise HTTPException(status_code=status, detail=str(exc)) from exc


def assert_destructive_file_target(raw: str, *, label: str = "path") -> Path:
    """Validate a path for a permanent, destructive action (delete / shred).

    The target must be an existing regular file under a library root. Library
    roots themselves, directories and anything that contains a root are refused
    so a single request can never remove a whole library or vendor tree.
    """
    path = assert_library_path(raw, must_exist=True, label=label)
    for root in library_roots():
        if path == root or is_canonical_path_under(root, path):
            audit("destructive_target_denied", path=str(path), label=label, reason="library_root")
            raise HTTPException(status_code=403, detail=f"{label} is a library root or contains one: {path}")
    try:
        is_link = Path(raw).is_symlink()
    except OSError:
        is_link = False
    if is_link or not path.is_file():
        audit("destructive_target_denied", path=str(path), label=label, reason="not_regular_file")
        raise HTTPException(status_code=400, detail=f"{label} must be a regular file (directories are not accepted): {path}")
    return path


def assert_library_paths(paths: list[str], *, must_exist: bool = False, label: str = "path") -> list[Path]:
    return [assert_library_path(item, must_exist=must_exist, label=label) for item in paths]


def safe_report_path(base_dir: Path, filename: str) -> Path:
    path = (base_dir / filename).resolve()
    if not is_path_under(path, base_dir.resolve()):
        raise HTTPException(status_code=400, detail="Report path escapes report directory")
    return path


def sanitize_relative_dest(relative_dest: str, library_root: Path) -> str:
    try:
        return _sanitize_relative_dest(relative_dest, library_root)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _sanitize_relative_dest(relative_dest: str, library_root: Path) -> str:
    rel = relative_dest.replace("\\", "/").strip().strip("/")
    if not rel:
        raise ValueError("destination cannot be empty")
    parts = [part for part in rel.split("/") if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise ValueError("destination cannot contain '..'")
    try:
        dest = canonical_path(library_root / Path(*parts))
    except OSError as exc:
        raise ValueError(f"Invalid destination: {exc}") from exc
    if not is_path_under(dest, library_root):
        raise ValueError("destination escapes library root")
    return "/".join(parts)


def parse_dry_run(value: object, *, default: bool = True) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    raise HTTPException(status_code=400, detail="dry_run must be a JSON boolean true or false")


def path_is_read_only(path: Path) -> bool:
    """True when *path* sits on a read-only mount or the process cannot write it."""
    if not hasattr(os, "statvfs"):
        # Windows: the folder read-only attribute is ignored by Explorer but makes
        # os.access report "not writable", so there is no reliable signal here.
        return False
    try:
        if not path.exists():
            return False
        if os.statvfs(path).f_flag & getattr(os, "ST_RDONLY", 1):
            return True
        return not os.access(path, os.W_OK)
    except OSError:
        return False


def read_only_library_roots() -> list[Path]:
    return [root for root in library_roots() if path_is_read_only(root)]


READ_ONLY_LIBRARY_HINT = (
    "Scans and previews still work. To let Audiotheca move, stage or rename files, "
    "mount the library read/write: on Unraid, edit the container and set the Library "
    "path's Access Mode to Read/Write; with Docker, drop :ro (or read_only: true) from the /library volume."
)


def require_writable_library() -> None:
    """Refuse a live action up front when every library root is read-only."""
    roots = library_roots()
    read_only = read_only_library_roots()
    if roots and len(read_only) == len(roots):
        names = ", ".join(str(root) for root in read_only)
        raise HTTPException(
            status_code=409,
            detail=f"The library ({names}) is mounted read-only, so live actions cannot change it. {READ_ONLY_LIBRARY_HINT}",
        )


def require_admin_role(action: str = "") -> None:
    """Refuse when the signed-in account is not an admin."""
    try:
        accounts.require_admin(action=action)
    except accounts.PermissionDenied as exc:
        audit("role_denied", denied_action=action, user=accounts.current_identity().username)
        raise HTTPException(status_code=403, detail=str(exc)) from exc


def require_live_confirmation(body: dict, *, dry_run: bool, action: str) -> None:
    if dry_run:
        return
    if body.get("confirm_live") is not True:
        raise HTTPException(
            status_code=400,
            detail=f"Live {action} requires confirm_live: true in request body",
        )
    require_admin_role(f"live {action}")
    require_writable_library()


def _public_addresses(host: str, port: int) -> list[str]:
    """Resolve *host* and return its addresses, refusing when any is not public."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, LookupError) as exc:
        raise HTTPException(status_code=400, detail=f"Cannot resolve host: {host}") from exc
    addresses: list[str] = []
    for info in infos:
        addr = str(info[4][0]).split("%", 1)[0]
        try:
            ip = ipaddress.ip_address(addr)
        except ValueError:
            continue
        if _address_blocked(ip):
            raise HTTPException(status_code=400, detail=f"URL host resolves to blocked network: {host}")
        if addr not in addresses:
            addresses.append(addr)
    return addresses


def validate_harvest_url(url: str) -> str:
    url = url.strip()
    parsed = urlparse(url)
    if parsed.scheme != "https":
        raise HTTPException(status_code=400, detail=f"Only HTTPS URLs allowed: {url}")
    host = parsed.hostname
    if not host:
        raise HTTPException(status_code=400, detail=f"Invalid URL (no host): {url}")
    host_lower = host.lower()
    if host_lower in {"localhost", "127.0.0.1", "::1"}:
        raise HTTPException(status_code=400, detail="Localhost URLs are not allowed")
    _public_addresses(host, parsed.port or 443)
    return url


class _CheckedRedirects(HTTPRedirectHandler):
    """Applies the outbound URL rules to every redirect hop, not only the first URL."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        try:
            validate_harvest_url(newurl)
        except HTTPException as exc:
            raise URLError(f"Redirect refused: {exc.detail}") from exc
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """Connects to an address that was checked in this same step.

    Checking a name and then letting the HTTP library look it up again leaves a gap:
    the second lookup can answer with a private address. Here the lookup, the check
    and the connection use the same answer, while TLS still verifies the host name.
    """

    def connect(self) -> None:
        if getattr(self, "_tunnel_host", None):
            # Going through a configured proxy: the proxy makes the onward connection.
            super().connect()
            return
        try:
            addresses = _public_addresses(self.host, self.port)
        except HTTPException as exc:
            raise URLError(str(exc.detail)) from exc
        if not addresses:
            raise URLError(f"Cannot resolve host: {self.host}")
        last_error: OSError | None = None
        sock = None
        for address in addresses:
            try:
                sock = socket.create_connection((address, self.port), self.timeout, self.source_address)
                break
            except OSError as exc:
                last_error = exc
        if sock is None:
            raise last_error or OSError(f"Could not connect to {self.host}")
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


class _PinnedHTTPSHandler(HTTPSHandler):
    def https_open(self, req):  # noqa: ANN001
        return self.do_open(_PinnedHTTPSConnection, req, context=self._context)


def open_outbound_url(request, *, timeout: float):  # noqa: ANN001
    """Open an HTTPS request whose URL and redirects all pass ``validate_harvest_url``.

    The connection goes to the address that was checked, not to a second lookup.
    """
    validate_harvest_url(request.full_url)
    handler = _PinnedHTTPSHandler(context=ssl.create_default_context())
    return build_opener(_CheckedRedirects, handler).open(request, timeout=timeout)


def validate_harvest_urls(urls: list[str]) -> list[str]:
    return [validate_harvest_url(url) for url in urls]


def redact_path(path: str, *, keep_segments: int = 2) -> str:
    """Redact UNC/path prefix for exports — keeps last N segments."""
    normalized = path.replace("\\", "/").strip("/")
    parts = [part for part in normalized.split("/") if part]
    if len(parts) <= keep_segments:
        return normalized
    return ".../" + "/".join(parts[-keep_segments:])


AUDIT_LOG_MAX_BYTES = 5 * 1024 * 1024


def _rotate_audit_log() -> None:
    """Start a fresh audit file past the size limit, keeping one older file."""
    try:
        if AUDIT_LOG_PATH.stat().st_size <= AUDIT_LOG_MAX_BYTES:
            return
    except OSError:
        return
    older = AUDIT_LOG_PATH.with_name(AUDIT_LOG_PATH.name + ".1")
    try:
        os.replace(AUDIT_LOG_PATH, older)
    except OSError:
        pass


def audit(action: str, **details: object) -> None:
    from path_mask import mask_payload

    row = mask_payload({"ts": _now_iso(), "action": action, **details})
    try:
        AUDIT_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        _rotate_audit_log()
        with open(AUDIT_LOG_PATH, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(row, default=str) + "\n")
    except OSError:
        pass


def read_audit_log(*, tail: int = 200) -> list[dict[str, object]]:
    from path_mask import mask_payload

    if not AUDIT_LOG_PATH.is_file():
        return []
    lines = AUDIT_LOG_PATH.read_text(encoding="utf-8").splitlines()
    rows: list[dict[str, object]] = []
    for line in lines[-tail:]:
        if not line.strip():
            continue
        try:
            rows.append(mask_payload(json.loads(line)))
        except json.JSONDecodeError:
            continue
    return rows


def save_library_roots(roots: list[str]) -> None:
    ROOTS_CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    ROOTS_CONFIG_PATH.write_text(
        json.dumps({"roots": roots, "updated": _now_iso()}, indent=2),
        encoding="utf-8",
    )


def library_roots_configured() -> bool:
    """True when roots were explicitly set via env or persisted config (not repo default only)."""
    if os.environ.get("AUDIOTHECA_LIBRARY_ROOTS", "").strip():
        return True
    if os.environ.get("AUDIOTHECA_LIBRARY_ROOT", "").strip():
        return True
    if not ROOTS_CONFIG_PATH.is_file():
        return False
    try:
        data = json.loads(ROOTS_CONFIG_PATH.read_text(encoding="utf-8"))
        roots = [str(item).strip() for item in data.get("roots", []) if str(item).strip()]
        return bool(roots)
    except (OSError, json.JSONDecodeError):
        return False
