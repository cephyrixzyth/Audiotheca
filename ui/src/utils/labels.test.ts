import { describe, expect, it } from "vitest";
import { engineLabel } from "./labels";

describe("engineLabel", () => {
  it("turns engine ids into plain words", () => {
    expect(engineLabel("_unknown_vendor")).toBe("Unknown vendor");
    expect(engineLabel("_ambiguous_product")).toBe("Ambiguous product");
    expect(engineLabel("ARCHIVE_PEEK")).toBe("Archive peek");
    expect(engineLabel("pe_header")).toBe("Installer header");
    expect(engineLabel("NONE")).toBe("Not identified");
    expect(engineLabel("ucs_rename")).toBe("UCS rename");
    expect(engineLabel("")).toBe("");
  });
});
