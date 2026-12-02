/**
 * Clip scripts: a small sample-by-sample language for reshaping a clip's
 * audio. A script is a list of lines, `name = expression`; the last line is
 * the output sample. Variables keep their value from one sample to the next,
 * so a line like `lp = lp + (x - lp) * 0.1` makes a filter. A line that sets
 * `length` is worked out once, before the audio, and sets the output length
 * in seconds.
 *
 * Scripts can only do arithmetic on the audio: there is no access to the page,
 * the network or files, so a script shared in a session file is safe to run.
 */

export const MAX_SCRIPT = 4000;
export const MAX_SCRIPT_SECONDS = 600;

export type ScriptInput = { channels: Float32Array[]; rate: number; beat: number };

/** Names a script can read. */
export const SCRIPT_VARIABLES: [string, string][] = [
  ["x", "this channel's sample at the current time"],
  ["left, right", "the left and right samples at the current time"],
  ["t", "time in seconds from the start of the audio"],
  ["i", "sample number"],
  ["ch", "0 on the left channel, 1 on the right"],
  ["len", "length of the original audio in seconds"],
  ["rate", "sample rate"],
  ["beat", "one beat at the session tempo, in seconds"],
  ["pi", "3.14159…"],
];

export const SCRIPT_FUNCTIONS =
  "sin cos tan abs min max floor ceil round fract sqrt exp log pow tanh sign clamp(v, lo, hi) mix(a, b, k) noise() input(seconds)";

export const SCRIPT_EXAMPLES: { name: string; code: string }[] = [
  { name: "Tremolo", code: "# Four wobbles a second\nx * (0.6 + 0.4 * sin(2 * pi * 4 * t))" },
  { name: "Bitcrush", code: "# Fewer levels, rougher sound\nstep = 1 / 12\nround(x / step) * step" },
  { name: "Low-pass", code: "# A one-pole filter: lp keeps its value between samples\nlp = lp + (x - lp) * 0.06\nlp" },
  { name: "Stutter eighths", code: "# Repeat the first half of every eighth note\nslice = beat / 2\ninput(floor(t / slice) * slice + t % (slice / 2))" },
  { name: "Reverse beats", code: "# Play each beat backwards\ninput(floor(t / beat) * beat + beat - t % beat)" },
  { name: "Tape stop", code: "# Slow to a halt over the whole clip\nspeed = max(0, 1 - t / len)\npos = pos + speed / rate\ninput(pos)" },
  { name: "Half speed", code: "# Twice as long, an octave down\nlength = len * 2\ninput(t / 2)" },
  { name: "Ring modulator", code: "x * sin(2 * pi * 330 * t)" },
  { name: "Gate on beats", code: "# Let through the first third of each beat\n(t % beat < beat / 3) ? x : 0" },
  { name: "Wide stereo", code: "# Push the sides out\nmid = (left + right) / 2\nside = (left - right) / 2\nmid + side * (ch == 0 ? 2 : -2)" },
];

/* ---------------- Parsing ---------------- */

type Token = { kind: "num" | "name" | "op" | "end"; text: string; at: number };

export class ScriptError extends Error {}

