/**
 * Sends Audiotheca audio to Eidolarium, the audio-reactive stage and
 * projection app, over an audio-only WebRTC connection.
 *
 * Pairing is copy and paste: Audiotheca makes a send-only offer, Eidolarium
 * answers it (Stage › Pair Audiotheca master), and the answer is pasted back
 * here. No server is involved, so it works between two windows on the same
 * computer or across a local network. Each send is its own connection, so
 * different sources (the master, a bus, a deck) can feed different
 * Eidolarium windows, or the same window one at a time.
 */

/** Eidolarium refuses pairing text over this size. */
export const MAX_PAIRING_TEXT = 65536;
/** How long to wait for the local network candidates before giving up. */
export const GATHER_TIMEOUT_MS = 10000;

export type SendState = "idle" | "offering" | "waiting" | "connecting" | "connected" | "failed" | "closed";

/**
 * True when an SDP is what Eidolarium accepts: one audio section and nothing
 * else, sent one way only.
 */
export function isSendOnlyAudio(sdp: string) {
  const lines = sdp.split(/\r?\n/);
  const media = lines.filter((line) => line.startsWith("m="));
  return media.length === 1 && media[0].startsWith("m=audio ") && lines.includes("a=sendonly") &&
    !lines.some((line) => /^a=(recvonly|sendrecv|inactive)$/.test(line));
}

/** Reads the answer pasted from Eidolarium, or explains what is wrong with it. */
export function parseAnswer(raw: string): RTCSessionDescriptionInit {
  const text = raw.trim();
  if (!text) throw new Error("Paste the answer Eidolarium created.");
  if (text.length > MAX_PAIRING_TEXT) throw new Error("That text is too long to be an Eidolarium answer.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("That is not an Eidolarium answer. Copy the whole answer box, including the braces.");
  }
  const answer = parsed as { type?: unknown; sdp?: unknown } | null;
  if (answer?.type === "offer") throw new Error("That is an offer. Paste the answer Eidolarium made from it.");
  if (answer?.type !== "answer" || typeof answer.sdp !== "string") throw new Error("That is not an Eidolarium answer.");
  const lines = answer.sdp.split(/\r?\n/);
  const media = lines.filter((line) => line.startsWith("m="));
  if (media.length !== 1 || !media[0].startsWith("m=audio ")) throw new Error("That answer is not for an audio send.");
  return { type: "answer", sdp: answer.sdp };
}

/**
 * Asks the receiver for full-band stereo Opus. Browsers send mono unless the
 * answer says the far end wants stereo, and Eidolarium's answer does not, so
 * the setting is added to the answer on this side before it is applied.
 */
export function preferStereo(sdp: string, maxBitrate = 256000) {
  const opus = /^a=rtpmap:(\d+) opus\/48000\/2$/im.exec(sdp)?.[1];
  if (!opus) return sdp;
  const eol = sdp.includes("\r\n") ? "\r\n" : "\n";
  const extra: Record<string, string> = { stereo: "1", "sprop-stereo": "1", maxaveragebitrate: String(maxBitrate) };
  const fmtp = new RegExp(`^a=fmtp:${opus} (.*)$`, "m");
  if (!fmtp.test(sdp)) {
    const params = Object.entries(extra).map(([k, v]) => `${k}=${v}`).join(";");
    return sdp.replace(new RegExp(`^(a=rtpmap:${opus} opus/48000/2)$`, "im"), `$1${eol}a=fmtp:${opus} ${params}`);
  }
  return sdp.replace(fmtp, (_, existing: string) => {
    const params = new Map(existing.split(";").filter(Boolean).map((p) => {
      const [k, ...v] = p.trim().split("=");
      return [k, v.join("=")] as [string, string];
    }));
    for (const [k, v] of Object.entries(extra)) params.set(k, v);
    return `a=fmtp:${opus} ${[...params].map(([k, v]) => `${k}=${v}`).join(";")}`;
  });
}

