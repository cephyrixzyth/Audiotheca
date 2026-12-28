import { describe, expect, it } from "vitest";
import { camelotName } from "./key";
import { fileUrl, fromCamelot, parseDjLibrary, parseKeyText, parsePlaylist, parseRekordboxXml, parseSerato, parseTraktorNml, rekordboxXml, traktorKey } from "./djImport";

describe("keys", () => {
  it("reads key names, Camelot and Open Key", () => {
    const code = (text: string) => { const key = parseKeyText(text); return key ? camelotName(key) : null; };
    expect(code("Am")).toBe("8A");
    expect(code("A min")).toBe("8A");
    expect(code("C")).toBe("8B");
    expect(code("F#m")).toBe("11A");
    expect(code("G♭m")).toBe("11A");
    expect(code("8A")).toBe("8A");
    expect(code("12B")).toBe("12B");
    expect(code("1m")).toBe("8A");
    expect(code("1d")).toBe("8B");
    expect(code("6d")).toBe("1B");
    expect(code("nope")).toBeNull();
    for (let n = 1; n <= 12; n++) for (const letter of ["A", "B"] as const) expect(camelotName(fromCamelot(n, letter)!)).toBe(`${n}${letter}`);
    expect(camelotName(traktorKey(21)!)).toBe("8A");
    expect(camelotName(traktorKey(0)!)).toBe("8B");
  });
});

const REKORDBOX = `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0">
  <COLLECTION Entries="2">
    <TRACK TrackID="11" Name="Night &amp; Day" Artist="DJ Test" TotalTime="301" AverageBpm="124.00" Tonality="Am" Rating="204" PlayCount="3"
      Location="file://localhost/C:/Music/House/Night%20&amp;%20Day.mp3">
      <TEMPO Inizio="0.400" Bpm="124.00" Metro="4/4" Battito="2"/>
      <POSITION_MARK Name="" Type="0" Start="0.400" Num="-1"/>
      <POSITION_MARK Name="Drop" Type="0" Start="62.300" Num="0"/>
      <POSITION_MARK Name="Vox" Type="0" Start="93.100" Num="5"/>
      <POSITION_MARK Name="Loop" Type="4" Start="30" End="34" Num="2"/>
    </TRACK>
    <TRACK TrackID="12" Name="Other" Artist="" Tonality="9A" Location="file://localhost/Users/me/Music/Other.flac"/>
  </COLLECTION>
  <PLAYLISTS>
    <NODE Type="0" Name="ROOT" Count="1">
      <NODE Type="0" Name="Gigs" Count="1">
        <NODE Name="Friday" Type="1" KeyType="0" Entries="2"><TRACK Key="12"/><TRACK Key="11"/></NODE>
      </NODE>
    </NODE>
  </PLAYLISTS>
</DJ_PLAYLISTS>`;

