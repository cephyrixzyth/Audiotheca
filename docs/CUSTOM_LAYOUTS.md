# Custom mixer and DJ layouts

Status: **built** (all three phases) (backlog item O8 in [ROADMAP_REMAINING.md](ROADMAP_REMAINING.md)).

The Studio mixer and DJ mode should be laid out however the user wants: as many DJ decks as the set needs, faders stacked in rows, and groups of controls that can be moved around the screen as one block. This page is the plan and the record of what is built.

## Goals

1. **Any number of DJ decks.** Two by default, up to eight (A to H). Each deck gets its own player, channel strip, key lock, headphone cue, stems and MIDI targets.
2. **Crossfader assignment per deck.** Each channel goes to the crossfader's left side, its right side, or straight through (not on the crossfader), so four or more decks still mix with one crossfader.
3. **Arrange the DJ surface.** Every deck, every channel strip, the master section and the crossfader is a block. Blocks sit in rows; blocks next to each other can be grouped and the group moves as one. Rows stack top to bottom. Built-in arrangements cover the common setups, and the user can save their own.
4. **Arrange the Studio mixer.** Channel strips can be grouped (named, coloured, collapsible), groups can be dragged to any place, and the mixer can be split into stacked rows of faders. A group can switch to compact strips (fader, meter, mute and solo only) so more faders fit on screen.
5. **Everything works without a mouse.** Each move has a keyboard and menu equivalent; drag and drop is a shortcut, not the only way.

## Shared layout model

Both surfaces use one model in `ui/src/studio/surfaceLayout.ts`:

```ts
type LayoutGroup = {
  id: string; name?: string; items: string[]; collapsed?: boolean; compact?: boolean;
  color?: string;   // #rrggbb tint
  width?: number;   // percent of the row; automatic without it
  gain?: number;    // group fader (linear); present when the group has one
  mute?: boolean; solo?: boolean;   // only with a group fader
};
type LayoutRow = { id: string; groups: LayoutGroup[] };
type SurfaceLayout = { rows: LayoutRow[] };
```

- An **item** is anything the surface can show: `deck:C`, `strip:C`, `master`, `crossfader` (then `crossfader:2` and on) in DJ mode; a track id or `master` in the Studio mixer.
- A **group** is one or more items that move together. A group with one item is a lone block.
- A **row** is a horizontal line of groups. Rows stack top to bottom; that is how faders are stacked.
- `normalizeLayout(layout, items)` drops items that no longer exist, removes empty groups and rows, and appends new items (a new track, a new deck) to the last row, so a saved layout never loses or duplicates a control.
- Pure operations, each covered by unit tests: move an item into a group or to its own block, move a group within or across rows, add a row, split a group, rename, collapse, compact.

## DJ mode

| Piece | Where |
|---|---|
| Deck list `A`..`H`, deck count, crossfader side and crossfader per deck | `studio/dj/decks.ts` |
| Engine adds and removes decks while running; key lock attaches to new decks; crossfader gains follow each deck's side and crossfader; booth output | `studio/dj/engine.ts` |
| MIDI targets for every deck slot; mappings for decks that are not shown are kept | `studio/dj/midi.ts` |
| Sync out follows any deck; MIDI CC mirror continues the 8-CC pattern per deck | `studio/syncOut.ts` |
| Eidolarium sends offer every deck | `studio/eidolariumTaps.ts` |
| Arrangement, presets and saved layouts (browser storage) | `studio/dj/djLayout.ts`, `components/studio/DjMode.tsx` |
| Channel strip, master section and crossfader as separate blocks | `components/studio/DjMixer.tsx` |
| Arrange editor | `components/studio/ArrangeSurface.tsx` |

Decisions:

