"""Export a scan run as a CSV spreadsheet (one row per item)."""

from __future__ import annotations

import csv
import io

NAME = "CSV run export"
_COLUMNS = ["section", "status", "item_name", "vendor", "version_key", "size_mb", "path"]


def export_run(stamp: str, items: list[dict]) -> tuple[str, str]:
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=_COLUMNS, extrasaction="ignore")
    writer.writeheader()
    for item in items:
        writer.writerow({key: item.get(key, "") for key in _COLUMNS})
    return f"audiotheca_run_{stamp}.csv", out.getvalue()
