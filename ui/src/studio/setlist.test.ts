import { describe, expect, it } from "vitest";
import { moveSong, stepSong } from "./setlist";
import type { Setlist } from "./setlist";

const song = (id: string) => ({ id, name: id, target: { kind: "path" as const, path: "/" + id, name: id }, notes: "", autoplay: false });
const list: Setlist = { id: "l", name: "Gig", songs: [song("a"), song("b"), song("c")], advance: true, at: 0 };

describe("setlists", () => {
  it("reorders songs and steps through them", () => {
    expect(moveSong(list, "c", -1).songs.map((s) => s.id)).toEqual(["a", "c", "b"]);
    expect(moveSong(list, "a", -1)).toBe(list);
    expect(stepSong(list, null, 1)?.id).toBe("a");
    expect(stepSong(list, "b", 1)?.id).toBe("c");
    expect(stepSong(list, "c", 1)).toBeNull();
    expect(stepSong(list, "b", -1)?.id).toBe("a");
  });
});
