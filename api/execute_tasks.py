"""Run long file operations (duplicate staging, restructure) off the request.

Staging hashes every approved copy before and during each move. On a large library or a
network share that takes far longer than a browser or proxy will hold one request open,
so the UI starts a task and polls for its result instead.
"""

from __future__ import annotations

import threading
import time
import uuid
from typing import Any, Callable

_MAX_KEPT = 50
_lock = threading.Lock()
_tasks: dict[str, dict[str, Any]] = {}


class TaskConflict(ValueError):
    """A different request is already running for this operation and run."""


def start(
    kind: str, stamp: str, work: Callable[[], dict], *,
    dry_run: bool = True, root: str | None = None,
) -> dict[str, Any]:
    """Run work on a thread. Return the same task for identical active retries."""
    request = (dry_run, root)
    with _lock:
        for task in _tasks.values():
            if task["kind"] == kind and task["stamp"] == stamp and task["status"] == "running":
                if task["_request"] != request:
                    raise TaskConflict("A different execution request is already running for this scan.")
                return _public(task)
        task_id = uuid.uuid4().hex[:16]
        task = {"task_id": task_id, "kind": kind, "stamp": stamp, "status": "running",
                "started_at": time.time(), "finished_at": None, "result": None, "error": None, "_request": request}
        _tasks[task_id] = task
        _prune()

    def run() -> None:
        try:
            result, error = work(), None
        except Exception as exc:  # Report every failure to the poller; never lose it.
            result, error = None, str(exc) or exc.__class__.__name__
        with _lock:
            task.update(status="failed" if error else "done", result=result, error=error,
                        finished_at=time.time())

    threading.Thread(target=run, name=f"execute-{kind}-{task_id}", daemon=True).start()
    return _public(task)


def get(task_id: str) -> dict[str, Any] | None:
    with _lock:
        task = _tasks.get(task_id)
        return _public(task) if task else None


def _public(task: dict[str, Any]) -> dict[str, Any]:
    public = {key: value for key, value in task.items() if key != "_request"}
    public["elapsed_s"] = round((task["finished_at"] or time.time()) - task["started_at"], 1)
    return public


def _prune() -> None:
    finished = sorted((t for t in _tasks.values() if t["status"] != "running"), key=lambda t: t["started_at"])
    for task in finished[: max(0, len(_tasks) - _MAX_KEPT)]:
        _tasks.pop(task["task_id"], None)
