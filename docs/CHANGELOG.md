# Changelog

### Release note: v1.0.7 (failed)

Git tag **v1.0.7** was published with a broken Windows NSIS pre-install hook (sidecar processes not terminated before file copy). Installers from that tag may report locked files. Use **v1.0.8+** or **v1.0.12**. The remote tag is retained for history; do not delete without maintainer coordination.

## Unreleased

- **Library health** and **Library tools** moved from System to Library (`#/library/health`, `#/library/tools`); the old addresses still open them.
- Consistent controls and wording across the app: page titles match the menu, one size for form controls and for the buttons in a row, review actions read "Dry run" then "Stage / Rename / Move approved", engine codes shown as words, folder pickers say "Choose…", US spelling throughout, Automation tabs on one line, and labels on every Automation form.

## v1.13.0

- **Listen**: a music player over the library, with albums, artists, genres, folders, playlists, loved songs, audiobooks, podcasts and internet radio. Gapless playback or crossfade, ReplayGain, a 10-band equalizer with presets, synced lyrics with an editor, chapters, sleep timer, speed and output device. See [Listening](LISTENING.md).
- **Player apps**: a Subsonic / OpenSubsonic API at `/rest/` with revocable app passwords and API keys, per-account roles and sign-in pauses, streaming with transcoding, playlists, play queue, bookmarks and lyrics.
- **Share links** for songs, albums and playlists, with expiry, optional password, download switch and play limit.
- **Speakers and rooms**: Chromecast and AirPlay from the browser, UPnP / DLNA speakers with transport and volume, a LAN-only DLNA media server, and Snapcast multi-room playback with per-room volume, delay and groups.
- **Room and headphone correction**: measure with a microphone sweep, fit a correction EQ to a target curve, load or save Equalizer APO, AutoEq and REW filter files, speaker delay and level, and crossfeed.
- **Events**: signed webhooks, MQTT and Home Assistant discovery for plays, scans, backups, podcasts and share links; extensions can receive events too.
- **Extensions catalog**: install built-in or online-catalog extensions (checked by SHA-256), switch each on or off, remove catalog installs.
- **Installable web app** with an offline start screen.
- **Control surfaces** in Studio: Mackie Control and HUI over MIDI (motor faders, encoders, buttons, scribble strips, banks) and OSC from tablet controller apps.
- **AI models** page: installed packages, GPU check, model downloads and sizes, default separation and speech models; six-stem separation.
- **Library health** (System → Library health). Checks every audio file for damage (decode errors, cut-short files, FLAC checksum mismatches), clipping, overs, DC offset, silence, mono saved as stereo, a silent channel and phase problems, and finds lossless files made from MP3s, upsampled audio and padded bit depth. Measures integrated loudness, loudness range, true peak, PLR and DR for each file and folder, with CSV, JSON and DR log exports.
- **Volume tags**. Writes ReplayGain 2 track and album tags (R128 gains for Opus) from the measured loudness, with presets for -18, -23, -14 and -16 LUFS, clip prevention and undo.
- **Checksum watch**. Remembers a checksum for every library file and re-checks them on a schedule, reporting files that changed without being edited, edits, moves and missing files. Exports and verifies sha256sum, md5sum and SFV files.
- **Library tools** (System → Library tools), one page for tagging and organising:
  - **Album lookup**: finds a release on MusicBrainz or Discogs by tags, folder name, barcode, catalogue number or a track fingerprint, matches files to tracks by number, title and length, previews every tag change and writes embedded tags (or a sidecar) with the front cover. Every write can be undone, and undo stops on files edited since.
  - **Tempo and key**: tempo snapped to whole bars for loops, key with Camelot number and an alternative, chords per beat, song sections and which ones repeat, loop or one-shot, a guess at drums, bass and vocals (exact from separated stems), and energy, brightness, danceability and mood words. Folder batches fill empty BPM and key tags.
  - **Rename from tags**: templates using artist, album, track, disc, year, label, BPM, key, Camelot and more, with optional parts in square brackets, presets, collision checks, sidecars moved along, and undo.
  - **CUE sheets**: finds album images with a sheet beside them or inside a FLAC, and splits them sample-exactly into tagged FLAC or WAV tracks, with pre-gaps at the end of the previous track, the start of their own, or left out, and hidden track one audio kept. Undo removes the tracks.
  - **UCS editor**: per-file CatID, FX name, creator, source and descriptive iXML metadata in one grid, category suggestions learnt from files already named the UCS way, and the official category list importable.
  - **Sample packs**: licence, store, order and credit line per pack, read from licence and readme files where present, with flags for unknown licences, no commercial use and credits required. With projects indexed, packs show which projects use them; unused packs can be moved to an `_Unused` folder and back. CSV export and per-project credit lists.
  - **MIDI files** and **Presets**: indexes MIDI by tempo, key, bars, time signature and kind (drums, chords, melody, bass) with a piano roll and playback, and synth and effect presets (VST2, VST3, NKS, Audio Unit, Ableton, Bitwig, Vital and more) by plugin, author, category and tags.
  - **Listening**: play counts and history per user, and listens sent to ListenBrainz or Last.fm, queued while offline. Tokens are stored encrypted.
  - **Plugin updates**: newest version of each plugin in the Plugin ledger from GitHub releases, a web page, a feed or by hand, checked weekly if you like.
  - **Offsite copies** (admins): scheduled rclone copies or mirrors of library folders to cloud storage or another server, with a check afterwards, a bandwidth limit, excludes and a dated folder for deleted files. Both Docker images now include rclone.
- **Library inspector**: private notes, markers and regions per file (import the markers stored in a WAV or Audacity labels; export CSV, Audacity, REAPER regions or a CUE sheet), the key, chords and sections of the selected file, and a piano roll for MIDI files.
- **Extensions** can add `detect_instruments(path)` and `classify_genre(path)`. `docs/extensions/clap_search.py` is an example that uses an open CLAP model for text search, genre and instruments.
- **Studio: Restore and clean**. A new panel checks the selected clip for clipping, clicks, crackle, hum, DC offset, rumble, noise, hiss, stereo timing and polarity, and level, and suggests the fixes. Seventeen repair modules (de-click, de-crackle, de-clip, de-thump, de-hum, noise reduction with automatic or learned profiles, de-hiss, de-reverb, de-ess, breath control, tone match, noise gate, leveler, stereo repair, DC and rumble, normalize and spectral edits) run as a chain from the original audio, with presets for vinyl, 78s, tape, dialogue, podcasts, voice, hum, clipping and live recordings. Preview the result, the original, or only what the chain removes; apply it to one or several clips and change or remove it later.
- **Studio: spectral editor**. Drag around a cough, squeak, phone or whistle in the clip's spectrogram to turn it down, fill it in from the sound around it, remove it, or keep only that band.
- **Studio: Sound designer**. Twenty-seven procedural sound effects (whooshes, risers, impacts, explosions, weather, machines, UI sounds, foley and more) with shared controls, new takes, variations side by side, and clips that can be reopened and rendered again.
- **Studio: more restoration**. New modules for wrong-speed and wrong-sample-rate transfers (with tuning to A = 440 Hz), wow and flutter, wind, clothing rustle, plosives, mouth clicks, lost high frequencies and codec artefacts, room tone fill, time alignment against another clip, dialogue isolation with separate voice, reverb and background levels (with a neural voice model that runs in the browser), and one-control voice enhance. De-hum can follow a drifting hum, take any frequency and up to 40 harmonics; noise reduction has an adaptive mode; de-reverb treats early reflections separately; tone match can match the room; stereo repair can widen mono. **Fix it for me** checks a clip and applies a chain built for music, speech or old records; previews can play at matched loudness; a chain can run over a whole library folder into new files. The spectral editor gains time-only and band-only selections, harmonics, patching from just before, waveform rebuilding and a waveform pencil.
- **Studio: effect builder**. Build your own live effect from parallel lanes of built-in effects with LFOs and four named, automatable macros, start from six examples, and keep it as a preset or rack.
- **Studio: many more live effects**. Dynamic EQ, spectral ducker, convolution reverb with your own impulse responses, amp, cabinet (with impulse responses), pedals, wah, tape, vocoder, pitch shifter, harmonizer, widener, formant shifter, reverse echo, grain freeze, vowel tract filter, phase disperser, wavecycle bender and spring reverb. Compressor, gate, ducker, dynamic EQ and vocoder take a sidechain key from another track. Any insert can run only in chosen spans of time, has A/B settings and preset search, and EQ-type inserts show a live spectrum.
- **Studio: timeline blocks**. Effects that process every track above them for a stretch of time, automation that moves one control on several tracks at once (with reverse), and sends placed in time: delayed, reversed when the receive comes first, or looping back as a feedback echo.
- **Studio: neural amp models and baked blocks**. A neural amp model insert plays `.nam` captures (WaveNet and LSTM) live and in bounces, with tone controls and level match; models are saved with the project. Timeline effect blocks can be baked to audio to save processing, and go back to live by themselves when anything they were rendered from changes.
- **Studio: modulators**. LFOs, random steps, envelope followers and macro knobs that move any control on any track, each target with its own depth.
- **Studio: mastering assistant and analyser**. A master chain for 13 genres and 20 delivery targets, reference tracks with loudness-matched A/B and tone matching, fader balancing by loudness, a vocal rider, auto ducking, frequency clash finding, and printing the mix, a bus or a track to a new track. A master analyser with spectrum, third-octave bars, vectorscope, correlation, live loudness and mono, side and single-channel listening.
- **Studio: snapshots and templates**. Mix snapshots with partial recall, safe tracks and morphing; channel strip presets; track templates with their busses.
- **Studio: export**. MP3, AAC and Opus; WavPack; tags, artwork, chapters and loudness tags in every format; 20 platform delivery targets with a true-peak limiter, checks and a loudness report; mono, 5.1, 7.1, 7.1.4, ambisonic and binaural renders.
- **Studio: new live effects and effect racks**. De-esser, hum filter, multiband compressor, phaser, flanger, tremolo and auto-pan, exciter and stereo width inserts, all automatable. Save any insert chain as a rack and add it to another strip in one step; six built-in racks to start from.
- **Studio: clip tools**. Strip silence or split at transients, then change every selected clip at once: gain, normalize (peak or loudness), fades, rename with numbering, line up end to end, quantize, trim silent ends, reverse and mute. Clips can be grouped, and groups can hold groups. **Apply in place** writes gain, fades, envelope and reverse into new audio. Export selected clips as WAV files (a ZIP for several) or as a project, or a whole track as a project. Tracks can be frozen and unfrozen, can run at their own tempo for synced effects, and track colours can be saved as presets.
- **Studio: faster timeline editing**. A slice tool (C) and a stamp tool (P) stay on until Escape; slices get short fades so they don't click. Hold Tab over the timeline to scrub: it retriggers from the pointer, faster lower in the row. A magnetic edit mode pulls to the grid, clip edges, markers and guides only when close. Ctrl-drag a clip's end to stretch it in time. G and H shift everything after the playhead by a grid step (Shift for the selected track). Waveforms of restored or rendered clips show the original faintly underneath. Two-finger pinch zooms on touch screens, and controls grow on touch screens.
- **Studio: sections, scenes and tempo**. Markers divide the song into sections that move, copy and delete as one. Scenes keep other arrangements in the same project sharing its audio, with clips copied between them. Loop regions repeat the start of what is under them, choke regions cut clips off at the next one, and restart points are where Return to start goes. Start in free time without a tempo, place bar guides by hand or find them in free playing, then turn them into a tempo map; tap tempo.
- **Studio: speech**. Transcribe clips on the server (with `faster-whisper`, `openai-whisper`, `whisper.cpp` or an extension), import SRT or VTT, cut words out by picking them in the text, remove fillers, shorten long pauses, find spoken words in the project, export SRT, VTT or text, and search speech across transcribed library files.
- **Studio: pitch editor**. Finds the notes in a sung or played clip; drag a note to move it, or correct to a key and scale with an amount and drift flattening. Edits render from the original and can be removed.
- **Studio: recording**. Click sounds, levels, accents, subdivisions, count-in bars and a click only while recording; a tuner with instrument tunings; punch in and out with pre- and post-roll. Input buffers keep everything played above a threshold even when not recording (add as many as you like) and drop a piece in with a click, trimmed of silence. The Studio's own output can be captured continuously and grabbed as a clip for resampling.
- **Studio: post-production**. Project timecode (including drop frame), an ADR cue list with a CSV cue sheet and markers, markers as an EDL, field recorder import that places Broadcast WAV files by timecode and splits polyphonic files into one track per microphone, and conforming to a new picture cut with a change list.
- **Studio: comments and versions**. Timeline comments with replies and resolve, named versions kept in the project with a comparison, restore and branch, and, for projects saved to an account, every save kept as a version plus sharing with other people on the server to listen, comment or edit.
- **Studio: step sequencer**. Drum grids and melodic step lanes on MIDI clips with per-step probability, trig conditions, ratchets, nudge, gate, pitch offset, swing, polymeter rows, Euclidean and random fills, starter beats, and conversion to and from notes.
- **Studio: MIDI effects**. Arpeggiator (13 modes, live from a keyboard too), chord, scale lock, follow chord track, groove, humanize, velocity, transpose, note echo, random and note length, in a chain per MIDI track. Bounces and MIDI export include them.
- **Studio: grooves and chord track**. Swing and feel templates, grooves extracted from MIDI or audio clips, a chord track with progressions and chord detection, and parts generated from it.
- **Studio: tempo ramps** between tempo changes, and **Randomize** and **Mutate** for instruments, insert effects and MIDI effects.
- **Studio: new instruments**. Wavetable, FM, duo FM (cross-mod, noise and width), noise and vocal tract instruments, with shared pitch, tone and envelope parameters so lanes and mappings carry across instruments. Granular speed, transpose, smoothness and regularity; sampler end and slices.
- **Studio: per-note expression**. Bend, pressure and timbre curves on each note, drawn in the piano roll or recorded from an MPE controller, with eight ready shapes.
- **Studio: score**. A grand-staff view of MIDI clips with key detection, MusicXML and SVG export and printing.
- **Studio: clip pan and transpose** for MIDI clips, **value ranges** for automation lanes, and **Play from the keyboard** for audio clips.
- **Studio: texture field**. A field of drifting sound nodes that bend each other by distance, with freeze, randomize and render to the timeline.
- **Studio: sample kits**. Slice by hits, equal parts or the grid, split clips, make a slice sampler track, and export kits as SFZ, Decent Sampler, WAV folders, sample chains and hardware-ready formats.
- **Studio: clip launcher**. Slots and scenes with launch quantize, trigger, toggle and gate modes, and follow actions.
- **Studio: setlists**. Ordered lists of projects with stage notes, autoplay and advance at the end of a song.
- **Studio: clip launcher recording**. Record what the launcher plays into the arrangement; a track's timeline clips go quiet while one of its slots plays.
- **Studio: network tempo sync**. Share tempo, bar grid and start/stop with other apps on the local network that support Link, through the server.
- **Studio: generate sounds**. Music and sound effects from a description, and voice conversion, through new `generate_audio` and `convert_voice` extension hooks.

