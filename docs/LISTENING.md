# Listening, streaming and connections

The **Listen** page turns the library into a music player, and the same index
feeds phone and desktop player apps, share links, network speakers and other
systems in the house.

## Listening library

Under **Listen → Players and settings**, an admin picks the music folders
(default: every library root) and indexes them. The index reads tags from MP3,
FLAC, Ogg, Opus, M4A/ALAC, WAV, AIFF, APE, WavPack and DSF files: titles,
artists, album artists, discs, years, genres, ReplayGain and R128 gains,
embedded and `.lrc` lyrics, chapters, and cover art (embedded, or `cover`,
`folder` and `front` images in the album folder). Files shorter than 20
seconds are left out so one-shots and loops don't flood the albums; audiobooks
are kept whatever their length. Later scans only re-read files that changed.

Browse by albums (name, artist, newest, recently played, most played, top
rated, loved, random, year, genre), artists, genres, folders, loved songs,
playlists, audiobooks, podcasts and internet radio. Search covers songs,
albums and artists. Stars, ratings, play counts, playlists, the play queue and
audiobook positions are kept per account.

## Player

* Gapless playback, or a crossfade of up to 12 seconds (equal-power).
* ReplayGain: track, album, or automatic (album gain while an album plays
  in order), with a level for untagged songs and clipping protection.
* 10-band equalizer with presets and your own saved presets, preamp, balance
  and a mono switch.
* Speed (audiobooks and podcasts get ±15/30 second skips), sleep timer (minutes
  or end of song), output device choice, a bitrate limit for slow links
  (the server converts with ffmpeg).
* Synced lyrics that follow the song and seek on click, with a timing offset
  and an editor that stamps lines with the current time; lyrics can be fetched
  online (off by default).
* Chapters in audiobooks and podcasts, shown on the seek bar.
* Media keys and lock-screen controls.

## Player apps (Subsonic and OpenSubsonic API)

Turn on the player API under **Listen → Players and settings** (or set
`AUDIOTHECA_SUBSONIC=1`). Apps connect to the Audiotheca address with your
user name (`owner` before accounts exist) and an **app password** made on the
same page, never your sign-in password. App passwords and API keys can be
revoked one by one. Members can stream, star, rate and keep playlists; scans,
podcasts and the user list need an admin. Failed sign-ins count towards the
same per-account pause as the web sign-in.

The API follows Subsonic 1.16.1 with the OpenSubsonic extensions (API keys,
form POST, song lyrics, transcode offsets, play queue by index). Streaming
supports range requests, and transcoding to MP3, Opus or AAC when the app asks
for a format or bitrate (needs ffmpeg, which the Docker image includes).

## Share links

Anyone signed in (members only if an admin allows it) can share songs,
albums or playlists as a link that plays in any browser without signing in.
A link can expire (at most `share_max_days`, default 30), need a password,
allow downloads, and stop after a number of plays. Only the shared songs can
be reached through it. Links are listed and removed under Players and
settings.

## Podcasts and internet radio

Admins add podcast feeds (RSS or Atom) and radio stations. Episodes download
into Audiotheca's own data folder (not the library), up to 2 GB each, with
chapters from the feed when it offers them. Everyone can play them, and
positions are remembered.

## Speakers and rooms

The 📡 button in the player sends the queue elsewhere:

* **This browser**: Chromecast from Chrome or Edge, AirPlay from Safari.
* **UPnP / DLNA speakers, TVs and receivers** on the network: play, pause,
  skip, seek and volume, with the next song handed over ahead of time where
  the speaker supports it. Speakers fetch songs through a link that only
  opens that queue and lapses after a day. Speakers that can't play FLAC,
  Opus or ALAC can get MP3 instead.
* **Snapcast rooms**: play the queue into a Snapcast server's TCP source and
  set each room's volume, mute, delay and group.

Audiotheca can also be a **DLNA media server** that speakers and TVs browse
by album, artist, genre, folder and playlist. It is off until an admin turns
it on, and it only answers addresses on the local network.

In Docker, speaker discovery needs the container on the LAN: host networking
or its own address (for example `br0` on Unraid). Otherwise add speakers by
address. Set **Address speakers use to reach this server** to the LAN address
and port, for example `http://192.168.1.10:4210`.

