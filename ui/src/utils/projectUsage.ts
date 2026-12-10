/** "Used by 3 projects: Song A, Song B, Song C" (names are capped by the API). */
export function projectUsageLabel(count?: number, names?: string[]): string | undefined {
  if (!count) return undefined;
  const label = `Used by ${count} project${count === 1 ? "" : "s"}`;
  if (!names?.length) return label;
  const more = count > names.length ? ` and ${count - names.length} more` : "";
  return `${label}: ${names.join(", ")}${more}`;
}
