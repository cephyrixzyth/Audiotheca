"""Baseline security response headers and a small body cap for sign-in routes.

The Docker web UI's nginx adds the same headers to every response it serves,
so the API only adds them when a request did not come through that nginx (the
desktop app, direct API use). Keep the values in step with
deploy/unraid/nginx*.conf*.
"""

from __future__ import annotations

import json

from api import security

BASELINE_HEADERS: dict[str, str] = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "SAMEORIGIN",
    # Microphone stays allowed for Studio recording, MIDI for controllers.
    "Permissions-Policy": (
        "camera=(), geolocation=(), payment=(), usb=(), microphone=(self), fullscreen=(self), midi=(self)"
    ),
}

# Sign-in, setup and sign-out bodies are a few short strings.
AUTH_PATH_PREFIX = "/api/auth/"
AUTH_BODY_MAX_BYTES = 64 * 1024


def _header(scope, name: bytes) -> str:
    for key, value in scope.get("headers") or ():
        if key.lower() == name:
            return value.decode("latin-1")
    return ""


def _through_bundled_proxy(scope) -> bool:
    expected = security.proxy_secret_expected()
    if not expected:
        return False
    got = _header(scope, security.PROXY_SECRET_HEADER.lower().encode("latin-1"))
    return bool(got) and security.secrets.compare_digest(got, expected)


def _too_large(scope) -> bool:
    if not str(scope.get("path", "")).startswith(AUTH_PATH_PREFIX):
        return False
    raw = _header(scope, b"content-length")
    if not raw:
        return False
    try:
        return int(raw) > AUTH_BODY_MAX_BYTES
    except ValueError:
        return True


class SecurityHeadersMiddleware:
    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        add_headers = not _through_bundled_proxy(scope)

        async def send_with_headers(message):
            if add_headers and message.get("type") == "http.response.start":
                headers = list(message.get("headers") or [])
                present = {key.lower() for key, _ in headers}
                for name, value in BASELINE_HEADERS.items():
                    key = name.lower().encode("latin-1")
                    if key not in present:
                        headers.append((key, value.encode("latin-1")))
                message = {**message, "headers": headers}
            await send(message)

        if _too_large(scope):
            body = json.dumps({"detail": "Request body is too large."}).encode("utf-8")
            await send_with_headers(
                {
                    "type": "http.response.start",
                    "status": 413,
                    "headers": [
                        (b"content-type", b"application/json"),
                        (b"content-length", str(len(body)).encode("ascii")),
                    ],
                }
            )
            await send_with_headers({"type": "http.response.body", "body": body})
            return
        await self.app(scope, receive, send_with_headers)
