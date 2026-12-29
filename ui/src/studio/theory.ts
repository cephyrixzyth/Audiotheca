/**
 * Scales, chords and progressions shared by the MIDI effects, the chord
 * track and the step sequencer.
 */

export const PITCH_NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];

export const SCALES: { id: string; name: string; steps: number[] }[] = [
  { id: "major", name: "Major", steps: [0, 2, 4, 5, 7, 9, 11] },
  { id: "minor", name: "Natural minor", steps: [0, 2, 3, 5, 7, 8, 10] },
  { id: "harmonicMinor", name: "Harmonic minor", steps: [0, 2, 3, 5, 7, 8, 11] },
  { id: "melodicMinor", name: "Melodic minor", steps: [0, 2, 3, 5, 7, 9, 11] },
  { id: "dorian", name: "Dorian", steps: [0, 2, 3, 5, 7, 9, 10] },
  { id: "phrygian", name: "Phrygian", steps: [0, 1, 3, 5, 7, 8, 10] },
  { id: "lydian", name: "Lydian", steps: [0, 2, 4, 6, 7, 9, 11] },
  { id: "mixolydian", name: "Mixolydian", steps: [0, 2, 4, 5, 7, 9, 10] },
  { id: "locrian", name: "Locrian", steps: [0, 1, 3, 5, 6, 8, 10] },
  { id: "majorPent", name: "Major pentatonic", steps: [0, 2, 4, 7, 9] },
  { id: "minorPent", name: "Minor pentatonic", steps: [0, 3, 5, 7, 10] },
  { id: "blues", name: "Blues", steps: [0, 3, 5, 6, 7, 10] },
  { id: "majorBlues", name: "Major blues", steps: [0, 2, 3, 4, 7, 9] },
  { id: "wholeTone", name: "Whole tone", steps: [0, 2, 4, 6, 8, 10] },
  { id: "diminished", name: "Diminished (half-whole)", steps: [0, 1, 3, 4, 6, 7, 9, 10] },
  { id: "phrygianDominant", name: "Phrygian dominant", steps: [0, 1, 4, 5, 7, 8, 10] },
  { id: "hungarianMinor", name: "Hungarian minor", steps: [0, 2, 3, 6, 7, 8, 11] },
  { id: "doubleHarmonic", name: "Double harmonic", steps: [0, 1, 4, 5, 7, 8, 11] },
  { id: "hirajoshi", name: "Hirajoshi", steps: [0, 2, 3, 7, 8] },
  { id: "inSen", name: "In sen", steps: [0, 1, 5, 7, 10] },
  { id: "pelog", name: "Pelog", steps: [0, 1, 3, 7, 8] },
  { id: "bebopDominant", name: "Bebop dominant", steps: [0, 2, 4, 5, 7, 9, 10, 11] },
  { id: "chromatic", name: "Chromatic", steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
];

export const CHORDS: { id: string; name: string; symbol: string; tones: number[] }[] = [
  { id: "maj", name: "Major", symbol: "", tones: [0, 4, 7] },
  { id: "min", name: "Minor", symbol: "m", tones: [0, 3, 7] },
  { id: "dim", name: "Diminished", symbol: "dim", tones: [0, 3, 6] },
  { id: "aug", name: "Augmented", symbol: "aug", tones: [0, 4, 8] },
  { id: "sus2", name: "Suspended 2nd", symbol: "sus2", tones: [0, 2, 7] },
  { id: "sus4", name: "Suspended 4th", symbol: "sus4", tones: [0, 5, 7] },
  { id: "5", name: "Power chord", symbol: "5", tones: [0, 7] },
  { id: "6", name: "Major 6th", symbol: "6", tones: [0, 4, 7, 9] },
  { id: "m6", name: "Minor 6th", symbol: "m6", tones: [0, 3, 7, 9] },
  { id: "7", name: "Dominant 7th", symbol: "7", tones: [0, 4, 7, 10] },
  { id: "maj7", name: "Major 7th", symbol: "maj7", tones: [0, 4, 7, 11] },
  { id: "m7", name: "Minor 7th", symbol: "m7", tones: [0, 3, 7, 10] },
  { id: "mMaj7", name: "Minor major 7th", symbol: "m(maj7)", tones: [0, 3, 7, 11] },
  { id: "m7b5", name: "Half-diminished", symbol: "m7♭5", tones: [0, 3, 6, 10] },
  { id: "dim7", name: "Diminished 7th", symbol: "dim7", tones: [0, 3, 6, 9] },
  { id: "add9", name: "Add 9", symbol: "add9", tones: [0, 4, 7, 14] },
  { id: "madd9", name: "Minor add 9", symbol: "m(add9)", tones: [0, 3, 7, 14] },
  { id: "9", name: "Dominant 9th", symbol: "9", tones: [0, 4, 7, 10, 14] },
  { id: "maj9", name: "Major 9th", symbol: "maj9", tones: [0, 4, 7, 11, 14] },
  { id: "m9", name: "Minor 9th", symbol: "m9", tones: [0, 3, 7, 10, 14] },
  { id: "11", name: "Dominant 11th", symbol: "11", tones: [0, 4, 7, 10, 14, 17] },
  { id: "m11", name: "Minor 11th", symbol: "m11", tones: [0, 3, 7, 10, 14, 17] },
  { id: "13", name: "Dominant 13th", symbol: "13", tones: [0, 4, 7, 10, 14, 21] },
  { id: "7sus4", name: "7 sus 4", symbol: "7sus4", tones: [0, 5, 7, 10] },
  { id: "7b9", name: "7 flat 9", symbol: "7♭9", tones: [0, 4, 7, 10, 13] },
  { id: "7s9", name: "7 sharp 9", symbol: "7♯9", tones: [0, 4, 7, 10, 15] },
  { id: "oct", name: "Octave", symbol: "(8va)", tones: [0, 12] },
];

export const scaleSteps = (id: string) => (SCALES.find((s) => s.id === id) ?? SCALES[0]).steps;
export const chordTones = (id: string) => (CHORDS.find((c) => c.id === id) ?? CHORDS[0]).tones;
export const chordSymbol = (root: number, quality: string, bass?: number) =>
  PITCH_NAMES[((root % 12) + 12) % 12] + (CHORDS.find((c) => c.id === quality)?.symbol ?? "") + (bass !== undefined && bass !== root ? "/" + PITCH_NAMES[((bass % 12) + 12) % 12] : "");

/** Pitch classes (0..11) of a scale on a root. */
export const scaleClasses = (root: number, scale: string) => new Set(scaleSteps(scale).map((x) => (x + root) % 12));

/**
 * Moves a pitch into a set of pitch classes. "nearest" picks the closer one
 * (down on a tie), "up" and "down" go one way, "remove" returns null for a
 * pitch outside the set.
 */
export function fitPitch(pitch: number, classes: Set<number>, mode: "nearest" | "up" | "down" | "remove" = "nearest"): number | null {
  if (!classes.size) return pitch;
  const inSet = (p: number) => classes.has(((p % 12) + 12) % 12);
  if (inSet(pitch)) return pitch;
  if (mode === "remove") return null;
  for (let d = 1; d < 12; d++) {
    if (mode !== "up" && inSet(pitch - d)) return pitch - d;
    if (mode !== "down" && inSet(pitch + d)) return pitch + d;
  }
  return pitch;
}

/** Maps the white keys from C to scale degrees, so playing white keys stays in any scale. */
export function whiteKeyToScale(pitch: number, root: number, scale: string) {
  const WHITE = [0, 2, 4, 5, 7, 9, 11];
  const cls = ((pitch % 12) + 12) % 12;
  const index = WHITE.indexOf(cls);
  if (index < 0) return null;
  const steps = scaleSteps(scale);
  const degree = (Math.floor(pitch / 12) - 5) * 7 + index;
  const oct = Math.floor(degree / steps.length);
  const step = ((degree % steps.length) + steps.length) % steps.length;
  return 60 + root + oct * 12 + steps[step];
}

/** Stacks thirds inside a scale from a pitch: a diatonic triad (3), seventh (4) or ninth (5). */
export function diatonicChord(pitch: number, root: number, scale: string, size = 3): number[] {
  const steps = scaleSteps(scale);
  const fitted = fitPitch(pitch, scaleClasses(root, scale)) ?? pitch;
  const cls = (((fitted - root) % 12) + 12) % 12;
  const index = Math.max(0, steps.indexOf(cls));
  const base = fitted - cls;
  const out: number[] = [];
  for (let k = 0; k < size; k++) {
    const d = index + k * 2;
    out.push(base + steps[d % steps.length] + 12 * Math.floor(d / steps.length));
  }
  return out;
}

/** Inverts (positive: move the lowest tones up an octave; negative: move the top ones down) and spreads a voicing. */
export function voice(pitches: number[], inversion = 0, spread = 0): number[] {
  const out = [...pitches].sort((a, b) => a - b);
  for (let i = 0; i < Math.abs(inversion); i++) {
    if (inversion > 0) out.push(out.shift()! + 12);
    else out.unshift(out.pop()! - 12);
  }
  // Open voicing: every second tone up an octave per spread step.
  if (spread > 0) for (let i = 1; i < out.length; i += 2) out[i] += 12 * spread;
  return out.sort((a, b) => a - b);
}

/** Roman-numeral progressions, as scale degrees (0-based) with a chord quality per degree. */
export const PROGRESSIONS: { id: string; name: string; scale: "major" | "minor"; chords: { degree: number; quality: string; bars?: number }[] }[] = [
  { id: "pop", name: "I–V–vi–IV (pop)", scale: "major", chords: [{ degree: 0, quality: "maj" }, { degree: 4, quality: "maj" }, { degree: 5, quality: "min" }, { degree: 3, quality: "maj" }] },
  { id: "fifties", name: "I–vi–IV–V (doo-wop)", scale: "major", chords: [{ degree: 0, quality: "maj" }, { degree: 5, quality: "min" }, { degree: 3, quality: "maj" }, { degree: 4, quality: "maj" }] },
  { id: "jazz", name: "ii–V–I (jazz)", scale: "major", chords: [{ degree: 1, quality: "m7" }, { degree: 4, quality: "7" }, { degree: 0, quality: "maj7", bars: 2 }] },
  { id: "canon", name: "Canon", scale: "major", chords: [0, 4, 5, 2, 3, 0, 3, 4].map((degree, i) => ({ degree, quality: [0, 0, 1, 1, 0, 0, 0, 0][i] ? "min" : "maj" })) },
  { id: "andalusian", name: "i–VII–VI–V (Andalusian)", scale: "minor", chords: [{ degree: 0, quality: "min" }, { degree: 6, quality: "maj" }, { degree: 5, quality: "maj" }, { degree: 4, quality: "maj" }] },
  { id: "epic", name: "i–VI–III–VII", scale: "minor", chords: [{ degree: 0, quality: "min" }, { degree: 5, quality: "maj" }, { degree: 2, quality: "maj" }, { degree: 6, quality: "maj" }] },
  { id: "minorPop", name: "vi–IV–I–V", scale: "major", chords: [{ degree: 5, quality: "min" }, { degree: 3, quality: "maj" }, { degree: 0, quality: "maj" }, { degree: 4, quality: "maj" }] },
  { id: "blues", name: "12-bar blues", scale: "major", chords: [0, 0, 0, 0, 3, 3, 0, 0, 4, 3, 0, 4].map((degree) => ({ degree, quality: "7" })) },
  { id: "soul", name: "I–IV (soul vamp)", scale: "major", chords: [{ degree: 0, quality: "maj7" }, { degree: 3, quality: "maj7" }] },
  { id: "neoSoul", name: "ii–iii–IV–V (neo soul)", scale: "major", chords: [{ degree: 1, quality: "m9" }, { degree: 2, quality: "m7" }, { degree: 3, quality: "maj9" }, { degree: 4, quality: "9" }] },
  { id: "lament", name: "i–iv–VII–III", scale: "minor", chords: [{ degree: 0, quality: "m7" }, { degree: 3, quality: "m7" }, { degree: 6, quality: "7" }, { degree: 2, quality: "maj7" }] },
];

/** Names a set of pitches as a chord: the best root and quality, or null. */
export function detectChord(pitches: number[]): { root: number; quality: string; bass: number } | null {
  if (pitches.length < 2) return null;
  const classes = new Set(pitches.map((p) => ((p % 12) + 12) % 12));
  const bass = ((Math.min(...pitches) % 12) + 12) % 12;
  let best: { root: number; quality: string; bass: number; score: number } | null = null;
  for (let root = 0; root < 12; root++)
    for (const c of CHORDS) {
      if (c.id === "oct") continue;
      const tones = new Set(c.tones.map((t) => (t + root) % 12));
      let hit = 0;
      for (const x of classes) if (tones.has(x)) hit++;
      const miss = tones.size - hit;
      const extra = classes.size - hit;
      const score = hit * 2 - miss * 1.5 - extra * 2 + (root === bass ? 0.75 : 0) - c.tones.length * 0.05;
      if (!best || score > best.score) best = { root, quality: c.id, bass, score };
    }
  return best && best.score > 2 ? { root: best.root, quality: best.quality, bass: best.bass } : null;
}
