import type { DeckId, DjTapSource } from "./dj/engine";
import type { StudioTapSource } from "./engine";
import type { Track } from "./model";

export type TapOption = { value: string; label: string; group: string };

/** The points in a Studio session that can be sent to Eidolarium. */
export function studioTapOptions(tracks: readonly Pick<Track, "id" | "name" | "kind">[]): TapOption[] {
  const options: TapOption[] = [
    { value: "master", label: "Master bus (what you hear)", group: "Mix" },
    { value: "monitor", label: "Metronome and input monitor", group: "Mix" },
  ];
  for (const kind of ["bus", "audio", "midi"] as const) {
    const group = kind === "bus" ? "Busses" : kind === "audio" ? "Audio tracks" : "MIDI tracks";
    for (const t of tracks.filter((x) => x.kind === kind)) {
      const name = t.name || "Untitled";
      options.push({ value: `post:${t.id}`, label: `${name} (after fader)`, group });
      options.push({ value: `pre:${t.id}`, label: `${name} (before fader)`, group });
    }
  }
  return options;
}

export function studioTapSource(value: string): StudioTapSource | null {
  if (value === "master" || value === "monitor") return value;
  const m = /^(pre|post):(.+)$/.exec(value);
  return m ? { track: m[2], point: m[1] as "pre" | "post" } : null;
}

const DJ_MIX_TAPS: TapOption[] = [
  { value: "master", label: "Master (what the room hears)", group: "Mix" },
  { value: "booth", label: "Booth output (at the booth level)", group: "Mix" },
  { value: "cue", label: "Headphone cue mix", group: "Mix" },
  { value: "input", label: "External input (mic or line)", group: "Mix" },
];

/** The points in the DJ mixer that can be sent to Eidolarium, for the decks shown. */
export function djTapOptions(decks: readonly DeckId[] = ["A", "B"]): TapOption[] {
  return [
    ...DJ_MIX_TAPS,
    ...decks.flatMap((id): TapOption[] => [
      { value: `${id}:mix`, label: `Deck ${id} as heard (after crossfader)`, group: `Deck ${id}` },
      { value: `${id}:fader`, label: `Deck ${id} (after channel fader)`, group: `Deck ${id}` },
    ]),
  ];
}
/** The two-deck list. */
export const DJ_TAP_OPTIONS: TapOption[] = djTapOptions();

export function djTapSource(value: string): DjTapSource | null {
  if (value === "master" || value === "booth" || value === "cue" || value === "input") return value;
  const m = /^([A-H]):(mix|fader)$/.exec(value);
  return m ? { deck: m[1] as DeckId, point: m[2] as "mix" | "fader" } : null;
}
