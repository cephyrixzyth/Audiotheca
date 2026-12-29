import { useEffect, useState } from "react";
import { fetchSoundTypes } from "../../api/features";
import { addToCollection, createCollection, removeFromCollection, type LibraryCollection } from "../../api/library";
import { useToast } from "../../ui";
import { ColorPicker, FavoriteToggle, StarRating } from "./MarkControls";
import type { LibraryMarksApi } from "./useLibraryMarks";

import { t } from "../../i18n";
const AUDIO = /\.(wav|wave|aif|aiff|aifc|flac|mp3|ogg|m4a)$/i;

/** Inspector section: rate, label, tag and collect the selected item. */
export function MarkEditor({ path, name, api, collections, collectionsChanged }: {
  path: string;
  name: string;
  api: LibraryMarksApi;
  collections: LibraryCollection[];
  collectionsChanged: () => void;
}) {
  const mark = api.marks[path];
  const member = api.membership[path] ?? [];
  const [tag, setTag] = useState("");
  const [pick, setPick] = useState("");
  const [heard, setHeard] = useState<string[]>([]);
  const toast = useToast();
  const isAudio = AUDIO.test(name);

  useEffect(() => {
    setHeard([]);
    if (!isAudio) return;
    let current = true;
    fetchSoundTypes([path])
      .then((res) => current && setHeard((res.results[0]?.types ?? []).map((t) => t.label)))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [path, isAudio]);
  const suggestions = heard.filter((t) => !(mark?.tags ?? []).includes(t));

  async function collect(id: string) {
    try {
      if (id === "__new") {
        const title = name.replace(/\.[^.]+$/, "") + " set";
        const made = await createCollection(title, [path]);
        api.setMembership((current) => ({ ...current, [path]: [...(current[path] ?? []), made.id] }));
        toast({ message: `Created “${made.name}” with this item. Rename it from the rail.`, tone: "success" });
      } else {
        const res = await addToCollection(id, [path]);
        api.setMembership((current) => ({ ...current, [path]: [...new Set([...(current[path] ?? []), id])] }));
        toast({
          message: `Added to “${res.name}”.`,
          undo: async () => {
            await removeFromCollection(id, [path]);
            api.setMembership((current) => ({ ...current, [path]: (current[path] ?? []).filter((c) => c !== id) }));
            collectionsChanged();
          },
        });
      }
      collectionsChanged();
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : String(err), tone: "error" });
    }
    setPick("");
  }

  async function uncollect(collection: LibraryCollection) {
    await removeFromCollection(collection.id, [path]);
    api.setMembership((current) => ({ ...current, [path]: (current[path] ?? []).filter((c) => c !== collection.id) }));
    collectionsChanged();
    toast({
      message: `Removed from “${collection.name}”.`,
      undo: async () => {
        await addToCollection(collection.id, [path]);
        api.setMembership((current) => ({ ...current, [path]: [...(current[path] ?? []), collection.id] }));
        collectionsChanged();
      },
    });
  }

  const inCollections = collections.filter((c) => member.includes(c.id));
  const others = collections.filter((c) => !member.includes(c.id));

  return (
    <section className="mark-editor" aria-label={t("Marks")}>
      <div className="mark-editor-row">
        <StarRating size="md" value={mark?.rating ?? 0} label={name}
          onChange={(rating) => void api.apply([path], { rating }, rating ? `Rated ${name} ${rating} of 5.` : `Cleared the rating of ${name}.`)} />
        <FavoriteToggle on={!!mark?.favorite} label={name}
          onChange={(favorite) => void api.apply([path], { favorite }, favorite ? `Added ${name} to favorites.` : `Removed ${name} from favorites.`)} />
      </div>
      <ColorPicker value={mark?.color ?? ""} onChange={(color) => void api.apply([path], { color }, color ? `Labeled ${name} ${color}.` : `Cleared the color of ${name}.`)} />
      <div className="mark-tags">
        {(mark?.tags ?? []).map((t) => (
          <span key={t} className="mark-tag">{t}
            <button type="button" aria-label={`Remove tag ${t}`} onClick={() => void api.apply([path], { remove_tags: [t] }, `Removed tag “${t}”.`)}>×</button>
          </span>
        ))}
        <form onSubmit={(event) => {
          event.preventDefault();
          const words = tag.split(",").map((w) => w.trim()).filter(Boolean);
          if (words.length) void api.apply([path], { add_tags: words }, `Tagged ${name}: ${words.join(", ")}.`);
          setTag("");
        }}>
          <label className="visually-hidden" htmlFor="mark-tag-input">{t("Add tags")}</label>
          <input id="mark-tag-input" className="field-input" value={tag} maxLength={120} placeholder={t("Add tags, comma separated")}
            onChange={(event) => setTag(event.target.value)} />
        </form>
      </div>
      {suggestions.length > 0 && (
        <div className="mark-suggest" aria-label={t("Suggested tags")}>
          <span className="count-muted">{t("Sounds like")}</span>
          {suggestions.map((t) => (
            <button key={t} type="button" className="mark-tag is-suggestion" aria-label={`Add suggested tag ${t}`}
              onClick={() => void api.apply([path], { add_tags: [t] }, `Tagged ${name}: ${t}.`)}>
              + {t}
            </button>
          ))}
        </div>
      )}
      <div className="mark-collections">
        {inCollections.map((c) => (
          <span key={c.id} className="mark-tag is-collection">{c.name}
            <button type="button" aria-label={`Remove from ${c.name}`} onClick={() => void uncollect(c)}>×</button>
          </span>
        ))}
        <label className="form-field">
          <span>{t("Add to collection")}</span>
          <select className="field-input" value={pick} onChange={(event) => { setPick(event.target.value); if (event.target.value) void collect(event.target.value); }}>
            <option value="">{t("Choose…")}</option>
            {others.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value="__new">{t("New collection…")}</option>
          </select>
        </label>
      </div>
      {api.error && <p className="error" role="alert">{api.error}</p>}
      <p className="count-muted mark-keys">{t("Keys: 0–5 rate · F favorite · 6–9 red, yellow, green, blue")}</p>
    </section>
  );
}
