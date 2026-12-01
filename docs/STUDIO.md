# Studio

Studio is Audiotheca's built-in digital audio workstation. It runs in the browser, in the Docker/Unraid web UI and in the desktop app, and keeps everything on your device: sessions save to browser storage as you work, and **Save project file** writes a portable `.audiotheca` file with the audio inside.

## Views

| View | What it is for |
| --- | --- |
| **Arrange** (1) | The timeline: tracks, clips, the ruler, markers, loop range and automation lanes, with the track and clip inspector on the right |
| **Mix** (2) | Channel strips for every track and bus plus the master: inserts, sends, output, pan, fader, meters, mute, solo, phase and automation mode |
| **Room** (3) | The 3D listening room. Tracks set to 3D panning are speakers you can place, on desktop or in a WebXR headset |

## Tracks, clips and sources

A **source** is a piece of audio (an imported file, a library file, a recording, or a built-in demo voice). A **clip** plays part of a source at a place on the timeline. An **audio track** holds clips; a **bus** has no clips and is fed by sends and by other tracks' outputs.

- **Import audio**, drop files onto a track, or add from the library search. New files land at the playhead.
- **Add track** and **Add bus** create empty tracks. Double-click a track name to rename it.

## Editing

| Action | How |
| --- | --- |
| Move | Drag a clip. Drag up or down to move it to another audio track. Hold Alt to ignore the grid |
| Trim | Drag a clip's left or right edge, or use **Trim in** and **Trim out** in the inspector |
| Fade | Drag the small handles at the clip's top corners, or the **Fade in/out** sliders; pick the shape (equal power, linear, exponential, S-curve) |
| Clip gain | Drag the bar at the bottom of a clip up or down, or use **Clip gain** |
| Split | **S** splits the selected clips (or the clip under the playhead on the selected track) |
| Copy, cut, paste, duplicate | Ctrl+C, Ctrl+X, Ctrl+V (at the playhead, onto the selected track), Ctrl+D |
| Crossfade | **F** crossfades touching or overlapping clips; touching clips are extended into each other |
| Nudge | ← and → move the selection by one grid step |
| Select | Click a clip; Shift- or Ctrl-click adds to the selection; Ctrl+A selects the track's clips |

**Edit modes:** *Grid* snaps moves and trims to the grid size; *Slip* moves freely; *Shuffle* closes the gap when you delete and pushes later clips along when you paste.

**Undo** keeps 200 steps. A drag, a fader move or a slider gesture is one step.

## Time

The ruler shows Bars|Beats or Min:Sec. Set **Tempo** and **Meter** in the transport bar. Click the ruler to move the playhead (←/→ when it has focus), Shift-drag it to set the loop range, **L** turns looping on, **M** adds a marker (click a marker to jump to it, double-click to rename, Alt-click to remove).

## Mixing

