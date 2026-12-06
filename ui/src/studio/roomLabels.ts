/** Keep equipment labels legible without stretching glyphs to fit a narrow face. */
export function fitRoomLabel(
  text: string, maxWidth: number, nominalFont: number, measure: (text: string, font: number) => number,
) {
  const minimum = Math.ceil(nominalFont * 0.6);
  let font = nominalFont;
  while (font > minimum && measure(text, font) > maxWidth) font--;
  if (measure(text, font) <= maxWidth) return { text, font };

  const glyphs = Array.from(text);
  while (glyphs.length && measure(glyphs.join("") + "…", font) > maxWidth) glyphs.pop();
  return { text: glyphs.length ? glyphs.join("") + "…" : "", font };
}
