import { STUDIO_VENUES, VENUE_IDS, type VenueId } from "./roomVenues";
import type { HeadsetLocomotion, WalkPace } from "./roomMotion";
import "./roomNavigation.css";
import clubThumb from "./assets/venues/thumbs/club.webp";
import controlThumb from "./assets/venues/thumbs/control-room.webp";
import stageThumb from "./assets/venues/thumbs/live-stage.webp";
import festivalThumb from "./assets/venues/thumbs/outdoor.webp";
import rehearsalThumb from "./assets/venues/thumbs/rehearsal.webp";
import theaterThumb from "./assets/venues/thumbs/theater.webp";

const thumbnails: Record<VenueId, string> = {
  "control-room": controlThumb, "live-stage": stageThumb, outdoor: festivalThumb,
  club: clubThumb, rehearsal: rehearsalThumb, theater: theaterThumb,
};

const preferencesKey = "audiotheca.studio.room.v1";
const locomotionOptions: [HeadsetLocomotion, string][] = [
  ["walk", "Thumbstick walk + snap turn"],
  ["snap", "Snap turn only"],
  ["off", "Physical movement only"],
];

export type DesktopEyeHeight = "standing" | "seated";

type RoomPreferences = {
  venue: VenueId;
  locomotion: HeadsetLocomotion;
  pace: WalkPace;
  eyeHeight: DesktopEyeHeight;
};

export function roomPreferences(reducedMotion: boolean): RoomPreferences {
  const defaults: RoomPreferences = {
    venue: "control-room", locomotion: reducedMotion ? "snap" : "walk",
    pace: reducedMotion ? "gentle" : "normal", eyeHeight: "standing",
  };
  try {
    const saved = JSON.parse(localStorage.getItem(preferencesKey) ?? "null");
    return {
      venue: VENUE_IDS.find((id) => id === saved?.venue) ?? defaults.venue,
      locomotion: locomotionOptions.find(([id]) => id === saved?.locomotion)?.[0] ?? defaults.locomotion,
      pace: saved?.pace === "normal" || saved?.pace === "gentle" ? saved.pace : defaults.pace,
      eyeHeight: saved?.eyeHeight === "seated" ? "seated" : defaults.eyeHeight,
    };
  } catch {
    return defaults;
  }
}

export function saveRoomPreferences(preferences: RoomPreferences) {
  try {
    localStorage.setItem(preferencesKey, JSON.stringify(preferences));
  } catch {
    // The room remains usable if browser storage is unavailable.
  }
}

let nextLabelId = 0;

export function roomNavigation(host: HTMLElement, actions: {
  venue: (id: VenueId) => void;
  locomotion: (mode: HeadsetLocomotion) => void;
  pace: (pace: WalkPace) => void;
  eyeHeight: (height: DesktopEyeHeight) => void;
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
  // A picture strip for pointer users. The Venue list stays the keyboard and screen-reader control.
  const gallery = document.createElement("div");
  gallery.className = "studio-venue-gallery";
  gallery.setAttribute("aria-hidden", "true");
  const cards = new Map<VenueId, HTMLButtonElement>();
  for (const id of VENUE_IDS) {
    const card = document.createElement("button");
    card.type = "button";
    card.tabIndex = -1;
    card.dataset.venue = id;
    const image = document.createElement("img");
    image.src = thumbnails[id];
    image.alt = "";
    image.loading = "lazy";
    image.width = 128;
    image.height = 72;
    const caption = document.createElement("span");
    caption.textContent = STUDIO_VENUES[id].label;
    card.append(image, caption);
    card.addEventListener("click", () => {
      if (venue.disabled) return;
      venue.value = id;
      actions.venue(id);
    });
    cards.set(id, card);
    gallery.append(card);
  }
  const showVenue = () => {
    for (const [id, card] of cards) card.classList.toggle("is-on", id === venue.value);
  };
  venue.addEventListener("change", showVenue);
  const locomotion = select("Headset locomotion", locomotionOptions, actions.locomotion);
  const pace = select<WalkPace>("Walk pace", [["normal", "Normal"], ["gentle", "Gentle"]], actions.pace);
  const eyeHeight = select<DesktopEyeHeight>("Desktop eye height", [["standing", "Standing"], ["seated", "Seated"]], actions.eyeHeight);
  const walk = button("Walk room", actions.toggleWalk);
  const reset = button("Return to entry", actions.reset);
  reset.hidden = true;
  const help = document.createElement("p");
  help.id = "studio-venue-keys-" + ++nextLabelId;
  help.textContent = "WASD or ↑/↓ to walk. ←/→ to turn. Page Up/Down to look. Esc to exit walk mode.";
  help.hidden = true;
  root.append(help, gallery);
  host.before(root);

  return {
    root, venue, locomotion, pace, eyeHeight, walk, help,
    showVenue,
    setWalking(active: boolean) {
      walk.textContent = active ? "Exit walk mode" : "Walk room";
      reset.hidden = !active;
      help.hidden = !active;
    },
    setImmersive(active: boolean) {
      for (const input of [venue, locomotion, pace, eyeHeight, walk, reset]) input.disabled = active;
      gallery.classList.toggle("is-disabled", active);
    },
  };
}
