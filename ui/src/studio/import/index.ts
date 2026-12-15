/** Opening other DAWs' projects in Studio: which formats, how well, and the reader for each. */
import { isGzip, isZip, readText, unzlib } from "./archive";
import { isCfb } from "./cfb";
import { parseAaf } from "./aaf";
import { parseAbleton } from "./ableton";
import { parseArdour } from "./ardour";
import { parseAudition } from "./audition";
import { parseCubase, parseFl, parseProTools, parseRescue, parseStudioOne } from "./closed";
import { parseDawProject } from "./dawproject";
import { parseEdl } from "./edl";
import { parseLmms } from "./lmms";
import { parseOmf } from "./omf";
import { parseOtio } from "./otio";
import { parseReaper } from "./reaper";
import type { ImportedProject, Support } from "./types";

export type ProjectFormat = { id: string; label: string; extensions: string[]; support: Support; what: string };

/** Every project format Studio recognises, best supported first. Shown in the import dialog. */
export const PROJECT_FORMATS: ProjectFormat[] = [
  { id: "dawproject", label: "DAWproject (Bitwig, Studio One, Cubase 14+ and others)", extensions: [".dawproject"], support: "full", what: "Tracks, audio and MIDI clips, mixer levels, tempo and markers. Audio inside the file comes with it." },
  { id: "aaf", label: "AAF (Pro Tools, Logic, Cubase, Nuendo, Premiere, Resolve, Avid)", extensions: [".aaf"], support: "full", what: "Audio tracks, clips, clip gain, fades and markers, with embedded or linked audio." },
  { id: "omf", label: "OMF 2.0 (older Pro Tools, Logic, Cubase, Final Cut)", extensions: [".omf", ".omfi"], support: "partial", what: "Audio tracks, clips, clip gain and fades, with embedded or linked audio. Newer and less tested than AAF: prefer AAF when the other app offers both." },
  { id: "reaper", label: "REAPER", extensions: [".rpp", ".rpp-bak"], support: "full", what: "Tracks, audio and MIDI items, volume, pan, mute, fades, tempo and markers." },
  { id: "ardour", label: "Ardour / Mixbus", extensions: [".ardour"], support: "full", what: "Tracks, regions, gain, pan, mute, tempo and markers." },
  { id: "audition", label: "Adobe Audition", extensions: [".sesx"], support: "full", what: "Tracks and audio clips." },
  { id: "otio", label: "OpenTimelineIO", extensions: [".otio"], support: "full", what: "Audio tracks and clips with markers." },
  { id: "midi", label: "Standard MIDI file", extensions: [".mid", ".midi", ".smf"], support: "full", what: "Every part becomes a MIDI track with tempo." },
  { id: "ableton", label: "Ableton Live", extensions: [".als"], support: "partial", what: "Arrangement audio and MIDI clips (loops unrolled), mixer levels, tempo and locators. Tempo stretching, devices and session clips are left out." },
  { id: "lmms", label: "LMMS", extensions: [".mmp", ".mmpz"], support: "partial", what: "Instrument and Beat/Bassline patterns as MIDI, sample tracks, levels and tempo. Instruments, effects and automation are left out." },
  { id: "studioone", label: "Studio One", extensions: [".song"], support: "partial", what: "Audio tracks and events, best effort. Export DAWproject for everything." },
  { id: "edl", label: "Edit decision list (CMX 3600)", extensions: [".edl"], support: "partial", what: "Audio events placed by timecode." },
  { id: "protools", label: "Pro Tools", extensions: [".ptx", ".ptf", ".pts"], support: "media", what: "The audio the session uses. Export AAF from Pro Tools for the arrangement." },
  { id: "cubase", label: "Cubase / Nuendo", extensions: [".cpr", ".npr"], support: "media", what: "The audio the project uses. Export AAF or DAWproject for the arrangement." },
  { id: "fl", label: "FL Studio", extensions: [".flp"], support: "media", what: "Tempo and the samples the project uses." },
  { id: "logic", label: "Logic Pro (add the .logicx package folder)", extensions: [".logicx"], support: "media", what: "The audio in the project. Export AAF from Logic for the arrangement." },
  { id: "bitwig", label: "Bitwig Studio", extensions: [".bwproject"], support: "none", what: "Use File → Export → DAWproject in Bitwig, then import that." },
  { id: "garageband", label: "GarageBand", extensions: [".band"], support: "none", what: "Open the project in Logic and export AAF, or share the tracks as audio." },
  { id: "reason", label: "Reason", extensions: [".reason", ".rns"], support: "none", what: "Export audio stems or MIDI from Reason and import those." },
  { id: "audacity", label: "Audacity", extensions: [".aup3", ".aup"], support: "none", what: "Use File → Export → Export Multiple in Audacity and import the files." },
];

export const PROJECT_ACCEPT = PROJECT_FORMATS.flatMap((f) => f.extensions).join(",");
export const SUPPORT_LABEL: Record<Support, string> = { full: "Full", partial: "Partial", media: "Audio only", none: "Not readable" };

export function formatFor(name: string): ProjectFormat | undefined {
  const lower = name.toLowerCase();
  return PROJECT_FORMATS.find((f) => f.extensions.some((e) => lower.endsWith(e)));
}

/**
 * Reads a project file. `folder` lists the other files the person added (for packages
 * such as Logic's, which are folders, and for formats that only yield media).
 */
export async function parseProject(name: string, bytes: Uint8Array, folder: string[] = []): Promise<ImportedProject> {
  const format = formatFor(name);
  const text = () => readText(bytes);
  switch (format?.id) {
    case "dawproject":
      return parseDawProject(bytes, name);
    case "aaf":
      return parseAaf(bytes, name);
    case "omf":
      return parseOmf(bytes, name);
    case "reaper":
      return parseReaper(await text(), name);
    case "ardour":
      return parseArdour(await text(), name);
    case "audition":
      return parseAudition(await text(), name);
    case "otio":
      return parseOtio(await text(), name);
    case "ableton":
      return parseAbleton(await text(), name);
    case "lmms": {
      // .mmpz is a 4-byte length followed by a zlib stream.
      const raw = /\.mmpz$/i.test(name) && !isGzip(bytes) ? await unzlib(bytes.subarray(4)) : bytes;
      return parseLmms(await readText(raw), name);
    }
    case "studioone":
      return parseStudioOne(bytes, name);
    case "edl":
      return parseEdl(await text(), name);
    case "protools":
      return parseProTools(bytes, name);
    case "cubase":
      return parseCubase(bytes, name);
    case "fl":
      return parseFl(bytes, name);
    case "logic":
      return parseRescue("Logic Pro project", name, folder, "For the arrangement, use File → Export → Project as AAF File in Logic and import the AAF.");
    case undefined:
      break;
    default:
      return parseRescue(format!.label + " project", name, folder, format!.what);
  }
  // Unknown extension: sniff the content.
  if (isCfb(bytes)) return parseAaf(bytes, name);
  if (isZip(bytes)) return parseDawProject(bytes, name);
  const head = new TextDecoder().decode(bytes.subarray(0, 512));
  if (head.includes("<REAPER_PROJECT")) return parseReaper(await text(), name);
  if (head.includes("<Session") && head.includes("sample-rate")) return parseArdour(await text(), name);
  if (head.includes("OTIO_SCHEMA")) return parseOtio(await text(), name);
  throw new Error(`Studio does not recognise ${name} as a project. Supported formats: ${PROJECT_FORMATS.filter((f) => f.support !== "none").map((f) => f.label.split(" (")[0]).join(", ")}.`);
}

export type { ImportedProject };
