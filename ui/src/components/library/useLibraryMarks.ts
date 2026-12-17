import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lookupMarks, restoreMarks, updateMarks, type LibraryMark, type MarkChange } from "../../api/library";
import { useToast } from "../../ui";
import { count } from "../../utils/format";

const CHUNK = 1500;

/** Marks (rating, color, favorite, tags) and collection membership for the listed paths. */
export function useLibraryMarks(paths: string[]) {
  const [marks, setMarks] = useState<Record<string, LibraryMark>>({});
  const [membership, setMembership] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const key = useMemo(() => paths.join("\n"), [paths]);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    const list = key ? key.split("\n") : [];
    if (!list.length) {
      setMarks({});
      setMembership({});
      return;
    }
    try {
      const nextMarks: Record<string, LibraryMark> = {};
      const nextMembers: Record<string, string[]> = {};
      for (let start = 0; start < list.length; start += CHUNK) {
        const res = await lookupMarks(list.slice(start, start + CHUNK));
        Object.assign(nextMarks, res.marks);
        Object.assign(nextMembers, res.collections);
      }
      if (id !== request.current) return;
      setMarks(nextMarks);
      setMembership(nextMembers);
      setError(null);
    } catch (err) {
      if (id === request.current) setError(err instanceof Error ? err.message : String(err));
    }
  }, [key]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 120);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const merge = useCallback((rows: LibraryMark[]) => {
    setMarks((current) => {
      const next = { ...current };
      for (const row of rows) {
        if (!row.rating && !row.color && !row.favorite && !row.tags.length) delete next[row.path];
        else next[row.path] = row;
      }
      return next;
    });
  }, []);

  /** Apply a change to items and offer Undo in a toast. */
  const apply = useCallback(
    async (targets: string[], change: MarkChange, describe?: string) => {
      if (!targets.length) return;
      try {
        const { before, after } = await updateMarks(targets, change);
        merge(after);
        toast({
          message: describe ?? `Updated ${count(targets.length, "item")}.`,
          undo: async () => {
            await restoreMarks(before);
            merge(before);
          },
        });
      } catch (err) {
        toast({ message: err instanceof Error ? err.message : String(err), tone: "error" });
      }
    },
    [merge, toast],
  );

  /** Apply different changes to different items as one step with one Undo. */
  const applyMany = useCallback(
    async (groups: Array<{ paths: string[]; change: MarkChange }>, describe: string) => {
      const work = groups.filter((group) => group.paths.length);
      if (!work.length) return;
      const before: LibraryMark[] = [];
      try {
        for (const group of work) {
          const res = await updateMarks(group.paths, group.change);
          before.push(...res.before);
          merge(res.after);
        }
        toast({
          message: describe,
          undo: async () => {
            await restoreMarks(before);
            merge(before);
          },
        });
      } catch (err) {
        if (before.length) {
          await restoreMarks(before).catch(() => undefined);
          merge(before);
        }
        toast({ message: err instanceof Error ? err.message : String(err), tone: "error" });
      }
    },
    [merge, toast],
  );

  return { marks, membership, setMembership, error, apply, applyMany, refresh };
}

export type LibraryMarksApi = ReturnType<typeof useLibraryMarks>;