- The deck count and arrangement are a DJ preference kept in the browser, like the DJ surface style. They are not part of a Studio project.
- The deck keys play one pair of decks at a time. Z, X, C and V choose the pair (A and B, C and D, E and F, G and H), starting on A and B.
- The phase meter compares the two decks on the crossfader's sides (the first left deck and the first right deck).
- Crossfaders: one by default, up to one per pair of decks (four). Decks pair up in order, and changing the count pairs them again. Each crossfader has its own position and curve. Two decks on one crossfader's opposite sides is the usual case, but any deck can go on any crossfader.
- The booth output takes the mix before the master level and has its own level and limiter, so it is a second master rather than a copy of the first. It plays through a media element on its own device; the master stays on the audio context's device.
- The 3D DJ booth shows every deck. Decks alternate left and right of the mixer and step outwards (C A, mixer, B D); decks E to H sit on a second tier. It shows every crossfader as a slot with its cap above a row of position keys; two to four crossfaders share the room of one, each a little smaller.
- Removing a deck stops and unloads it. Its mixer settings are forgotten.
- The surface style (dual decks, club mixer, performance pads) stays a separate choice; the built-in arrangements match each style.

## Studio mixer

| Piece | Where |
|---|---|
| `Session.mixerLayout?: SurfaceLayout` saved with the project, read back by the session validator | `studio/model.ts`, `studio/validate.ts`, `studio/mixerLayout.ts` |
| Grouped, stacked strips; compact strips; arrange mode | `components/studio/Mixer.tsx` |

Decisions:

- The layout is part of the session, so it saves in `.audiotheca` files and changes are undoable like any other mixer edit.
- A mixer group does not route audio; use a bus for that. A group can have a group fader with mute and solo. The fader multiplies each member's level after the member's own fader (in the engine's per-strip gate), so automation on the members keeps playing, post-fader sends follow, and the members' balance stays. Group mute and solo feed the same rule as track mute and solo (`audibleTracks`). Splitting a group ends its fader, mute, solo and width; its colour stays on the parts.
- A group's width is a percentage of its row, so a layout keeps its proportions in a different window size.
- Rows share the mixer's fitted height, so two rows of compact strips fit on a 1080p screen.

## Phases

1. **Phase 1 (built):** shared layout model; DJ decks 1 to 8 with crossfader sides; DJ arrange editor with presets and saved layouts; Studio mixer groups, rows and compact strips; docs.
2. **Phase 2 (built):** group faders with group mute and solo; drag a block's width; group colours.
3. **Phase 3 (built):** more than one crossfader (one per pair of decks); a booth output with its own level; every deck in the 3D booth.

Group fader automation and MIDI learn: a group with a fader is addressed as the strip `group:<group id>` (`groupStripId`, `stripOf`), so controls, automation lanes, write passes and MIDI mappings use the same paths as a track. Its lanes (volume and mute) and automation mode are saved on the group in the layout and end with the fader. In the engine each member strip has a group gain and a group mute gain after its own fader; a followed lane ramps those, otherwise they hold the fader's value.

Keyboard shortcuts for decks C to H: the deck keys are bound to a side of a pair, not to a deck (`DJ_KEYS` in `dj/phase.ts`), and `shortcutFor` resolves them against the pair chosen with Z, X, C or V. The chosen pair is not saved; it starts on A and B each time.

## Testing

- Unit: `surfaceLayout.test.ts` (model operations, group settings), `dj/booth.test.ts` (deck places in the 3D booth), `dj/decks.test.ts` (deck list, crossfader sides, sync partner), `dj/djLayout.test.ts` (presets, adding decks, saved layouts), `mixerLayout.test.ts`, and `syncOut`, `midi` and `eidolarium` for more decks.
- End to end: `e2e/custom-layouts.spec.ts` runs five decks, sets a crossfader side, moves and groups blocks, drags one into a new row, saves and reloads the layout; and groups, stacks, compacts, folds and resets Studio mixer strips; gives a mixer group a fader, mute, solo, colour and width; and runs two crossfaders over four decks.
