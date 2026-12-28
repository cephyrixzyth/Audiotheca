"""Public share pages: ``/share/<token>`` plays shared songs with no sign-in.

Only the songs in the share are reachable. A share with a password asks for
it once and then sets a cookie bound to that share. Every visit counts
towards the share's play limit; expired or used-up shares answer 404.
"""

from __future__ import annotations

import html
import json

from urllib.parse import parse_qs

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

from api import listen_auth, listen_media, login_limits, security, shares
from audiotheca import music_index

router = APIRouter()

_PAGE_CSP = (
    "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; "
    "script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
)


def _cookie_name(share: dict) -> str:
    return "audiotheca_share_" + share["id"][3:]


def _open(token: str, request: Request) -> dict:
    if not listen_auth.load_config().get("shares_enabled"):
        raise HTTPException(status_code=404, detail="Not found")
    share = shares.open_share(token)
    if share is None:
        raise HTTPException(status_code=404, detail="This link has expired or does not exist.")
    return share


def _unlocked(share: dict, request: Request) -> bool:
    if not share.get("password_hash"):
        return True
    got = request.cookies.get(_cookie_name(share), "")
    return bool(got) and security.secrets.compare_digest(got, shares.unlock_cookie(share))


def _track_in(share: dict, track_id: str) -> dict:
    if track_id not in share["track_ids"]:
        raise HTTPException(status_code=404, detail="Not found")
    track = music_index.get_track(track_id)
    if track is None:
        raise HTTPException(status_code=404, detail="Not found")
    return track


def _page(title: str, body: str) -> HTMLResponse:
    doc = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>{html.escape(title)}</title><style>
