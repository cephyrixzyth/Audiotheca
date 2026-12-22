"""OSC out: Studio and DJ mode send tempo, beats, song sections and mixer moves
as OSC messages over UDP, so Eidolarium (its OSC input listens on /prism/...)
or any other OSC app on the network follows the music.

The browser cannot send UDP, so the page posts small batches of messages and
this module sends them to one target that an admin sets. Messages are checked
before sending: plain OSC addresses, at most a few numbers or short strings.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import socket
import struct
import time
from typing import Any

from api.paths import report_dir
from audiotheca.local_storage import write_json

CONFIG_NAME = "osc_out.json"
MAX_MESSAGES = 64
MAX_ARGS = 8
MAX_STRING = 256
ADDRESS = re.compile(r"^(/[A-Za-z0-9_.\-]{1,64}){1,8}$")
HOST = re.compile(r"^[A-Za-z0-9.\-:]{1,253}$")


class OscError(ValueError):
    """A setting or message that cannot be used."""


def config_path():
    return report_dir() / CONFIG_NAME


def _default() -> dict[str, Any]:
    return {"enabled": False, "host": "", "port": 9000}


def _stored_config() -> dict[str, Any]:
    """The file as saved, without environment overrides (so they are never written back)."""
    config = _default()
    path = config_path()
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            data = {}
        if isinstance(data, dict):
            config.update({k: v for k, v in data.items() if k in config})
    return config


def load_config() -> dict[str, Any]:
    config = _stored_config()
    if host := os.environ.get("AUDIOTHECA_OSC_HOST", "").strip():
        config["host"] = host
        config["enabled"] = True
    if port := os.environ.get("AUDIOTHECA_OSC_PORT", "").strip():
        try:
            config["port"] = int(port)
        except ValueError:
            pass
    return config


def _check_host(host: str) -> str:
    host = host.strip()
    if host and not HOST.match(host):
        raise OscError("Host must be a name or IP address, without a scheme or path.")
    return host


def _check_port(port: Any) -> int:
    if isinstance(port, bool) or not isinstance(port, int) or not 1024 <= port <= 65535:
        raise OscError("Port must be a whole number from 1024 to 65535.")
    return port


def update_settings(body: dict[str, Any]) -> dict[str, Any]:
    unknown = set(body) - {"enabled", "host", "port"}
    if unknown:
        raise OscError("Unknown setting: " + ", ".join(sorted(unknown)))
    config = _stored_config()
    if "enabled" in body:
        if not isinstance(body["enabled"], bool):
            raise OscError("enabled must be true or false.")
        config["enabled"] = body["enabled"]
    if "host" in body:
        if not isinstance(body["host"], str):
            raise OscError("Host must be text.")
        config["host"] = _check_host(body["host"])
    if "port" in body:
        config["port"] = _check_port(body["port"])
    write_json(config_path(), {k: config[k] for k in _default()})
    _resolved.clear()
    return load_config()


# ── Encoding ────────────────────────────────────────────────────────────────

def _pad(data: bytes) -> bytes:
    return data + b"\0" * (4 - len(data) % 4)


def encode(address: str, args: list[Any]) -> bytes:
    """One OSC 1.0 message. Ints are int32, other numbers float32, text is a string."""
    tags = ","
    payload = b""
    for arg in args:
        if isinstance(arg, bool):
            tags += "i"
            payload += struct.pack(">i", int(arg))
        elif isinstance(arg, int):
            tags += "i"
            payload += struct.pack(">i", arg)
        elif isinstance(arg, float):
            tags += "f"
            payload += struct.pack(">f", arg)
        else:
            tags += "s"
            payload += _pad(str(arg).encode("utf-8"))
    return _pad(address.encode("ascii")) + _pad(tags.encode("ascii")) + payload


def check_messages(raw: Any) -> list[tuple[str, list[Any]]]:
    if not isinstance(raw, list) or not raw:
        raise OscError("Expected a list of messages.")
    if len(raw) > MAX_MESSAGES:
        raise OscError(f"At most {MAX_MESSAGES} messages at a time.")
    out: list[tuple[str, list[Any]]] = []
    for item in raw:
        if not isinstance(item, dict):
            raise OscError("Each message needs an address and args.")
        address = item.get("address")
        args = item.get("args", [])
        if not isinstance(address, str) or not ADDRESS.match(address):
            raise OscError("Bad OSC address: " + str(address)[:80])
        if not isinstance(args, list) or len(args) > MAX_ARGS:
            raise OscError(f"Each message takes at most {MAX_ARGS} arguments.")
        clean: list[Any] = []
        for arg in args:
            if isinstance(arg, bool):
                clean.append(int(arg))
            elif isinstance(arg, int):
                if not -(2**31) <= arg < 2**31:
                    raise OscError("Whole numbers must fit in 32 bits.")
                clean.append(arg)
            elif isinstance(arg, float):
                if arg != arg or arg in (float("inf"), float("-inf")):
                    raise OscError("Numbers must be finite.")
                clean.append(arg)
            elif isinstance(arg, str) and len(arg) <= MAX_STRING:
                clean.append(arg)
            else:
                raise OscError("Arguments must be numbers or short text.")
        out.append((address, clean))
    return out


# ── Sending ─────────────────────────────────────────────────────────────────

# Beats arrive several times a second; look a host up once a minute, not once a batch.
_RESOLVE_TTL_S = 60.0
_resolved: dict[tuple[str, int, bool], tuple[float, tuple[Any, ...]]] = {}


def _resolve(host: str, port: int, *, local_only: bool) -> tuple[Any, ...]:
    key = (host, port, local_only)
    cached = _resolved.get(key)
    if cached and time.monotonic() - cached[0] < _RESOLVE_TTL_S:
        return cached[1]
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_DGRAM)
    except OSError as exc:
        raise OscError(f"Cannot find {host}: {exc.strerror or exc}") from exc
    for family, _, _, _, address in infos:
        try:
            # A link-local IPv6 address carries its interface ("fe80::1%eth0").
            ip = ipaddress.ip_address(str(address[0]).split("%", 1)[0])
        except ValueError:
            continue
        if local_only and not (ip.is_private or ip.is_loopback or ip.is_link_local):
            continue
        _resolved[key] = (time.monotonic(), (family, address))
        return family, address
    raise OscError("Air-gap mode only sends OSC to this computer or the local network.")


def send(messages: Any, *, local_only: bool = False, config: dict[str, Any] | None = None) -> dict[str, Any]:
    config = config or load_config()
    if not config["enabled"] or not config["host"]:
        raise OscError("Set an OSC host and turn OSC out on first.")
    checked = check_messages(messages)
    family, address = _resolve(config["host"], int(config["port"]), local_only=local_only)
    with socket.socket(family, socket.SOCK_DGRAM) as sock:
        for path, args in checked:
            sock.sendto(encode(path, args), address)
    return {"ok": True, "sent": len(checked)}
