"""Send your plays to ListenBrainz.

Set AUDIOTHECA_LISTENBRAINZ_TOKEN to the user token from your ListenBrainz
profile page. Songs played in the web player or a connected app are sent as
"playing now" and, once played long enough, as listens.
"""

from __future__ import annotations

import json
import os
import time
import urllib.request

NAME = "ListenBrainz scrobbler"
_API = "https://api.listenbrainz.org/1/submit-listens"


def _submit(kind: str, data: dict) -> None:
    token = os.environ.get("AUDIOTHECA_LISTENBRAINZ_TOKEN", "").strip()
    if not token or not data.get("title") or not data.get("artist"):
        return
    meta = {"artist_name": data["artist"], "track_name": data["title"],
            "additional_info": {"media_player": "Audiotheca", "submission_client": "Audiotheca"}}
    if data.get("album"):
        meta["release_name"] = data["album"]
    if data.get("duration"):
        meta["additional_info"]["duration_ms"] = int(float(data["duration"]) * 1000)
    listen = {"track_metadata": meta}
    if kind == "single":
        listen["listened_at"] = int(time.time())
    body = json.dumps({"listen_type": kind, "payload": [listen]}).encode("utf-8")
    req = urllib.request.Request(_API, data=body, method="POST",
                                 headers={"Authorization": f"Token {token}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10):  # noqa: S310 - fixed https URL
        pass


def on_event(name: str, data: dict) -> None:
    if name == "listen.now_playing":
        _submit("playing_now", data)
    elif name == "listen.scrobble":
        _submit("single", data)