Signal flow on every strip, after the design of [SoundCraft](https://github.com/storytold/soundcraft)'s mix engine:

```
clips (clip gain, fades) → phase → inserts → pre-fader sends → fader → mute → pan → post-fader sends → output (bus or master)
```

- **Solo** keeps a soloed track's busses open (implicit solo), so its reverb return stays audible. Mute always wins.
- **Routing** never allows a loop: a bus cannot feed itself through other busses.
- **Pan** is stereo by default. Tick *Place in the 3D listening room* to pan a track binaurally by its speaker position instead.

### Effects

Add up to ten inserts per strip. Click an insert's name to edit it; ● bypasses, ↑ reorders, × removes.

| Effect | Controls |
| --- | --- |
| EQ (5-band) | High-pass, low shelf, mid bell (freq, gain, Q), high shelf |
| Compressor | Threshold, ratio, attack, release, knee, makeup |
| Gate | Threshold, range, release |
| Limiter | Input gain, ceiling (a hard ceiling follows the limiter), release |
| Reverb | Decay, pre-delay, tone, mix |
| Delay | Time or tempo sync (1/16 to 2 bars), feedback, tone, mix |
| Chorus | Rate, depth, delay, mix |
| Saturation | Drive, output, mix |
| Gain / utility | Gain |

Each effect has built-in presets; **Save preset** keeps your own in this browser.

## Automation

Press **A** on a track header to show its automation lane and pick the parameter: volume, pan, mute, each send, or any effect parameter (except the few that rebuild a buffer, such as reverb decay).

- Click the lane to add a point, drag a point to move it, Alt-click or double-click to delete it, **Clear** empties the lane.
- **Off** ignores automation, **Read** plays it. With a lane playing, moving that control while stopped edits the point at the playhead.
- **Touch** records while you hold a control during playback, then returns to the lane. **Latch** keeps writing the last value until playback stops. **Write** records volume and pan for the whole pass.

## Recording

Arm a track with **R** in its header (or select an audio track) and press **● Record** (or **R**). Choose the input, a one-bar count-in and input monitoring in the **Recording** panel. The take lands at the playhead on the first armed track, shifted back by the output latency the browser reports. Use headphones when monitoring.

Browsers only allow microphones on HTTPS or `localhost`. When Studio is opened over plain HTTP on a LAN address (for example a NAS), recording is unavailable; everything else works.

## Bouncing

**Export stereo WAV** renders a quick 16-bit, 44.1 kHz mix. **Bounce mix or stems…** offers:

- WAV 16/24-bit or 32-bit float, or FLAC 16/24-bit, at 44.1, 48 or 96 kHz
- The whole session or the loop range, with a 0–6 s tail for reverbs and delays
- Normalisation to -1 dBFS peak or to -14, -16 or -23 LUFS (LUFS targets never push the true peak above -1 dBTP)
- TPDF dither for 16-bit files
- **Stems**: one file per audio track, each with the busses it feeds, zipped

Each bounce reports integrated loudness (ITU-R BS.1770), sample peak and true peak. Bounces render offline with the same engine you hear, so they match playback; 3D tracks are rendered with equal-power panning.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| Space | Play / pause |
| Enter, Home / End | Return to start / go to end |
| R | Record |
| L / K | Loop / metronome |
| S / F / M | Split / crossfade / marker |
| Delete | Delete selected clips |
| Ctrl+C, X, V, D | Copy, cut, paste, duplicate |
| Ctrl+Z, Shift+Ctrl+Z | Undo, redo |
| ← → / ↑ ↓ | Nudge / previous or next track |
| + − , Ctrl+wheel | Zoom |
| 1 2 3 | Arrange, Mix, Room |

## Files and compatibility

- Sessions from earlier versions (one clip per track) open and convert automatically, in browser storage and in project files.
- `.audiotheca` files now hold version 2 sessions: the JSON session followed by each source's audio bytes. Every value is checked and clamped when a file is opened.

## How it is built

The code lives in `ui/src/studio/` (no React) and `ui/src/components/studio/` (the views):

| Module | Role |
| --- | --- |
| `model.ts` | The session document: tracks, clips, sources, mixer state, tempo, markers, loop |
| `edit.ts` | Clip editing operations (pure functions) |
| `automation.ts` | Lane values, parameter catalog and write passes |
| `history.ts` | Snapshot undo with one step per gesture |
| `engine.ts` | The Web Audio mix graph, used for both realtime playback (`Transport`) and offline bounces (`renderSession`) |
| `dsp.ts`, `effects.ts` | Effect implementations and their parameter catalog and presets |
| `recorder.ts` | Input capture to uncompressed PCM |
| `encode.ts`, `loudness.ts` | WAV, FLAC and ZIP writers; BS.1770 loudness and true peak |
| `validate.ts`, `projectFile.ts`, `store.ts` | Session checks, portable files and browser storage |

The layering (document, engine and commands independent of the UI), the session shape (tracks with clips, mixer state and automation in one plain-data document, audio held apart) and the strip signal order follow the design of [SoundCraft](https://github.com/storytold/soundcraft) (MIT OR Apache-2.0). No SoundCraft code is included; it is written in Rust for a native engine, while Studio uses Web Audio so it works wherever the web UI does.

### Not yet included

MIDI tracks and instruments, third-party plugins (VST3, CLAP, AU), time-stretching, comping lanes and video. Third-party plugins would need a native engine in the desktop app.
