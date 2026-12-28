import type { Clipboard } from "./edit";
import type { History } from "./history";
import type { Session } from "./model";

/** In-place so the transport immediately sees the same bank. Queued device
 * saves capture their own blobs and portable saves already hold a packed Blob. */
export function releaseUnusedMedia(
  bank: Map<string, AudioBuffer>,
  assets: Map<string, Blob>,
  current: Session,
  history: History<Session>,
  clipboard: Clipboard | null,
  rendering: Session | null,
) {
  // Most edits reuse the same immutable source array.
  const lists = new Set([current.sources]);
  if (clipboard) lists.add(clipboard.sources);
  if (rendering) lists.add(rendering.sources);
  for (const session of history.documents()) lists.add(session.sources);
  const keep = new Set<string>();
  for (const sources of lists) for (const source of sources) keep.add(source.id);
  for (const id of bank.keys()) if (!keep.has(id)) bank.delete(id);
  for (const id of assets.keys()) if (!keep.has(id)) assets.delete(id);
}
