import { describe, expect, it } from "vitest";
import { hotCueMarkers, markerFileName, markersAudacity, markersCsv } from "./markerExport";

const markers = [
  { id: "b", time: 32.5, name: "Chorus, big" },
  { id: "a", time: 0, name: "Intro" },
  { id: "c", time: 64.1234, name: 'Drop "two"' },
];

describe("marker export", () => {
  it("writes a sorted CSV with a header and quoted names", () => {
    expect(markersCsv(markers)).toBe('time,name\n0,Intro\n32.5,"Chorus, big"\n64.123,"Drop ""two"""\n');
  });

  it("writes an empty CSV with only the header", () => {
    expect(markersCsv([])).toBe("time,name\n");
  });

  it("writes Audacity labels", () => {
    expect(markersAudacity(markers.slice(0, 2))).toBe("0.000000\t0.000000\tIntro\n32.500000\t32.500000\tChorus, big\n");
  });

  it("makes a safe file name", () => {
    expect(markerFileName("My/Song", "csv")).toBe("My_Song markers.csv");
    expect(markerFileName("  ", "txt")).toBe("session markers.txt");
  });

  it("turns DJ hot cues into named markers", () => {
    expect(markersCsv(hotCueMarkers([12.5, null, 3, null]))).toBe("time,name\n3,Cue 3\n12.5,Cue 1\n");
  });
});
