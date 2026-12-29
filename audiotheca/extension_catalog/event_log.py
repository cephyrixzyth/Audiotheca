"""Keep a JSON-lines log of every event (for scripts, cron jobs and debugging).

Writes to AUDIOTHECA_EVENT_LOG, or events.jsonl in the reports folder. The
file is started fresh once it passes 5 MB, keeping one older copy.
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

NAME = "Event log file"
_MAX = 5 * 1024 * 1024


def _path() -> Path:
    raw = os.environ.get("AUDIOTHECA_EVENT_LOG", "").strip()
    if raw:
        return Path(raw)
    from api.paths import report_dir

    return report_dir() / "events.jsonl"


def on_event(name: str, data: dict) -> None:
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        if path.stat().st_size > _MAX:
            path.replace(path.with_suffix(".1.jsonl"))
    except OSError:
        pass
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps({"ts": time.time(), "event": name, "data": data}, default=str) + "\n")