const TRAKTOR = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<NML VERSION="19"><HEAD COMPANY="www.native-instruments.com" PROGRAM="Traktor"></HEAD>
<COLLECTION ENTRIES="1">
<ENTRY TITLE="Rolling" ARTIST="Someone">
<LOCATION DIR="/:Users/:me/:Music/:Techno/:" FILE="Rolling.wav" VOLUME="Macintosh HD" VOLUMEID="Macintosh HD"></LOCATION>
<INFO KEY="8A" PLAYTIME="250" PLAYTIME_FLOAT="250.5" RANKING="153" PLAYCOUNT="2"></INFO>
<TEMPO BPM="132.000000" BPM_QUALITY="100.000000"></TEMPO>
<MUSICAL_KEY VALUE="16"></MUSICAL_KEY>
<CUE_V2 NAME="AutoGrid" DISPL_ORDER="0" TYPE="4" START="51.2" LEN="0" REPEATS="-1" HOTCUE="0"></CUE_V2>
<CUE_V2 NAME="Break" DISPL_ORDER="0" TYPE="0" START="64000.5" LEN="0" REPEATS="-1" HOTCUE="1"></CUE_V2>
<CUE_V2 NAME="n.n." DISPL_ORDER="0" TYPE="0" START="1000" LEN="0" REPEATS="-1" HOTCUE="-1"></CUE_V2>
</ENTRY></COLLECTION>
<PLAYLISTS><NODE TYPE="FOLDER" NAME="$ROOT"><SUBNODES COUNT="1">
<NODE TYPE="PLAYLIST" NAME="Warmup"><PLAYLIST ENTRIES="1" TYPE="LIST" UUID="x">
<ENTRY><PRIMARYKEY TYPE="TRACK" KEY="Macintosh HD/:Users/:me/:Music/:Techno/:Rolling.wav"></PRIMARYKEY></ENTRY>
</PLAYLIST></NODE></SUBNODES></NODE></PLAYLISTS></NML>`;

function field(tag: string, body: Uint8Array) {
  const out = new Uint8Array(8 + body.length);
  for (let i = 0; i < 4; i++) out[i] = tag.charCodeAt(i);
  new DataView(out.buffer).setUint32(4, body.length);
  out.set(body, 8);
  return out;
}
const text16 = (text: string) => {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) { out[i * 2] = text.charCodeAt(i) >> 8; out[i * 2 + 1] = text.charCodeAt(i) & 255; }
  return out;
};
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};

describe("readers", () => {
  it("reads a rekordbox collection with cues, grid and nested playlists", () => {
    const library = parseRekordboxXml(REKORDBOX);
    expect(library.tracks).toHaveLength(2);
    const [night] = library.tracks;
    expect(night).toMatchObject({ location: "file://localhost/C:/Music/House/Night%20&%20Day.mp3", name: "DJ Test - Night & Day", bpm: 124, duration: 301, cuePoint: 0.4, rating: 4, plays: 3 });
    // Battito 2: the downbeat is three beats after Inizio.
    expect(night.firstBeat).toBeCloseTo(0.4 + 3 * 60 / 124);
    expect(night.cues[0]).toBe(62.3);
    expect(night.cues[5]).toBe(93.1);
    expect(night.cues[2]).toBeNull();
    expect(night.cueNames[0]).toBe("Drop");
    expect(camelotName(night.musicalKey!)).toBe("8A");
    expect(library.playlists).toEqual([{ name: "Friday", folders: ["Gigs"], locations: [library.tracks[1].location, night.location] }]);
  });

  it("reads a Traktor collection", () => {
    const library = parseTraktorNml(TRAKTOR);
    const [track] = library.tracks;
    expect(track).toMatchObject({ location: "/Volumes/Macintosh HD/Users/me/Music/Techno/Rolling.wav", name: "Someone - Rolling", bpm: 132, duration: 250.5, cuePoint: 1, rating: 3 });
    expect(track.firstBeat).toBeCloseTo(0.0512);
    expect(track.cues[1]).toBeCloseTo(64.0005);
    expect(track.cueNames[1]).toBe("Break");
    expect(camelotName(track.musicalKey!)).toBe("9A");
    expect(library.playlists).toEqual([{ name: "Warmup", folders: [], locations: [track.location] }]);
  });

  it("reads Serato crates and the database", () => {
    const crate = join(field("vrsn", text16("1.0/Serato ScratchLive Crate")), field("otrk", field("ptrk", text16("Users/me/Music/a.mp3"))),
      field("otrk", field("ptrk", text16("Users/me/Music/b.mp3"))));
    const library = parseSerato(crate, "Gigs%%Friday.crate");
    expect(library.playlists).toEqual([{ name: "Friday", folders: ["Gigs"], locations: ["/Users/me/Music/a.mp3", "/Users/me/Music/b.mp3"] }]);
    const database = join(field("vrsn", text16("2.0/Serato Scratch LIVE Database")),
      field("otrk", join(field("pfil", text16("Users/me/Music/a.mp3")), field("tsng", text16("Song")), field("tart", text16("Band")),
        field("tbpm", text16("128.00")), field("tkey", text16("Fm")), field("tlen", text16("05:12.50")))));
    const db = parseDjLibrary("database V2", database);
    expect(db.tracks[0]).toMatchObject({ name: "Band - Song", bpm: 128, duration: 312.5 });
    expect(camelotName(db.tracks[0].musicalKey!)).toBe("4A");
    expect(() => parseSerato(new Uint8Array([1, 2, 3]))).toThrow(/not a Serato/);
  });

  it("reads M3U and PLS playlists", () => {
    const m3u = parsePlaylist("#EXTM3U\n#EXTINF:215,Band - Tune\n/music/tune.mp3\n\nC:\\Music\\b.flac\n", "Set");
    expect(m3u.tracks.map((t) => [t.location, t.name, t.duration])).toEqual([["/music/tune.mp3", "Band - Tune", 215], ["C:\\Music\\b.flac", "b.flac", undefined]]);
    const pls = parsePlaylist("[playlist]\nFile1=/a.mp3\nTitle1=A\nLength1=100\nFile2=/b.mp3\nNumberOfEntries=2\n");
    expect(pls.tracks.map((t) => t.name)).toEqual(["A", "b.mp3"]);
    expect(parseDjLibrary("x.nml", new TextEncoder().encode(TRAKTOR)).source).toBe("traktor");
    expect(() => parseDjLibrary("notes.txt", new TextEncoder().encode("hello"))).toThrow(/Choose a rekordbox/);
  });
});

describe("rekordbox export", () => {
  it("writes tracks, cues, grid and crates that read back", () => {
    const xml = rekordboxXml([
      { key: "lib:/srv/music/A & B.mp3", name: "A & B.mp3", path: "/srv/music/A & B.mp3", artist: "A", title: "B", bpm: 125, firstBeat: 0.2,
        musicalKey: { tonic: 9, mode: "minor" }, cues: [10, null, 30], cueNames: ["Intro", null, null], cuePoint: 1, duration: 200 },
      { key: "file:x", name: "Not in library" },
    ], [{ id: "c", name: "Set", source: "audiotheca", tracks: ["lib:/srv/music/A & B.mp3", "file:x"], updatedAt: 0 }]);
    expect(fileUrl("C:\\Music\\a b.mp3")).toBe("file://localhost/C:/Music/a%20b.mp3");
    const back = parseRekordboxXml(xml);
    expect(back.tracks).toHaveLength(1);
    expect(back.tracks[0]).toMatchObject({ location: "file://localhost/srv/music/A%20%26%20B.mp3", bpm: 125, cuePoint: 1, firstBeat: 0.2 });
    expect(back.tracks[0].cues.slice(0, 3)).toEqual([10, null, 30]);
    expect(camelotName(back.tracks[0].musicalKey!)).toBe("8A");
    expect(back.playlists[0]).toMatchObject({ name: "Set", locations: [back.tracks[0].location] });
  });
});