function gathered(peer: RTCPeerConnection, timeout = GATHER_TIMEOUT_MS) {
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      if (peer.iceGatheringState !== "complete") return;
      done();
      resolve();
    };
    const timer = setTimeout(() => {
      done();
      // Whatever was gathered is usually enough on one computer or a LAN.
      if (peer.localDescription) resolve();
      else reject(new Error("Timed out preparing the connection."));
    }, timeout);
    const done = () => {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", check);
    };
    peer.addEventListener("icegatheringstatechange", check);
    check();
  });
}

export type SendOptions = {
  /** Ask the receiver for full-band stereo (default on). */
  stereo?: boolean;
  /** Target Opus bitrate in bits per second, when stereo is on. */
  bitrate?: number;
  onState?: (state: SendState) => void;
};

/**
 * One send: an audio node in, a WebRTC connection out. Create it with the
 * context the source lives in, connect the source to `input`, then call
 * `offer()`, give the text to Eidolarium and pass its answer to `accept()`.
 */
export class EidolariumSend {
  readonly input: GainNode;
  private readonly destination: MediaStreamAudioDestinationNode;
  private peer: RTCPeerConnection | null = null;
  private current: SendState = "idle";

  constructor(context: AudioContext, private readonly options: SendOptions = {}) {
    this.input = context.createGain();
    this.destination = context.createMediaStreamDestination();
    this.destination.channelCount = 2;
    this.input.connect(this.destination);
  }

  get state() {
    return this.current;
  }

  private set(state: SendState) {
    this.current = state;
    this.options.onState?.(state);
  }

  /** Level sent, as a gain (1 = unchanged). */
  setTrim(gain: number) {
    this.input.gain.value = Math.max(0, Math.min(4, gain));
  }

  /** Starts a new connection and returns the offer text to paste into Eidolarium. */
  async offer(): Promise<string> {
    if (typeof RTCPeerConnection === "undefined") throw new Error("This browser cannot make WebRTC connections.");
    this.closePeer();
    this.set("offering");
    const peer = new RTCPeerConnection({ iceServers: [] });
    this.peer = peer;
    peer.addEventListener("connectionstatechange", () => {
      if (this.peer !== peer) return;
      const s = peer.connectionState;
      if (s === "connected") this.set("connected");
      else if (s === "failed") this.set("failed");
      else if (s === "disconnected" || s === "closed") this.set(this.current === "connected" ? "failed" : this.current);
    });
    const stream = this.destination.stream;
    for (const track of stream.getAudioTracks()) peer.addTransceiver(track, { direction: "sendonly", streams: [stream] });
    try {
      await peer.setLocalDescription(await peer.createOffer());
      await gathered(peer);
      const local = peer.localDescription;
      if (this.peer !== peer || !local) throw new Error("The send was stopped.");
      if (!isSendOnlyAudio(local.sdp)) throw new Error("The browser made an offer Eidolarium cannot read.");
      this.set("waiting");
      return JSON.stringify({ type: local.type, sdp: local.sdp });
    } catch (error) {
      if (this.peer === peer) {
        this.closePeer();
        this.set("failed");
      }
      throw error;
    }
  }

  /** Applies the answer pasted from Eidolarium. */
  async accept(raw: string) {
    const peer = this.peer;
    if (!peer || this.current !== "waiting") throw new Error("Create an offer first.");
    const answer = parseAnswer(raw);
    if (this.options.stereo !== false) answer.sdp = preferStereo(answer.sdp!, this.options.bitrate);
    this.set("connecting");
    try {
      await peer.setRemoteDescription(answer);
    } catch (error) {
      this.set("waiting");
      throw new Error("Eidolarium's answer did not match this offer. Create a new offer and pair again.", { cause: error });
    }
  }

  private closePeer() {
    const peer = this.peer;
    this.peer = null;
    peer?.getSenders().forEach((sender) => sender.track && peer.removeTrack(sender));
    peer?.close();
  }

  /** Ends the connection; the send can make a new offer afterwards. */
  stop() {
    this.closePeer();
    this.set("closed");
  }

  /** Ends the connection and releases the audio nodes. */
  dispose() {
    this.closePeer();
    this.input.disconnect();
    this.destination.stream.getTracks().forEach((track) => track.stop());
    this.current = "closed";
  }
}
