/**
 * Snapshot undo. Sessions are immutable, so each step keeps the previous
 * document. Continuous gestures (a fader drag, a clip drag) record one step:
 * begin() remembers the document before the gesture and commit() files it.
 */
import type { ProjectTarget } from "./projectIo";

// Ordinary edits share a destination, including Save As changes made later.
// Opening or creating a project starts a separate destination even if unnamed.
type Project = { target?: ProjectTarget };
export type Step<T> = { label: string; doc: T; project: Project };

export class History<T> {
  past: Step<T>[] = [];
  future: Step<T>[] = [];
  private gesture: Step<T> | null = null;
  project: Project = {};
  constructor(readonly limit = 200) {}

  record(before: T, label: string, opened?: Project) {
    this.past.push({ label, doc: before, project: this.project });
    if (opened) this.project = opened;
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  begin(before: T, label: string) {
    this.gesture ??= { label, doc: before, project: this.project };
  }
  get inGesture() {
    return this.gesture !== null;
  }
  *documents() {
    if (this.gesture) yield this.gesture.doc;
    for (const step of this.past) yield step.doc;
    for (const step of this.future) yield step.doc;
  }
  /** Files the gesture as one step if the document changed. */
  commit(current: T) {
    const g = this.gesture;
    this.gesture = null;
    if (g && g.doc !== current) this.record(g.doc, g.label);
  }
  cancel() {
    const g = this.gesture;
    this.gesture = null;
    return g?.doc;
  }
  undo(current: T): Step<T> | undefined {
    const step = this.past.pop();
    if (step) {
      this.future.push({ label: step.label, doc: current, project: this.project });
      this.project = step.project;
    }
    return step;
  }
  redo(current: T): Step<T> | undefined {
    const step = this.future.pop();
    if (step) {
      this.past.push({ label: step.label, doc: current, project: this.project });
      this.project = step.project;
    }
    return step;
  }
  clear() {
    this.past = [];
    this.future = [];
    this.gesture = null;
  }
  get undoLabel() {
    return this.past[this.past.length - 1]?.label;
  }
  get redoLabel() {
    return this.future[this.future.length - 1]?.label;
  }
}
