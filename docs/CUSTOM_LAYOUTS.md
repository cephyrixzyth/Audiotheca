# Custom mixer and DJ layouts

Status: **phase 1 built** (backlog item O8 in [ROADMAP_REMAINING.md](ROADMAP_REMAINING.md)).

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
type LayoutGroup = { id: string; name?: string; items: string[]; collapsed?: boolean; compact?: boolean };
type LayoutRow = { id: string; groups: LayoutGroup[] };
type SurfaceLayout = { rows: LayoutRow[] };
```

- An **item** is anything the surface can show: `deck:C`, `strip:C`, `master`, `crossfader` in DJ mode; a track id or `master` in the Studio mixer.
- A **group** is one or more items that move together. A group with one item is a lone block.
- A **row** is a horizontal line of groups. Rows stack top to bottom; that is how faders are stacked.
- `normalizeLayout(layout, items)` drops items that no longer exist, removes empty groups and rows, and appends new items (a new track, a new deck) to the last row, so a saved layout never loses or duplicates a control.
- Pure operations, each covered by unit tests: move an item into a group or to its own block, move a group within or across rows, add a row, split a group, rename, collapse, compact.

## DJ mode

| Piece | Where |
|---|---|
| Deck list `A`..`H`, deck count, crossfader side per deck | `studio/dj/decks.ts` |
| Engine adds and removes decks while running; key lock attaches to new decks; crossfader gains follow each deck's side | `studio/dj/engine.ts` |
| MIDI targets for every deck slot; mappings for decks that are not shown are kept | `studio/dj/midi.ts` |
| Sync out follows any deck; MIDI CC mirror continues the 8-CC pattern per deck | `studio/syncOut.ts` |
| Eidolarium sends offer every deck | `studio/eidolariumTaps.ts` |
| Arrangement, presets and saved layouts (browser storage) | `studio/dj/djLayout.ts`, `components/studio/DjMode.tsx` |
| Channel strip, master section and crossfader as separate blocks | `components/studio/DjMixer.tsx` |
| Arrange editor | `components/studio/ArrangeSurface.tsx` |

Decisions:

- The deck count and arrangement are a DJ preference kept in the browser, like the DJ surface style. They are not part of a Studio project.
- Keyboard shortcuts stay on decks A and B. Other decks use the on-screen controls or MIDI.
- The phase meter compares the two decks on the crossfader's sides (the first left deck and the first right deck).
- The 3D DJ booth keeps two decks (A and B).
- Removing a deck stops and unloads it. Its mixer settings are forgotten.
- The surface style (dual decks, club mixer, performance pads) stays a separate choice; the built-in arrangements match each style.

## Studio mixer

| Piece | Where |
|---|---|
| `Session.mixerLayout?: SurfaceLayout` saved with the project, read back by the session validator | `studio/model.ts`, `studio/validate.ts`, `studio/mixerLayout.ts` |
| Grouped, stacked strips; compact strips; arrange mode | `components/studio/Mixer.tsx` |

Decisions:

- The layout is part of the session, so it saves in `.audiotheca` files and changes are undoable like any other mixer edit.
- A mixer group is only a layout. It does not route audio; use a bus for that. (Linking faders within a group, VCA style, is listed under later phases.)
- Rows share the mixer's fitted height, so two rows of compact strips fit on a 1080p screen.

## Phases

1. **Phase 1 (built):** shared layout model; DJ decks 1 to 8 with crossfader sides; DJ arrange editor with presets and saved layouts; Studio mixer groups, rows and compact strips; docs.
2. **Phase 2:** per-group fader linking (VCA-style) and group mute/solo; drag a block's width; group colours.
3. **Phase 3:** more than one crossfader (one per pair of decks) and a second master or booth output; DJ layouts in the 3D booth.

## Testing

- Unit: `surfaceLayout.test.ts` (model operations), `dj/decks.test.ts` (deck list, crossfader sides, sync partner), `dj/djLayout.test.ts` (presets, adding decks, saved layouts), `mixerLayout.test.ts`, and `syncOut`, `midi` and `eidolarium` for more decks.
- End to end: `e2e/custom-layouts.spec.ts` runs five decks, sets a crossfader side, moves and groups blocks, drags one into a new row, saves and reloads the layout; and groups, stacks, compacts, folds and resets Studio mixer strips.
