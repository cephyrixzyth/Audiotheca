import { STUDIO_VENUES, VENUE_IDS, type VenueId } from "./roomVenues";
import type { HeadsetLocomotion } from "./roomMotion";
import "./roomNavigation.css";

const preferencesKey = "audiotheca.studio.room.v1";
const locomotionOptions: [HeadsetLocomotion, string][] = [
  ["walk", "Thumbstick walk + snap turn"],
  ["snap", "Snap turn only"],
  ["off", "Physical movement only"],
];

export function roomPreferences(reducedMotion: boolean) {
  const defaults = { venue: "control-room" as VenueId, locomotion: reducedMotion ? "snap" : "walk" } as const;
  try {
    const saved = JSON.parse(localStorage.getItem(preferencesKey) ?? "null");
    return {
      venue: VENUE_IDS.find((id) => id === saved?.venue) ?? defaults.venue,
      locomotion: locomotionOptions.find(([id]) => id === saved?.locomotion)?.[0] ?? defaults.locomotion,
    };
  } catch {
    return defaults;
  }
}

export function saveRoomPreferences(venue: VenueId, locomotion: HeadsetLocomotion) {
  try {
    localStorage.setItem(preferencesKey, JSON.stringify({ venue, locomotion }));
  } catch {
    // The room remains usable if browser storage is unavailable.
  }
}

let nextLabelId = 0;

export function roomNavigation(host: HTMLElement, actions: {
  venue: (id: VenueId) => void;
  locomotion: (mode: HeadsetLocomotion) => void;
  toggleWalk: () => void;
  reset: () => void;
}) {
  const root = document.createElement("div");
  root.className = "studio-venue-controls";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Venue navigation");

  function select<T extends string>(title: string, options: readonly (readonly [T, string])[], change: (id: T) => void) {
    const label = document.createElement("label");
    label.textContent = title;
    const input = document.createElement("select");
    for (const [id, name] of options) input.add(new Option(name, id));
    input.addEventListener("change", () => change(input.value as T));
    label.append(input);
    root.append(label);
    return input;
  }

  function button(label: string, onClick: () => void) {
    const input = document.createElement("button");
    input.type = "button";
    input.textContent = label;
    input.addEventListener("click", onClick);
    root.append(input);
    return input;
  }

  const venue = select("Venue", VENUE_IDS.map((id) => [id, STUDIO_VENUES[id].label] as const), actions.venue);
  const locomotion = select("Headset locomotion", locomotionOptions, actions.locomotion);
  const walk = button("Walk room", actions.toggleWalk);
  const reset = button("Return to entry", actions.reset);
  reset.hidden = true;
  const help = document.createElement("p");
  help.id = "studio-venue-keys-" + ++nextLabelId;
  help.textContent = "WASD or ↑/↓ to walk. ←/→ to turn. Page Up/Down to look. Esc to exit walk mode.";
  help.hidden = true;
  root.append(help);
  host.before(root);

  return {
    root, venue, locomotion, walk, help,
    setWalking(active: boolean) {
      walk.textContent = active ? "Exit walk mode" : "Walk room";
      reset.hidden = !active;
      help.hidden = !active;
    },
    setImmersive(active: boolean) {
      for (const input of [venue, locomotion, walk, reset]) input.disabled = active;
    },
  };
}
