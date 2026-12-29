"""OSC in: lets tablet and phone controller apps drive the Studio.

A small UDP listener (off until an admin turns it on) decodes OSC messages
from devices on the local network and keeps the last few hundred. The Studio
page long-polls for them and applies the ones it understands, such as
``/audiotheca/track/1/volume 0.8`` or ``/audiotheca/transport/play 1``.
Packets from addresses outside the local network are dropped.
"""

from __future__ import annotations

import ipaddress
import socket
import struct
import threading
import time
from collections import deque
from typing import Any

from api.paths import report_dir
from audiotheca.local_storage import read_json, write_json

MAX_KEEP = 400
_lock = threading.Condition()
_messages: deque[dict[str, Any]] = deque(maxlen=MAX_KEEP)
_seq = 0
_thread: threading.Thread | None = None
_stop = threading.Event()
status: dict[str, Any] = {"running": False, "error": "", "received": 0, "dropped": 0, "last_from": ""}


def _config_path():
    return report_dir() / "osc_in.json"


def load_config() -> dict[str, Any]:
    data = read_json(_config_path(), {"enabled": False, "port": 8000}, known_only=True)
    return {"enabled": bool(data.get("enabled")), "port": int(data.get("port") or 8000)}


def save_config(values: dict[str, Any]) -> dict[str, Any]:
    data = load_config()
    if "port" in values:
        port = int(values["port"])
        if not 1024 <= port <= 65535:
            raise ValueError("Use a port from 1024 to 65535.")
        data["port"] = port
    if "enabled" in values:
        data["enabled"] = bool(values["enabled"])
    write_json(_config_path(), data)
    stop()
    if data["enabled"]:
        start()
    return {**data, **status}


# --------------------------------------------------------------------------- decoding


def _string(data: bytes, at: int) -> tuple[str, int]:
    end = data.index(b"\0", at)
    text = data[at:end].decode("utf-8", "replace")
    return text, (end + 4) & ~3


def decode(packet: bytes, depth: int = 0) -> list[tuple[str, list[Any]]]:
    """OSC message or bundle to a list of (address, args). Unknown types stop that message."""
    if depth > 4 or not packet:
        return []
    if packet.startswith(b"#bundle\0"):
        out: list[tuple[str, list[Any]]] = []
        at = 16
        while at + 4 <= len(packet):
            (size,) = struct.unpack(">i", packet[at:at + 4])
            at += 4
            if size <= 0 or at + size > len(packet):
                break
            out += decode(packet[at:at + size], depth + 1)
            at += size
        return out
    if not packet.startswith(b"/"):
        return []
    address, at = _string(packet, 0)
    if at >= len(packet) or packet[at:at + 1] != b",":
        return [(address, [])]
    tags, at = _string(packet, at)
    args: list[Any] = []
    for tag in tags[1:]:
        if tag == "f":
            args.append(struct.unpack(">f", packet[at:at + 4])[0])
            at += 4
        elif tag == "i":
            args.append(struct.unpack(">i", packet[at:at + 4])[0])
            at += 4
        elif tag == "d":
            args.append(struct.unpack(">d", packet[at:at + 8])[0])
            at += 8
        elif tag == "h":
            args.append(struct.unpack(">q", packet[at:at + 8])[0])
            at += 8
        elif tag == "s":
            text, at = _string(packet, at)
            args.append(text[:256])
        elif tag == "T":
            args.append(1)
        elif tag == "F":
            args.append(0)
        elif tag in "NI":
            args.append(None)
        else:
            break
    return [(address[:200], args[:8])]


def _local(host: str) -> bool:
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_private or address.is_loopback or address.is_link_local


def receive(packet: bytes, sender: str) -> int:
    """Store the messages in one packet (used by the listener and by tests)."""
    global _seq
    if not _local(sender):
        status["dropped"] += 1
        return 0
    try:
        found = decode(packet)
    except (ValueError, struct.error, IndexError):
        status["dropped"] += 1
        return 0
    with _lock:
        for address, args in found:
            _seq += 1
            _messages.append({"seq": _seq, "address": address, "args": args, "ts": time.time()})
        status["received"] += len(found)
        status["last_from"] = sender
        _lock.notify_all()
    return len(found)


def messages_after(seq: int, wait: float = 0.0) -> dict[str, Any]:
    deadline = time.monotonic() + max(0.0, min(wait, 25.0))
    with _lock:
        while True:
            newer = [m for m in _messages if m["seq"] > seq]
            left = deadline - time.monotonic()
            if newer or left <= 0:
                return {"seq": _seq, "messages": newer[-200:]}
            _lock.wait(left)


# --------------------------------------------------------------------------- listener


def _run(port: int) -> None:
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("0.0.0.0", port))  # noqa: S104 - LAN devices send here; outside addresses are dropped
        sock.settimeout(0.5)
    except OSError as exc:
        status.update({"running": False, "error": f"Could not listen on UDP {port}: {exc}"})
        return
    status.update({"running": True, "error": "", "port": port})
    try:
        while not _stop.is_set():
            try:
                packet, (host, _port) = sock.recvfrom(4096)
            except TimeoutError:
                continue
            except OSError:
                break
            receive(packet, host)
    finally:
        sock.close()
        status["running"] = False


def start() -> dict[str, Any]:
    global _thread
    config = load_config()
    if _thread and _thread.is_alive():
        return dict(status)
    _stop.clear()
    _thread = threading.Thread(target=_run, args=(config["port"],), name="osc-in", daemon=True)
    _thread.start()
    time.sleep(0.1)
    return dict(status)


def stop() -> None:
    global _thread
    _stop.set()
    if _thread:
        _thread.join(timeout=2)
    _thread = None
