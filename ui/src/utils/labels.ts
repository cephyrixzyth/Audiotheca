/** Plain-language labels for engine ids (buckets, identification methods, match kinds). */

const OVERRIDES: Record<string, string> = {
  none: "Not identified",
  nfo: "NFO file",
  pe_header: "Installer header",
  user_override: "Your correction",
  hash_match: "Same file hash",
  same_product: "Same product",
  scene_id: "Scene release id",
  release_filename: "Release file name",
  name_strong: "Strong name match",
  scan_failed: "Scan failed",
  ucs: "UCS",
  bwf: "BWF",
  daw: "DAW",
};

/** "_unknown_vendor" -> "Unknown vendor", "ARCHIVE_PEEK" -> "Archive peek". The raw id is kept for tooltips. */
export function engineLabel(id: string | null | undefined): string {
  if (!id) return "";
  const key = id.replace(/^_+/, "").toLowerCase();
  if (OVERRIDES[key]) return OVERRIDES[key];
  const words = key.split(/[_\s-]+/).filter(Boolean).map(word => OVERRIDES[word] ?? word);
  if (!words.length) return id;
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