function tokenize(line: string, lineNo: number): Token[] {
  const out: Token[] = [];
  let k = 0;
  while (k < line.length) {
    const c = line[k];
    if (c === " " || c === "\t") {
      k++;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(line.slice(k));
    if (num) {
      out.push({ kind: "num", text: num[0], at: k });
      k += num[0].length;
      continue;
    }
    const name = /^[a-z_][a-z0-9_]*/i.exec(line.slice(k));
    if (name) {
      out.push({ kind: "name", text: name[0], at: k });
      k += name[0].length;
      continue;
    }
    const op = ["**", "<=", ">=", "==", "!=", "&&", "||"].find((o) => line.startsWith(o, k)) ?? ("+-*/%^()<>!?:,=".includes(c) ? c : null);
    if (!op) throw new ScriptError(`Line ${lineNo}: "${c}" isn't understood.`);
    out.push({ kind: "op", text: op === "^" ? "**" : op, at: k });
    k += op.length;
  }
  out.push({ kind: "end", text: "", at: line.length });
  return out;
}

type Fn = (s: State) => number;
type State = {
  vars: Float64Array;
  x: number;
  left: number;
  right: number;
  t: number;
  i: number;
  ch: number;
  read: (time: number) => number;
  noise: () => number;
};

const FUNCTIONS: Record<string, { args: number; fn: (...a: number[]) => number }> = {
  sin: { args: 1, fn: Math.sin },
  cos: { args: 1, fn: Math.cos },
  tan: { args: 1, fn: Math.tan },
  abs: { args: 1, fn: Math.abs },
  floor: { args: 1, fn: Math.floor },
  ceil: { args: 1, fn: Math.ceil },
  round: { args: 1, fn: Math.round },
  fract: { args: 1, fn: (v) => v - Math.floor(v) },
  sqrt: { args: 1, fn: (v) => Math.sqrt(Math.max(0, v)) },
  exp: { args: 1, fn: Math.exp },
  log: { args: 1, fn: (v) => (v > 0 ? Math.log(v) : 0) },
  tanh: { args: 1, fn: Math.tanh },
  sign: { args: 1, fn: Math.sign },
  min: { args: 2, fn: Math.min },
  max: { args: 2, fn: Math.max },
  pow: { args: 2, fn: Math.pow },
  clamp: { args: 3, fn: (v, a, b) => Math.min(b, Math.max(a, v)) },
  mix: { args: 3, fn: (a, b, k) => a + (b - a) * k },
};

const BUILTINS = new Set(["x", "left", "right", "t", "i", "ch", "len", "rate", "beat", "pi", "noise", "input", ...Object.keys(FUNCTIONS)]);

class Parser {
  k = 0;
  constructor(
    private tokens: Token[],
    private lineNo: number,
    private slot: (name: string) => number,
    private consts: { len: number; rate: number; beat: number },
  ) {}
  private fail(msg: string): never {
    throw new ScriptError(`Line ${this.lineNo}: ${msg}`);
  }
  private peek() {
    return this.tokens[this.k];
  }
  private take(text?: string) {
    const tok = this.tokens[this.k];
    if (text !== undefined && tok.text !== text) this.fail(tok.kind === "end" ? `expected "${text}" at the end.` : `expected "${text}" before "${tok.text}".`);
    this.k++;
    return tok;
  }
  done() {
    if (this.peek().kind !== "end") this.fail(`"${this.peek().text}" is unexpected here.`);
  }
  expr(): Fn {
    const test = this.or();
    if (this.peek().text !== "?") return test;
    this.take("?");
    const yes = this.expr();
    this.take(":");
    const no = this.expr();
    return (s) => (test(s) ? yes(s) : no(s));
  }
  private binary(next: () => Fn, ops: Record<string, (a: number, b: number) => number>): Fn {
    let left = next();
    while (this.peek().kind === "op" && ops[this.peek().text]) {
      const f = ops[this.take().text];
      const a = left,
        b = next();
      left = (s) => f(a(s), b(s));
    }
    return left;
  }
  private or(): Fn {
    return this.binary(() => this.and(), { "||": (a, b) => (a || b ? 1 : 0) });
  }
  private and(): Fn {
    return this.binary(() => this.compare(), { "&&": (a, b) => (a && b ? 1 : 0) });
  }
  private compare(): Fn {
    return this.binary(() => this.sum(), {
      "<": (a, b) => +(a < b),
      "<=": (a, b) => +(a <= b),
      ">": (a, b) => +(a > b),
      ">=": (a, b) => +(a >= b),
      "==": (a, b) => +(a === b),
      "!=": (a, b) => +(a !== b),
    });
  }
  private sum(): Fn {
    return this.binary(() => this.product(), { "+": (a, b) => a + b, "-": (a, b) => a - b });
  }
  private product(): Fn {
    return this.binary(() => this.unary(), {
      "*": (a, b) => a * b,
      "/": (a, b) => (b === 0 ? 0 : a / b),
      "%": (a, b) => (b === 0 ? 0 : a - b * Math.floor(a / b)),
    });
  }
  private unary(): Fn {
    const op = this.peek().text;
    if (this.peek().kind === "op" && (op === "-" || op === "+" || op === "!")) {
      this.take();
      const v = this.unary();
      return op === "-" ? (s) => -v(s) : op === "!" ? (s) => +!v(s) : v;
    }
    return this.power();
  }
  private power(): Fn {
    const base = this.atom();
    if (this.peek().text !== "**") return base;
    this.take();
    const exp = this.unary();
    return (s) => base(s) ** exp(s);
  }
  private atom(): Fn {
    const tok = this.take();
    if (tok.kind === "num") {
      const v = Number(tok.text);
      return () => v;
    }
    if (tok.text === "(") {
      const v = this.expr();
      this.take(")");
      return v;
    }
    if (tok.kind !== "name") this.fail(tok.kind === "end" ? "the line ends too soon." : `"${tok.text}" is unexpected here.`);
    const name = tok.text;
    if (this.peek().text === "(") return this.call(name);
    switch (name) {
      case "x":
        return (s) => s.x;
      case "left":
        return (s) => s.left;
      case "right":
        return (s) => s.right;
      case "t":
        return (s) => s.t;
      case "i":
        return (s) => s.i;
      case "ch":
        return (s) => s.ch;
      case "pi":
        return () => Math.PI;
      case "len":
      case "rate":
      case "beat": {
        const v = this.consts[name];
        return () => v;
      }
    }
    if (FUNCTIONS[name] || name === "noise" || name === "input") this.fail(`${name} needs brackets, like ${name}(…).`);
    const at = this.slot(name);
    return (s) => s.vars[at];
  }
  private call(name: string): Fn {
    this.take("(");
    const args: Fn[] = [];
    if (this.peek().text !== ")") {
      args.push(this.expr());
      while (this.peek().text === ",") {
        this.take();
        args.push(this.expr());
      }
    }
    this.take(")");
    const want = name === "noise" ? 0 : name === "input" ? 1 : FUNCTIONS[name]?.args;
    if (want === undefined) this.fail(`there is no function called ${name}.`);
    if (args.length !== want) this.fail(`${name} takes ${want === 0 ? "nothing" : want === 1 ? "one value" : want + " values"}.`);
    if (name === "noise") return (s) => s.noise();
    if (name === "input") {
      const a = args[0];
      return (s) => s.read(a(s));
    }
    const f = FUNCTIONS[name].fn;
    if (want === 1) {
      const a = args[0];
      return (s) => f(a(s));
    }
    if (want === 2) {
      const [a, b] = args;
      return (s) => f(a(s), b(s));
    }
    const [a, b, c] = args;
    return (s) => f(a(s), b(s), c(s));
  }
}

export type Compiled = { length?: Fn; lines: { slot: number; fn: Fn }[]; result: Fn; slots: number };

/** Checks and compiles a script. Throws ScriptError with a line number on a mistake. */
export function compileScript(code: string, consts: { len: number; rate: number; beat: number }): Compiled {
  if (code.length > MAX_SCRIPT) throw new ScriptError(`Scripts can be up to ${MAX_SCRIPT} characters.`);
  const names = new Map<string, number>();
  const slot = (name: string) => {
    if (!names.has(name)) names.set(name, names.size);
    return names.get(name)!;
  };
  const lines: { slot: number; fn: Fn }[] = [];
  let length: Fn | undefined;
  let result: Fn | undefined;
  code.split("\n").forEach((raw, index) => {
    const lineNo = index + 1;
    const text = raw.replace(/#.*$/, "").trim();
    if (!text) return;
    const tokens = tokenize(text, lineNo);
    const p = new Parser(tokens, lineNo, slot, consts);
    if (tokens[0].kind === "name" && tokens[1].text === "=") {
      const name = tokens[0].text;
      if (BUILTINS.has(name)) throw new ScriptError(`Line ${lineNo}: ${name} is built in and can't be set.`);
      p.k = 2;
      const fn = p.expr();
      p.done();
      if (name === "length") {
        if (length) throw new ScriptError(`Line ${lineNo}: length is set twice.`);
        length = fn;
        return;
      }
      const at = slot(name);
      lines.push({ slot: at, fn });
      result = (s) => s.vars[at];
      return;
    }
    const fn = p.expr();
    p.done();
    const at = slot("$" + lineNo);
    lines.push({ slot: at, fn });
    result = (s) => s.vars[at];
  });
  if (!result) throw new ScriptError("The script is empty. Its last line gives each output sample, for example: x * 0.5");
  return { length, lines, result, slots: names.size };
}

/** Seeded noise, so the same script gives the same audio every time. */
function noiseSource(seed: number) {
  let v = seed >>> 0 || 1;
  return () => {
    v ^= v << 13;
    v ^= v >>> 17;
    v ^= v << 5;
    return ((v >>> 0) / 4294967296) * 2 - 1;
  };
}

/** Runs a script over audio and returns the new channels. */
export function runClipScript(code: string, input: ScriptInput): Float32Array[] {
  const { channels, rate, beat } = input;
  const frames = channels[0]?.length ?? 0;
  const len = frames / rate;
  const program = compileScript(code, { len, rate, beat });
  const blank: State = { vars: new Float64Array(program.slots), x: 0, left: 0, right: 0, t: 0, i: 0, ch: 0, read: () => 0, noise: () => 0 };
  let seconds = program.length ? program.length(blank) : len;
  if (!Number.isFinite(seconds) || seconds <= 0) throw new ScriptError("length must be more than zero seconds.");
  seconds = Math.min(MAX_SCRIPT_SECONDS, seconds);
  const outFrames = Math.max(1, Math.round(seconds * rate));
  const left = channels[0];
  const right = channels[1] ?? channels[0];
  const outs = channels.map(() => new Float32Array(outFrames));
  channels.forEach((data, ch) => {
    const s: State = {
      vars: new Float64Array(program.slots),
      x: 0,
      left: 0,
      right: 0,
      t: 0,
      i: 0,
      ch,
      noise: noiseSource(9001 + ch),
      read: (time) => {
        const pos = time * rate;
        if (!(pos >= 0) || pos > frames - 1) return 0;
        const a = Math.floor(pos);
        const f = pos - a;
        return f ? data[a] + (data[Math.min(frames - 1, a + 1)] - data[a]) * f : data[a];
      },
    };
    const out = outs[ch];
    const lines = program.lines;
    for (let i = 0; i < outFrames; i++) {
      s.i = i;
      s.t = i / rate;
      s.x = i < frames ? data[i] : 0;
      s.left = i < frames ? left[i] : 0;
      s.right = i < frames ? right[i] : 0;
      for (let k = 0; k < lines.length; k++) s.vars[lines[k].slot] = lines[k].fn(s);
      const v = program.result(s);
      // Keep the output finite and within a sane range.
      out[i] = Number.isFinite(v) ? Math.max(-4, Math.min(4, v)) : 0;
    }
  });
  return outs;
}

/** Runs a script in a worker, stopping it after `timeout` milliseconds. */
export function runScriptInWorker(code: string, input: ScriptInput, timeout = 30_000): Promise<Float32Array[]> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./scriptWorker.ts", import.meta.url), { type: "module" });
    } catch {
      // No workers here: run it in place.
      try {
        resolve(runClipScript(code, input));
      } catch (err) {
        reject(err);
      }
      return;
    }
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new ScriptError(`The script took longer than ${Math.round(timeout / 1000)} seconds and was stopped.`));
    }, timeout);
    worker.onmessage = (e: MessageEvent<{ ok: boolean; channels?: Float32Array[]; error?: string }>) => {
      clearTimeout(timer);
      worker.terminate();
      if (e.data.ok) resolve(e.data.channels!);
      else reject(new ScriptError(e.data.error ?? "The script failed."));
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new ScriptError(e.message || "The script failed."));
    };
    // Copies, so the clip's own audio stays untouched.
    worker.postMessage({ code, input: { ...input, channels: input.channels.map((c) => c.slice()) } });
  });
}