## v1.12.0

- **Backups and recovery**. Admins can rehearse a restore in temporary storage and inspect file sizes and database checks. Incomplete backups no longer displace good copies. Both Docker layouts check queued restores before startup and stop if recovery needs attention.
- **Studio and DJ**. Undo, redo and late saves keep the correct project and save destination. Studio retains a previous readable autosave, validates imports before replacing a session and releases unused audio. Stem renders keep same-named tracks separate.
- **OSC**. A server loopback check counts messages received locally. Windows senders now check local UDP readiness before the first burst. Continuous mixer moves can run at the panel's update rate, and a stalled connection reports a backlog instead of silently dropping messages. Check your remote receiver separately for network delivery.
- **Library and review**. Compare runs, report counts, paging, filters and bulk decisions handle larger libraries. Saved approvals are checked again when files change. Conversions protect existing files, and auto-import waits for incomplete downloads. Short audio files can be fingerprinted on affected Debian systems.
- **Interface and setup**. Backup and Library controls fit smaller screens. Account appearance settings apply as the workspace opens. Studio ignores late device scans, and Project Hub stays responsive when Git starts slowly.

## v1.11.0

- Automatic backups of Audiotheca's own data (accounts, settings, schedules, library marks, decisions, Studio projects, job history and scan reports, including embedded audio and UCS undo files where present). Admins set them up under **System → Automation → Backups**: schedule (default nightly at 03:30), folder (default `backups` next to the data folder, or `AUDIOTHECA_BACKUP_DIR`) and how many to keep (default 7). **Back up now**, download and delete are there too, and a failed scheduled backup sends a notification. Restore with `python -m audiotheca.backups restore`; in Docker add `--next-start` and restart the container.

## v1.10.0

- Duplicates review: **Try again** after a page of groups failed to load no longer throws away keeper picks you had not saved yet, and switching to another run clears the previous run's staging preview and near-duplicate results.
- Studio: mute buttons record into automation. On a track or a group fader in Touch, Latch or Write, pressing mute during playback writes the mute lane from that moment until playback stops (a button has no hold, so Touch keeps it too), and the time before the press keeps its old state. This works from the mixer, the track header, the right-click menu and a learned controller button. In Read the mute button now shows its lane at the playhead.
- DJ mode: pressing **CUE** on a stopped deck no longer starts playback. On a stopped deck CUE sets the cue point or, if the deck is already there, does nothing; on a playing deck it returns to the cue point and stops. Press play to start.
- The workspace frame matches the shared app layout: a slimmer top bar that lines up with the menu header, the menu turns into a drawer at 900 px and below, and small interface text is at least 12 px. Workspace styles keep their own bar heights.
- Themes: every built-in theme now reaches 4.5:1 contrast for text, muted text, accent and status colours on the page, panels and raised surfaces (11 themes had colours nudged). The loading screen opens in the last theme you chose instead of flashing dark, and every theme can be picked from **Ctrl+K** ("Theme: …").
- Studio layouts can be exported to and imported from a file (**Layouts → Export layouts / Import layouts**), and a saved layout can be renamed. Layouts from an older version load with new panels in their default places; a damaged file is refused and the current layouts are kept. Each preset and saved layout opens from **Ctrl+K** ("Studio layout: …").
- Studio and the dashboard share one row of panel controls in the same order: move, width, fold, own window, hide. On narrow panels they fold into one ⋮ menu, and they grow to 44 px on touch screens. Dashboard panels can now be hidden and brought back from **Arrange panels → Panels**, in the place they had; warning and danger panels can't be hidden.
- Labels can be shown always, only on hover or focus, or never (icons and titles only), under the workspace settings or from **Ctrl+K**. Hidden labels stay readable by screen readers.
- Studio panels and dashboard panels can open in their own window and stay live there. They follow theme changes, and come back when the window closes, when you click **Bring it back** or when you hide the panel. If pop-ups are blocked the panel stays put and says how to allow them. In the desktop app these open as real windows.
- Layout changes can be undone: moving, folding, hiding, resizing, Reset and presets on the dashboard (**Arrange panels → Undo layout change**) and panels, docks, dock widths and presets in Studio (**Layouts → Undo layout change** or Ctrl+K), up to 20 steps. Hiding a panel shows a notice with Undo.
- A single **Look and density** settings page (Settings → Workspace setup) holds theme, accent colour, text size, density, motion, menu size and labels. A custom accent that is hard to read on the theme is adjusted just enough to reach 4.5:1, and the page says so; **Reset accent** brings back the theme's own. Text size (Small to Larger), density (Comfortable or Compact) and motion also have Ctrl+K entries.

## v1.9.0

- A guided tour of the app on first load. It walks through every section on the real pages, and admins also see library folders, live changes, the System tools and sign-in. **Skip the tour** (or Escape) turns it down for good; take it again any time from **Help** or with **Ctrl+K → Take the app tour**. Each account is offered it once.
- Opening another page in the first moments after the app loads no longer sends you back to the page you came from. The newest scan was being written into the address from the page the app had last drawn, which could be the one you had just left.
- A Library search or selection made in the first moments after the Library opens is kept. It used to be cleared when the list of scans arrived.
- DJ mode: the keyboard reaches decks C to H. With more than two decks, **Z**, **X**, **C** and **V** point the deck keys (Q W E, P O I and the hot cue numbers) at decks A and B, C and D, E and F or G and H. Decks A and B keep their keys, and **Keyboard** above the decks names the pair being played.
- Recording fader moves during playback (Touch, Latch, Write) is fixed for track, master and group faders, pans, sends and effect controls:
  - While a pass writes over a lane that already has points, the control shows your hand. Before, it followed the old lane, so the fader pulled away from the mouse and the level read wrong.
  - Letting go of a fader in Touch no longer starts a second pass that flattened the rest of the lane until playback stopped.
  - After a Touch release the level goes back to where it was, also past the lane's last point and on a lane that was empty.
  - A MIDI controller now records in Touch and Latch. In Touch the pass ends when the controller has rested for half a second.
  - With the loop on, a pass carries on round the loop instead of losing what it wrote.
  - Moving the playhead during playback keeps strips in Write recording, and a double-click reset during a Touch or Latch pass is no longer ignored.
- Fixes from a close read of the Studio, the 3D room, DJ mode and the panel layout:
  - Automation: a fader stopped in the middle of a Touch, Latch or Write pass shows the level that was written, not the level from before the pass. Stopping right after the loop jumps back keeps what was written up to the loop's end.
  - Mixer: clicking a fader, pan, send or effect slider without moving it, or tabbing past one, no longer nudges its value to the slider's nearest step, adds an automation point or leaves an empty undo step. Undoing a recorded automation pass keeps other edits made while it ran, and a pass still open when a recording stops is filed.
  - Timeline: Ctrl+wheel zooms around the pointer. Fit to window leaves room for group fader rows. A clip dragged back to where it started lands there. Drags on the ruler, clip handles, automation points and the video strip end cleanly when the browser cancels them.
  - Piano roll: a note dragged outside the grid no longer sticks to the pointer with its sound held. Click-to-add and Quantize follow the grid the roll draws, also after a tempo change and in clips that start off the grid.
  - Clip envelope points moved with the arrow keys stay inside the clip. The video panel no longer restarts its seek on every tick. A time signature that came from an imported project shows in the Meter list.
  - 3D room: clicking a speaker only selects it (it used to switch the track to 3D panning and add an undo step). The picture no longer goes black when the room changes its resolution, the desktop view is restored after leaving VR, and **Next bank** on the desk pages through whole banks.
  - DJ mode: a seek to the start of a loop keeps the loop button and waveform in step with the deck. A failed load leaves the playing stems with their controls. After the deck count changes, Cue buttons, the MIDI control picker and Eidolarium sends match the decks shown.
  - Panel layout: panels that come and go (the running job, scan progress) keep their place. Moving a panel no longer resets the panels after it. A group dropped on a space moves whole, a touch scroll no longer leaves a drag armed, and a hand-edited layout import cannot break the page. Copy buttons say when the clipboard is unavailable over plain http, and Environment errors clear on the next try.
