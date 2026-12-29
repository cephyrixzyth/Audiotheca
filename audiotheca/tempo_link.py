"""Network tempo sync for the Studio (the Link protocol, through ``aalink``).

Apps on the same local network that speak Link share one tempo and one beat
grid. A browser cannot open the UDP multicast sockets that needs, so the
server joins the session for it: the Studio reads the shared tempo and beat
from here, and pushes its own tempo when it changes.

``aalink`` (GPL-3.0-or-later) is an optional dependency, imported only when
sync is switched on. In Docker the API container must use host networking for
the multicast discovery to reach other computers.
"""

from __future__ import annotations

import asyncio
import importlib.util
import threading
import time
from concurrent.futures import Future
from typing import Any

MIN_TEMPO = 20.0
MAX_TEMPO = 300.0  # the Studio tempo range

_lock = threading.Lock()
_state: dict[str, Any] = {"loop": None, "thread": None, "link": None}


class LinkError(Exception):
    pass


def available() -> bool:
    return importlib.util.find_spec("aalink") is not None


def _run(coro_fn) -> Any:
    loop = _state["loop"]
    if loop is None:
        raise LinkError("Network tempo sync is off.")
    fut: Future = asyncio.run_coroutine_threadsafe(coro_fn(), loop)
    return fut.result(timeout=2)


def _start(tempo: float, quantum: float) -> None:
    from aalink import Link  # noqa: PLC0415 - optional dependency

    ready = threading.Event()
    failure: list[BaseException] = []

    def main() -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        try:
            link = Link(tempo, loop)
            link.quantum = quantum
            link.start_stop_sync_enabled = True
            link.enabled = True
        except BaseException as exc:  # noqa: BLE001 - reported to the caller
            failure.append(exc)
            ready.set()
            loop.close()
            return
        _state.update(loop=loop, link=link)
        ready.set()
        try:
            loop.run_forever()
        finally:
            link.enabled = False
            loop.close()

    thread = threading.Thread(target=main, name="studio-link", daemon=True)
    _state["thread"] = thread
    thread.start()
    ready.wait(5)
    if failure:
        _state.update(loop=None, link=None, thread=None)
        raise LinkError(f"Could not join the network session: {failure[0]}")


def _stop() -> None:
    loop, thread = _state["loop"], _state["thread"]
    _state.update(loop=None, link=None, thread=None)
    if loop is not None:
        loop.call_soon_threadsafe(loop.stop)
    if thread is not None:
        thread.join(2)


def status() -> dict[str, Any]:
    """The shared tempo and where the beat is, stamped with the server clock it was read at."""
    with _lock:
        link = _state["link"]
        base: dict[str, Any] = {
            "available": available(),
            "enabled": link is not None,
            "install": None if available() else "pip install aalink",
        }
        if link is None:
            return base

        async def read() -> dict[str, Any]:
            return {"tempo": float(link.tempo), "beat": float(link.beat), "phase": float(link.phase),
                    "quantum": float(link.quantum), "peers": int(link.num_peers), "playing": bool(link.playing),
                    "server_time": time.time()}

        return {**base, **_run(read)}


def configure(*, enabled: bool | None = None, tempo: float | None = None, quantum: float | None = None,
              playing: bool | None = None) -> dict[str, Any]:
    """Join or leave the session, or change the shared tempo, bar length (quantum) or play state."""
    if tempo is not None and not MIN_TEMPO <= tempo <= MAX_TEMPO:
        raise LinkError(f"Tempo must be from {MIN_TEMPO:g} to {MAX_TEMPO:g} BPM.")
    if quantum is not None and not 1 <= quantum <= 16:
        raise LinkError("Beats per bar must be from 1 to 16.")
    with _lock:
        if enabled is False and _state["link"] is not None:
            _stop()
        elif enabled and _state["link"] is None:
            if not available():
                raise LinkError("Network tempo sync needs the aalink package: pip install aalink")
            _start(tempo or 120.0, quantum or 4.0)
        link = _state["link"]
        if link is not None and (tempo is not None or quantum is not None or playing is not None):

            async def write() -> None:
                if tempo is not None:
                    link.tempo = float(tempo)
                if quantum is not None:
                    link.quantum = float(quantum)
                if playing is not None and bool(link.playing) != playing:
                    link.playing = playing

            _run(write)
    return status()


def shutdown() -> None:
    with _lock:
        _stop()