:root{{color-scheme:dark;--bg:#111614;--panel:#1a211e;--text:#e8efe9;--muted:#9fb0a6;--accent:#7bd389}}
body{{margin:0;font:16px/1.45 system-ui,sans-serif;background:var(--bg);color:var(--text)}}
main{{max-width:720px;margin:0 auto;padding:24px 16px}}
h1{{font-size:1.4rem;margin:0 0 4px}} .muted{{color:var(--muted);font-size:.9rem}}
.hero{{display:flex;gap:16px;align-items:center;margin-bottom:16px}}
.hero img{{width:120px;height:120px;object-fit:cover;border-radius:8px;background:var(--panel)}}
ol{{list-style:none;padding:0;margin:0}} li{{display:flex;gap:10px;align-items:center;padding:8px 10px;border-radius:6px;cursor:pointer}}
li:hover,li.on{{background:var(--panel)}} li .n{{width:2ch;color:var(--muted);text-align:right}} li .t{{flex:1}}
li a{{color:var(--accent)}} audio{{width:100%;margin:12px 0}}
form{{display:flex;gap:8px}} input{{flex:1;padding:8px;border-radius:6px;border:1px solid #33413a;background:var(--panel);color:var(--text)}}
button{{padding:8px 14px;border-radius:6px;border:0;background:var(--accent);color:#08110b;font-weight:600}}
footer{{margin-top:24px}}
</style></head><body><main>{body}<footer class="muted">Shared from an Audiotheca library.</footer></main></body></html>"""
    return HTMLResponse(doc, headers={"Content-Security-Policy": _PAGE_CSP, "Cache-Control": "no-store", "X-Robots-Tag": "noindex"})


@router.get("/share/{token}")
def share_page(token: str, request: Request) -> Response:
    share = _open(token, request)
    if not _unlocked(share, request):
        return _page("Shared music", f"""<h1>{html.escape(share['description'] or 'Shared music')}</h1>
<p class="muted">This link needs a password.</p>
<form method="post" action="/share/{html.escape(token)}/unlock"><input type="password" name="password" autocomplete="current-password" aria-label="Password" required autofocus><button>Open</button></form>""")
    shares.record_visit(share["id"])
    tracks = music_index.get_tracks(share["track_ids"])
    first_cover = next((t["id"] for t in tracks if t.get("cover")), "")
    items = []
    for index, track in enumerate(tracks, start=1):
        download = (
            f' <a href="/share/{html.escape(token)}/download/{track["id"]}" download onclick="event.stopPropagation()">Download</a>'
            if share["allow_download"] else ""
        )
        minutes, seconds = divmod(int(track["duration"] or 0), 60)
        items.append(
            f'<li data-id="{track["id"]}"><span class="n">{index}</span><span class="t">{html.escape(track["title"])}'
            f' <span class="muted">{html.escape(track["artist"])}</span></span><span class="muted">{minutes}:{seconds:02d}</span>{download}</li>'
        )
    ids = json.dumps([t["id"] for t in tracks])
    cover = f'<img alt="" src="/share/{html.escape(token)}/cover/{first_cover}?size=300">' if first_cover else ""
    body = f"""<div class="hero">{cover}<div><h1>{html.escape(share['description'] or 'Shared music')}</h1>
<div class="muted">{len(tracks)} songs, shared by {html.escape(share['username'])}</div></div></div>
<audio id="player" controls preload="none"></audio><ol id="list">{''.join(items)}</ol>
<script>
const ids={ids};const base="/share/{html.escape(token)}/stream/";const player=document.getElementById("player");
const rows=[...document.querySelectorAll("#list li")];let at=-1;
function play(i){{if(i<0||i>=ids.length)return;at=i;rows.forEach((r,k)=>r.classList.toggle("on",k===i));player.src=base+ids[i];player.play();}}
rows.forEach((r,i)=>r.addEventListener("click",()=>play(i)));player.addEventListener("ended",()=>play(at+1));
</script>"""
    return _page(share["description"] or "Shared music", body)


@router.post("/share/{token}/unlock")
async def share_unlock(token: str, request: Request) -> Response:
    from starlette.concurrency import run_in_threadpool

    raw = await request.body()
    password = (parse_qs(raw[:8192].decode("utf-8", "replace")).get("password") or [""])[0]
    return await run_in_threadpool(_unlock, token, request, password)


def _unlock(token: str, request: Request, password: str) -> Response:
    share = _open(token, request)
    address = security.client_address(request)
    who = "share:" + share["id"]
    wait = login_limits.check(who, address)
    if wait:
        return _page("Shared music", f"<p>{html.escape(login_limits.paused_message(wait))}</p>")
    if not shares.check_share_password(share, password):
        login_limits.failed(who, address)
        return _page("Shared music", f'<p>That password is not right.</p><p><a href="/share/{html.escape(token)}">Try again</a></p>')
    login_limits.succeeded(who)
    response = RedirectResponse(f"/share/{token}", status_code=303)
    secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
    response.set_cookie(_cookie_name(share), shares.unlock_cookie(share), httponly=True, samesite="lax",
                        secure=secure, path=f"/share/{token}", max_age=7 * 86400)
    return response


@router.get("/share/{token}/stream/{track_id}")
def share_stream(token: str, track_id: str, request: Request) -> Response:
    share = _open(token, request)
    if not _unlocked(share, request):
        raise HTTPException(status_code=403, detail="Password needed")
    track = _track_in(share, track_id)
    return listen_media.stream_response(track, fmt=None if track["suffix"] in {"mp3", "flac", "ogg", "opus", "m4a", "aac", "wav"} else "mp3")


@router.get("/share/{token}/download/{track_id}")
def share_download(token: str, track_id: str, request: Request) -> Response:
    share = _open(token, request)
    if not _unlocked(share, request) or not share["allow_download"]:
        raise HTTPException(status_code=403, detail="Downloads are off for this link")
    return listen_media.stream_response(_track_in(share, track_id), fmt="raw", download=True)


@router.get("/share/{token}/cover/{track_id}")
def share_cover(token: str, track_id: str, request: Request, size: int = 0) -> Response:
    share = _open(token, request)
    if not _unlocked(share, request):
        raise HTTPException(status_code=403, detail="Password needed")
    track = _track_in(share, track_id)
    return listen_media.cover_response(track.get("cover") or "", max(0, min(size, 1024)))
