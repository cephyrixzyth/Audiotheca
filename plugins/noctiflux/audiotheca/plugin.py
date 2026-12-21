"""Noctiflux elements that ask Audiotheca about a file before a blueprint changes it.

Install: copy this folder into the directory named by NOCTIFLUX_ELEMENT_PLUGINS on the Noctiflux
server and on every worker, set the variables below, and restart Noctiflux.

    AUDIOTHECA_URL         Audiotheca's address, for example https://192.168.1.20:4211
    AUDIOTHECA_TOKEN       Audiotheca's API token (Settings, or reports/.api_token)
    AUDIOTHECA_VERIFY_TLS  0 to accept Audiotheca's own self-signed certificate (default 1)

Audiotheca maps the path back with the path mappings set under Automation > Noctiflux > Connection
and only answers for files inside its library folders. Every question is read-only.
"""
import json
import os
import ssl
import urllib.error
import urllib.request

TIMEOUT_S = 60.0
ASK_PATH = "/api/integrations/noctiflux/ask"


class Unreachable(RuntimeError):
    pass


def _request(url, body, headers, verify_tls):
    """Send one POST and return the decoded JSON. Kept separate so tests can replace it."""
    context = None
    if url.lower().startswith("https://") and not verify_tls:
        context = ssl.create_default_context()
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S, context=context) as response:
            return json.loads(response.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as exc:
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("detail")
        except (ValueError, AttributeError):
            detail = None
        if exc.code in (400, 403, 404):
            raise RuntimeError(f"Audiotheca refused the question: {detail or exc.reason}") from None
        raise Unreachable(f"Audiotheca answered {exc.code}: {detail or exc.reason}") from None
    except (urllib.error.URLError, OSError, ValueError) as exc:
        raise Unreachable(f"Could not reach Audiotheca: {getattr(exc, 'reason', exc)}") from None


def _ask(step, checks, **extra):
    address = os.environ.get("AUDIOTHECA_URL", "").strip().rstrip("/")
    token = os.environ.get("AUDIOTHECA_TOKEN", "").strip()
    if not address or not token:
        raise Unreachable("Set AUDIOTHECA_URL and AUDIOTHECA_TOKEN for Noctiflux to reach Audiotheca")
    verify = os.environ.get("AUDIOTHECA_VERIFY_TLS", "1").strip().lower() not in {"0", "false", "no"}
    original = step.variables.get("file.original.path")
    use_original = step.settings.get("AskAbout", "Original file") == "Original file" and original
    path = str(original if use_original else step.file)
    body = json.dumps({"path": path, "checks": checks, **extra}).encode("utf-8")
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + token}
    return _request(address + ASK_PATH, body, headers, verify)


def _guarded(step, fallback, checks, **extra):
    try:
        return _ask(step, checks, **extra)
    except Unreachable as exc:
        if step.settings.get("ContinueIfUnreachable"):
            step.log(f"{exc}; taking {fallback}")
            return None
        raise


def identify(step):
    answer = _guarded(step, "Unknown", ["identify"])
    if answer is None:
        return "Unknown"
    found = answer.get("identify") or {}
    vendor = found.get("vendor") or ""
    confidence = float(found.get("confidence") or 0)
    types = [t.get("label") for t in found.get("sound_types") or [] if t.get("label")]
    step.variables["audiotheca.Vendor"] = vendor
    step.variables["audiotheca.Confidence"] = confidence
    step.variables["audiotheca.SoundType"] = types[0] if types else ""
    step.variables["audiotheca.SoundTypes"] = ", ".join(types)
    known = (vendor and confidence >= float(step.settings.get("MinimumConfidence", 0.8))) or bool(types)
    step.log(f"Audiotheca: vendor {vendor or 'unknown'} ({confidence:.2f}), sound {', '.join(types) or 'unknown'}")
    return "Known" if known else "Unknown"


def duplicate(step):
    answer = _guarded(step, "Unique", ["duplicate"])
    if answer is None:
        return "Unique"
    found = answer.get("duplicate") or {}
    matches = found.get("matches") or []
    step.variables["audiotheca.DuplicateOf"] = matches[0] if matches else ""
    step.variables["audiotheca.DuplicateCount"] = len(matches)
    if found.get("complete") is False:
        step.log("Audiotheca compared part of the library only (very large library)")
    step.log(f"Audiotheca: {len(matches)} identical file(s)" + (f", first {matches[0]}" if matches else ""))
    return "Duplicate" if matches else "Unique"


def keep_check(step):
    answer = _guarded(step, "Keep as is", ["marks"], keep_rating=int(step.settings.get("Rating", 4)),
                      keep_tags=list(step.settings.get("Tags") or []))
    if answer is None:
        return "Keep as is"
    found = answer.get("marks") or {}
    step.variables["audiotheca.Rating"] = int(found.get("rating") or 0)
    step.variables["audiotheca.Favorite"] = bool(found.get("favorite"))
    step.variables["audiotheca.Tags"] = ", ".join(found.get("tags") or [])
    if found.get("keep"):
        step.log("Audiotheca: keep as is (" + ", ".join(found.get("reasons") or []) + ")")
        return "Keep as is"
    return "Free to change"
