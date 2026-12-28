import { expect, it } from "vitest";
import { History } from "./history";
import type { ProjectTarget } from "./projectIo";

it.each(["account", "path"])("restores the %s destination only across project switches", (kind) => {
  const target = (id: string): ProjectTarget => kind === "account"
    ? { kind, name: "Song", id }
    : { kind: "path", name: "Song", path: id + "/Song.audiotheca" };
  const h = new History<string>();
  h.project.target = target("A");
  h.record("A", "Open project", { target: target("B") });
  h.record("B", "Move clip");
  expect(h.undo("edited B")?.doc).toBe("B");
  expect(h.project.target).toEqual(target("B"));
  expect(h.undo("B")?.doc).toBe("A");
  expect(h.project.target).toEqual(target("A"));
  expect(h.redo("A")?.doc).toBe("B");
  expect(h.project.target).toEqual(target("B"));
  h.project.target = target("copy");
  expect(h.redo("B")?.doc).toBe("edited B");
  expect(h.project.target).toEqual(target("copy"));
  h.record("edited B", "New project", {});
  expect(h.project.target).toBeUndefined();
  const saving = h.project;
  h.undo("unnamed");
  saving.target = target("C");
  expect(h.project.target).toEqual(target("copy"));
  h.redo("edited B");
  expect(h.project.target).toEqual(target("C"));
});