For Snapcast, add a TCP source to `snapserver.conf`:

```
source = tcp://0.0.0.0:4953?name=Audiotheca&mode=server&sampleformat=48000:16:2
```

### Network audio over AES67, Dante or NDI

These are not built in. Dante needs a licensed SDK and certified hardware or
virtual sound card from its vendor, and NDI is also distributed under its own
SDK licence, so neither can ship in an open-source app. AES67 is open, but it
needs a PTP clock and real-time multicast RTP, which a web app or a Docker
container can't keep reliably. To reach those systems, send Audiotheca's
output to the computer's sound card and bridge it there (for example
PipeWire's AES67 module on Linux, or the vendor's virtual sound card), or use
Snapcast for whole-house playback.

## Room and headphone correction

**Listen → Players and settings → Room and headphone correction**:

* **Measure**: play a log sweep out of the left, right or both speakers and
  record it with a microphone (load the microphone's calibration file for
  accurate highs). Measure from several positions to average them. A
  measurement file (frequency and dB columns) can be loaded instead.
* **Make correction**: fits parametric filters to a target curve (flat, room
  curves with a gentle tilt and bass lift, near-field, headphones), over a
  frequency range you choose, with a limit on boosts since deep dips are
  usually room nulls. Separate left and right measurements get separate
  filters.
* **Load or save** Equalizer APO text, AutoEq ParametricEQ and GraphicEQ
  headphone profiles and REW filter exports, including `Channel: L/R` lines.
* Speaker delay and level per side, and headphone crossfeed.

Profiles are saved in this browser and play after the equalizer.

## Events, webhooks, MQTT and Home Assistant

**System → Automation → Events and webhooks** (admins):

* **Webhooks** get a JSON POST for each matching event, signed with
  `X-Audiotheca-Signature: sha256=<HMAC-SHA256 of the body>`. Filter by
  patterns such as `listen.*`.
* **MQTT** publishes every event to `<prefix>/event/...` and keeps retained
  `<prefix>/now_playing`, `<prefix>/scan` and `<prefix>/last_event` topics.
* **Home Assistant discovery** adds an Audiotheca device with now-playing,
  listener, last scan and last event sensors.

Events: `listen.now_playing`, `listen.scrobble`, `listen.share_created`,
`listen.scan_finished`, `podcast.episode_downloaded`, `scan.finished`,
`backup.finished` and `test`. Extensions receive them through `on_event`.
Nothing is sent in air-gap mode.

## Installing as an app

In a browser that offers it (Chrome, Edge, Android, Safari's Add to Home
Screen), Audiotheca installs as an app with its own window and icon.
**Install as an app** appears in the Listen menu when the browser allows it.
Only the app's own files are kept for offline start; songs, covers and
signed-in data are never cached on the device. This needs HTTPS (the Docker
image's port 4211) or `localhost`.

## Control surfaces

**Studio → Recording → Control surface** connects a Mackie Control or HUI
surface over MIDI: motor faders, pan encoders, mute, solo, record arm and
select, transport keys, the jog wheel, and banks of eight tracks, with lights,
faders and scribble strips following the session. Tablet and phone controller
apps can send OSC to the server instead (an admin turns the listener on, UDP
8000 by default, local network only):

| Address | Value |
| --- | --- |
| `/audiotheca/track/<n>/volume` | 0 to 1 (fader position) |
| `/audiotheca/track/<n>/pan` | 0 to 1 (0.5 is centre) |
| `/audiotheca/track/<n>/mute`, `solo`, `arm`, `select` | 1 to press |
| `/audiotheca/master/volume` | 0 to 1 |
| `/audiotheca/transport/play`, `stop`, `record`, `rewind`, `forward`, `undo` | 1 to press |
| `/audiotheca/bank/next`, `previous` | 1 to press |

## AI models

**System → Automation → AI models** (admins) shows which local AI packages
are installed (Demucs for stems, Whisper or Faster Whisper for speech), what
GPU PyTorch can use, which model files are downloaded and how much space they
take. Download a model ahead of time, delete one, or choose the default
separation model, speech model and device. Six-stem separation (adds guitar
and piano) uses the six-stem model. Audiotheca shows the `pip install`
command for a missing package but never installs packages itself.
