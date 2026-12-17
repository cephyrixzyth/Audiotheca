/** Drag data for a trimmed range of a library sound: JSON {path, start, end}, with start and end from 0 to 1. */
export const CLIP_RANGE_MIME = "application/x-audiotheca-clip";
/** Matches FileExplorerContext's EXPLORER_PATH_MIME, kept here so Studio need not import the explorer. */
const PATH_MIME = "application/x-audiotheca-path";
const AUDIO = /\.(wav|wave|mp3|flac|ogg|aif|aiff|m4a)$/i;

/** The library sound (and range) a drag carries, or null when it carries none. */
export function readLibraryDrop(data: Pick<DataTransfer, "getData">): { path: string; trim?: [number, number] } | null {
  try {
    const raw = JSON.parse(data.getData(CLIP_RANGE_MIME) || "null") as { path?: unknown; start?: unknown; end?: unknown } | null;
    if (raw && typeof raw.path === "string" && raw.path) {
      const { start, end } = raw;
      const ok = typeof start === "number" && typeof end === "number" && start >= 0 && end <= 1 && start < end;
      const whole = ok && start === 0 && end === 1;
      return { path: raw.path, trim: ok && !whole ? [start, end] : undefined };
    }
  } catch {
    /* fall through to a plain path */
  }
  const path = data.getData(PATH_MIME);
  return path && AUDIO.test(path) ? { path } : null;
}
