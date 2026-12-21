# Noctiflux

Audiotheca can hand library files to an [Noctiflux](#what-noctiflux-is) server for processing:
lossless compression of samples, archive repacking, loudness levelling, tag cleanup, listening
copies, artwork, text from PDF manuals and audio from demo videos. Audiotheca decides what to send
and whether a result is safe to keep; Noctiflux does the work.

Open **Automation → Noctiflux**, or select files in the Library and choose **Send to Noctiflux…**.

## What Noctiflux is

Noctiflux is a file-processing server. It runs **blueprints**: chains of steps (convert, pack,
check, deliver) where each step ends in a named outcome that leads to the next. Audiotheca talks to
its signed API.

## How a job works

1. Audiotheca sends the file to Noctiflux with the blueprint for the chosen use case and two job
   variables: `audiotheca.job` (the job id) and `audiotheca.output` (a folder of its own under the
   output folder you set).
2. The blueprint writes its result into that folder. The starter blueprints never replace, move or
   delete an original.
3. Audiotheca checks on running jobs every 30 seconds in the background, while the Jobs tab is open,
   or right away when the blueprint's last step calls back.
4. When a job finishes, Audiotheca runs its own checks on the result: the output exists and has data,
   audio keeps its length (within 0.1 s for lossless conversion), a repacked archive holds the same
   files, and a compressed result is smaller than the original.
5. Then it follows the **output mode** you chose for that use case.

| Output mode | What happens to a result that passes the checks |
| --- | --- |
| Ask me each time | Waits under Jobs for **Keep beside** or **Replace** (or **Discard**) |
| Keep beside the original | Moved next to the original, with a numbered name if one is taken |
| Replace the original | The original moves to `_delete-canidates` and the result takes its place |

Nothing about this is fixed: every use case has its own mode, a send can override it, and each
routing rule can set its own. Moves go through the transaction ledger, so a replaced original can be
put back. A result that fails a check is marked **Checks failed** and nothing changes.

## Setting up

1. In Noctiflux, open **API settings**, enable the API and copy the token.
2. In Audiotheca, open **Automation → Noctiflux → Connection** and enter the Noctiflux address
   (for example `http://192.168.1.10:8787`), the token and an **output folder**. Noctiflux must be
   able to write to the output folder.
3. If the two apps see the library under different paths, add **path mappings**, for example
   `Z:\Audio` here and `/mnt/user/Audio` on Noctiflux. On one Unraid server, mounting the same
   share at the same path in both containers needs no mapping.
4. Press **Test connection**, then **Use cases → Install or update all starter blueprints**.
5. Optional: set **Audiotheca address that Noctiflux can reach** so blueprints call back when a job
   finishes, then install the blueprints again.

Environment variables override the saved fields (useful for Docker and Unraid):

| Variable | Meaning |
| --- | --- |
| `AUDIOTHECA_NOCTIFLUX_URL` | Noctiflux address |
| `AUDIOTHECA_NOCTIFLUX_TOKEN` | Noctiflux API token |
| `AUDIOTHECA_NOCTIFLUX_OUTPUT` | Output folder, as Audiotheca sees it |

Air-gap mode (`AUDIOTHECA_AIR_GAP=1`) turns the bridge off.

## Use cases

| Use case | Files | Starter blueprint |
| --- | --- | --- |
| Lossless compress to FLAC | WAV, AIFF | Convert to FLAC at the same bit depth and rate, length guard, write result |
| Back to WAV | FLAC | Convert to WAV, length guard, write result |
| Repack archive as 7z | ZIP, RAR, 7z, TAR | Unpack, pack as 7z (LZMA2, maximum) |
| Unpack archive | ZIP, RAR, 7z, TAR | Unpack into the output folder for hashing and dedupe |
| Loudness-levelled copy | Audio | Level to -16 LUFS with a -1 dBTP ceiling |
| Tidy tags | Audio | Normalise common tags |
| Listening copy (MP3 320) | Audio | MP3 at 320 kbps |
| Artwork to WebP | Images | WebP at quality 85 |
| Text from PDF manuals | PDF | Extract text |
| Audio from demo videos | Video | Extract the audio track |

The starters are ordinary Noctiflux blueprints named `Audiotheca: …`. Change targets, bitrates or
steps in Noctiflux's blueprint editor; Audiotheca keeps using them by id. To use a blueprint of
your own for a use case instead, point the use case at its id
(`PUT /api/integrations/noctiflux/blueprints/{use_case}` with `{"id": "..."}`). Whatever blueprint
you use, write the result to `{audiotheca.output}` so Audiotheca can find it.

Some samplers and DAWs only load WAV. Keep FLAC on **Ask me each time** or **Keep beside** for
folders those tools use, and use **Back to WAV** to undo.

## Routing rules

**Routing** sends files to use cases by rule, so a whole selection can be sent at once. Rules are
checked from the top. Each rule matches on any of:

- extensions (`wav, aiff`)
- name patterns (`*loop*`, `*.stem.*`)
- folders the file must be under
- a minimum and maximum size in MB

and sends a match to one or more use cases. A rule can fan out (for example FLAC to keep plus an
MP3 listening copy), set its own output mode, and pin the work to one Noctiflux worker. **Stop here**
(on by default) ends the search at the first matching rule; turn it off to let later rules add more.
Choose **My routing rules** when sending. Mark a rule **Automatic** to use it for automatic sends too.

## Automatic sends

**Automatic** watches folders and sends new files on a schedule, so a downloads inbox or a sample
drop folder gets processed without anyone selecting files. Each pass:

1. lists the files in the watch folders (they must be inside a library folder),
2. skips files changed in the last few minutes (default 2), so downloads still arriving are left
   alone, plus `_delete-canidates`, hidden folders, partial downloads and the Noctiflux output folder,
3. runs the rules marked **Automatic**, and
4. sends each match once per use case. A file that changes later is sent again.

Set how often it runs (every 60 minutes by default), optional quiet hours such as 01:00 to 06:00
(times can cross midnight), and a cap on files per pass; anything over the cap waits for the next
pass. **Preview a pass** shows what would go without sending. Results follow each rule's output
mode, so "Ask me each time" still waits in **Jobs**. Automatic sends pause when live changes are
not allowed on this install.

## Notifications

Every live send is a batch. When all of its jobs have finished (applied, waiting for review,
rejected, failed or discarded), Audiotheca sends one message through the targets set under
**Notifications**, with the counts and the space saved. Turn it off under **Connection**.

## Noctiflux asks Audiotheca

The Audiotheca element plugin for Noctiflux lets a blueprint ask Audiotheca about a file before it
changes anything. It lives in `plugins/noctiflux/audiotheca/` and adds three elements under
**Audiotheca** in the Noctiflux blueprint editor:

| Element | Outcomes | Sets |
| --- | --- | --- |
| **Audiotheca: Identify** | Known, Unknown | `audiotheca.Vendor`, `audiotheca.Confidence`, `audiotheca.SoundType`, `audiotheca.SoundTypes` |
| **Audiotheca: Duplicate Check** | Duplicate, Unique | `audiotheca.DuplicateOf`, `audiotheca.DuplicateCount` |
| **Audiotheca: Keep As Is?** | Keep as is, Free to change | `audiotheca.Rating`, `audiotheca.Favorite`, `audiotheca.Tags` |

Identify uses the vendor guessed from the name (or an installer's version info) and the sound types
Audiotheca hears. Duplicate Check looks for files with exactly the same content in the same library
folder. Keep As Is? reads the file's Audiotheca marks: favorites are always kept, and so are files
rated at least the chosen number of stars or carrying one of the chosen tags (`keep` by default).
For example, put Keep As Is? first in a lossless or repack blueprint so your favorites are never
converted, or send Duplicate results to a review folder.

To install it:

1. Copy the `audiotheca` folder into the directory named by `NOCTIFLUX_ELEMENT_PLUGINS` on the
   Noctiflux server and on every worker.
2. Set `AUDIOTHECA_URL` (for example `https://192.168.1.20:4211`) and `AUDIOTHECA_TOKEN`
   (Audiotheca's API token) for Noctiflux. Add `AUDIOTHECA_VERIFY_TLS=0` to accept Audiotheca's own
   self-signed certificate.
3. Restart Noctiflux.

Each element asks about the original file by default; choose **Working file** to ask about the
current one instead. When Audiotheca cannot be reached the step fails, unless **Continue if
unreachable** is on: then Identify takes Unknown, Duplicate Check takes Unique and Keep As Is? takes
Keep as is. Audiotheca maps the path back with the path mappings under **Connection** and only
answers for files inside its library folders. Every question is read-only.

## API

All routes are under `/api/integrations/noctiflux` and need the usual Audiotheca sign-in. Changing
settings, routes and blueprints, sending live and applying results need an admin. Live sends and
applies need `"confirm_live": true`; a send is a dry run unless `"dry_run": false`.

| Request | Result |
| --- | --- |
| `GET /api/integrations/noctiflux` | Settings (the token is never returned), use cases, modes, routes |
| `PUT .../settings` | `url`, `token`, `verify_tls`, `output_dir`, `mappings`, `callback_url`, `modes`, `auto_refresh`, `notify_batches` |
| `POST .../test` | Signed `GET /api/status` on Noctiflux |
| `GET .../blueprints` | Which starter blueprints are installed |
| `POST .../blueprints/install` | Create or update starters (`{"use_cases": [...]}` for some) |
| `PUT .../routes` | Save routing rules |
| `POST .../plan` | `{"paths"}`: which use cases each path would go to |
| `POST .../send` | `{"paths", "use_case", "mode"?}`, `{"paths", "routed": true}` or `{"items": [...]}` |
| `GET .../jobs` | Jobs, newest first; `state=verified,failed` to filter |
| `POST .../jobs/refresh` | Check active jobs now |
| `POST .../jobs/{id}/apply` | `{"mode": "beside" or "replace", "confirm_live": true}` |
| `POST .../jobs/{id}/discard`, `/retry` | Drop a result, or send a failed job again |
| `GET .../batches` | Recent batches and their summaries |
| `PUT .../automation` | `enabled`, `folders`, `interval_minutes`, `window_start`, `window_end`, `settle_seconds`, `max_per_pass` |
| `POST .../ask` | `{"path", "checks"?: ["identify", "duplicate", "marks"], "keep_rating"?, "keep_tags"?}`: read-only answers for the Noctiflux plugin |
| `POST .../automation/run` | Run a watch-folder pass now (dry run unless `"dry_run": false` with `"confirm_live": true`) |

The callback route `POST /api/integrations/noctiflux/callback/{secret}?job=...` needs no sign-in but
does need the per-install secret. It only makes Audiotheca check that job now; its contents are not
trusted.
