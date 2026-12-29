# Extensions

Extensions let you add vendor routing rules, notification channels and run exporters without waiting for a release. They are plain Python files, so they run with Audiotheca's own permissions. Loading is **off** by default.

## Turning extensions on

1. Create the folder `<AUDIOTHECA_HOME>/extensions/` (or point `AUDIOTHECA_EXTENSIONS_DIR` at another folder).
2. Put one or more `.py` files in it. File names may use letters, digits, `_` and `-`.
3. Start Audiotheca with `AUDIOTHECA_EXTENSIONS=1`.

System → Automation → Extensions lists every loaded extension, what it provides, and any load errors. The API can list and run extensions but never writes extension files.

## What an extension can define

| Name | Type | Effect |
| --- | --- | --- |
| `NAME` | `str` | Display name in the Extensions view (defaults to the file name) |
| `VENDOR_RULES` | `dict[str, list[str]]` | Company name to keywords. Merged into vendor routing with strong priority |
| `notify(title, body)` | function | Called after the built-in notification targets on every notification |
| `export_run(stamp, items)` | function returning `(filename, text)` | Adds an export for a run. `items` are the normalized scan rows (`section`, `item_name`, `path`, `vendor`, `version_key`, `size_mb`, `status`, …) |
| `embed_audio(path)` | function returning a list of floats | Audio embedding for the sample finder (for example a CLAP model you install). When present, the index stores these vectors and ranks by them instead of the built-in spectral features. Changing or removing the embedder re-analyses the index on the next run. Only the first extension with `embed_audio` is used |
| `embed_text(text)` | function returning a list of floats | Optional, next to `embed_audio` in the same extension. Text embedding in the same space as the audio embeddings, so the Library's "Search by sound" ranks samples by a plain description. Without it, descriptions use the built-in descriptor words (bright, dark, noisy, tonal, punchy, soft, short, long, busy, sparse, sustained, decaying, one-shot, loop) |
| `classify_audio(path)` | function returning a list of `(label, score)` pairs | Optional. Sound types heard in the file (for example a trained classifier), with scores from 0 to 1; labels scoring 0.5 or more become suggested tags in the Library. Without it, built-in rules suggest kick, snare, hi-hat, cymbal, tom, bass, pad, pluck, loop, texture and one-shot |
| `detect_instruments(path)` | function returning a dict of name to score (0 to 1) | Optional. What plays in a song (for example `drums`, `bass`, `vocals`, `guitar`, `piano`). Used in **Tempo and key** and the Library inspector in place of the built-in spectral guess and of levels read from separated stems |
| `classify_genre(path)` | function returning a list of `(label, score)` pairs | Optional. Genres for a song, shown with its analysis |
| `separate_stems(path, out_dir, stems)` | function returning a list of file paths | Optional. Splits the song at `path` into the stems named in `stems` (`vocals`, `no_vocals`, or `drums`, `bass`, `vocals`, `other`), writes them as WAV files into `out_dir` and returns their paths. Used by "Separate stems" in the Library ahead of Demucs. Without it, and without the `demucs` package installed, the Library shows how to install Demucs |
| `generate_audio(prompt, kind, seconds, out_path)` | function returning the written path | Optional. Makes a sound from a plain description: `kind` is `music` or `sfx`, `seconds` is the length asked for (0.5 to 300). Write a WAV file to `out_path` and return that path. Used by the Studio's "Generate sounds" panel; the result is saved under `<first library root>/Generated/` and placed on a new track |
| `convert_voice(path, voice, out_path)` | function returning the written path | Optional. Re-sings or re-speaks the WAV recording at `path` in the voice named by `voice` (any name your model understands). Write a WAV file to `out_path` and return that path. Used by "Voice conversion" in the same panel, on the selected audio clip |
| `transcribe(path, language)` | function returning a list of words | Optional. Transcribes the audio file at `path` (`language` is a code such as `en`, or empty to detect it) and returns `[{"start": seconds, "end": seconds, "text": "word", "speaker": "optional"}, ...]`. Used by Studio's Speech panel and the library speech search ahead of the `faster-whisper`, `openai-whisper` and `whisper.cpp` engines |

| `on_event(name, data)` | function | Called for every event (a song starts or is scrobbled, a scan or backup finishes, a share link is made; see `LISTENING.md`). `data` is a plain dict |

An exception in one extension is caught and reported. It does not stop the scan or other extensions.

## Catalog

**System → Automation → Extensions** lists a catalog of extensions an admin can install with one click: a CSV run export and an event log file ship with Audiotheca. Installing copies the file into the extensions folder and records its SHA-256; each extension can be switched off without removing it, and only catalog installs can be removed from the page.

Admins can add online catalogs: an HTTPS JSON file of the form

```json
{"extensions": [{"id": "my_rules", "name": "My rules", "version": "1.0.0", "description": "…",
  "hooks": ["VENDOR_RULES"], "url": "https://example.com/my_rules.py", "sha256": "<64 hex>",
  "network": [], "author": "…", "homepage": "https://…"}]}
```

Installing from an online catalog also needs `AUDIOTHECA_EXTENSIONS_INSTALL=1`, and the downloaded file must match the listed SHA-256.

## Example

```python
# extensions/studio.py
import json
import urllib.request

NAME = "Studio rules"

VENDOR_RULES = {
    "Acme Audio": ["acme", "acmesynth"],
}

def notify(title: str, body: str) -> None:
    req = urllib.request.Request(
        "https://chat.example.com/hooks/audiotheca",
        data=json.dumps({"text": f"{title}\n{body}"}).encode(),
        headers={"Content-Type": "application/json"},
    )
    urllib.request.urlopen(req, timeout=10)

def export_run(stamp: str, items: list[dict]) -> tuple[str, str]:
    lines = ["vendor,name,size_mb"]
    lines += [f'{i["vendor"]},{i["item_name"]},{i["size_mb"]}' for i in items]
    return f"vendor_sizes_{stamp}.csv", "\n".join(lines)
```

### A sound generator

```python
# extensions/generator.py
import subprocess

NAME = "Local sound generator"

def generate_audio(prompt: str, kind: str, seconds: float, out_path: str) -> str:
    # Call whatever model you run locally; this example shells out to a script of your own.
    subprocess.run(["python", "my_generator.py", "--kind", kind, "--seconds", str(seconds),
                    "--out", out_path, prompt], check=True, timeout=600)
    return out_path
```

Only the first extension that defines each hook is used. One job runs at a time.

`docs/extensions/clap_search.py` is a working example of `embed_audio`, `embed_text`, `classify_genre` and `detect_instruments` built on an open CLAP model. Copy it into your extensions folder and install `torch` and `transformers`; the model (about 600 MB) downloads on first use, or set `AUDIOTHECA_CLAP_MODEL` to another checkpoint or a local folder.

The air-gap setting does not reach inside extension code. An extension that makes network calls does so on its own.
