# Studio

Studio is Audiotheca's built-in digital audio workstation. It runs in the browser, in the Docker/Unraid web UI and in the desktop app. Studio autosaves locally as you work. Use **Save** to write to the active file or server account project (see [Project files](#project-files)).

## Views

| View | What it is for |
| --- | --- |
| **Arrange** (1) | The timeline: tracks, clips, the ruler, markers, loop range, take lanes, automation lanes (including the master's) and the video, with the piano roll under it and the track and clip inspector on the right |
| **Mix** (2) | Channel strips for every track and bus plus the master: inserts, sends, output, pan, fader, meters, mute, solo, phase and automation mode |
| **Room** (3) | The 3D listening room. Tracks set to 3D panning are speakers you can place, on desktop or in a WebXR headset |

### Workspace layouts

Open **Layouts** to choose Default, Tracking, Editing, Mixing, Mastering, Sound design, Podcast, or Live. Each view remembers its current arrangement. Name and save a layout to recall the same view, panel positions, and sizes later on this device.

- Drag a panel title onto a dock or another panel to place it above that panel. Use the panel's dock selector to move it with a keyboard.
- Drag the handle below a panel to resize it. With the handle focused, use ↑ or ↓ to adjust its height, Home or End to set the limits, and Delete to restore automatic height. Double-clicking the handle also restores automatic height.
- Fold a panel at its header or use **Show panels** in **Layouts** to hide and restore it.
- Use **Markers** to add a cue at the playhead, jump to it, rename it, or remove it. **Meters** shows the master or a selected channel. **History** lists recent project edits and offers undo and redo.

### Room gear and venues

Choose the control room, live stage, outdoor festival, club, rehearsal room, or broadcast theater from **Venue** or the picture strip below it. In a headset, use the arrows under the sample shelf to change venue without leaving VR. Each venue has its own lighting. While the mix plays, stage lights, video walls and LED trim follow its level, unless your system asks for reduced motion. Each source speaker stands on the floor with a marker, and the rings around the mix position are 1, 2 and 3 metres out, so you can read a source's direction and distance at a glance. On desktop, drag empty space to look around the mix position and double-click to reset the view. Use **Walk room** and the movement keys on desktop. Set **Walk pace** to Gentle for slower movement and choose seated or standing **Desktop eye height**. WebXR headsets use head tracking and, when enabled, controller thumbsticks to move and snap turn. **Return to entry** restores the venue's entrance position.

The classic tracking desk, in-line studio console, and digital desk share the project's mixer. Select a channel before adjusting its gain or installing EQ, compression, and reverb in the rack. The console layouts are original designs drawn from different generations of studio hardware. The desk, the rack, the instrument and the 3D DJ booth take their finish from the gear skins under **Environment → Workspace setup → Theme studio → Gear**: pick a console, rack, keys, meter, deck, mixer or pad skin there, or a rig theme, and the room follows. Skinned surfaces carry the skin's shading and material: brushed metal, hammered enamel, wood grain, tweed, gloss, grooved platters with strobe dots, and lined fader caps. **Plain** keeps the room's own colours.

Select **Virtual instrument** to play with a mouse, keyboard or VR controller. **Connect MIDI controller** lets a wired keyboard play the same instrument. **Record room instrument** writes the performance to a MIDI track in Arrange. For Sampler and Granular, choose audio already in the session, including audio brought in from the library.

### Audio devices and speaker routing

1. Open **Audio setup**. Select the playback and capture devices. If the browser hides device names, use **Authorize audio devices** and apply the settings. Each Studio audio context plays to one endpoint at a time. The channel limit in the panel comes from that endpoint.
2. Choose a speaker layout or name custom speakers and assign their output slots. **Preview the draft signal path** shows the source and physical output number for each speaker. Apply the patch before playback. A direct bus assignment takes that bus out of its downstream mix path for live monitoring. The normal project mix is used when exporting.
3. Select **Check speakers offline** to verify placement and silence on unused outputs. To verify cables and speaker positions, pause the mix, lower the monitor level, and use **Test** on each assigned output. The offline check does not send sound to the interface.
4. For D/A and A/D together, connect one line output to one line input with hardware direct monitoring off. Select that capture device and output channel before choosing **Run live loopback**. The return shows gain, polarity, correlation, and clipping. The synchronized timing estimate includes software buffers. With a separately recorded file, the reported offset includes the recording lead-in.

Use **Device profiles** to save named playback and capture selections and speaker maps in this browser. Load a profile, check that its sources are available, then apply routing. If a device disappears, reconnect it and refresh, or use the system default recovery controls. If a project lacks a routed bus, choose a source from the current project or restore system stereo.

On Windows, a Babyface Pro exposes WDM endpoints such as **Speakers (RME Babyface Pro)** and the analog or ADAT pairs. The RME driver and Windows speaker configuration determine the available multichannel width. Route the playback channels to the desired physical outputs in TotalMix. Audiotheca uses the browser or WebView output path and the capture endpoint it supplies. Native ASIO is outside this path. [RME Babyface Pro manual](https://rme-audio.de/downloads/bface_pro_e.pdf)

## Tracks, clips and sources

A **source** is a piece of audio (an imported file, a library file, a recording, or a built-in demo voice). A **clip** plays part of a source at a place on the timeline. An **audio track** holds audio clips; a **MIDI track** holds MIDI clips and plays them on its built-in instrument; a **bus** has no clips and is fed by sends and by other tracks' outputs.

- **Import audio**, drop files onto a track, or add from the library search. New files land at the playhead. MIDI files (`.mid`) dropped or imported the same way become MIDI tracks, one per part.
- **Add track**, **Add MIDI track** and **Add bus** create new tracks. Double-click a track name to rename it.
- The Studio fills the window. With **Track height** on **Fit to window** (the default), the timeline reaches the bottom of the window and every track shares its height, so all tracks stay in view; rows grow when the window grows and switch to a one-line header when there are many tracks. The mixer works the same way: channel strips share the window's width and the faders lengthen or shorten with its height. For more room, shrink the sidebar to icons (`Ctrl+\` / `Cmd+\`, or the tab on its edge) or hide it completely with the sidebar button at the start of the top bar (`Ctrl+Shift+\` / `Cmd+Shift+\`); the same button brings it back.
- Set **Track height** to Compact, Standard, Large, or Expanded instead for a fixed row height; the timeline then scrolls when the tracks don't fit. Clear **Show waveforms** to keep audio clips and editing controls visible without drawing their waveforms. Both settings are remembered in this browser.
- Drag the bottom edge of a track's header to make that track any height you like (hold Shift to size every track together; double-click the edge to go back to the **Track height** setting, or focus it and use the up and down arrow keys). Sized tracks keep their height in Fit to window, and the other tracks share what is left. The height is saved with the project and each resize is one undo step. Picking a new **Track height** applies it to every track again.
- Right-click anything in the Studio for its menu: a clip (cut, copy, paste, duplicate, linked copy, delete, split here, mute, reverse, rename, clip gain, fades, loop, sampler, bounce), a track header (rename, color, track height, mute, solo, arm, automation, takes, add, duplicate, move up or down, delete), empty lane space (paste here, new MIDI clip, marker, insert a bar), the ruler (playhead, markers, loop start and end, insert or remove a bar, ruler units, zoom), a marker (go to, rename, loop to the next marker, delete), the master row, and a mixer channel strip (rename, color, mute, solo, phase, reset volume or pan, 3D panning, output, inserts, duplicate, move, delete). Right-clicking a clip outside the selection selects it first. Shift+F10 or the Menu key opens the same menu from the keyboard.

## MIDI and instruments

The preset menu includes 30 modeled voices across keys, strings, winds, brass, percussion and synthesizers. Search by name, family, or variant. **Close** and **Live** distinguish each modeled voice's two variants. **Preview instrument** plays a short phrase through the Studio monitor without adding notes to the session. Sampler and Granular need a loaded sample for preview.

**Add MIDI track** creates an instrument track with an empty four-bar clip and opens it in the **piano roll** under the timeline. Double-click an empty part of a MIDI track to add a one-bar clip; double-click a MIDI clip to edit it. MIDI clips move, trim, split, copy and duplicate exactly like audio clips.

In the piano roll:

- Click the grid to add a note one grid step long and drag to set its length. Drag a note to move it in time and pitch, drag its right edge to resize it, Alt-click or double-click to delete it. Shift-click adds to the selection.
- ↑ ↓ transpose the selection (Shift for an octave), ← → nudge it by a grid step, **Q** quantizes, Delete removes, Ctrl+A selects all. The buttons do the same with the mouse.
- Drag a bar in the velocity lane, or use the **Velocity** slider, to set how hard notes play.
- Click a key on the left to hear its note. **Export .mid** saves the clip as a Standard MIDI File.

Each MIDI track plays one built-in instrument, set in the inspector: a two-oscillator synth (wave, detune, ADSR, resonant low-pass filter with its own envelope) with presets such as Soft keys, Warm pad, Sub bass, Saw bass, Pluck, Square lead and Organ, a synthesized **drum kit** on the General MIDI drum notes (36 kick, 38 snare, 39 clap, 42/46 hats, toms, crash, ride), a **sampler** or a **granular** instrument. The instrument feeds the track's channel strip, so inserts, sends and automation work as on audio tracks.

**Sampler and granular:** these two play audio from the session. Pick a **Sample** under the instrument preset, or select any audio clip and press **Play on a sampler**, which adds a MIDI track whose sampler starts where the clip does. The sampler plays the sample at each note's pitch against its **Root note**, from a **Start** point, optionally looped, with attack and release. The granular instrument builds a cloud of short overlapping grains from around a **Position** in the sample, with **Spray** (how far grains wander), **Grain size**, **Density**, **Pitch jitter** and **Stereo width**. Grains are seeded, so a bounce sounds the same every time. Switching between sample presets keeps the chosen sample.

### Step sequencer

Open **Step sequencer** (or the **Beats and sequencing** layout). Select a MIDI clip and press **Add a drum pattern** or **Add a melodic pattern**, or start a one-bar pattern clip at the playhead. Each row is one note; click a step to switch it on. The pattern loops over the clip, follows the tempo map, and plays alongside any notes already in the clip, so it stays editable.

- **Steps are** sets the step length (1/4 to 1/32, with triplets), **Steps** the pattern length (up to 64), **Swing** pushes every second step late. **Starter beats** fills a drum pattern with four on the floor, backbeat, breakbeat, trap, boom bap, two-step, dembow or bossa.
- Each step has a velocity, a **probability**, a **condition** (always, first pass, not first pass, if the previous step played or not, or pass A of every B), **ratchets** (up to 8 hits in the step, with a rising or falling velocity), a **nudge** off the grid, a **gate** length (longer than a step ties into the next ones) and a **pitch offset** for melodic lanes. Shift-click or right-click a step to edit it; pick a lane above the grid to see that setting as bars, and use the mouse wheel on a step to change it.
- Click a row's name to set it up: its own number of steps (rows of different lengths make polymeters), name, shift left or right, Euclidean fill, random hits, or remove it. **M** and **S** mute and solo rows.
- **Reroll chances** gives probability steps new dice; the same dice play every time, so a bounce matches what you heard. **To notes** writes the pattern into the clip as notes for the piano roll; **Turn the notes into steps** goes the other way.

### MIDI effects

A MIDI track's inspector has a chain of **MIDI effects** that change notes as they play, before the instrument. The clips keep what you wrote, the effects can be reordered, switched off or randomized, and bounces, **Export .mid** and instrument-plugin renders include them.

- **Arpeggiator**: up, down, up and down, down and up, with repeated ends, as played, random, random walk, chord, converge, diverge, thumb and pinky; rate from 1/1 to 1/64 with dotted and triplet values; 1 to 4 octaves; gate, swing, steps before it restarts, accents and fixed velocity. It also runs live from a MIDI keyboard.
- **Chord**: 27 chord shapes or diatonic triads, sevenths and ninths in a chosen key and scale, with inversion, spread, strum (up, down or alternating) and velocity fall.
- **Scale lock**: 23 scales on any root; out-of-key notes move to the nearest, up or down, are removed, or the white keys play the scale.
- **Follow chord track**: fits notes to the chord at each moment (chord tones, chord scale, root only for bass) or transposes them with each root.
- **Groove**, **Humanize** (seeded), **Velocity** (scale, offset, compress, range), **Transpose** (with a note range), **Note echo** (beat-synced repeats with fade and pitch steps), **Random** (drop notes, pitch and octave jumps, seeded) and **Note length** (scale, fixed beats or legato).

**Grooves:** the groove menu has swing at 54 to 75% for eighths and sixteenths, a triplet shuffle, laid-back and pushed feels and more. **Extract groove from the selected clip** measures the timing and accents of a MIDI clip, or of the hits in an audio clip, into a groove of your own that is saved with the project. Use a groove in a **Groove** MIDI effect, or **Apply to the clip's notes** to move them for good.

### Chord track

The **Chord track** panel holds chords along the timeline: add one at a bar, set its root, chord (27 qualities) and bass note, or **Write a progression** in any key (pop, doo-wop, ii–V–I, canon, Andalusian, 12-bar blues, neo soul and more). **Chords from the selected clip** names the chords a MIDI clip plays. **Make a part from the chords** adds a MIDI track playing block chords, a pad, stabs, an arpeggio or a bass line. Tracks with the **Follow chord track** effect move their notes to fit.

### Randomize and mutate

**Randomize** gives an instrument, an insert effect or a MIDI effect new random settings; **Mutate** nudges every setting a little. Levels and mix stay where they are, and each press is one undo step.

### More instruments

Five more built-in instruments sit beside the synth, sampler and granular:

- **Wavetable**: morphs through a table of waveforms (nine built-in tables, or frames cut from a session sample) with a position that can sweep or follow an LFO, unison voices with detune, and stereo width.
- **FM**: four operators in 9 routings (algorithms), each with its own ratio, level and envelope, and velocity to brightness.
- **Duo FM**: two operators that modulate each other (cross-mod), with a noise mix and a stereo width control.
- **Noise**: eight noise colors (white, pink, brown, blue, violet, velvet, crackle and sample-and-hold) through a key-tracked filter and an optional pitched resonator, for hats, wind, breaths and drones.
- **Vocal**: a vocal tract with tongue height, tongue front and lip controls that bend the formants, so the vowel moves as you play.

Every instrument shares the same parameter names for pitch, tone and envelope, so an automation lane or a MIDI mapping for pitch, cutoff or release keeps working when you change the instrument. The granular instrument has speed, size, pitch, transpose, smoothness and regularity controls, and the sampler has start, end and slices.

### Per-note expression

Each note can carry its own **bend** (up to ±48 semitones), **pressure** and **timbre** curves. In the piano roll, switch the lower lane from **Velocity** to one of them and draw the curve for the selected notes, or press a shape (scoop, fall, bend up a tone, vibrato, swell, fade, open, close). Bends show over the notes in the grid. Notes recorded from a per-note expressive (MPE) controller keep their bend, pressure and timbre (CC 74); a normal keyboard's pitch wheel bends ±2 semitones.

### Score

The **Score** panel shows the selected MIDI clip as a grand staff with its key (guessed, or chosen), a grid to read rhythms at, and split point between the staves. **Export MusicXML** opens in notation programs, **Export SVG** and **Print** save the page, and clicking a bar moves the playhead there.

### Clip settings for MIDI

MIDI clips have their own **Clip pan** and **Clip transpose** in the inspector, on top of the clip gain, so the same part can sit in two places or two keys. An automation lane's **Range** button sets the lowest and highest value the lane can reach; existing points are rescaled into the new range.

**Play from the keyboard:** tick it on an audio clip in the inspector and a MIDI keyboard plays that clip's window like a sampler, pitched from middle C.

### Texture field

The **Texture field** panel (in the **Sound design** layout) is a square of sound nodes (tones, voices, grains from a session sample, and noise). Nearby nodes bend each other's pitch and level: the closer they are, the stronger. Drag nodes, click one to switch it off, **Freeze** stops them drifting, **Randomize** starts a new field from a new seed, and a key and scale keep the tones in tune. **Preview** plays it, **Add to timeline** renders it to a new track. The same seed renders the same field again.

### Sample kits

The **Sample kits** panel slices the selected audio clip at its hits (with a sensitivity), into equal parts, or on the beat grid, with slice points moved to zero crossings. **Split clip at slices** cuts the clip on the timeline, and **Slice sampler track** makes a MIDI track that plays one slice per key. Slices, or any project sounds, go into a kit of pads with names and loop points, and **Export kit** writes a ZIP in one of these layouts: an SFZ instrument, a Decent Sampler preset, a plain WAV folder, numbered drum folders, single-file sample chains, or the sample rate, bit depth and channel count that common hardware samplers load without converting.

**MIDI keyboards:** press **Connect MIDI keyboard** in the Recording panel (Chrome, Edge, Firefox and the desktop app; Safari has no Web MIDI). Notes play on the armed MIDI track, or the selected one. Record onto an armed MIDI track with **● Record**; notes recorded while looping are merged into one clip.

## Editing

| Action | How |
| --- | --- |
| Move | Drag a clip. Drag up or down to move it to another audio track. Hold Alt to ignore the grid |
| Trim | Drag a clip's left or right edge, or use **Trim in** and **Trim out** in the inspector |
| Fade | Drag the small handles at the clip's top corners, or the **Fade in/out** sliders; pick the shape (equal power, linear, exponential, S-curve) |
| Clip gain | Drag the bar at the bottom of a clip up or down, or use **Clip gain** |
| Split | **S** splits the selected clips (or the clip under the playhead on the selected track) |
| Copy, cut, paste, duplicate | Ctrl+C, Ctrl+X, Ctrl+V (at the playhead, onto the selected track), Ctrl+D |
| Linked copy | Ctrl+Shift+D or **Linked copy** in the clip inspector. Linked clips share their contents: editing the notes, gain, fades, trim, direction or audio of one changes all of them, while each keeps its own place on the timeline. They show ⧉ and a dashed border. **Unlink** makes a clip independent again; splitting, duplicating or pasting a linked clip gives independent clips |
| Reverse | Tick **Reverse** in the clip inspector (or "Reverse clips" in the command palette) to play an audio clip backwards. Nothing is rendered, so it can be turned off at any time |
| Insert or remove time | From the command palette (Ctrl+K): *Insert a bar at the playhead* opens one bar of space on every track; *Remove the loop range* deletes that span (or the bar under the playhead when the loop is off) from every track and closes the gap. Clips are split at the edges, and markers and automation move with them |
| Crossfade | **F** crossfades touching or overlapping clips; touching clips are extended into each other |
| Nudge | ← and → move the selection by one grid step |
| Select | Click a clip; Shift- or Ctrl-click adds to the selection; Ctrl+A selects the track's clips |

**Edit modes:** *Grid* snaps moves and trims to the grid size; *Slip* moves freely; *Shuffle* closes the gap when you delete and pushes later clips along when you paste.

**Undo** keeps 200 steps. A drag, a fader move or a slider gesture is one step.

**Session map:** the strip above the timeline shows the whole session, with the visible part outlined. Click or drag in it to jump there; with it focused, ← and → scroll and Home goes back to the start.

**Bounce in place:** **Bounce in place** in the track inspector (or "Bounce track in place" in the command palette) renders a track, with its instrument, inserts, fader, pan and the busses it sends to, onto a new audio track below it, and mutes the original so you can still go back and edit it. Use it to free up the computer on heavy MIDI or effect tracks, or to edit an instrument part as audio.

### Clip envelopes

Open **Volume envelope** in the clip inspector to shape a clip's volume. Click to add a point, drag it to move it, Alt-click (or focus it and press Delete) to remove it; with a point focused, ↑ ↓ change its level and ← → move it. Pick each point's **Curve to next point**: linear, ease in, ease out, S-curve or hold (a step). The dashed middle line is unity gain and the top is +6 dB. The envelope follows the sound, so trimming the clip leaves it in place, and it is drawn on the clip in the timeline. On a MIDI clip the envelope scales the velocity of each note.

### Choke

Tick **Choke** in the track inspector to make each clip stop as soon as the next one on the track starts, fading out over the **Choke fade** time, like an open hi-hat cut off by a closed one. On a MIDI track choke makes the instrument monophonic: each note ends when a later note begins (notes that start together still sound as a chord).

### Warp markers

Open **Warp markers** in the clip inspector to fit audio to the beat without changing its pitch. Click the waveform to pin a moment of the original audio, then drag the handle below it to where that moment should land (with *Snap markers to beats*, the arrow keys move a handle by a beat). **Detect transients** adds a marker at each attack, and **Quantize to beats** moves every marker to the nearest beat. **Apply warp** renders the stretched audio, each stretch between markers done with the same WSOLA stretch as Time and pitch; the original is kept, so you can warp again or press **Remove warp**. A pitch shift set in Time and pitch is kept when you warp.

### Clip scripts

Open **Clip script** in the clip inspector to reshape a clip's audio with a few lines of arithmetic. Each line is `name = expression` and the last line gives every output sample; variables keep their value from one sample to the next, so `lp = lp + (x - lp) * 0.06` is a low-pass filter. Scripts read `x` (this channel's sample), `left`, `right`, `t` (seconds), `i`, `ch`, `len`, `rate` and `beat` (one beat at the session tempo), use `+ - * / % ^`, comparisons, `&& ||` and `? :`, and call `sin cos tan abs min max floor ceil round fract sqrt exp log pow tanh sign clamp mix noise` and `input(seconds)`, which reads the audio at any moment (that is how stutters, reverses and speed changes work). A line setting `length` sets the output length in seconds. Start from an example (tremolo, bitcrush, low-pass, stutter, reversed beats, tape stop, half speed, ring modulator, beat gate, wide stereo).

Mistakes are shown with their line number as you type. **Run script** (Ctrl+Enter) renders the result in the background and points the clip at it; the audio before the script is kept, so **Remove script** goes back to it, and a script can run on the result of another. Scripts are saved with the session. They can only do arithmetic on the audio, with no access to the page, files or the network, so opening a session from someone else is safe; a script that runs longer than 30 seconds is stopped.

### Time and pitch

Open **Time and pitch** in the clip inspector to change a clip's **Speed** (25% to 400%) without changing its pitch, or its **Pitch** (±12 semitones) without changing its length. Type the source's tempo and press **Match** to fit it to the session tempo. **Apply** renders a new copy of the audio (WSOLA time-stretching, then resampling for pitch); the original is kept, so **Reset** or another setting always starts again from the original rather than stretching a stretch.

### Plugins (desktop app)

In the desktop app, clips can go through third-party **VST3**, **CLAP** and **LV2** plugins (and **Audio Units** on macOS). Open **Plugins** in the clip inspector and press **Scan for plugins**; Audiotheca looks in each format's standard folders (for CLAP, also the folders in `CLAP_PATH`). A plugin that crashes during a scan is skipped on the next one.

- **Audio clips:** add effects to the chain, put them in order, bypass any of them, and press **Render plugins**. The clip then plays the rendered audio. The original is kept, so **Remove plugins** goes back to it, and **Render again** after a change always starts from the original rather than stacking chains.
- **MIDI clips:** choose an instrument first, then any effects, and press **Render to audio**. The notes are played through the chain onto a new audio track under the MIDI track, and the MIDI clip is muted. The notes and the chain are kept with the audio, so it can be rendered again with other settings.
- **Whole tracks:** open **Track plugins** in the track inspector, build an effect chain and press **Bounce through plugins**. Like **Bounce in place**, the track is rendered onto a new track under it and muted, then the audio goes through the chain. The new clip keeps the chain, so its clip inspector can change it, render again or remove it (which leaves the plain bounce).
- **Edit** opens the plugin's own window. Close it to keep its settings; they are stored with the chain.

Plugins render offline at the session's sample rate, with the session tempo at the clip and a two-second tail (longer when a plugin reports a longer one); latency the plugins report is removed so the result lines up with the original. Chains and plugin settings are saved in the project, and so is the rendered audio, so a project still plays on a computer, browser or server that does not have the plugins. Re-rendering needs the plugins installed.

Plugins run in a separate program (`audiotheca-plugin-host`), so a plugin that crashes stops that program and the render reports an error; Studio keeps running and the next render starts the host again. The web UI (Docker, Unraid, browsers) cannot load plugins and shows why in the Plugins panel.

### Comping

Recording over audio that is already on a track keeps the earlier audio as a take. Recording with the loop on keeps every pass through the loop as its own take; the last full pass becomes the comp. Press **T** on the track header to show the take lanes, then:

- Drag across a take to use that range in the comp. Short fades are added where pieces meet so edits do not click.
- Click a take's audio to use that whole region, or press **Use** to use the whole take.
- The parts of each take that the comp plays are highlighted. **×** deletes a take.

The comp is ordinary clips on the track, so you can keep editing it with every other tool.

## Time

The ruler shows Bars|Beats or Min:Sec. Set **Tempo** and **Meter** in the transport bar. For a song that changes speed or meter, open **Tempo changes** under the timeline and press **Add change at the playhead**; each change starts at a bar line and has its own tempo and meter, and shows on the ruler as ♩ with the tempo and meter. Clips keep their place in time, while the grid, snapping, bar numbers, ruler, metronome and count-in follow the changes. Tick **Ramp** on a change to glide from the previous tempo to it over the bars before it; step patterns, MIDI effects and MIDI clock out follow the ramp. Tempo-synced delays use the starting tempo. Click the ruler to move the playhead (←/→ when it has focus), Shift-drag it to set the loop range, **L** turns looping on, **M** adds a marker (click a marker to jump to it, double-click to rename, Alt-click to remove).

## Mixing

Signal flow on every strip:

```
clips (clip gain, fades) → phase → inserts → pre-fader sends → fader → mute → pan → post-fader sends → output (bus or master)
```

- **Solo** keeps a soloed track's busses open (implicit solo), so its reverb return stays audible. Mute always wins.
- **Routing** never allows a loop: a bus cannot feed itself through other busses.
- **Pan** is stereo by default. Tick *Place in the 3D listening room* to pan a track binaurally by its speaker position instead.
- **Arrange strips** above the mixer groups strips, stacks them in rows and moves them around. In arrange mode each block has buttons to move it left, right, up or down a row, **Join** it with the block to its right, **Split** a group back into single strips, name it, and switch it to compact strips (fader, meter, mute and solo only, so more faders fit). Drag a block or group by its ⠿ handle to any gap, onto another group to join it, or onto **Drop here for a new row**. Named groups can be folded to a header with ▾. In arrange mode a group can also take a **colour**, a set **width** (drag the bar on its right edge, or focus it and use the left and right arrow keys; double-click or Home returns to automatic width), and a **Fader**. A group fader is one fader with **M** and **S** in the group's header: it scales every strip in the group after the strip's own fader, so the strips keep their balance, their own automation still plays and post-fader sends follow. Group mute and solo act like muting or soloing every member; a member's own mute still wins. A folded group keeps its M, S and level in view. A group fader can be automated: it has its own automation mode under the fader, and its own row under the tracks in the timeline (**A** opens the lane) for **Volume** and **Mute**. Touch, latch and write record fader moves as they do on a track, and the lanes play in bounces and stems. It also appears under **MIDI controller mappings** as **Group** and its name, so a controller fader or button can learn the group fader or the group mute. Taking the fader off a group removes its automation. A group does not route audio (use a bus when the strips need shared inserts). The layout saves with the project and undoes like any mixer edit; **Reset layout** returns to one row in track order.
- **Soft clip** on the master strip (on for new sessions) rounds off peaks above about -3 dBFS so the output never goes over 0 dBFS, in playback and in bounces. It leaves quieter material untouched. Sessions made before it existed open with it off, so they sound the same as before.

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
| Filter (sweepable) | Low-pass, high-pass or band-pass, cutoff, resonance, and an LFO that sweeps the cutoff (rate, depth in octaves) |
| Lo-fi (bit crusher) | Bits (2–16), tone, output, mix |
| Ring modulator | Frequency, mix |
| Resonator | Pitch, resonance, output, mix. Rings at the pitch and its first four harmonics |
| Wavefolder | Fold, output, mix |
| De-esser | Frequency, threshold, most reduction. A high shelf that dips only while sibilance is loud |
| Hum filter | Hum frequency (40 to 70 Hz), harmonics (1 to 8 notches), narrowness |
| Multiband compressor | Two crossovers, a threshold and gain per band (low, mid, high), shared ratio, attack and release |
| Phaser | Rate, depth in octaves, centre, resonance, mix |
| Flanger | Rate, depth, delay, feedback (negative for a hollow sound), mix |
| Tremolo / auto-pan | Mode, shape (smooth, square, ramp), rate, depth |
| Exciter | Above (frequency), drive, amount. Adds harmonics to the highs only |
| Stereo width | Width (0 is mono, 1 unchanged, 2 twice as wide), output |
| Effect builder | Your own effect: up to four lanes side by side, LFOs, four macros, mix and output (see below) |
| Dynamic EQ | Three bands, each with frequency, Q, static gain, threshold and a dynamic boost or cut that acts only when the band is loud; speed. Takes a sidechain |
| Spectral ducker | Ducks only the band (lowest to highest) where the sidechain key is busy, by up to the set amount |
| Convolution reverb | Your own impulse response or a built-in space (room, hall, plate, spring, chamber, cathedral); stretch, start trim, reverse, pre-delay, low and high cut, mix |
| Amp | Six models (clean, crunch, lead, high gain, bass, vintage combo), gain, bass, middle, treble, presence, master |
| Cabinet | Ten speakers (guitar and bass cabinets, radio, telephone, megaphone, laptop, TV) or your own impulse response; mic position and distance, output |
| Pedal | Overdrive, distortion, fuzz, octave fuzz or bit fuzz; drive, tone, level |
| Wah | Pedal position, auto (follows your playing) or LFO; sensitivity, rate, resonance |
| Tape | Drive, wow, flutter, head bump, high loss, hiss |
| Vocoder | 16 bands; carrier from a built-in synth (single, fifth, octave, major or minor chord), noise (whisper) or a sidechain track; formant shift, release, output |
| Pitch shifter | Semitones and cents, mix |
| Harmonizer | Two extra voices with their own intervals and levels, stereo spread |
| Widener | Pitch detune and delay between the sides |
| Formant shifter | Moves the formants and the pitch separately |
| Reverse echo | Plays the last window of audio backwards, with repeats |
| Grain freeze | Hold grabs a grain and plays it for as long as Hold stays on, with pitch and drift. Automate Hold to freeze chosen moments |
| Vowel tract | Five formant filters that morph between a, e, i, o and u, with throat size and resonance |
| Phase disperser | Up to 64 all-pass stages: plucks, squelches and laser zaps from a frequency and a pinch |
| Wavecycle bender | Splits the sound into single wavecycles at zero crossings and replays them at a new pitch, tilted, with a crossfade |
| Spring reverb | One to three springs with tension, decay, chirp and tone |
| Neural amp model | Plays a `.nam` capture of an amp, pedal or cabinet, with input and output gain, bass, middle and treble, level match and mix |

Each effect has built-in presets; **Save preset** keeps your own in this browser.

**Effect builder** makes a new effect out of the built-in ones and plays it live as one insert. Add it from **+ Insert…** and open it:

- **Lanes** run side by side and are mixed together, each with its own level, pan and mute. Put up to six effects in a lane; an empty lane passes the dry sound, so two lanes give parallel processing. Click an effect to change its settings, ← moves it earlier, × removes it.
- **LFOs** (up to eight) move any automatable control in any lane: pick the control, a shape (sine, triangle, square, saw or random steps), a rate from 0.01 to 40 Hz and a depth.
- **Macros**: four knobs, each linked to up to four controls with a range for each, so one knob can open a filter while it adds drive and reverb. Rename them; the names show on the knobs, in automation lanes and in MIDI learn. Macros, mix and output can be automated like any control. Controls that rebuild a curve or a buffer (drive, reverb decay, bits) follow a macro when the knob stops rather than while it moves.
- **Start from…** loads a starting point: Parallel crush, Wobble filter, Wide wash, New York compression, Stutter gate or Radio voice.

Save a builder with **Save preset** or **Save as rack** to use it on other strips.

**Sidechain, impulse responses and spans**. Under an insert's controls:

- **Sidechain key** (compressor, gate, ducker, dynamic EQ, vocoder carrier): pick the track whose sound drives the effect, such as a kick for pumping or a voice to duck music. Tracks that would make a loop are not offered.
- **Impulse response** (convolution reverb, cabinet): pick a source in the project or **Load IR…** a file up to 30 seconds long. It is saved with the project.
- **Runs only in these spans**: add one or more stretches of time; outside them the insert is bypassed.
- **A / B**: switch between two sets of settings; **Copy to B** copies the current one. **‹ ›** step through the presets and **Search presets** finds one by name.
- **Amp model** (neural amp model): pick a model in the project or **Load .nam…** a WaveNet or LSTM capture file. It is saved with the project. Studio says how heavy the model is to play live; a standard-size WaveNet takes a good share of one CPU core, so on a slower computer print the track or bake the block it is in. **Level match** brings the model to a steady level using the loudness stored in the file. Models are mono and are played at the session's sample rate: a model trained at another rate sounds slightly different. FiLM-conditioned, grouped and other newer layouts are refused with the reason.
- EQ-type inserts (EQ, dynamic EQ, multiband, filter, de-esser) show a **live spectrum** of what comes out of them, with peak hold, while the session plays.

**Effect racks** keep a whole insert chain. Press **Save as rack** under a strip's inserts and name it; the rack, with every effect's settings and bypass, then appears under **Effect racks** in every strip's **+ Insert…** list, marked ★. Choosing a rack adds its effects after the strip's own (up to ten inserts). A rack saved under an existing name replaces it, and **Remove a rack…** deletes one. Racks are kept in this browser. Built-in racks to start from: Vocal chain, Podcast voice, Lo-fi tape, Space echo, Master bus and Psychedelic guitar.

### Timeline blocks

The **Timeline blocks** panel (in the Mixing layout, or from Layouts) places effects, automation and sends on the timeline:

- **Effect block**: an effect that runs for the block's span on the track it sits under and every track above it, or on chosen tracks. Swap its effect, load a preset, give it a **Mix curve** (ramp, fall, rise and fall, dip, steps or wobble). A live trace shows its output while the session plays.
- **Automation block**: moves one control (volume, pan, mute, or a setting of every insert of one type) on all the tracks it covers, for its span, in a chosen shape. **Reverse** plays the shape backwards. Outside the span each track keeps its own value or automation.
- **Send block**: sends audio from the covered tracks to a bus for its span. A positive **Receive offset** delays it (up to 4 s); a negative one means the receive comes before the send, so the audio arrives reversed, a window at a time. A bus that sends to itself with an offset is a feedback echo, and Amount sets how long the repeats last.

Blocks are saved with the project and play in bounces and stems like any insert, lane or send.

**Bake** renders an effect block to audio once, for each track it covers, so its effect stops using processing while the session plays. The baked audio is what the block adds to the track, through the end of its tail, so the result sounds the same as the live block, edges included. Change the block, the track's clips, inserts or instrument, another block over it, a modulator on it or the tempo and the bake goes out of date: the block runs live again until you press **Bake again**. **Unbake** drops the audio. A block whose effect listens to another track, a block over a bus, and a block overlapping another baked block on the same track can't be baked. Frozen tracks already hold the effect blocks over them.

### Modulators

The **Modulators** panel adds LFOs (sine, triangle, square, saw up or down), random steps (with glide), envelope followers (follow another track's level, with attack and release) and macro knobs. Each one moves any number of targets, any automatable control on any track or the master, with its own depth from -100% to +100% around the control's value. LFOs and random steps can run free in Hz or follow the tempo (1/16 to 4 bars). **Off** bypasses a modulator. Targets that would make a loop (an envelope follower moving the track it listens to, or a track that feeds it) are skipped.

### Mastering assistant

The **Mastering assistant** panel (in the Mastering layout):

- **Suggest a master chain** listens to the mix (the loop, if one is set), then builds an EQ, multiband glue, exciter, width and limiter for the chosen **genre** (13 profiles) and **platform** (Spotify, Apple Music, YouTube, podcasts, ACX, EBU R 128, ATSC, Netflix, games, club and more), with a **Strength** control. The tonal balance chart shows the mix against the genre's curve. **Replace master inserts** or **Add after current inserts**, then **Check the master** to see loudness, true peak and every check for the platform.
- **Reference tracks**: **Add reference…** keeps a track with the project but out of the mix. **A: Mix / B: Reference** switches playback between your mix and the reference, in time with the timeline, with **Match loudness** on so neither wins by being louder. **Match the reference's tone** builds the chain toward the reference's tonal balance instead of a genre curve.
- **Mix helpers**: **Balance faders by loudness** sets every track to the same loudness, with an optional lead lifted 3 dB. **Write rider automation** rides a vocal (or any track) toward a steady level within a range. **Add ducking** puts a sidechain compressor on one track keyed by another. **Find frequency clashes** lists bands where two tracks crowd each other, with a one-click cut on the quieter one.
- **Print to a new track** renders the whole mix, a bus or a track (for the loop or the whole session) onto a new audio track in place.

### Analyser

The **Analyser** panel shows the master: a spectrum with peak hold or third-octave bars, a vectorscope, phase correlation, momentary, short-term and loudest momentary loudness and a 2-second peak hold. **Listen** switches what you hear between stereo, mono, side, left only, right only and swapped channels; it does not change bounces.

### Snapshots and templates

- **Mix snapshots** save every strip's fader, pan, mute, insert settings and send levels with the project. **Recall** can be limited to faders, pans, mutes, insert settings or send levels, and **Safe tracks** are never changed. **Update** saves the current mix into a snapshot. With two or more, the **Morph** slider moves the mix between two snapshots (mutes and bypass switch halfway).
- **Channel strip presets** keep a track's fader, pan, phase and inserts; load one onto the selected track. Four built-in strips to start from.
- **Track templates** keep the selected track with the busses it feeds (routing, inserts, sends and instrument, no clips). **Add tracks from a template** puts them in any project. Built-in templates: lead vocal with reverb and delay returns, drum bus with parallel crush, podcast with a music bed ducked under the voices, guitar amp and cabinet, and a synth pumped by a kick.

Strip presets and templates are kept in this browser.

## Restore and clean

Open **Restore and clean** (folded under the timeline in the default layout, or choose the **Restoration** layout) and select an audio clip.

1. **Check audio** listens to the clip and lists what it finds: clipping, clicks and pops, crackle, mains hum, DC offset, rumble, background noise or hiss, a channel out of time or upside down, mono saved as stereo, very quiet audio, uneven level, lost high frequencies (an MP3, phone line or AM cut-off) and music that sits off A = 440 Hz (a sign of a wrong-speed transfer). **Add fix** puts the module that fixes one finding in the chain; **Add all suggested fixes** adds them all in a sensible order (repairs first, level last).
2. Or press **Fix it for me**: it checks the clip, builds the chain and applies it in one go. Tell it what the clip is first (**Music**, **Speech** or **Old record or tape**): speech adds mouth de-click, de-plosive and voice enhance; old records add de-click, de-crackle and a rumble filter.
3. Or **Start from a preset**: Vinyl record, 78 rpm and shellac, Cassette and tape, Dialogue clean-up, Podcast or video call, Voice enhance, Mains hum, Buzz, Clipped recording, Live gig from the crowd, Worn tape transfer, Wrong-speed record, MP3 or phone call, Outdoor interview, Isolate the voice, Mono to stereo.
4. Adjust each module (click its name), turn it off with its tick box, reorder or remove it, and add more from **+ Add module…**.
5. **Preview** plays a few seconds (or the spectral selection) through the chain; **Original** plays the same stretch untouched; **What is removed** plays only the difference, so you can hear whether the chain takes out noise and not the music. With **Match loudness** on (the default), the preview and the original play at the same loudness, so the comparison is fair.
6. **Apply to clip** renders the chain. With several clips selected on a track, **Apply to N clips** treats each one. The original is kept: **Apply again** after a change starts from the original, and **Remove restoration** goes back to it. The chain is saved with the project.

| Module | What it does |
| --- | --- |
| De-click | Finds clicks, pops and digital ticks and rebuilds the samples from the audio on both sides. *Protect attacks* leaves the starts of notes alone |
| De-crackle | The same for the dense, tiny clicks of worn records and cylinders |
| De-clip | Redraws the tops of clipped waveforms. It finds the clip level itself, or set it; *Make room for peaks* lowers the result so the rebuilt peaks fit |
| De-thump | Takes out low thumps: mic bumps, plosives, stand knocks |
| De-hum | Removes hum and buzz at 50 or 60 Hz, a detected frequency (to 0.1 Hz) or any frequency from 20 to 500 Hz, with up to 40 harmonics (or odd harmonics only). *Follow the drift and subtract* tracks a hum whose frequency wanders and takes out only the hum; *Notch filters* uses fixed narrow notches |
| Noise reduction | Lowers steady noise (fans, air conditioning, room tone, hiss). *Automatic* learns the noise from the quietest moments; **Learn noise from loop range** or **Learn from selection** uses a stretch with only noise in it; *Adaptive* follows noise that changes during the clip (traffic, a fan speeding up) |
| De-hiss | Noise reduction for the high frequencies only |
| De-reverb | Reduces the room's reverb tail (*Late reverb*) and the first reflections (*Early reflections*) separately. Set *Room decay* near the room's reverb time |
| De-ess | Softens harsh s, sh and t sounds |
| Breath control | Turns breaths between phrases down without cutting them |
| Tone match | Gives the clip the tonal balance of another clip you pick, for dialogue from different mics or days. *Match the room* also adds a room with the other clip's reverb time when this one is drier |
| Noise gate | Turns the gaps between phrases down |
| Leveler | Rides the level towards a target so quiet and loud passages even out |
| Stereo repair | Lines up channels that arrive at different times, flips a reversed channel, or keeps one channel, both summed, or swaps them. *Widen mono to stereo* makes stereo from mono that still adds back to the same mono |
| DC offset and rumble | Centres the waveform and filters out sub-sonic rumble |
| Normalize | Sets the finished level by peak or loudness (LUFS), never above -0.5 dBFS |
| Spectral edit | Works on one area of the spectrogram (see below) |
| Waveform pencil | Replaces a few milliseconds of waveform with a line you draw (see below) |
| Speed and pitch fix | Fixes a transfer made at the wrong speed or sample rate: pick the mistake (45 at 33⅓, 33⅓ at 45, 78s, half or double speed tape, PAL speed-up, NTSC pull-down, 44.1/48/32/22.05 kHz mix-ups), nudge by cents, or *Tune to A = 440 Hz* |
| Wow and flutter | Takes out wobbling pitch from worn tape, off-centre records and stretched belts. *A steady tone* follows a pilot or bias tone, hum or held note (it finds the strongest one if you leave *Tone* at 0); *The music* follows every steady partial. The clip keeps its length unless *Also correct slow speed drift* is on |
| De-wind | Turns down wind rumble on outdoor mics; with two mics it also removes low sound only one mic picked up |
| De-rustle | Turns down clothing rustle and cable noise on lavalier mics |
| De-plosive | Softens p and b pops |
| Mouth de-click | Removes lip smacks, tongue clicks and saliva crackle from close-miked voices |
| Dialogue isolate | Splits the voice from what is around it, with its own levels for the voice, the voice's room reverb and the background. Turn the background down to clean dialogue, or the voice down to keep only the background. *Voice model* uses a small neural voice model that runs in the browser; *Spectral* works without it |
| Voice enhance | One control for spoken word: rumble, background, room, harshness, breaths and level swings out, presence in, and the loudness set for a podcast, audiobook, broadcast or video. *Keep music under the voice* leaves a music bed in |
| Restore lost highs | Rebuilds the top end above a cut-off (found for you, or set it) that MP3s, phone lines, AM radio and old tape lost. *Smooth codec artefacts* fills the holes lossy codecs leave |
| Room tone fill | Fills dead silences and gated gaps with room tone that matches the clip (its quietest parts, a learned range or another clip), or lays room tone under everything so takes and edits match |
| Time align | Moves the clip by up to 50 ms, in thousandths of a millisecond, and flips its polarity. **Line up with** measures it against another clip of the same source (two mics on one instrument) |

### Spectral editor

The spectral editor under the chain shows the clip as a spectrogram: time runs left to right, low notes at the bottom, louder is brighter. Drag a box around an unwanted sound and choose:

- **Turn down**: lower that area (by 24 dB to start; change it in the chain).
- **Repair**: fill it in from the sound just before and after, never louder than it was. Best for coughs, clicks, chair squeaks and short whistles.
- **Remove**: take that area out completely.
- **Keep only**: keep only those frequencies for that stretch of time.
- **Patch from before**: replace the area with the same stretch of audio from just before it, for drop-outs and gaps.
- **Rebuild waveform**: redraw the selected time (up to a quarter of a second) from the audio on both sides, for a click or drop-out across every frequency.

**Box**, **Time only** and **Band only** set what a drag selects: a box, every frequency over a stretch of time, or a band of frequencies over the whole clip (a whine or whistle that never stops). *Harmonics too* in the chain also treats the same band at two, three and more times its frequency, for a whistle or note with overtones.

For a click the automatic tools miss, select a very short time (up to 50 ms) and press **Draw waveform**: draw over the waveform with the mouse or a pen, then **Use this line**. The drawing becomes a **Waveform pencil** module.

Each edit becomes a module, drawn as a dashed box, and can be changed, turned off or removed like any other. After applying, tick **Show the restored audio** to see the result.

### Batch over a library folder

**Batch: run this chain over a library folder**, under the chain, runs the same chain over every audio file in a folder of the library (and, if you like, its subfolders). Each result is saved as a new 24-bit WAV in a **Restored** folder inside it, at the file's own sample rate; nothing is changed or overwritten. Spectral edits and the waveform pencil belong to one clip and are left out, and learned noise samples become automatic. The list shows each file as it is done; **Stop** ends the batch after the current file.

All restoration runs in the background in the browser, the Docker and Unraid web UI and the desktop app.

## Sound designer

Open **Sound designer** (folded under the timeline in the default layout, or the **Sound design** layout). Pick a sound: whoosh, riser, downlifter, sci-fi door, impact, sub drop, explosion, thunder, wind, rain, ocean waves, fire, bubbles, laser, electric zap, coin pickup, power-up, glitch, UI blip, UI click, chime, alarm, engine, radio static, drone, heartbeat or footsteps. Then shape it with **Length**, **Pitch**, **Brightness**, **Intensity**, **Motion**, **Stereo width** and **Space** (a small room around it).

- **Preview** plays it; **New take** keeps the settings with a new random take; **Vary** nudges every control a little.
- **Add at playhead** puts it on a new track. **Add variations** puts several takes side by side on one track (set how many and how different with **Spread**), handy for footsteps, impacts or a set of UI sounds.
- Select a clip made here and the designer shows its settings again; **Update selected clip** renders it with your changes.

Each sound is the same every time for the same settings and take, so projects open the same everywhere. Sounds are peak-normalised to -3 dBFS.

## Clip launcher and setlists

The **Clip launcher** (in the **Live** layout) is a grid of slots, one column per track and one row per scene. Put the selected clip in a slot, then click a slot to start it on the next beat, half bar, bar, 2 bars or 4 bars (**Launch quantize**), or start a whole row with its scene button. Each slot has a launch mode (trigger, toggle, or gate while held), a loop switch, and a **follow action** after a number of bars: keep looping, stop, play again, the next or previous slot, the first or last, any slot, or any other slot. Stop buttons stop one track or everything. The launcher plays alongside the arrangement and is saved with the project. While one of a track's slots plays, that track's own timeline clips are silent, and they come back when the slot stops.

**● Record to arrangement** writes what the launcher plays into the timeline from the playhead (it starts playback if needed): each pass of a slot becomes a clip on its track, replacing what the track had there. Stop recording with the same button or by stopping playback. Turn the loop off first, since recording follows the playhead in a straight line.

The **Setlist** panel keeps an ordered list of Studio projects for a show. Make, rename and delete setlists; add this project or a recent one; reorder songs; and give each one stage notes. **Next** and **Previous** load the songs in order, **Autoplay** starts a song when it loads, and **Advance at the end** loads the next song when the current one finishes. Setlists are kept in this browser.

## Generate sounds

The **Generate sounds** panel makes music or a sound effect from a written description, and re-voices the selected audio clip (**Voice conversion**). Audiotheca ships no generative model: both need an extension that you add (see [Extensions](EXTENSIONS.md)), so you choose the model and where it runs. Results are saved under `Generated` in the first library root and placed on a new track at the playhead. Without an extension, the panel says what to add.
## Clip tools

The **Clip tools** panel works on the clips selected on the timeline.

- **Strip silence and split**: split at silence (threshold, shortest silence and sound, how much to keep before and after, remove the silent parts or only split around them) or at transients (sensitivity, shortest gap). New edges get a short fade.
- **Change every selected clip**: add or set gain, normalize to a peak or loudness, set fades, rename with a pattern (`#` is the number, `##` pads it, `{name}` is the old name), line clips up end to end with a gap, quantize starts to beats, trim silent ends, reverse and mute.
- **Groups**: Ctrl+G groups the selected clips and Ctrl+Shift+G ungroups. Clicking any clip of a group selects the whole group (Alt-click picks one clip). Groups can hold groups.
- **Apply in place** writes clip gain, fades, envelope and reverse into new audio; the old audio stays in the project until you remove unused audio.
- **Export**: selected clips as WAV files (a ZIP for several), selected clips or the selected track as a project file to import into another project.
- **Track**: freeze renders the track with its instrument and effects and plays that audio until something on the track changes (then it says the freeze is out of date). A track can have its own tempo, which its synced effects follow. Track colours can be picked freely and saved as presets.

## Faster timeline editing

- **Slice tool** (C): every click cuts the clip under it (or the clips at that time on the lane) until Escape. **Stamp tool** (P): every click places a copy of the selection. Alt turns snapping off for one click.
- **Scrub**: hold Tab with the pointer over the lanes. Playback retriggers from the pointer; near the top of a row it repeats every second, near the bottom every tenth of a millisecond.
- **Magnetic** edit mode pulls clips to grid lines, clip edges, markers, tempo guides and regions, but only when they come close.
- **Stretch**: Ctrl-drag a clip's end handle to stretch it to a new length; it renders from the original audio like Time and pitch.
- **Shift**: G and H pull or push everything after the playhead by one grid step; Shift+G and Shift+H do the selected track only.
- Waveforms of restored, plugin-rendered or scripted clips show the original faintly underneath the new audio.
- On touch screens, pinch with two fingers to zoom, long-press for menus, and controls are larger.

## Sections, scenes and regions

The **Sections and scenes** panel lists the song's sections from its markers (anything before the first marker is "Start"). Move a section earlier or later, duplicate or delete it, and everything in it moves: clips, automation and markers.

**Scenes** are other arrangements kept in the same project. They share its audio, so a sound recorded in one scene is there for all. Start an empty scene or a copy, switch with **Show**, and copy selected clips into another scene.

**Regions** sit in the ruler. A loop region repeats the start of what is under it (for the length you set) up to its end. A choke region cuts each clip off where the next clip on its track starts. A restart point is where Return to start goes (the nearest one before the playhead).

**Free time**: start without a tempo (the grid is in tenths of a second), place bar guides at the playhead or let **Guides from selected clip** find the beat in free playing, even when it speeds up and slows down, then **Make tempo map**. Tap tempo is there too.

## Speech

The **Speech** panel transcribes the selected clip on the server. It needs a transcription engine: `pip install faster-whisper` (recommended), `openai-whisper`, or `whisper.cpp` (`whisper-cli` on the path with `AUDIOTHECA_WHISPER_MODEL` pointing at a model file), or an extension with a `transcribe` hook. Library files are transcribed once and kept; other clips are uploaded and not kept. SRT and VTT subtitles can be imported instead.

Click a word to go there; Shift-click words and **Cut picked words** removes them from the audio (and, with **Cut every track**, from every track so they stay in sync). **Remove fillers** cuts um, uh and the like, and **Shorten pauses** trims long gaps. Find words across the project, export SRT, VTT or text, and search speech across every transcribed library file (`GET /api/transcripts/search`).

## Pitch editor

Select a sung or played clip (one voice or instrument) and press **Find notes**. Drag a note up or down (Shift for cents), or pick a key and scale and **Correct to scale** with an amount and drift flattening. **Apply pitch edits** renders from the original as a step in the clip's restore chain, so it can be changed or removed later. The waveform pencil is in the Restore panel's spectral editor.

## Click, tuner and capture

- **Click**: sound (beep, woodblock, sticks, cowbell, hat, low), level, subdivisions, accent pattern (click a beat to cycle accent, normal, silent), count-in bars, and only while recording.
- **Punch in and out**: record only between two points, starting a pre-roll before and stopping a post-roll after.
- **Tuner**: chromatic or for guitar, bass, ukulele, violin and cello tunings.
- **Input buffers**: each buffer keeps whatever the input plays above its threshold, even when Studio is not recording, up to the length you set. Click a piece to drop it in at the playhead (trimmed of silence), Alt-click to listen. Add as many buffers as you need.
- **Capture the Studio's output**: keeps the last stretch of everything Studio plays; **Grab as clip** turns it into a clip for resampling.

## Post-production

- **Timecode**: frame rate (23.976 to 60, drop frame at 29.97 and 59.94) and the timecode of timeline zero.
- **ADR cues**: cues from the loop range with character, line and status, a CSV cue sheet and markers from the cues.
- **Markers as EDL** for picture editors.
- **Field recorder import**: Broadcast WAV and RF64 files are placed by their timecode, named from scene, take and iXML channel names, and polyphonic files can be split into one track per channel, skipping channels the recorder marked unused.
- **Conform**: load the EDL the sound was cut to and the EDL of the new picture edit; the change list shows what moved, and **Conform** rebuilds the timeline to the new cut, marking new picture.

## Comments and versions

Leave comments at the playhead (or over the loop range), reply, resolve and reopen them; they show as pins in the ruler. **Versions in this project** keeps named copies inside the project file: compare one with now, restore it, branch it into a separate project file, or delete it. For a project saved to your account, every save keeps the one before as a version on the server, and the project can be shared with other people on the server to listen, comment or edit.

## Automation

Press **A** on a track header to show its automation lane and pick the parameter: volume, pan, mute, each send, or any effect parameter (except the few that rebuild a buffer, such as reverb decay).

- Click the lane to add a point, drag a point to move it, Alt-click or double-click to delete it, **Clear** empties the lane.
- **Off** ignores automation, **Read** plays it. With a lane playing, moving that control while stopped edits the point at the playhead.
- **Touch** records while you hold a control during playback, then returns to the lane. **Latch** keeps writing the last value until playback stops. **Write** records volume and pan for the whole pass. While a pass writes, the control shows your hand and not the old lane. A learned MIDI controller records the same way; it has no release, so in Touch the pass ends once the controller has rested for half a second. With the loop on, a pass carries on round the loop, and each time round is its own undo step. **Mute** buttons record too, on tracks and group faders, from the mixer, the track header, the right-click menu or a learned controller button: a button has no hold, so in Touch, Latch and Write a press keeps its new state until playback stops, and the time before the press keeps the old state. In Read a mute button follows its lane at the playhead; pressed while stopped, it changes the lane from the playhead on.
- The **Master** row at the bottom of the timeline has its own **A** button for the master volume and master effect parameters, and follows the master strip's automation mode in the mixer.

## MIDI controllers

Open **Recording → MIDI controller mappings** to control the mixer from a hardware controller. Pick a strip and a control (volume, pan, mute, a send or any effect setting), press **Learn**, then move a knob, fader or button. Faders and sends follow a decibel taper, and effect controls keep their own scale. Turning a knob is one undo step once it rests. Mappings are saved with the session; × removes one.

## Recording

Arm a track with **R** in its header (or select an audio or MIDI track) and press **● Record** (or **R**). Choose the input, count-in and input monitoring in the **Recording** panel; click sounds, punch in and out and rolling input buffers are in **Click and capture**. Audio lands at the playhead on the first armed audio track, shifted back by the output latency the browser reports; MIDI lands on the first armed MIDI track. You can record both at once. Use headphones when monitoring. With the loop on, each pass becomes a take (see Comping).

Browsers only allow microphones on HTTPS or `localhost`. When Studio is opened over plain HTTP on a LAN address (for example a NAS), recording is unavailable; everything else works.

## Bouncing

**Export stereo WAV** renders a quick 16-bit, 44.1 kHz mix. **Bounce mix or stems…** offers:

- WAV 16/24-bit or 32-bit float, FLAC 16/24-bit or WavPack 16/24-bit or 32-bit float, at 44.1, 48 or 96 kHz
- MP3, AAC (.m4a) or Opus at a chosen bitrate. The browser encodes them where it can; otherwise the server does it with ffmpeg, if installed
- The whole session or the loop range, with a 0–6 s tail for reverbs and delays
- Normalisation to -1 dBFS peak, to -14, -16 or -23 LUFS, or to a **delivery target** (20 platforms, from streaming services to ACX audiobooks, broadcast, film and games). A target normalises, limits the true peak with a look-ahead limiter, and lists every check it passes or fails; **Use its format** picks the platform's file format. **Save loudness report** writes the numbers to a text file
- **Mono**, and **surround** (5.1, 7.1 and 7.1.4 WAV) or **ambisonics** (first-order AmbiX) with each track set as part of the bed (front, centre, rear, wide or LFE) or as an object placed by its 3D position, or a **binaural** headphone render
- **Tags**: title, artist, album, year, genre, track, composer, comment, copyright and ISRC (saved with the project), album artwork, markers as chapters, and ReplayGain-style loudness tags, written into every format
- TPDF dither for 16-bit files
- **Stems**: one file per audio track, each with the busses it feeds, zipped

Each bounce reports integrated loudness (ITU-R BS.1770), sample peak and true peak. Bounces render offline with the same engine you hear, so they match playback; 3D tracks are rendered with equal-power panning. The tail is extended automatically so MIDI notes finish their release.

After a bounce, **Save to library** writes the file into your library (by default the **Studio Bounces** folder in the first library root; type another library folder to change it). It never replaces a file: a taken name gets " (2)", " (3)" and so on. This uses `POST /api/studio/bounces`.

## Video

**Import video** (MP4, MOV, WebM and whatever else your browser plays) adds a video row at the top of the timeline and a picture in the inspector that follows the playhead. Its soundtrack, when the browser can decode it, lands on a new audio track so it goes through the mixer. Drag the video bar (or focus it and use ← →) to line it up; **Remove video** takes it out again. The video is saved with the session and inside project files.

## Keyboard shortcuts

Every shortcut can be changed: open **Keyboard shortcuts** below the studio, press **Change** next to an action and then the keys you want. A key taken from another action is moved, and the panel says which. × leaves an action without a shortcut, ↺ restores its default, **Restore defaults** resets them all, and **Export** and **Import** move your shortcuts between browsers as a small JSON file. The defaults are:

| Key | Action |
| --- | --- |
| Space | Play / pause |
| Enter, Home / End | Return to start / go to end |
| R | Record |
| L / K | Loop / metronome |
| S / F / M | Split / crossfade / marker |
| Piano roll: ↑ ↓, ← →, Q, Delete | Transpose, nudge, quantize, delete notes |
| Delete | Delete selected clips |
| Ctrl+C, X, V, D | Copy, cut, paste, duplicate |
| Ctrl+Shift+D | Linked copy |
| Ctrl+Z, Shift+Ctrl+Z | Undo, redo |
| ← → / ↑ ↓ | Nudge / previous or next track |
| + − , Ctrl+wheel | Zoom |
| C / P | Slice tool / stamp tool (Escape ends) |
| Hold Tab | Scrub at the pointer |
| G H, Shift+G H | Shift everything (or the track) after the playhead |
| Ctrl+G, Ctrl+Shift+G | Group, ungroup |
| 1 2 3 | Arrange, Mix, Room |

## Project files

Studio projects are `.audiotheca` files: the whole session with its audio inside, so a project moves between computers, browsers and the desktop app in one file. Use the **File** menu next to **Save**:

| Command | What it does |
| --- | --- |
| **New project** | Starts an empty session with the same tempo and meter. Undo brings the previous session back |
| **Open project…** (Ctrl+O) | Opens a project in place of this session (also undoable) |
| **Import project into this session…** | Adds another project's tracks, busses, clips, effects, automation and markers at the playhead. This session keeps its tempo, master strip and video |
| **Save** (Ctrl+S) | Saves to the file or account project shown beside Save. With no destination, Studio offers a file picker or a download |
| **Save as…** (Ctrl+Shift+S) | Saves a copy under a new name; later saves go to the copy |
| **Recent projects** | Reopens a project you opened or saved before |

Drop a `.audiotheca` file onto the arrangement to import it at the drop point, or anywhere else in Studio to open it.

**Undo** and **Redo** restore the save destination along with the project when you switch projects. Undoing an ordinary edit keeps the current destination, including a destination chosen with **Save as**.

**Autosaved on this device** means the browser stored a local revision. Use **Save** to update a file or account project. The browser keeps the current and previous revisions together with their media. If the latest revision cannot open, Studio tries the previous one and shows a recovery message. Check the recovered session and save a copy before clearing browser storage. A reopened device autosave starts without a file or account destination.

Studio accepts up to 256 tracks per project, including busses. The project manifest (session data and media sizes) can occupy up to 16 MiB. Audio and video bytes are counted separately. If an import would exceed either limit, the open session stays unchanged.

Where Save writes depends on where Studio runs. The desktop app saves straight to the file and remembers its path. Chrome and Edge do the same once you allow access to the file. Other browsers download the project instead (Save downloads a fresh copy each time) and do not list recent projects.

**Desktop app:** installing Audiotheca registers `.audiotheca` files, so double-clicking one (or **Open with → Audiotheca**) opens it in Studio, also when the app is already running.

## Importing from other DAWs

**File → Import from another DAW…** opens a project made in another app. Choose the project file (or, for a Logic package or a folder of audio, the folder), then add the folder with its audio if Studio cannot find it. Studio looks for media inside the project file, in the files you add, and then in your Audiotheca library by file name. Before importing you see what was found and which files are still missing, and you choose whether the project replaces this session or is added to it at the playhead. Every import ends with a report of what came across, what was approximated and what was left out, which you can copy.

| Format | Support | What comes across |
| --- | --- | --- |
| DAWproject (`.dawproject`) | Full | Tracks, audio and MIDI clips, mixer levels, tempo, markers; embedded audio |
| AAF (`.aaf`) | Full | Audio tracks and clips, clip gain, fades, markers; embedded or linked audio |
| REAPER (`.rpp`) | Full | Tracks, audio and MIDI items, volume, pan, mute, fades, tempo, markers |
| Ardour / Mixbus (`.ardour`) | Full | Tracks, regions, gain, pan, mute, tempo, markers |
| Adobe Audition (`.sesx`) | Full | Tracks and audio clips |
| OpenTimelineIO (`.otio`) | Full | Audio tracks, clips, markers |
| Standard MIDI file (`.mid`) | Full | One MIDI track per part, with tempo |
| OMF 2.0 (`.omf`) | Partial | Audio tracks, clips, gain and fades. Prefer AAF when the other app offers it |
| Ableton Live (`.als`) | Partial | Arrangement clips with loops unrolled, levels, tempo, locators. Tempo stretching, devices and session clips are left out |
| LMMS (`.mmp`, `.mmpz`) | Partial | Instrument and Beat/Bassline patterns as MIDI, sample tracks, levels, tempo |
| Studio One (`.song`) | Partial | Audio tracks and events, best effort |
| CMX 3600 EDL (`.edl`) | Partial | Audio events by timecode (24, 25, 30 and 29.97 drop-frame), stereo and extra channels, dissolves as crossfades |
| Pro Tools (`.ptx`, `.ptf`) | Audio only | The audio the session uses, one track per file. Export AAF for the arrangement |
| Cubase / Nuendo (`.cpr`, `.npr`) | Audio only | The audio the project uses. Export AAF or DAWproject for the arrangement |
| FL Studio (`.flp`) | Audio only | Tempo and the samples the project uses |
| Logic Pro (`.logicx` folder) | Audio only | The audio in the package. Export AAF for the arrangement |
| Bitwig, GarageBand, Reason, Audacity | Not readable | The dialog explains which export to use instead |

Pro Tools, Cubase, FL Studio and Logic keep their arrangements in closed formats, so Studio recovers the audio and lays it out on separate tracks from zero, and the report names the export that would bring the full arrangement. Any folder of audio can also be imported the same way. Plug-ins and their settings never come across; volume, pan and mute do where the format stores them. Clips that would start before zero are moved to zero, and the report says so.

## DJ mode

Choose **DJ mode** at the top of Studio to load audio files or browse and search the library. Each deck shows the track's tempo, pitch offset, key, elapsed and remaining time (the remaining time flashes in the last 30 seconds), and two waveforms:

- The **overview** shows the whole track with the played part dimmed. Click or drag along it to move the playhead.
- The **detail waveform** scrolls past a fixed centre playhead. Its colours split the audio into low, mid and high frequencies, so kicks, vocals and hi-hats are easy to tell apart. Bar lines and beat ticks follow the beat grid, hot cues show as numbered flags and an active loop is shaded. Drag it sideways to scrub, and use **−** and **+** to show between 2 and 32 seconds.

Below the waveforms, **CUE** and the play button drive the transport, **Sync** matches the other deck, and the vertical pitch fader on the right sets the speed (up is slower, down is faster, as on a turntable). Double-click the pitch fader to return to 0%. Hold the **◀** and **▶** bend buttons to nudge a playing deck into phase.

Once a deck has a beat grid, its header shows a bar and beat counter with four lights for the beats of the bar. With both grids set, the **Phase** meter in the mixer shows how far deck B's beats sit ahead of or behind deck A's and turns green when they line up. With more decks it compares the first deck on the crossfader's left with the first on its right.

The mixer holds a channel strip per deck: **Trim**, **Hi**, **Mid** and **Low** EQ with **Kill** switches, a sweepable **Filter** (left for low pass, right for high pass), a beat-timed **Echo**, a channel fader and a level meter. Drag a knob up or down to turn it (hold Shift for fine moves), scroll over it, or use the arrow keys; double-click returns it to its resting value. The crossfader blends the decks (double-click centres it), and the master knob and meter set and show the level sent to your output and mix recording. The **Booth** knob beside it sets the level of the booth output once one is on (see DJ audio devices); the master level does not move it.

- Studio detects the BPM and the first beat when it finds a steady beat, and shows **Beat grid aligned** when the grid is set. Edit **Track BPM** or use **Set beat at playhead** if you need a different grid. Cues and loops then snap to beats, and **Sync** also lines up the beats with the other deck.
- Studio also estimates each track's key and shows it as a Camelot code and a key name, such as **8A · Am**. The key is outlined when it mixes harmonically with the other deck (the same code, a neighbouring number, or its relative major or minor) and dashed when it clashes.
- **Speed** changes tempo and, by default, pitch. Turn on **Key lock** to keep the original key at any speed. Key lock adds a few milliseconds of delay, which the playhead accounts for. It needs a secure origin (the desktop app, localhost or HTTPS); on a plain HTTP LAN address the button stays unavailable. Choose a **Speed range** of ±8%, ±16% or ±50% for finer control, or ½× to 2×, and **Reset** to return to 0%.
- Set up to eight hot cues per deck. Select a set cue to jump to it or use the adjacent × to clear it. Choose a loop length from 1/4 beat to 16 beats and activate **Loop** to repeat from the playhead. **½** and **2×** halve or double the length, resizing an active loop from its start.
- **Kill** cuts the low, mid or high band completely, and **Echo** follows the deck's tempo. Choose its time (¼, ½, ¾ or 1 beat) under the knob.
- **Auto-level tracks** (above the decks, on by default) sets each deck's trim from the track's loudness when it loads, without boosting its peaks past full scale. Turn it off to load every track at 0 dB. EQ, kills, filter, echo, volume, key lock and speed range stay as they are when a new track loads.
- A deck holds about 45 to 50 minutes of audio, depending on the output sample rate. Longer files are refused before decoding so the browser does not run out of memory. Add long recordings to the Workstation instead.
- Use **Record mix** and **Stop mix recording** to capture the master output. **Download mix** saves the browser's supported audio format. **Add mix to Workstation timeline** places an editable audio clip on a new track at the playhead and saves it with the session. Leaving DJ mode pauses the decks and finishes the recording. The decks and latest mix stay available while Audiotheca is open.

### Pads, sampler and beat FX

The pad row on each deck has five modes. **Hot cues** sets and recalls the eight cues. **Loop roll** repeats 1/16 to 2 beats while a pad is held, then carries on from where the track would have been. **Beat jump** moves the playhead back or forward by 1, 2, 4 or 8 beats. **Beat FX** holds the deck's effect on while the pad is down. **Sampler** plays the shared sampler slots. The chosen mode is remembered per deck.

Each deck and the master have a beat FX unit: transform, flanger, phaser, filter sweep, ping-pong delay, spiral, reverb and bit crush. Pick the beat division (1/8 to 4 beats) and the wet amount; timed effects follow the deck's tempo, and the master unit follows the leading deck. **Sampler and beat FX** below the decks holds the master unit and eight sampler slots. Load a file or a library track into a slot, or capture a few beats from a deck at the playhead, set each slot to one shot, gate or loop, and turn on **Start on the beat** to start samples on the next beat of the leading deck.

### Track collection and history

DJ mode keeps a collection in this browser for each account: the beat grid, key, energy, phrases, cues, cue names, rating, comment and play count of every track you load or analyse. Loading a track again recalls its cues and grid. **Analyse listed tracks** in the library fills in a whole search result at once.

A track counts as played once it has been audible on the master for 10 seconds. **Set history** lists each set with the time, deck, tempo and key of every track, and the library marks played tracks. Save a set as a text tracklist, a CSV, a CUE sheet or an M3U8 playlist, start a new set, or clear the history. When you record a mix, **Download tracklist** and **Download CUE sheet** give the times of each track within the recording, and **Add mix to Workstation timeline** also adds a marker for each track.

### Next track and automix

**Next track** ranks the collection against the playing deck by key (Camelot neighbours, energy boosts, relative and mood changes), tempo (including half and double time) and energy. Choose a mode: best match, harmonic only, tempo only, raise or lower the energy, or mashup partners. Load a suggestion straight to the free deck.

**Energy** (1 to 10) and **phrases** are worked out from the track's bands and beat grid. The phrase strip under the overview waveform marks intro, verse, build, drop, breakdown and outro sections of eight bars.

**Automix** plays a queue without you. Add tracks with **Queue** in the library or queue a whole playlist, choose a transition (crossfade, bass swap, filter fade, echo out, cut on the downbeat or brake), its length in bars, whether to start at the outro, match tempo, skip silence at the start and end, and refill the queue from suggestions when it runs out. **Mix now** starts the next transition at once, and a track you cue on the free deck yourself is used next.

### Importing from DJ software

**Import from DJ software** in the library reads a rekordbox XML collection, a Traktor NML collection, a Serato crate or database V2 file, or an M3U, M3U8 or PLS playlist. It brings in tempo, beat grids, keys, hot cues and their names, ratings, comments, play counts and playlists, then finds each file in your library roots even when the drive letter or the top folders differ. Serato cue points and grids stored in a file's tags are read when a library track loads without cues. Imported cues and grids win over Studio's own analysis. **Export rekordbox XML** writes the collection, playlists and history sets back out; **Save playlist (M3U8)** saves one playlist. Nothing is written back into the audio files.

### Visuals and timecode

**Visuals** draws a spectrum, scope, tunnel, particles or kaleidoscope scene from the master output, pulsing on the leading deck's beats. Each deck can carry a video layer that follows its speed and position, mixed with the crossfader. **Open visuals in a window** puts them in their own window for a second screen or projector. The strobe is off by default; leave it off if anyone present is sensitive to flashing light.

**Timecode vinyl (DVS)** lets a turntable or CDJ playing timecode vinyl or CD drive a deck through an audio input. Choose the timecode type and turntable speed, pick the input, and select the deck to follow. It works in relative mode: the record sets the deck's speed and stops and starts it, while needle drops do not move the playhead and backspins are not played backwards, because browsers cannot play audio in reverse. Use a low-latency interface input.

### Decks and layout

Choose **Decks** above the decks to run from one to eight (A to H). Each deck gets its own channel strip, headphone cue button, stems, MIDI targets and Eidolarium sends. Under each channel fader, **L**, **Thru** and **R** put the channel on the crossfader's left or right side, or straight to the master without the crossfader. New decks alternate left and right. With four or more decks, **Crossfaders** adds a crossfader for each pair: A and B on the first, C and D on the second, up to four. Each crossfader has its own curve, and **XF** under a channel moves it to another crossfader. The phase meter reads the first crossfader that has a deck on each side. **Sync** matches the deck that is playing, preferring one on the other crossfader side. Fewer decks stops and unloads the ones removed.

**Layout** picks a built-in arrangement (decks above the mixer, the mixer between left and right decks, the mixer on top, decks above and below the mixer, or each deck beside its channel) or one you saved. **Arrange** lets you move every deck, channel strip, the master section and each crossfader: drag a block by its ⠿ handle or use its arrow buttons, **Join** blocks into a group that moves as one, **Split** a group, give it a name, a colour or a set width, fold it, or stack blocks in new rows. **Save layout…** keeps the arrangement under a name, with its deck and crossfader counts. The deck count, crossfaders, crossfader sides and layout are remembered in this browser.

### Surfaces

Choose **DJ surface** above the decks. **Dual decks** places the mixer under two matching decks. **Club mixer** puts a vertical mixer between the decks when there is room. **Performance pads** places the mixer first, then stacks full-width decks with larger cue pads. Switching surfaces applies the matching layout and keeps the decks, the current mix and MIDI mappings live. Audiotheca remembers your preferred surface in the current browser profile.

**Open 3D DJ booth** puts the selected surface in a walkable venue. Search or browse the library before entering the headset to make those tracks available on the booth's library display. The desk grows with the deck count: decks sit left and right of the mixer and step outwards, and a fifth deck starts a second tier above. Use the booth to load any deck, play or pause, trigger all eight hot cues and loops, set crossfade positions on every crossfader, or capture the mix. Each crossfader has its own slot and row of position keys in the middle of the desk, labelled with the decks on its sides. Files loaded from the desktop and controls operated via MIDI share the same decks.

The keyboard plays both decks when no text field has focus: **Q**, **W** and **E** play or pause, cue and loop deck A, and **P**, **O** and **I** do the same for deck B. **1** to **4** trigger deck A's hot cues and **7** to **0** deck B's; hold **Shift** with the same keys for cues 5 to 8. With more than two decks, the same keys play one pair of decks at a time: **Z** points them at decks A and B, **X** at C and D, **C** at E and F and **V** at G and H. They start on A and B. **Keyboard** above the decks lists the keys and names the pair they play.

In **DJ audio devices**, apply a named master output, choose a different headphone output, and enable **Headphone cue**. **Cue Deck A** and **Cue Deck B**, or the **Cue** buttons at the top of each mixer channel, audition playing decks before the crossfader. This audio stays out of the master and mix recording. The browser must expose both endpoints separately.

**Booth output** in the same panel plays the mix on a second device, such as booth monitors. It carries what the master does, taken before the master level, through its own limiter, so turning the master down for the room leaves the booth where you set it. Choose a device other than the master and the headphones and select **Turn on booth output**.

The same panel can bring an interface's line input into the master and mix recording. The line input starts at zero gain. Leaving DJ mode releases the capture stream and headphone cue.

### MIDI controllers

1. Open **MIDI controller** in DJ mode and select **Enable MIDI**. Grant MIDI access when your browser asks.
2. Select a **Control to map** and choose **Learn control**. Move a fader or knob to map a crossfader, the master or booth level, or a deck's volume, speed, trim, filter, low, mid or high EQ, or echo amount. EQ and trim knobs rest at 0 dB in the centre, the filter is off in the centre, and a speed fader covers the deck's selected speed range. Press a pad or button to map deck playback, the transport cue, sync, a hot cue, the loop toggle, loop halve or double, a 4-beat jump, key lock, an EQ kill, or pitch bend. Pitch bend holds while the button is down.
3. Release the button after learning it, then press again to use it. The controller triggers the same action as the corresponding onscreen control. Select **Remove mapping** to clear the chosen binding.

Faders use MIDI CC values 0–127. Buttons and pads can send notes or CC values of 64–127 for press and 0–63 for release. Each binding remembers the input port, channel and control number in this browser profile. A disconnected input can resume its bindings when it returns with the same port ID. If the platform gives it a new ID, learn the binding again. Leaving DJ mode disables its MIDI input until you enable it again.

MIDI setup requires a browser or desktop WebView that exposes Web MIDI on a secure origin, such as HTTPS or localhost. [Web MIDI API](https://webaudio.github.io/web-midi-api/)


## Sending audio to Eidolarium

Eidolarium is a browser studio for audio-reactive artwork, cue lists and projection mapping. Studio and DJ mode can feed its audio input over an audio-only WebRTC connection, so its visuals follow exactly what you choose, without loopback drivers or cables.

1. Open **Send to Eidolarium** below the Studio toolbar, or under the DJ audio devices.
2. Pick a **source** for the send. In Studio: the master bus (what you hear), the metronome and input monitor, or any bus or track before or after its fader. In DJ mode: the master, the booth output, the headphone cue mix, the external input, or either deck after its channel fader or as heard after the crossfader.
3. Choose **Create offer**. The offer is copied to the clipboard. In Eidolarium, open **Stage › Pair Audiotheca master**, paste it and create the answer.
4. Paste Eidolarium's answer into **Answer from Eidolarium** and choose **Connect**. The send shows **Sending** once audio flows.

Each send is its own connection with its own level, so you can run up to eight at once, for example drums to one Eidolarium window and the vocal bus to another. Changing a live send's source switches what it carries straight away, without pairing again. **High-quality stereo** asks for full-band stereo Opus; turn it off to save bandwidth on a busy network. Sends are not part of the speaker output or bounces, and their sources and levels are remembered in this browser profile. Pairing needs no server, so it works between two windows on one computer or across a local network; the connection does not reach other networks.

### Markers as an Eidolarium cue list

Open the **Markers** panel and choose **Save for Eidolarium**. Audiotheca saves the markers as a CSV file (time in seconds, name). In Eidolarium, open the cue list and choose **Import markers**: each marker becomes a cue that lasts until the next one, so the show follows the song's sections when it plays from the top or chases time code. **Audacity labels** saves the same markers as an Audacity label track, which Eidolarium also reads, and **Copy as CSV** puts the list on the clipboard.

In DJ mode, once a deck has hot cues, **Save cues for Eidolarium** under the cue pads saves them in the same format, named Cue 1 to Cue 8.

### Sync out: MIDI clock, time code and marker notes

**Sync out (MIDI clock and time code)** sends this mix's tempo and position to a MIDI output, so Eidolarium, lighting desks, visual software or another DAW can follow along. To reach an app on the same computer, create a virtual MIDI port (loopMIDI on Windows, the IAC driver on macOS) and choose it in both apps.

- **MIDI clock**: 24 pulses per quarter note with start and stop. The clock starts on the next bar line after playback starts or jumps, so a follower's beat 1 is the downbeat. Eidolarium uses it as its MIDI tempo source. Studio follows the tempo map; DJ mode follows the playing deck's beatgrid and pitch (or the deck you pick, or the crossfader side when both play).
- **Time code**: MIDI Time Code quarter frames at 24, 25 or 30 fps, plus a full-frame message on each jump when the browser allows SysEx. Eidolarium's cue list show clock can chase it.
- **Marker notes** (Studio): a note on the chosen channel as the playhead passes each marker: note 0 for the first marker, 1 for the second and so on. Map them to cues in Eidolarium's MIDI settings to fire visuals on song sections.
- **Mixer as MIDI CC** (DJ mode): the mixer's controls as control changes on the chosen channel, sent whenever they move: CC 20 crossfader, 21 master, then deck A from CC 22 and deck B from CC 30 (volume, filter, low, mid, high, echo, playing), CC 86 booth level and CC 87 to 89 crossfaders 2 to 4. Use MIDI learn in Eidolarium to tie them to visual parameters.

### Network tempo sync

**Network tempo sync** (under the Sync out panels) shares one tempo and bar grid with music apps on the same local network that support the Link protocol. A browser cannot open the multicast sockets this needs, so the Audiotheca server joins the session for Studio; the server must be on the same network as the other apps (in Docker, run the API container with host networking).

- **Join network tempo** connects, starting the session at Studio's tempo when nobody else is there. The panel shows how many other apps are in the session, the shared tempo and the beat in the bar.
- **Follow the network tempo** sets Studio's tempo to the shared one whenever it changes. Turn it off to let Studio lead: changing Studio's tempo then changes everyone's.
- **Start and stop together** starts Studio on the next bar line when another app starts, stops it when they stop, and shares Studio's own starts and stops.
- **Play on the next bar** starts Studio on the next bar line of the shared grid. The panel shows how closely the browser knows the beat (half the round trip to the server, usually a few milliseconds on a local network).

The server needs the `aalink` package (installed with Audiotheca's requirements).

### OSC out

**OSC out** (below Sync out, in Studio and DJ mode) sends the same clock over the network as OSC. Browsers cannot send OSC themselves, so the page hands the messages to the Audiotheca server, which sends them over UDP. In Eidolarium, turn on its OSC input, then enter that computer's address and OSC port (9000 by default) and choose **Save target**. Changing the target needs an admin account; on Docker or Unraid it can also be set with `AUDIOTHECA_OSC_HOST` and `AUDIOTHECA_OSC_PORT`.

- **Tempo** sends `/prism/bpm` when the tempo changes.
- **Beats** sends `/prism/beat` with the beat in the bar (1 to 4 in 4/4) on each beat.
- **Markers as cues** (Studio) sends `/prism/cue/N` as the playhead passes marker N, so Eidolarium takes cue N.
- **Mixer as macros** (DJ) sends `/prism/macro/1` to `/prism/macro/8` from 0 to 1: crossfader, master, deck A and B volume, deck A and B filter, deck A and B echo.

Seeking or looping back resyncs without firing the beats and cues in between. For another OSC app (lighting desks, visual software, show control), change the address prefix to match it. In air-gap mode the server only sends OSC to this computer or the local network.

## Files and compatibility

- Sessions from earlier versions (one clip per track) open and convert automatically, in browser storage and in project files.
- `.audiotheca` files now hold version 2 sessions: the JSON session followed by each source's audio bytes (including take audio, stretched renders and the video). MIDI notes and instrument settings are in the JSON. Every value is checked and clamped when a file is opened.

## How it is built

The code lives in `ui/src/studio/` (no React) and `ui/src/components/studio/` (the views):

| Module | Role |
| --- | --- |
| `model.ts` | The session document: tracks, clips, sources, mixer state, tempo and tempo map, markers, loop |
| `edit.ts` | Clip editing operations (pure functions) |
| `automation.ts` | Lane values, parameter catalog and write passes |
| `history.ts` | Snapshot undo with one step per gesture |
| `engine.ts` | The Web Audio mix graph, used for both realtime playback (`Transport`) and offline bounces (`renderSession`) |
| `dsp.ts`, `effects.ts` | Effect implementations and their parameter catalog and presets |
| `recorder.ts` | Input capture to uncompressed PCM |
| `midi.ts`, `midiInput.ts`, `instrument.ts` | MIDI clips, `.mid` reading and writing, Web MIDI keyboards, and the built-in synth, drum kit, sampler and granular instrument |
| `clipScript.ts`, `scriptWorker.ts` | The clip script language (parsed into closures, no `eval`) and the worker that runs it |
| `comp.ts` | Take lanes, loop-pass takes and swipe comping |
| `link.ts` | Linked clips and reversed playback |
| `shape.ts` | Clip envelopes, choke, warp marker maps and transient detection |
| `midiMap.ts`, `keymap.ts` | MIDI learn and rebindable shortcuts |
| `dj/controls.ts`, `dj/midi.ts` | Typed commands for the live DJ deck and mixer, plus controller learn and routing |
| `dj/beatgrid.ts`, `dj/key.ts`, `dj/level.ts` | Tempo, first-beat, key and loudness analysis for loaded tracks |
| `dj/pitchShift.ts`, `dj/pitchShift.worklet.ts` | Key lock: overlap-add pitch shifting in an audio worklet |
| `stretch.ts` | WSOLA time-stretching and pitch-shifting |
| `encode.ts`, `loudness.ts` | WAV, FLAC and ZIP writers; BS.1770 loudness and true peak |
| `validate.ts`, `projectFile.ts`, `store.ts` | Session checks, portable files and browser storage |
| `projectIo.ts`, `merge.ts` | Opening and saving project files on each platform, recent projects, importing one session into another |
| `plugins.ts` | Plugin chains on sources, and the desktop bridge to the plugin host (scan, edit, render) |
| `restore.ts`, `restoreDsp.ts` | Repair modules, presets, the health check and spectrogram pictures; the STFT, AR interpolation and zero-phase filters under them |
| `restoreTools.ts` | Speed and tuning, wow and flutter, tracking hum removal, wind, rustle, plosives, lost highs, room tone, mono widening, time alignment, voice splitting and decay estimates |
| `restoreWorker.ts`, `restoreClient.ts`, `restoreModels.ts` | Runs restoration, checks and spectrograms in a worker, and loads the neural voice model there on first use |
| `effectGraph.ts` | The effect builder's lanes, LFOs, macros and starting points |
| `sfx.ts` | Sound designer recipes and their renderer |
| `import/` | Readers for other DAWs' project files (one module per format, plus ZIP, compound file and XML helpers) and the session builder |

The optional `onControls` callback on `DjMode` receives a `DjControlDispatch` while DJ mode is active. Use this dispatcher for another surface so the same engine and state handle transport, seeking, cues, loops, tempo, crossfader and master level. Cue slots are numbered 1 through 4. The callback receives `null` when DJ mode is deactivated.

The document, engine and commands are independent of the UI. Studio uses Web Audio, so it works wherever the web UI does.

### Not yet included

Dolby Atmos (ADM) masters and dialogue-gated loudness measurement. Neural amp models with FiLM conditioning, a conditioning network, grouped convolutions or a post-stack head. Plugins playing live while the session plays: plugins are rendered into clips (see [Plugins](#plugins-desktop-app)), so changing a plugin's setting means rendering again. Tempo changes are steps at bar lines (no gradual ramps), and tempo-synced delays follow the starting tempo.

### Saved audio and server limits

DJ mode uses the last complete set of stems for the selected source path and audio content. Changing separation mode publishes a new set. Previously rendered sets remain available on disk for existing projects. Older folders without a source manifest stay untouched. Separate the track again to use it in DJ mode.

The bundled Docker proxy streams project saves and bounces up to 2048 MiB. The account project list shows the configured server limit. Other proxies can enforce a smaller limit. On upload failure, keep a local project copy until the server accepts the replacement.

**Test server loopback** in OSC out checks how many of five test messages arrive at a temporary UDP listener on the server. On Windows, starting a new local target can take a moment while the server checks its own UDP path. Those probes stay private. Live beats and cues are sent once, since replaying one can trigger a stage action twice. The live count reports local acceptance only. For a remote stage receiver, check the receiver’s own input monitor.

If the server falls more than 256 messages behind, OSC stops and reports the backlog. Check the connection before starting again. Restarting sends the current tempo and enabled mixer values without replaying stale cues.