- Skinned gear in the 3D room and the 3D DJ booth shows its material instead of one flat colour: brushed metal, hammered enamel, wood, tweed, textured vinyl and gloss, with grooved platters, strobe dots and record labels. Lettering stays readable across every gradient.
- The Security page no longer offers members Quarantine, Delete and Shred, which only an admin can do. The bare **Review** and **System** addresses open their first section instead of the Dashboard.
- Fixes from a last check before this release:
  - The app tour opened the same page over and over while a step was showing, which filled the browser history and broke the Back button. Each step now opens its page once.
  - Studio right-click menus act on the project as it is when you pick an item. A menu left open while a take, a render or an automation pass changed the project could undo that change.
  - A clip name still being typed is kept when you pick another clip.
  - Settings from a plugin window, and errors from a plugin render or clip script, no longer land on another clip picked in the meantime.
  - DJ mode: a deck that stops while a pitch bend button is held goes back to its normal speed.

## v1.8.0

- The Python modules that sat loose in the project root now live in the `audiotheca` package (`audiotheca/vendor_db.py`, `audiotheca/scan_options.py` and so on). `main.py`, `cli.py`, `peek_archives.py`, `gen_archive_delete_candidates.py` and `space_recovery.py` stay where they were, so every command runs as before. Scripts of your own that import one of the moved modules need the `audiotheca.` prefix.
- Gear skins reach the 3D rooms. The room's mixing desk, effects rack and playable instrument, and the 3D DJ booth's decks, mixer and cue pads, now wear the skins chosen under **Theme studio → Gear** (or set by a rig theme): desk surface, fader caps, keys, meters, rack faceplates, piano keys with cheek blocks, platters and pads. The mix station takes the console skin's tint and control colour. Lettering switches between dark and light so it stays readable on every skin, and skinned parts keep their colours under each venue's lighting. **Plain** keeps the previous look.
- Instrument browser skins. A new **Instrument browser** piece under Gear dresses the instrument search and preset list as a hardware preset panel, with a display that shows the current preset and its family and a lamp that lights while a preview plays: Backlit LCD, Vacuum Display, Red Segment, Walnut Preset and Osaka Module. Every rig theme sets one, and the room instrument shows its preset name in the same display.
- Studio mixer groups can have a group fader with group mute and solo. The fader scales every strip in the group after its own fader, so the balance, automation and post-fader sends are kept. Switch it on with **Fader** in **Arrange strips**.
- Mixer and DJ groups can be given a colour and a set width (drag the bar on a group's right edge, or use the arrow keys on it).
- DJ mode: a crossfader for each pair of decks, up to four, each with its own curve. Choose **Crossfaders** with four or more decks; **XF** under a channel picks its crossfader. MIDI learn and the CC mirror cover the extra crossfaders.
- DJ mode: a booth output plays the mix on a second device at its own level, set with the **Booth** knob beside the master. Turn it on under **DJ audio devices**.
- The 3D DJ booth shows every deck, not only A and B.
- Group faders take automation and MIDI learn. Each group fader has an automation mode and its own row under the tracks for volume and mute lanes, records fader moves in touch, latch and write, and can be learned by a controller under **MIDI controller mappings**.
- The 3D DJ booth shows and sets every crossfader, not only the first.
- Group names in arrange mode can contain spaces.
- The web UI asks for the scan list once and shares the answer between the top banner, the dashboards and the app shell, instead of each polling on its own. Status polling pauses while the tab is in the background and catches up when you return.
- Settings and index files that are damaged or hold the wrong kind of data now load as empty instead of raising an error, and the install registry, update manifest, virtual paths and node sync files are written atomically like the other stores.
- Starting a live scan now takes the same checks as every other action that changes files: `confirm_live: true` in the request, an admin account, the admin gate (`AUDIOTHECA_REQUIRE_ADMIN`) and a library that is not read-only. Before, a member account could start one. Scripts that start live scans through `POST /api/jobs` need to add `confirm_live: true`.
- All live routes share one permission check, so the order and wording of refusals is the same everywhere. Malware quarantine, delete and shred now also record a refused member in the audit log.
- The feature catalog is now a read-only list. The generic `POST /api/spec/{code}/invoke` and `GET /api/spec/{code}` routes are gone; every feature keeps its own route, which is where its path and permission checks live. Three features with no screen were removed with them: the registry emulator, phonetic transcript search and the plugin version matrix.

## v1.7.0

- Noctiflux automatic sends: watch folders (a downloads inbox, a sample drop folder) are checked on a schedule and new files that a routing rule marked **Automatic** matches are sent once each, with optional quiet hours, a settle time for downloads still arriving and a cap per pass. **Preview a pass** shows what would go. See **Automation → Noctiflux → Automatic**.
- Noctiflux sends a notification when a batch of jobs finishes, with the counts and the space saved, through the targets under Notifications.
- Audiotheca element plugin for Noctiflux (`plugins/noctiflux/audiotheca`): blueprints can ask Audiotheca to identify a file, check for an identical copy in the library, or check whether its marks (favorite, rating, a `keep` tag) say to leave it as is, before changing anything. See docs/NOCTIFLUX.md.
- Creating the first admin from a browser now asks for a one-time setup code printed in the container log, so nobody who reaches a fresh install first can take the admin account. `AUDIOTHECA_SETUP_CODE` sets your own; `AUDIOTHECA_SETUP_CODE_REQUIRED=0` turns it off. The desktop app is unchanged.
- Sign-in pauses per account after repeated wrong passwords (default 10 in 5 minutes) instead of per address, so one visitor can no longer lock everyone behind the same proxy out. The form warns when three tries are left and says how long a pause lasts. Settings: `AUDIOTHECA_LOGIN_ATTEMPTS`, `AUDIOTHECA_LOGIN_LOCKOUT_SECONDS`, `AUDIOTHECA_LOGIN_LOCKOUT=0`.
- Sign-in limits and the audit log record the visitor's real address behind the bundled nginx, and behind an outer reverse proxy listed in `AUDIOTHECA_TRUSTED_PROXIES`.
- Security headers (nosniff, referrer policy, same-origin framing, permissions policy) on every web UI and API response; oversized sign-in requests are refused.
- Noctiflux results are settled once. The status poll, the scheduler and the callback could place the same result twice, which in replace mode left the original path empty with both files in the holding folder. A discard is no longer overwritten by a status check that was already running, and when a result cannot be placed the original is put back automatically.
- Noctiflux send, apply and retry, tag propagation and tag restore now need the live permission (`AUDIOTHECA_REQUIRE_ADMIN`) like every other action that changes files.
- Noctiflux jobs are kept in a small database (`noctiflux_jobs.sqlite3`) instead of one file rewritten on every change; the old `noctiflux_jobs.json` is brought in on first use. The move ledger reads only its new lines.
- A file moved onto an existing name keeps its extension (`kick_1.wav`, not `kick.wav_1`).
- Restructure reports a run with failures as partial instead of done, counts items already in place, and runs one request at a time.
- The cleanup at the end of a scan removes only folders that scan emptied, and logs each one. Empty folders you keep on purpose stay.
- Scene rename refuses names that contain a folder separator.
- A scan in progress stays on screen when the connection drops for a moment.
- Leftover scan engines are detected in Docker and in the packaged desktop app, and engines of another data folder are left alone.
- OSC out: an address set through `AUDIOTHECA_OSC_HOST` or `AUDIOTHECA_OSC_PORT` is no longer written into the saved settings, and host lookups are reused for a minute.

## v1.6.0

- DJ mode runs one to eight decks. Each channel can sit on the crossfader's left or right side or bypass it, and Sync, the phase meter, MIDI learn, sync out and Eidolarium sends follow every deck. **Arrange** moves decks, channel strips, the master section and the crossfader anywhere on the stage, joins them into groups that move together and stacks them in rows; built-in layouts cover the usual setups and your own can be saved by name.
- Studio mixer: **Arrange strips** groups channel strips (named and foldable), stacks them in rows and moves groups around. A group can switch to compact strips so more faders fit. The layout saves with the project. See docs/CUSTOM_LAYOUTS.md.
- Gear skins. The mixer strips, DJ decks, DJ mixer, piano roll keys, hot cue pads, effect faceplates and meters can each take the look of classic studio and stage gear: large-format and seventies consoles, silver and black direct-drive turntables, club and rotary mixers, vintage amp panels, sunburst and gold guitar finishes, drum machine step keys, VU and LED meters, 31 skins in all. Ten new **rig** themes set a palette and a skin for every piece in one click (Oxford Room, Melbourn Room, Kadoma Booth, Kalamazoo Burst and more). Pick or mix skins per piece under **Environment → Workspace setup → Theme studio → Gear**; custom and exported themes keep their gear. With a deck skin, each DJ deck badge becomes a small platter that turns while the deck plays (still when the system asks for reduced motion).
- Studio and DJ mode can send audio to Eidolarium (formerly Prism Stage): pick the master, a bus, a track before or after its fader, a deck or the cue mix for each send, run several at once and reroute a live send without pairing again.
- Studio and DJ mode can send MIDI clock, MIDI Time Code and Studio marker notes to a MIDI output, so Eidolarium and other apps follow the tempo, position and song sections. DJ mode can also mirror its mixer as MIDI control changes.
- Studio markers can be saved as a cue file (CSV or Audacity labels) from the Markers panel. Eidolarium's **Import markers** turns each marker into a cue timed to the song. DJ decks can save their hot cues the same way.
- OSC out from Studio and DJ mode: tempo, beats, Studio markers as cue numbers and the DJ mixer as eight macros, sent through the Audiotheca server to Eidolarium's OSC input or any other OSC app. An admin sets the target (or `AUDIOTHECA_OSC_HOST` and `AUDIOTHECA_OSC_PORT`); in air-gap mode OSC only goes to this computer or the local network.
- Noctiflux bridge. Send library files to a Noctiflux server to compress WAV/AIFF losslessly to FLAC, repack archives as 7z, unpack archives for dedupe, level loudness, tidy tags, make MP3 listening copies, convert artwork to WebP, pull text from PDF manuals and audio from demo videos. Audiotheca installs starter blueprints, signs every request, maps paths between the two apps, checks each result itself (length, archive contents, size), and then keeps it beside the original, replaces the original (which goes to `_delete-canidates`) or waits for you, as you choose per use case. Routing rules send a selection to one or more use cases by extension, name, folder and size. Open **Automation → Noctiflux**, or select files in the Library and choose **Send to Noctiflux…**. See docs/NOCTIFLUX.md.
- Library marks. Rate sounds 0 to 5 stars, favorite them, give them a color label, tag them and gather them into collections; marks are kept per person and never touch the audio files. The Library rail lists Favorites, ratings, color labels, tags, collections and saved searches, and with a row selected 0-5 rates, F favorites and 6-9 set a color.
- Select several Library items (Ctrl/Cmd-click, Shift-click or the row checkboxes) and rate, favorite, label, tag or collect them together. **Edit tags** opens a spreadsheet-style grid of the selection with the old tags shown beside changed rows; the whole edit is one Undo.
- **Filter by marks** narrows the Library by favorites, minimum rating, color and tag, each shown as a removable chip. **Save as smart playlist…** keeps a filter as a playlist that always lists whatever matches.
- **Search by sound** ranks indexed samples by a plain description such as "bright short punchy" or "dark long pad", measured against the rest of your library.
- Lasso sounds on the sound map to pick many at once and rate, tag or collect them; **New collection…** makes a kit from the picks in one step.
- Pin views, saved searches and smart playlists to the dashboard, reorder them and unpin with Undo (command palette: **Pin this view to the dashboard**).
- Preview Library sounds at the project's tempo and in its key, then drag the previewed range into a Studio lane or out of the app as a WAV.
- The Library inspector shows a spectrogram of the selected sound with a hover readout, a text summary for screen readers and a "Show as numbers" table.
- Tempo and beats: the Library inspector detects a sound's tempo and beats, shows how steady the beat is and can save the BPM to the file's tags. In Studio, **Set project tempo from this clip** does the same for the project.
- **Separate stems…** splits a song into two or four stems with a local separator (Demucs, or an extension's `separate_stems` hook) as a background job. DJ decks can then play a separated song as stems, each with its own mute and level.
- Suggested sound-type tags (kick, snare, hi-hat, bass, pad, pluck, loop and more) heard in the audio, shown as "Sounds like" chips and in **Suggest tags…** for a selection.
- **File tags…** shows exactly what a tag write changes before writing and puts the old tags back with Undo. **Read tags from file names** takes a pattern such as `{artist} - {title}` or `{title}_{bpm}bpm_{key}`.
- **Convert…** makes copies of audio files in another format (WAV, AIFF, FLAC, MP3 or Ogg) with ffmpeg, with optional sample rate, bit depth, channel and loudness changes. Copies go to `Converted/<FORMAT>/` beside each source; sources are never changed.
- Studio clip menu: **Swap for a similar sound…** replaces a clip's audio with a close Library match while keeping its place, gain, fades and envelope, and **Convert to MIDI** turns an audio clip into melody notes or drum hits on a new MIDI track.
- Duplicate review: **Choose keepers by rule…** picks keepers for every group from ordered rules (prefer a folder, avoid words, newest, oldest, highest quality, largest, shortest path), previews how many groups change and can be undone.
- Studio's transport and project controls share one header row, so the first track starts higher and more tracks fit without scrolling. Review and System pages use a compact heading.
- Confirmations use the in-app dialog instead of browser prompts, engine ids show plain labels, counts are pluralised properly, and several accessibility fixes (switcher tabs, resize handles, row actions, disabled DJ knobs). Theme colors and font sizes now all come from named tokens, which fixes three styles that ignored the theme.

## v1.5.0

- New app icon: a backlit VU meter with a glowing green scale and needle. It replaces the old waveform disc everywhere (desktop and mobile app icons, the web UI logo and favicon, the Unraid icon and the project hub). Browser favicons use a simplified version (`ui/brand/audiotheca-favicon.png`) so the meter stays readable at 16 and 32 px; `scripts/setup_tauri_icons.py` regenerates every size from the two masters.
- User accounts. The web UI can ask everyone to sign in, and each person keeps their own settings and Studio projects. Use **Set up sign-in** in the top bar to create the admin account (or set `AUDIOTHECA_ADMIN_USERNAME` / `AUDIOTHECA_ADMIN_PASSWORD`); after that, admins add people under the account menu → **People and access**. Members can browse, scan, preview and use the Studio; live changes to the library need an admin. In the Studio, **File → Save to your account** and **Open from your account** keep projects on the server. Settings follow each person to any browser. The desktop app is unchanged. See deploy/unraid/README.md → Accounts and sign-in.
- The left navigation has three modes: full, icons only, and hidden. The icons-only toggle is now a small tab on the navigation's edge that stays in the same spot instead of dropping below the logo (`Ctrl+\` / `Cmd+\`). **Hidden** removes the navigation completely for the most working room, for example while tracking, mixing or editing in Studio; the sidebar button at the start of the top bar (or `Ctrl+Shift+\` / `Cmd+Shift+\`, or the command palette) brings it back the way it was. The choice is remembered in this browser.
- Studio right-click menus for clips, track headers, empty lane space, the ruler, markers, the master row and mixer channel strips (also Shift+F10 or the Menu key).
- Drag a Studio track header's bottom edge to size that row; hold Shift to size every track, double-click to reset, or use the arrow keys. Row heights are saved in the project, count as one undo step, and **Fit to window** shares out the remaining space. Clips dragged between tracks follow the row under the pointer, so rows of different heights line up.
- When the service cannot be reached at all, the web UI still opens (the offline help keeps working) instead of stopping at a connection error; the sign-in screen appears as soon as the service answers and asks for it.
- The repository no longer carries unused helper scripts or generated mobile icon sets; `scripts/setup_tauri_icons.py` regenerates the icons.

## v1.4.2

- Behind Nginx Proxy Manager, SWAG or Traefik on an HTTPS domain, the login session cookie is marked Secure again. The container's nginx used to overwrite the outer proxy's `X-Forwarded-Proto: https` with `http`; it now passes `https` through. deploy/unraid/README.md has Nginx Proxy Manager setup steps (Websockets, Let's Encrypt, Force SSL, and the Advanced-tab lines for large uploads and long scans).
- The Docker Hub overview is kept in the repository (`deploy/dockerhub/README.md`) and updated on Docker Hub with each release. The README overview is refreshed.

## v1.4.1

- The Docker images serve the web UI over HTTPS. nginx listens on port 443 next to port 80 and, unless you point it at your own certificate, creates a self-signed one in `appdata/tls` on first start (covering the names in `AUDIOTHECA_TLS_HOSTNAMES`, renewed before it expires). The Unraid template publishes it on host port 4211, opens the WebUI link over HTTPS and redirects plain HTTP there (`AUDIOTHECA_HTTPS_REDIRECT`); Compose publishes `UI_HTTPS_PORT` (4211). Microphone recording, MIDI, audio-output choice, VR and the DJ key lock now work on a NAS install, since browsers only allow them on HTTPS pages. `AUDIOTHECA_HTTPS=0` turns it off. Existing Unraid containers need the 443 → 4211 port added by hand (see deploy/unraid/README.md).

## v1.4.0

- Studio fits the window. It uses the full window width, the timeline reaches the bottom of the window, and the new default **Track height: Fit to window** sizes the rows so every track is in view at once (with a one-line track header when there are many). Mixer strips share the window's width and the faders grow and shrink with its height, and the 3D room view grows with the window too.
- Studio in the desktop app hosts third-party plugins: VST3, CLAP and LV2 everywhere, and Audio Units on macOS. Run audio clips through effect chains, or play MIDI clips through an instrument plugin onto a new audio track. Plugins open in their own windows, their settings are saved in the project, and the rendered audio is kept so projects still play without the plugins. Plugins run in a separate program, so a crashing plugin cannot take Studio down.
- Track plugins: bounce a whole track through an effect chain onto a new track; the new clip keeps the chain so it can be changed or removed later.
- The macOS release build of the plugin host targets macOS 10.15, which the newest macOS SDK otherwise refused to compile.
- The DAW sidecar plugin is now a working VST3/AU: search the library from inside the DAW, preview hits through the track, drag them onto the timeline, and sort by closeness to the song's tempo. It connects to a local server by itself, or to a NAS with a pasted token and a library path mapping. The blueprint export writes the full plugin in packaged installs too.
- Ableton Live import unrolls looped arrangement clips into one clip per pass instead of playing the loop once.
- LMMS import places Beat/Bassline patterns wherever their tracks are used on the song.
- EDL import reads drop-frame timecode and 24 or 25 fps lists, stereo (AA), A1/A2 and AUD channels, and turns dissolves into crossfades.
- Acoustic near-duplicates now find re-encoded, trimmed and padded copies. Matching used to need an optional Python package that was never installed, so only byte-identical audio was grouped; it now reads raw fingerprints from `fpcalc`, lines copies up in time, and groups all copies of a track together. The default threshold (0.72) is calibrated on a synthetic corpus (`scripts/calibrate_near_dupes.py`). The Docker images include `fpcalc`.
- Outbound fetches (vendor harvest, release feeds, catalog subscriptions) refuse IPv6 spellings of loopback and private addresses such as `::ffff:127.0.0.1`, and vendor harvest and release feeds re-check every redirect.
- Tool endpoints work on the checked library path, so a symlinked folder inside the library cannot be used with `..` to reach files outside it.
- A scan whose monitoring fails now stops its engine instead of leaving it running untracked. Engine output is read incrementally, which keeps long scans from slowing the API down, and an engine that cannot start reports a readable error.
- A Studio bounce whose upload is interrupted no longer leaves a partial file in the library.
- Opening folders in the library browser no longer re-reads the whole scan-audit report each time.
- Studio meters cover the whole time between screen updates, so short peaks are no longer missed.
- Fixed phonetic search of a file by path and the SEMVER-SCN spec code, which both always failed.
- The DAW sidecar installs to `~/.vst3` on Linux and reports a refused copy instead of failing. The desktop app clears old plugin render files at startup.
- Batch tag propagation (`/api/tools/tag-propagate`) previews by default; a live run needs `dry_run: false` and `confirm_live: true`, like the other bulk actions. Tag sidecar writes are refused up front on a read-only library.
- A scan stops at its next checkpoint, with its partial reports written, if the app that started it has gone away, instead of running on untracked.
- A scan stopped on request exits with code 3. Code 2, which Python also uses for a missing script or bad arguments, is now reported as a failure rather than "stopped by user".
- Manifest catalog sync from a URL is HTTPS-only, refuses loopback and private addresses, re-checks redirects and caps the download at 8 MB. Set `AUDIOTHECA_CATALOG_ALLOW_PRIVATE=1` to sync from a server on your own network.
- Outbound fetches connect to the address that was checked, so a host name cannot answer with a public address for the check and a private one for the connection.
- The process panel finds API port owners with one lookup instead of one per port, which took around ten seconds on Windows.
- The security audit log and the plugin host log start a fresh file past a size limit (one older file is kept).
- Opening or saving a large Studio project no longer freezes the desktop window, and a plugin request no longer waits forever if the plugin host exits at the wrong moment.
- Review pages load faster on large runs: a report file is parsed once and reused until it changes, instead of on every page and filter change.
- Studio stays responsive while playing sessions with many clips or MIDI notes: moving a fader no longer re-reads every clip to decide whether playback must restart.

## v1.3.1

- Scan setup keeps custom phase selections across reloads and shows the saved settings for the running job separately.
- Disabled scan phases report that they were skipped and no longer pause. Malware heuristics report the actual number of files checked.
- The scan monitor shows worker activity separately from item progress and preserves phase states when older log lines expire.
- Acknowledged pauses no longer consume the active runtime budget. Run history keeps timeout reasons, retry settings, and diagnostics.
- Live discovery can run continuously until a separate file-action approval. Staging and move receipts include transaction batch references when available.

## v1.3.0

- The 3D rooms are redesigned. Every venue has new lighting with filmic tone mapping and reflections, and stage lights, LED video walls and LED trim follow the mix while it plays. The live stage, festival, club and theater each have a video wall. The festival adds side screens and festoon lights, and the club adds a glossy dance floor. Reduced-motion settings keep the lights still.
- The mix station (transport desk, sample shelf and clip editor) takes its colours from the app theme and has larger, higher-contrast labels.
- Source speakers stand on poles with floor markers, and rings around the mix position show each source's direction and distance.
- On desktop, drag empty space in the room to look around, and double-click to reset the view. The room view is taller.
- Venues can be picked from a picture strip, and changed from inside the headset with the arrows under the sample shelf.
- Rooms merge their static scenery into far fewer draw calls, which helps standalone headsets hold their frame rate.
- On desktop, only glossy floors, metal, screens and speaker cabinets show reflections, venue lights update at the meters' pace, and the room lowers its resolution while frames run slow, so Studio stays responsive on integrated and software GPUs.
- DJ decks can auto-level tracks on load from their loudness. EQ, kills, filter and other mixer settings carry over when a new track loads.
- MIDI learn covers deck EQ, kills, filter, trim, speed fader, sync, transport cue, beat jumps and hold-to-bend pitch.
- DJ decks detect the first beat as well as the tempo, so cues, loops and sync land on the beat grid without manual alignment.
- DJ decks show each track's key in Camelot notation and flag harmonic matches with the other deck.
- Key lock keeps a deck's pitch when its speed changes. Speed ranges of ±8%, ±16% and ±50% give finer tempo control.
- Each deck adds a volume fader, a level meter, low, mid and high kill switches, and a beat-timed echo.
- Loops can be 1/4 or 1/2 beat long, and halve or double while they play. MIDI learn covers the new controls.
- Decks refuse tracks too long to decode safely in memory instead of risking a browser crash.
- Incremental scans identify unchanged folders again when vendor rules change (a new user vendor, an imported catalog or a vendor database update), so corrections take effect without touching the files.
- Invalidating a path re-scans it even when its section is otherwise unchanged. Changing throttle, worker or logging options, scanning a few targets, or invalidating one path no longer discards the whole scan cache.
- The import auto-apply threshold now takes effect on its own: every five minutes the server files confident new items and newer versions from the Incoming folder, sends a notification, and shows the last pass in the Import view. "File confident items now" runs it by hand. With the admin token required, the background pass stays off and says why.
- Duplicate review marks copies that an indexed DAW project uses ("in 2 projects"), and preview and staging name the projects that would lose a file. Relative sample paths in Ableton and REAPER projects now resolve against the project folder.
- The audio preview shows Broadcast WAV details: description, originator, recording date and time, timecode, loudness and coding history. Fields after the description are now read from the correct positions.
- The Reference extras tab in duplicate review saves reference folders for a run and checks the library against them on demand.
- Scan diagnostics list recent scan jobs with their status, mode, duration and library.
- Service errors show their readable reason instead of raw JSON.
- Reference library checks accept only folders inside the library roots and mask full paths in their results. Acoustic duplicate checks take at most 500 files per request, and reference checks list at most 2,000 extras.
- The 3D room loads its rendering library as a separate, cacheable file.

## v1.2.5

- Restore hot cues and corrected tempos when reloading a DJ track.
- Zoom into a deck waveform, jump by beats, use the transport cue, and bend pitch temporarily.
- Correct the narrow-screen DJ layout regression test.

## v1.2.4

- Resize Studio side docks, reorder panels with buttons, and dock the Library independently.
- Set DJ tempo by tapping, align decks to a beat grid, shift loops, and select a sharp crossfader curve.
- Publish Audiotheca-authored code under AGPL-3.0-or-later and link to the matching source from distributed builds.

## v1.2.3

- Resize Studio tracks and toggle waveform drawings. These display settings are saved locally.
- Improve keyboard navigation, theme contrast, and custom theme validation. Review and System navigation wraps on narrow displays.
- Keep Review filters usable when no results match, and preserve Environment manifest drafts during refresh.
- Safely handle concurrent desktop project saves and interrupted file moves. Refuse a live background request that conflicts with an active preview.
- Cancel pending DJ audio capture and name Studio markers and effect presets in themed dialogs.

## v1.2.2 (failed)

- This tag's `ui/package.json` asked for Radix versions that its lockfile did not contain, so clean installs and release builds stopped at dependency installation. No working v1.2.2 builds were produced. v1.2.3 restored the locked versions and ships the same changes.

## v1.2.1

- Save named Studio audio-device profiles, preview speaker signal paths, and recover from missing endpoints.
- Audition DJ decks through a separate headphone output. Find MIDI learn, capture the master mix, and add the recording directly to the Workstation timeline.
- Search instrument variants and audition presets through the Studio monitor.
- Explore the updated control room with clearer equipment labels, seated or standing desktop eye height, and a gentler walk pace.

## v1.2.0

- Studio panels can be docked, resized, folded, and saved. Eight layouts include focused views for tracking, editing, mixing, mastering, sound design, podcasting, and live work. Markers, Meters, and History are available as independent panels.
- DJ mode adds two decks with cue points, beat loops, tempo matching, filters, a crossfader, and mix recording. Choose from three surfaces, map controls from a MIDI device, or perform from a 3D booth with library access. Send a recorded mix directly to the Workstation as a new audio track.
- Studio Room adds six walkable venues, three console styles, rack controls, and 30 modeled instruments with a second variant for each. Perform with the room controls or a MIDI device and record to a project track.
- Configure discrete speaker outputs and assign master, bus, and monitor feeds. Test channel order offline, audition individual outputs, or check a line return for timing, gain, polarity, and clipping. The available endpoints and channels come from the browser or desktop WebView.
- Audiotheca has a new logo and visual themes, including a dark default.
- Engine 11 can stream Ogg Opus files from the library to Studio and DJ mode. The explorer keeps its active folder when scan metadata refreshes.
- Fresh desktop and container builds use an OpenTelemetry API version compatible with the FastAPI logging interface.

## v1.1.4 (2026-12-04)

### Security

- **Spec catalog bypass closed** — `POST /api/spec/{code}/invoke` could run any catalog handler with the request body as arguments, including shredding files outside the library with no admin token, live confirmation or audit entry. The route now refuses codes that change files and checks path arguments against the library allowlist.
- **Workspace bundles** are written to `AUDIOTHECA_HOME/exports` under a plain file name instead of a caller-chosen path, and now include the ledger and security audit log.
- **react-router-dom 7.18.7** for the open security advisories.

### Read-only library warning

- The Unraid template and compose files mount `/library` read-only by default. Live actions on that mount (staging, restructure, import, UCS rename, quarantine, Studio bounces) now stop with a clear explanation instead of a bare OS error, and the app shows a dismissible banner while the library is read-only. Scans and dry runs are unchanged. The template and README say when Read/Write is needed.

### Fixes

- **RAR archives reported as damaged** — the RAR check compared the wrong signature bytes. Tar, .tar.gz and .gz archives are now read to the end, and .7z archives are tested with 7-Zip when it is installed (otherwise the result says the check was signature-only).
- **Incremental scan cache never hit on NAS shares** — section signatures no longer include inode numbers, which Unraid, SMB and NFS reissue for unchanged files.
- **S3 indexing stopped after 100 keys** — the connector now follows every page up to `AUDIOTHECA_S3_MAX_KEYS` (100,000 by default) and says when the cap cut the listing short.
- **Dashboard** shows the host and library storage telemetry panel again.

### Interface

- **Collapsible navigation** — a button at the top of the sidebar (or `Ctrl+\` / `Cmd+\`) collapses the navigation to an icon rail; the choice is remembered in this browser.

### Live moves and duplicate staging

- **Live runs started from the app did nothing** — the engine still asked its console questions (which copy to keep, whether to proceed), and with no console the run stopped before moving anything. Runs started from the app now take the typed STAGE LIVE confirmation as the go-ahead, stage only byte-identical copies of the suggested keeper, and apply restructure moves for sections approved in the Restructure tab. Unapproved sections are skipped and listed as "Section not approved in the Restructure tab".
- **Stage deletes timed out** — staging verifies every copy's full contents, which on a large library or network share outlasts a single web request. Staging and restructure moves now run in the background while the page waits for the result.
- **Every group reported as changed on Unraid** — approvals also recorded inode numbers, which Unraid's `/mnt/user` and SMB shares can reissue for unchanged files. Staging now compares contents only, and still refuses a keeper that has become a link to the copy being staged.
- **Moves failed on network and FUSE shares** — shares that reject the exclusive rename flag now fall back to a check-then-rename instead of failing every move.
- Stage and restructure results now show the first error when anything fails.

## v1.1.3 (2026-12-02)

### Studio

- **Tempo changes** — change tempo and meter at any bar; the grid, ruler, bar numbers, snapping and metronome follow.
- **Sampler and granular instruments** — play any audio in the session from a MIDI track, pitched across the keyboard or as a cloud of grains; **Play on a sampler** sets one up from a clip.
- **Clip scripts** — reshape a clip's audio with a few lines of sample-by-sample arithmetic, with ten examples to start from; the audio before the script is kept.

## v1.1.2 (2026-12-02)

v1.1.1 was withdrawn shortly after publishing because the Unraid container could stop right after starting. v1.1.2 includes every v1.1.1 change below, plus the fix and the new Studio.

### Unraid fix

- **Container stopping on start** — appdata left by an older version, with root-owned files inside a correctly owned folder, made the API exit on a permission error, and the container stopped with it. The container now fixes ownership whenever anything in appdata is not owned by `PUID`:`PGID`, and an unwritable engine lock is reported as a health warning instead of stopping the API.

### Studio becomes a DAW

- **Timeline** — tracks hold any number of clips on a Bars|Beats or Min:Sec ruler with tempo, time signature, markers, zoom, snap to grid and a loop range.
- **Editing** — move clips (also between tracks), trim, split at the playhead, cut, copy, paste, duplicate, nudge, fades in four shapes, crossfades and clip gain, in Grid, Slip or Shuffle mode. Every edit can be undone (200 steps; a drag is one step).
- **Mixer** — channel strips with fader, pan, mute, solo, phase invert and peak meters; busses, pre/post-fader sends and output routing; a master strip.
- **Effects** — EQ, compressor, gate, limiter, reverb, delay (with tempo sync), chorus, saturation and gain, with presets and saved user presets.
- **Automation** — lanes for volume, pan, mute, sends and effect parameters; draw points, or record them in Touch, Latch or Write mode from the faders.
- **Recording** — record from a microphone or interface onto an armed track, with count-in, metronome and input monitoring (HTTPS or localhost).
- **Bounce** — mix or per-track stems (zipped) as WAV 16/24-bit or 32-bit float or FLAC, at 44.1, 48 or 96 kHz, with dither, peak or LUFS normalisation and a loudness and true-peak report.
- **MIDI** — MIDI tracks with a piano roll (draw, move, resize, velocity, quantize, transpose), a built-in synth with presets and a synthesized drum kit, `.mid` import and export, and MIDI keyboards over Web MIDI for playing and recording.
- **Comping** — loop recording keeps every pass as a take, recording over audio keeps the old audio as a take, and swiping across take lanes builds the comp with click-free edges.
- **Time and pitch** — change a clip's speed without changing pitch, or its pitch without changing speed, with a tempo match; the original audio is kept.
- **Video** — import a film to score against; the picture follows the playhead and its soundtrack lands on an audio track.
- **Master automation** — a master row on the timeline with its own automation lane.
- **Save to library** — bounces can be written into the library (`Studio Bounces` by default) without ever replacing an existing file.
- **Linked clips** — Ctrl+Shift+D makes copies that share their contents, so one edit changes every copy; **Unlink** separates them.
- **Reverse** — play any audio clip backwards, without rendering.
- **Bounce in place** — print a track (instrument, effects and sends) to audio on a new track and mute the original.
- **Insert and remove time** — open a bar of space, or cut a span out of every track and close the gap, with markers and automation following.
- **Session map** — an overview strip above the timeline to see and jump around the whole session.
- **More effects** — a sweepable filter with an LFO, a bit crusher, a ring modulator, a resonator and a wavefolder.
- **Master soft clipper** — on for new sessions, it keeps the output from going over 0 dBFS.
- **Clip envelopes** — draw a volume envelope on any clip, with linear, eased, S-curve or stepped segments.
- **Choke** — each clip on a choke track cuts off the one before it; MIDI tracks become monophonic.
- **Warp markers** — pin moments of a recording and drag them onto the beat, with transient detection and quantize; the original is kept.
- **MIDI learn** — map controller knobs and faders to volume, pan, mute, sends and effect settings.
- **Custom shortcuts** — rebind any studio shortcut, and export or import your set.
- **Compatibility** — existing sessions and `.audiotheca` project files open and convert automatically; the 3D listening room stays as the panner for tracks set to 3D.

### File safety

- **Interrupted cross-volume moves** — when a crash left the original only in its private holding folder, recovery offered "Close (original untouched)" and stranded it. Recovery now offers **Put back**, verifies the restored file, and keeps both versions if something new occupies the path.
- **UCS tag undo** — undo restores only files that still hold exactly what the batch wrote. Files edited, moved or deleted since keep their backups and are reported; retries skip files already restored, and undo follows files the same batch renamed.
- **Reflink dedupe** — a save that lands while a duplicate is being replaced is kept; the original is claimed and re-checked before the clone is published, and interruptions show up on the recovery screen.
- **Windows folder moves across drives** — copying a folder to another volume no longer fails on every file (read-only attributes are preserved).
- **One scan at a time** — the scan engine is reserved before the drive cooldown, so two starts (two API processes, or a manual and a scheduled start) cannot both launch.
- **Pooled volumes** — moves to and from StableBit DrivePool (and other volumes that give a file a new ID when it is renamed), and their undo, now complete; files are matched by full content there.
- **Catalog signing key** — on Windows the key file grants only your account, SYSTEM and Administrators, even in a custom or portable data folder.
- **Admin policy** — with `AUDIOTHECA_REQUIRE_ADMIN=1`, enabling and running import auto-apply, startup recovery actions, UCS apply and UCS tag undo need the admin token.

### Review, Studio and Sample Finder

- **Duplicates** — two exact copies are reported as a verified group even when a third pack matches only by sample.
- **Studio on LAN HTTP** — importing audio, adding library audio and opening portable projects work when the app is opened as `http://nas:port`.
- **Archive review** — Previous/Next pages through runs with more than 200 archive rows.
- **Sample Finder** — identical samples are found when the index holds only one sound or only identical sounds.
- **Library root picker** — the Scan page's library, staging, extra and reference root fields and the first-run wizard have **Browse…**, which opens a folder picker (the native folder dialog in the desktop app).

### Deployment and releases

- **Compose modes** — direct mode is unchanged; VPN mode (`docker-compose.vpn.yml`) and all-in-one mode (`docker-compose.single.yml`) each run exactly one API against the appdata folder. `check_compose_modes.py` checks all three.
- **All-in-one container** — stops (so the restart policy recovers it) when the API or nginx exits. A slow first start no longer stops it: the web UI comes up after the ready timeout and the container keeps supervising.
- **Desktop releases** — published only after every platform's required assets build from the tagged commit, with `SHA256SUMS.txt` and a Windows portable ZIP.

## v1.1.1 (withdrawn)

Withdrawn shortly after publishing; see v1.1.2.

## v1.1.0 (2026-11-28)

### Unraid and fixes

- **File ownership** — the container now drops to `PUID`/`PGID` (default 99:100, nobody:users) with `UMASK` (default 000), so files Audiotheca writes or moves stay editable over SMB. Set `PUID=0` to keep running as root.
- **Scrolling** — the library explorer windows, review tables in short windows, the Help guide list and the recovery dialog scroll properly again; long archive paths wrap instead of forcing sideways scrolling.

### Duplicate identification

- **Renamed packs** — folders holding the same files under different names are grouped (`IDENTICAL_CONTENT`) even when the vendor is unknown, verified by hashing the largest files
- **Partial copies** — a same-name copy missing files is demoted from HIGH/MATCH to MEDIUM/`SUBSET`; near-identical copies get `NEAR_MATCH` and are never auto-staged; new `PARTIAL_COPY` / `NEAR_DUPLICATE` review groups
- **Archive vs extracted** — pairs are verified against the archive listing: a match is HIGH, a similar-named but different pack is dropped, and renamed archives are matched by contents
- **One report per pair** — the same pair found by several checks (e.g. renamed-archive and size-block hashes) is merged, with an **Evidence** column explaining each match
- **Fixes** — size blocking no longer tries to hash folders or files with unique sizes; an unverified LOW archive pair no longer hides the vendor/name group for the same paths
- Scan cache schema bumped to 9.8.0 so folders are re-walked once to record their file manifests
- **Re-packed archives** — the same pack saved as zip and rar, or re-compressed, is grouped by its listing (`REPACKED_ARCHIVE`, review only)
- **No sample-only byte matches** — the renamed-archive pass that compared three 4 KB samples is retired from the scan; byte-identical files are only reported after a full hash

### New features

- **Plugin Ledger** (System → Plugins) — inventory of installed VST3/AU/VST/CLAP plugins compared with the installers in your library: installer older than installed, installed with no installer, never installed, and a reinstall checklist (Markdown/CSV). Inventory can be exported on one machine and imported on another.
- **License vault** — serials and license files stored per product, encrypted with AES-256-GCM (needs `cryptography`); secrets are only shown on an explicit, audited reveal.
- **DAW project dependency scan** — indexes Ableton `.als` and REAPER `.rpp` projects so the ledger shows which projects use a plugin and which projects reference a sample path.
- **Scheduled scans** (System → Automation) — cron-style schedules (`@daily`, `0 3 * * 1`, …). Scheduled scans are always dry runs and never run the live restructure phase.
- **Notifications** — ntfy, Discord, Gotify, Pushover, JSON webhooks and email (Apprise URLs if `apprise` is installed), with a run digest of what changed since the last run.
- **Reflink dedupe** — space recovery now defaults to copy-on-write clones (btrfs/XFS/APFS/ReFS) and writes `Clone_Plan_*.csv` plus `make_clones_*.ps1/.sh`. Hard links need `--allow-hardlinks`.
- **Startup recovery** — moves left half done by a crash are listed at startup with keep / put back / dismiss / resume choices.
- **Naming templates** — destination names from fields such as `{vendor}/{product}[ {version}]`, with presets and a live preview.
- **Import pipeline** — watches an incoming folder, identifies vendor and version, compares with the library and proposes Apply / Skip; live apply needs confirmation.
- **Vendor release monitoring** — RSS/Atom feeds checked against what you own, producing a wanted list.
- **Space treemap** — Space Recovery → Space map shows size by bin or status and vendor with the duplicate share in red.
- **UCS write-back** — UCS-style renames and iXML metadata writes with backups and undo.
- **Sample finder** (System → Automation → Sample finder, and "Find similar sounds" in the Library inspector) — "more like this" across the sample library from locally computed spectral features. WAV and AIFF decode natively; FLAC/MP3/OGG/M4A need the optional `soundfile`. An extension can plug in a learned audio embedding with `embed_audio(path)`.
- **Shared catalog** (System → Automation → Shared catalog) — export your vendor keyword rules and release feeds as an Ed25519-signed JSON file, import someone else's, or subscribe to a catalog URL. Subscriptions pin the publisher key on first fetch; every entry is reviewed before it is applied.
- **More DAW formats** — the DAW project scan now reads Studio One `.song` and FL Studio `.flp`, plus best-effort Bitwig `.bwproject`, Cubase `.cpr` and Logic `.logicx`.
- **Extensions** — opt-in Python extensions (`AUDIOTHECA_EXTENSIONS=1`) can add vendor rules, notifiers and run exporters. See `docs/EXTENSIONS.md`.

### Privacy and security

- **AI release metadata** — ignore symlinked metadata files and directories so lookup cannot read release notes outside the scanned folder
- **ZIP CRC diagnosis** — cap archive bytes, entry count, and streamed decompressed bytes instead of decompressing unbounded members
- **Release tags** — refuse to force-move an existing release tag; published tags must match the current build commit

### Dependencies and builds

- **UI dependencies** — update Vitest to 4.1.11 and refresh the npm lockfile; `npm audit` reports no known vulnerabilities
- **Python dependencies** — let Pydantic resolve its matching `pydantic-core` version instead of pinning an incompatible core release
- **Tauri lockfile** — align the local crate version in `Cargo.lock` with `Cargo.toml` so locked builds can resolve

### Scan / Docker

- **VPN proxy routing** — make the UI API upstream selectable and route VPN-profile requests through Gluetun; the VPN API now targets SearXNG in its shared network namespace

- **Engine launch path** — when `AUDIOTHECA_HOME` points at Docker appdata (`/data`), jobs spawn `main.py` from the code root (`/app`), not `/data/main.py` (dry-runs no longer die instantly as “stopped by user”)
- **Identify-only preset** — also skips live moves and purge empty dirs (act phases), matching the “scan and identify only” label
- **Vendors count** — shows “Loading…” instead of a misleading “0 vendors” flash before `/api/vendors` returns
- **Session log levels** — summary lines like `Errors: 0` no longer paint as error-level in the scan progress log
- **Deep identified** — run summary API/UI parse the `Deep identified` counter from `Run_Summary_*.txt`

### Desktop

- **API selection** — use the sidecar URL reported by Tauri instead of probing neighboring local ports that may belong to another Audiotheca instance

### Preview audio

- **Mix matrix** — implement stereo, mono, left-only, and right-only channel routing with Web Audio; indicate that pitch shift is suspended during tempo sync

### Dashboard

- **Loading state** — selecting a run shows “Loading run summary…” instead of a false “No scan reports yet” flash
- **Identify-only Hit rate** — when `routes_planned` is 0, the lead widget shows deep ID / vendor reconcile / gaps instead of empty 0% gauges
- **Quieter sidebar** — drop the “search not available” apologetic copy on Dashboard and other non-search tabs
- **Trim empty panels** — hide Compare / Investigation buckets / idle Active job / empty Feedback / missing Quality scorecard until they have data
- **Host metrics path** — Docker library mountpoints (e.g. `/library`) are used for disk usage instead of falling back to `/root`
- **Disk I/O busy hint** — uses per-disk `busy_time` interval % (aggregate counters summed every disk and always looked ~100% busy on NAS hosts)
- **KPI click-throughs** — Identification and Library throughput tiles navigate to Deep identify / Skipped / Vendors / related Review tabs

### Review

- **Deep identify tab** — `#/review/deep-identify` lists Phase 1.7 fuzzy/sibling vendor recoveries with sidebar search

### UI design system & routing

- **Radix primitives** — shared token-driven `Button`, `Badge`, `Card`, `Kpi`, `StatTile`, `Gauge`, `Dialog`, `Tooltip`, `Tabs`, `DropdownMenu`, and `VirtualTable` under `ui/src/ui/`; screens re-skinned without changing IA or data flow
- **Hash routes** — every tab/sub-tab is deep-linkable (`#/dashboard`, `#/review/duplicates`, …); browser back/forward works; `/` redirects to Dashboard
- **Selected run in the URL** — `?run=<stamp>` survives reloads, back/forward, and tab switches; defaults to the latest run
- **Command palette** — ⌘K / Ctrl+K (or top-bar **Search**) jumps to tabs, library explorer, spec codes, and the UI-kit gallery (`#/ui-kit`)
- **Virtualized tables** — Scan audit, Investigation, Skipped files, Restructure, Scene renames, Archives, Vendors, Security findings, Space recovery, execute results, and Library explorer window large result sets (small lists render unchanged)
- **Tabs primitive** — Skipped-files views, Investigation prefix/list, Security audit/ledger, and the main/review/system nav chrome use the shared Radix tab list (Library stays an overlay action in that row)
- **Brand logo** — waveform→folders mark in the top bar and as favicon (`ui/public/logo.png`)
- **Tighter first view** — empty Dashboard leads with Quick start + Environment; layout tools collapse behind a single **Layout** control; panel ↑↓/width move into a ⋮ menu so headers stay calm
- **Sidebar filters** — no longer repeat the same “search not available” hint under Filters on Dashboard / System tabs
- **Self-hosted fonts** — bundled IBM Plex (`@fontsource`); no Google Fonts CDN

### Phase M UI wiring

- **AcoustID** — Spot preview (non-compact) and explorer context menu can look up MusicBrainz/AcoustID for the selected file
- **Near-dupe lane** — Duplicates titles acoustic vs fuzzy pack results correctly
- **Explorer facets** — type, BPM, and key chips; Search / Clear / Facets use the Button primitive
- **Vendor research** — Plan research (KVR / vi-control / vendor) surfaces the documented pipeline
- **License reconcile** — lists orphaned installs, not only counts
- **Config** — `ACOUSTID_CLIENT_KEY` / `AUDIOTHECA_AIR_GAP` documented in `.env.example`
- **Analyze** — preview badges (BPM/key/tags) run for FLAC/MP3/AIFF/OGG/M4A; waveform and LUFS stay WAV-only
- **PE hints** — Library explorer context menu and selected-binary **PE hints** call `POST /api/security/pe-hints`
- **BWF / SFX-MAP** — Spot preview shows vendor hints from analyze (`bwf` / `sfx_map`)
- **Orchestration** — Environment panel surfaces SIG-CAP, DRV-COOLDWN, TAG-PROP (dry-run), and STRG-TIER
- **Explorer breadcrumbs** — Roots / path crumbs use the Button primitive
- **Scene execute keys** — live-execute test looks up `executed_renames` with normalized path keys (Windows slash/case)
- **DropdownMenu** — Radix menu primitive; theme switcher, row ⋮ actions, and Library explorer right-click menu
- **Symlink tests** — skip on Windows when creating a junction/symlink is not permitted
- **Docker SearXNG** — Unraid Compose starts SearXNG + Valkey with api/ui (no `--profile search`); `SEARXNG_URL` is passed into the API and the all-in-one image
- **Docker Windows binds** — library volume uses long-form bind syntax; `start-local.ps1` maps `Z:/` drive letters to UNC so Docker Desktop does not reject the mount
- **Docker CSRF** — UI nginx forwards `Host` / `X-Forwarded-Host` with the browser port so cookie-authenticated scan POSTs from `:4210` pass the CSRF check
- **Docker Gluetun** — API image no longer `EXPOSE`s 8787; VPN sidecars `!reset` ports/expose so `network_mode: service:gluetun` can start

### Phase M — external sources (M1–M9)

- **M3** — mutagen tag I/O; LUFS prefers **pyloudnorm** ITU-R BS.1770-4 (RMS proxy fallback); optional librosa BPM; analyze badges expose engine/source
- **M1** — `POST /api/audio/near-dupes` Chromaprint near-dupe lane + Duplicates UI button (heuristic fallback)
- **M2** — Explorer instant folder filter, `GET /api/browse/search`, Spot preview strip on selection
- **M4** — fuzzy pack/installer similarity (`ssdeep`/`TLSH` soft + rolling fallback); `POST /api/tools/fuzzy-hash`
- **M5** — RF64/ds64 container parse; optional AcoustID lookup (`ACOUSTID_CLIENT_KEY`)
- **M6** — sample facets (type/BPM/key/path); Explorer facet strip; `GET /api/browse/facets`
- **M7** — license reconcile vs Native Access / PA / iLok-style local manifests; `_licensed` / `_orphaned_install` buckets
- **M8** — KVR + vi-control harvest/SearX presets + [VENDOR_RESEARCH.md](VENDOR_RESEARCH.md)
- **M9** — PE capability hints (pefile capa-lite) on security scan + `POST /api/security/pe-hints`

### Phase M docs follow-through

- Operator guides, SOURCES inventory, and command palette aligned to shipped M1–M9 (FAQ AcoustID/Chromaprint and Soundminer sidecar already match the code)

## Web UI & API 1.0.12

Engine remains **10.0.0**.

### Follow-on (post-1.0.12 hardening, on `main`)

- Opaque HttpOnly sessions + proxy secret; scoped single-use download tickets; path `..` collapse; Unraid template/docs sync
- **Sources inventory** — [SOURCES.md](SOURCES.md) + **Phase M** in [ROADMAP_REMAINING.md](ROADMAP_REMAINING.md)

### API architecture & security

- **Domain routers** — `api/server.py` slimmed to app wiring; routes live under `api/routers/` (auth, runs, jobs, browse, vendors, system, tools, environment, security) with shared deps in `api/deps.py`
- **Short-lived access tickets** — `POST /api/auth/ticket` issues path-scoped tickets; UI uses `?ticket=` for WebSocket progress, media preview, and file downloads (legacy `?token=` still accepted)
  - Downloads: **on click**, **single-use**
  - Media: reusable until TTL and **resource-bound** to the library file path
- **Docker/LAN sessions** — `POST /api/auth/session` + nginx `AUDIOTHECA_PROXY_SECRET` sets an **opaque HttpOnly** cookie (not the API token); token bootstrap disabled by default in compose
- **Path allowlist** — library paths collapse `.` / `..` and block symlink-ancestor escapes
- **`AUDIOTHECA_TICKET_TTL_S`** — optional env override (30 s–1 h)

### Feedback & execute hardening

- **Logical path keys** — scene, archive, investigation, restructure, and duplicate feedback stores normalize paths via `api.path_logic`; v2 stores with `_legacy` migration for stamp-scoped rejects/overrides
- **Execute semantics** — scene and archive live execute return `partial` when some items fail; `ok` only when all succeed; UI always refetches after live execute
- **Dedupe** — `VERSION_COEXIST` group kind for side-by-side product versions; multi-file content check (up to 3 files) in `audiotheca/dedupe.py`

### UI & scan polish

- **Scan defaults** — **Almost full** preset; pause restored; **ai_lookup** included in processing flow
- **Scan audit UX** — loading, empty, and error states in `ScanAudit.tsx`
- **Malware labels** — user-facing copy uses “Malware heuristics”
- **DAW sidecar** — dynamic `api_base`, 45-minute timeout, AU install on macOS; panel uses `getApiBase()`
- **Theme studio** — auto-opens editor on first visit; archive chips readable; ISO multipart labels; scan insights API

### Desktop & build

- **Version alignment** — package, Tauri, API service, and Help panel at **1.0.12**
- **Tauri shell** — removed aggressive `free_port_listeners` kill on startup (no longer terminates unrelated processes on API port)
- **macOS** — desktop data in Application Support (writable); ad-hoc signing at build time
- **Build scripts** — `scripts/build-installers.ps1` uses `npm ci`; local Tauri via `node ./node_modules/@tauri-apps/cli/tauri.js`
- **`requirements.txt`** — pins `pydantic-core==2.46.4` for reproducible pytest

### Tests

- **Vitest** — `ui/src/utils/pathKey.test.ts` (logical path key helpers)
- **Playwright** — `ui/e2e/scan-flow.spec.ts` happy-path smoke (`npm run test:e2e`)

### Documentation

- All user-facing guides bumped to **1.0.12**; `SECURITY.md` / `CONFIGURATION.md` document sessions, proxy secret, scoped tickets, and path allowlisting; `TESTING.md` covers Vitest/Playwright and auth regression tests

## Web UI & API 1.0.6 – 1.0.11 (installer & desktop)

Intermediate releases between **1.0.5** and **1.0.12** focused on Windows NSIS/MSI upgrade hooks (**1.0.8+**), portable launcher polish, macOS quarantine/signing fixes, and GHCR image tags aligned to each release. See GitHub Releases for per-tag notes.

## Web UI & API 1.0.5

Engine remains **10.0.0**.

### Phase I — Engine intelligence

- **Size-bucket blocking** (`audiotheca/dedupe_blocking.py`) — dedupe.io-style blocking before pairwise compare
- **Parent link for `_likely_component`** — auto-links to CONFIRMED parent product path
- **Incremental scan** — skip unchanged category sections via section mtime cache
- **Full hash &lt; 200 MB** — `audiotheca/content_hash.py` with rolling-hash sidecar fallback
- **UCS category hints** — attached to audio scan items; Soundminer fields in sidecar metadata

### Phase J — Native helpers

- **Chromaprint native path** — ctypes libchromaprint + pyacoustid with fpcalc fallback
- **Gluetun live routing** — `api-vpn` / `searxng-vpn` services via `network_mode: service:gluetun`
- **Rust sidecars** — `audiotheca-rolling-hash`, `audiotheca-parallel-walk` with Python fallbacks

### Phase K — DAW sidecar

- **JUCE scaffold** from `daw_side.write_blueprint()` — CMake + Source/ templates
- **Build scripts** — `scripts/build_daw_sidecar.ps1` / `.sh`
- **Environment tab panel** — export blueprint + install instructions

### Phase E & L

- Capture script updated for 1.0.5 header screenshots and walkthrough MP4 targets
- Docker Compose / GHCR aligned to **1.0.5**
- Documented failed **v1.0.7** release (Windows installer hook regression; fixed in 1.0.8)

## Web UI & API 1.0.4

Engine remains **10.0.0**.

### Phase H — SQLite depth & package hygiene

- **`audiotheca/job_store.py`** — `items`, `investigation_items`, `duplicate_groups`, `duplicate_members` tables; `import_run_reports()` on job finish
- **`GET /api/runs/{stamp}/items`** — bucket/section filters from SQLite when populated, CSV fallback
- **`GET /api/runs/{stamp}/investigation`** — SQLite-first with `source` field (`sqlite` | `csv`)
- **`python -m audiotheca scan|report|execute`** — argparse subcommands; legacy `python main.py --dry-run` still works

### Phase G — Reference dedupe (engine)

- Scan option `reference_roots` + `reference_mode: keep_reference`
- Engine Phase 2b emits `group_kind=reference_extra` during scan
- `POST /api/runs/{stamp}/duplicates/reference-config` and Scan panel UI

### Phase F — Execute results UI

- Shared execute results panel for duplicates, restructure, scene, and archives
- Dashboard feedback summary links to execute history
- Fingerprint blocklist from duplicate rejections (`engine_hints.json`)

## Web UI & API 1.0.3

Engine remains **10.0.0**.

### Desktop shell

- **Close button** — minimize to system tray or quit completely, with optional confirmation dialog
- **Environment → Desktop close behavior** — default action and “ask every time” preference (Windows desktop defaults to tray)
- System tray icon restores the window; tray menu includes Show and Quit

### Documentation

- Refreshed README screenshots and walkthrough videos for Environment, Investigation, and spec catalog panels
- `scripts/capture_doc_assets.py` — expanded capture targets for doc media

## Web UI & API 1.0.2 (installer fix)

### Windows installers

- **NSIS pre-install hooks** terminate `Audiotheca.exe` and PyInstaller sidecars before upgrade (`ui/src-tauri/windows/hooks.nsh`)
- Desktop shell stops API sidecar on `ExitRequested` as well as `Exit`
- **`scripts/kill-audiotheca.ps1`** — manual process cleanup before reinstall
- Install/FAQ docs: upgrade steps when installer reports locked files

## Web UI & API 1.0.2

Engine remains **10.0.0**. Completes the **94-code architecture spec catalog** (waves A–R): every SYS-ING, AUD-PIP, AI-SEC, LFC-ORCH, and UI-LOG code has a handler, API surface, and tests.

### Spec catalog (94/94 done)

- **`audiotheca/spec/`** — schema registry, invoke handlers, `GET /api/spec/catalog`, `POST /api/spec/{code}`
- **Environment tab** — mount watcher, telemetry sparklines, cloud cache/S3 status, virtual paths, orchestration tools, VPN sidecar probe
- **Security** — CTX-PROF elevation gate, malware quarantine/delete/shred, QRNT-RPR analyze, EXE-INTRCPT, ANTI-PHONE, MEM-SCAN
- **Investigation** — WEB-SPDR / TAG-GEN / NFO-PARSE lookup panel, CONF-CAT tier badges, STRIP-DATA anonymization preview, vendor hint badges
- **Audio preview** — AUTO-AUD hover audition, LUFS/BPM/key badges, BWF extract, acoustic dedupe, phonetic search
- **Orchestration** — NET-SAFE pause, CLN-SWEEP, XFER-BNDL, PATH-RLOC, CUE-LOG, DIST-SCAN, NODE-SYNC, ENV-YAML export

### Tests

- **516+ pytest** across `test_spec_catalog.py` and `test_wave_{e,fg,hi,jk,lm,n,o,p,q,r}.py`

### Deploy

- **Unraid Docker Compose** — optional profiles: `search` (SearXNG), `clamav`, `vpn` (Gluetun DKR-TUN), `space-recovery`, `single`
- **`deploy/unraid/start-local.ps1`** — Windows Docker Desktop local stack
- **`scripts/seed_demo_library.py`** — demo tree under `docs/demo/library`

## Web UI & API 1.0.1

Engine remains **10.0.0**. Patch release: theme fixes, dashboard without a run, library explorer, installation registry API, and cross-platform CI hardening.

### Web UI

- **Theme-aware controls** — primary buttons, badges, logs, and dashboard panels follow the active theme (no stuck green on Midnight Blue / Solarized / custom themes)
- **Dashboard without a scan** — host metrics, environment summary, and quick links visible before the first run
- **Tab empty states** — Review tabs show guidance instead of a blank page when no run is selected
- **Library explorer** — sidebar shortcuts, **Pop out** wide panel, dual-pane compare; pin dock unchanged
- Improved muted text contrast across themes

### API & backend

- **Installation registry** (`installation_registry.py`) — custom tags, rich notes, dependency tracking, gold-master presets (`GET/PUT /api/installations`, presets endpoints)
- Reference dedupe, job store, stalled-progress API, feedback estimate, custom investigation buckets (from 1.0.0 roadmap pass)
- OpenAI-compatible AI lookup provider (`AUDIOTHECA_AI_LOOKUP_PROVIDER=openai`)

### Documentation & media

- Help tab and README updated for layout, themes, explorer, and empty-state dashboard
- Screenshots refreshed; GIFs synced to `ui/public/help/`
- Docker GHCR publish workflow; release CI fixes for macOS Intel sidecars and Linux bundles

### Packaging

- GitHub Actions **Release** workflow builds Windows (`.msi`, NSIS), macOS (`.dmg` Intel + Apple Silicon), Linux (`.AppImage`, `.deb`) on `v*` tags
- **Docker Publish** pushes `ghcr.io/cephyrixzyth/audiotheca*` images on tag push

## Web UI & API 1.0.0

Engine remains **10.0.0**. This release marks the browser UI, FastAPI layer, and Tauri shell as **1.0.0**.

### Web UI & API

- Version bump to **1.0.0** across `ui/package.json`, Tauri config, and FastAPI
- Health endpoint exposes `api_version` and `ui_version`
- Header shows **Web UI 1.0** from package version (with health fallback)
- Help tab: per-section screenshots and animated walkthrough GIFs
- README: screenshots grouped by topic; MP4 walkthroughs converted to inline GIFs

### Documentation

- Updated all guides from UI/API **0.2** → **1.0.0**
- Added `scripts/build_doc_gifs.py` — MP4 → optimized GIF for GitHub README and Help assets

## 10.0.0

### Engine

- **Built-in library browser API** — `GET /api/browse` lists folders under configured library roots without opening an external file manager
- **Bundled archive listing** — `GET /api/archive/list` lists `.zip`/`.rar`/`.7z` contents via bundled or system 7-Zip (`tools/7zip/` + `scripts/setup_7zip.ps1`)
- **OS lane routing** — Mac/Linux/Windows-only items route under `_mac` / `_linux` / `_windows` instead of flat quarantine
- **Cross-platform path logic** — Windows library paths resolve correctly on Linux CI and NAS hosts
- Health payload includes `archive_tool` path when 7-Zip is available

### Web UI

- **In-app file explorer** — PathLink **Browse** opens a side panel; archive files show contents without extracting
- **Reorderable layout** — compact inline ⠿↑↓ controls, optional empty gaps, drop slots between sections
- **Tooltips** — navigation tabs, flow editor, and scan controls describe each facet
- Removed third-party workflow product references from UI copy

## Unreleased / UI 1.0.x (documentation & ops)

### Documentation

- Expanded [main README](../README.md) — TOC, UI tour, screenshot/video placeholders
- [docs/assets/](assets/) — media capture guide and checklist
- Updated User Guide, Install, FAQ, Feature Guide for engine **10.0.0**, Security/Environment tabs, AI lookup, file explorer, themes
- Help tab moved to **end** of UI tab bar

### Web UI & API

- **Space recovery** tab — coexistence summary, underscore vendor whitelist, bulk full dry scan
- **Vendors** tab — vendor gaps, web harvest, bulk add keywords
- **Skipped files** hub — coverage gaps, cache hits, coexistence, run compare, targeted rescan
- **Scan audit** tab — full identification audit table
- **Dashboard** — route-ready gauges, run compare, reorderable sections
- **Scan** — processing flow editor with presets, skippable phases
- **Investigation** — group-by-prefix, bulk correct
- Underscore whitelist engine integration (`dedupe_reports/feedback/underscore_whitelist.json`)
- API service safeguards — health checks, job cap, orphan detection, rate limits
- `AUDIOTHECA_LIBRARY_ROOT` env support in engine config

### Optional tooling

- `docker/searxng/` — private meta-search for vendor research
- `scripts/searx_search.py` — SearXNG CLI with Audiotheca presets
- `scripts/library_probe.py` — lightweight library stats without full engine run
- `deploy/unraid/` — Docker compose skeleton for NAS deployment

## 9.8.0

### Engine

- **`space_recovery.py` hardlink dedup (new tool)** — finds byte-identical files shared between libraries (sample WAVs, manuals/PDFs), verified with **full SHA-256** before planning. Emits `Hardlink_Plan_*.csv` + `make_hardlinks_*.ps1` (preview by default; backup-rename → link → verify → restore-on-failure). Hardlinks are program-transparent — every path still opens the same bytes, so installs and runtime loading are unaffected (symlinks deliberately avoided).
- **`space_recovery.py` bloat finder (new tool)** — flags `REDIST_INSTALLER` (DirectX/VC++/.NET/Java/QuickTime — better sourced from the vendor), `PROMO_FILE` (`.url` shortcuts, promo HTML, torrent source notes), and `OS_JUNK` (Thumbs.db, .DS_Store, AppleDouble). Redistributables embedded in installer payloads (`Installer Data/`, `Redist/`...) are flagged REVIEW and never staged — offline setup chains can invoke them. Emits `Bloat_Report_*.csv` + `move_bloat_*.ps1` staging into `_delete-canidates/_bloat/`.
- **NAME_CONTENT identification tier** — vendor keywords matched against child file/dir names already collected by the scan (no extra I/O). Catches scene-hash folders whose children are named `Vendor.Product.vX-GROUP`; strong matches are CONFIRMED, weak matches TENTATIVE after PE/NFO.
- **Scene vendor backfill** — after Phase 1.6 archive peek, hash folders inherit a vendor matched from their inferred product name (`ARCHIVE_PEEK` method); shrinks `_scene_release_id` and `_unknown_vendor` buckets.
- **PE CompanyName normalization** — legal suffixes (GmbH/Inc/LLC...) stripped and re-matched against the vendor DB; prevents duplicate vendor folders like `Native Instruments` vs `Native Instruments GmbH`.
- **NFO candidate ordering** — real `.nfo` files and shallower paths scraped before deep `readme.txt` junk.
- **Warm-cache version decoupling** — `CACHE_SCHEMA` (bumped only on `_scan_tree` format changes) replaces `ENGINE_VERSION` in `scan_cache.json`; identification-only releases no longer force a 60–90 min rescan.
- **CLI args** — `--dry-run`, `--live`, `--root` override `main.py` defaults without editing config.
- **JSON progress events** — engine writes phase events to `AUDIOTHECA_PROGRESS_FILE` for UI WebSocket streaming.
- **Staged live rollout** — documented four-stage config in `main.py` (restructure → scene renames → archive cleanup → duplicates).

### Web UI & API (v0.2)

- **FastAPI** (`api/server.py`, domain routers added in **1.0.12**) — runs, investigation, duplicates, restructure, archive-peek, scene renames, decisions, explorer, jobs + WebSocket.
- **React/Vite UI** (`ui/`) — Dashboard, Scan, Investigation, Duplicates, Restructure, Archives, Scene renames tabs.
- **Features** — Open in Explorer, duplicate keeper export to `approved_{stamp}.json`, scan trigger with live progress.
- **Launchers** — `start-ui.ps1`, `start-api.ps1`, `start-tauri.ps1` (quoted paths, prerequisite checks).

### Desktop packaging

- **Tauri 2 shell** — spawns API on launch; kills on exit.
- **PyInstaller sidecars** — `api-server` + `audiotheca-engine` exes in `ui/src-tauri/binaries/`; build via `scripts/build_sidecars.py`.
- **Docs** — [Quick User Guide](USER_GUIDE.md), [Tauri Build](TAURI_BUILD.md).

## 9.7.1

- Staged live pre-flight summary before Phase 3 restructure moves.
- Scene rename plan always written; apply gated by `SCENE_AUTO_RENAME`.
- Scene renames always item-by-item on live runs; skip weak names and `MISSING_PART01`.
- Listing-artifact fix for 7-Zip timestamps in inferred product names (`strip_listing_artifact`).
- `gen_archive_delete_candidates.py` for redundant `MATCHES_EXTRACTED_FOLDER` archives.

## 9.7.0

- **Archive peek integrated** — Phases 1.6–1.8 list `.zip`/`.rar`/`.7z` contents via 7-Zip without extracting; writes `Archive_Peek_*.csv`.
- **Scene-hash intelligence** — Peeks multipart archives inside numeric release folders; `Scene_Archive_Peek_*.csv` + `Multipart_Archive_Diagnostic_*.csv` (missing part01, gaps, corrupt part01 — e.g. `287901`).
- **Scene auto-rename** — Infers product title from archive listing; `Scene_Rename_Plan_*.csv`; live rename when `SCENE_AUTO_RENAME = True` (respects `DRY_RUN`).
- **Progress ETA** — Each phase prints `elapsed` + `ETA` per category/section/group; scan uses tqdm bar with remaining time.
- **Modules** — `archive_peek.py`, `progress.py`; standalone `peek_archives.py` CLI for re-peeking old CSVs.

## 9.6.1

- `largest_files` stores relative paths for correct nested content-hash checks.
- `move_and_merge` returns `False` on collisions; child failures propagate.
- `vendor_db.py` duplicate dict keys removed (Celemony, Voxengo, Melodyne, Kush).
- Scan worker failures → `Scan_Failures_*.csv`.
- `tests/test_pure.py` — unit tests for core helpers.

## 9.6.0

- Initial documented release: scan cache, investigation buckets, coexistence detection, strict dedupe.
