"""OSC out: Studio and DJ mode send tempo, beats, song sections and mixer moves
as OSC messages over UDP, so Eidolarium (its OSC input listens on /prism/...)
or any other OSC app on the network follows the music.

The browser cannot send UDP, so the page posts small batches of messages and
this module sends them to one target that an admin sets. Messages are checked
before sending: plain OSC addresses, at most a few numbers or short strings.
"""

from __future__ import annotations

import atexit
import ipaddress
import os
import re
import socket
import struct
import threading
import time
from typing import Any

from api.paths import report_dir
from audiotheca.local_storage import read_json, write_json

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
    return read_json(config_path(), _default(), known_only=True)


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
                if not -3.4028234663852886e38 <= arg <= 3.4028234663852886e38:
                    raise OscError("Numbers must be finite and fit in a 32-bit float.")
                clean.append(arg)
            elif isinstance(arg, str) and len(arg) <= MAX_STRING and "\0" not in arg:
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


def _prepare_loopback(probe: socket.socket) -> float:
    """Wait for consecutive private UDP probes before sending live OSC on Windows.

    On cold start Windows can accept the first send, then drop the next
    burst for over 100 ms. A fixed delay before the first send doesn't help.
    Probe a separate ephemeral listener so no probes or retries reach the show.
    """
    with socket.socket(probe.family, socket.SOCK_DGRAM) as listener:
        listener.bind((probe.getsockname()[0], 0))
        destination = listener.getsockname()
        listener.connect(probe.getsockname())
        listener.settimeout(0.015)
        consecutive = 0
        started = time.monotonic()
        deadline = started + 2.0
        sequence = 0
        while time.monotonic() < deadline:
            sequence += 1
            payload = struct.pack(">I", sequence)
            probe.sendto(payload, destination)
            # A late response to an earlier probe must not leave the
            # receive queue permanently one packet behind.
            matched = False
            while time.monotonic() < deadline:
                try:
                    if listener.recv(8) == payload:
                        matched = True
                        break
                except TimeoutError:
                    break
            consecutive = consecutive + 1 if matched else 0
            if consecutive == 3:
                # A new destination also needs a short gap after its first
                # datagram. Allow longer for slow starts under contention.
                return min(0.25, max(0.075, (time.monotonic() - started) / 3))
            time.sleep(0.002)
    raise OscError("Local UDP did not become ready. Check server loopback before starting OSC.")


class _Sender:
    """Keep a source port for the active destination. Never interleave batches."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.sock: socket.socket | None = None
        self.target: tuple | None = None
        self.next_send = 0.0
        self.first_gap = 0.0

    def close(self) -> None:
        if self.sock is not None:
            self.sock.close()
            self.sock = None

    def transmit(self, family: int, address: tuple, packets: list[bytes]) -> None:
        # Only pace Windows loopback. New source ports can reorder the
        # first pair even when the process's UDP path is already warm.
        pace = os.name == "nt" and ipaddress.ip_address(address[0]).is_loopback
        with self.lock:
            try:
                if self.sock is None or self.target != (family, address):
                    self.close()
                    self.sock = socket.socket(family, socket.SOCK_DGRAM)
                    if pace:
                        self.sock.bind(("::1" if family == socket.AF_INET6 else "127.0.0.1", 0))
                        self.first_gap = _prepare_loopback(self.sock)
                    self.sock.connect(address)
                    self.target = family, address
                    self.next_send = 0.0
                for packet in packets:
                    if pace:
                        wait = self.next_send - time.monotonic()
                        if wait > 0:
                            time.sleep(wait)
                    self.sock.send(packet)
                    if pace:
                        self.next_send = time.monotonic() + (0.001 if self.next_send else self.first_gap)
            except OscError:
                self.close()
                raise
            except OSError as exc:
                self.close()
                raise OscError(f"OSC send failed: {exc}") from exc


_sender = _Sender()
atexit.register(_sender.close)


def loopback_test() -> dict[str, int]:
    """Check the server's UDP stack without contacting a configured receiver."""
    sender = _Sender()
    packets = [encode("/audiotheca/test", [i]) for i in range(5)]
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as listener:
            listener.bind(("127.0.0.1", 0))
            listener.settimeout(0.5)
            sender.transmit(socket.AF_INET, listener.getsockname(), packets)
            received = set()
            for _ in packets:
                try:
                    received.add(listener.recv(512))
                except TimeoutError:
                    break
            return {"sent": len(packets), "received": len(received.intersection(packets))}
    finally:
        sender.close()


def send(messages: Any, *, local_only: bool = False, config: dict[str, Any] | None = None) -> dict[str, Any]:
    config = config or load_config()
    if not config["enabled"] or not config["host"]:
        raise OscError("Set an OSC host and turn OSC out on first.")
    checked = check_messages(messages)
    family, address = _resolve(config["host"], int(config["port"]), local_only=local_only)
    _sender.transmit(family, address, [encode(path, args) for path, args in checked])
    return {"ok": True, "sent": len(checked)}
