import { useEffect, useId, useState } from "react";
import type { PeopleInfo, Profile, Relation } from "../../../src/shared/types";

type Props = {
  profile: Profile;
  people: PeopleInfo;
  onSave: (profile: Profile) => Promise<void>;
};

/**
 * Who's who: the owner's name in Photos ("Remy" is written "moi"), relations ("Julie" = "ma sœur"),
 * and the opt-in to read names and places from the Photos library. Saved with an explicit button.
 */
export function WhoIsWho({ profile, people, onSave }: Props) {
  const [form, setForm] = useState<Profile>(profile);
  const [saving, setSaving] = useState(false);
  const listId = useId();
  useEffect(() => setForm(profile), [profile]);

  const dirty = JSON.stringify(form) !== JSON.stringify(profile);
  const setRelation = (i: number, patch: Partial<Relation>) =>
    setForm({ ...form, relations: form.relations.map((r, j) => (j === i ? { ...r, ...patch } : r)) });

  return (
    <details className="field" open={Boolean(profile.me || profile.relations.length)}>
      <summary className="label">Who's who</summary>

      <label className="check">
        <input
          type="checkbox"
          checked={form.readPhotosPeople}
          onChange={(e) => setForm({ ...form, readPhotosPeople: e.target.checked })}
        />
        Read names and places from Photos (needs Full Disk Access)
      </label>
      {people.source === "error" ? <p className="hint">{people.message}</p> : null}
      {people.source === "photos" && people.placesMessage ? <p className="hint">{people.placesMessage}</p> : null}
      {profile.readPhotosPeople && people.source === "off" ? (
        <p className="muted small">Reload the selection to read names and places from Photos.</p>
      ) : null}

      <div className="relations">
        <div className="relation">
          <input
            list={listId}
            aria-label="Your name in Photos"
            placeholder="Your name in Photos (written “moi”)"
            value={form.me}
            onChange={(e) => setForm({ ...form, me: e.target.value })}
          />
        </div>
        {form.relations.map((r, i) => (
          <div className="relation" key={i}>
            <input
              list={listId}
              aria-label={`Person ${i + 1}: name`}
              placeholder="Name (e.g. Julie)"
              value={r.name}
              onChange={(e) => setRelation(i, { name: e.target.value })}
            />
            <input
              aria-label={`Person ${i + 1}: relation`}
              placeholder="Relation (e.g. ma sœur)"
              value={r.label}
              onChange={(e) => setRelation(i, { label: e.target.value })}
            />
            <button
              type="button"
              className="btn"
              aria-label={`Remove person ${i + 1}`}
              onClick={() => setForm({ ...form, relations: form.relations.filter((_, j) => j !== i) })}
            >
              ✕
            </button>
          </div>
        ))}
        <datalist id={listId}>
          {people.known.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
      </div>

      <div className="actions">
        <button type="button" className="btn" onClick={() => setForm({ ...form, relations: [...form.relations, { name: "", label: "" }] })}>
          Add a person
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!dirty || saving}
          onClick={() => {
            setSaving(true);
            void onSave(form).finally(() => setSaving(false));
          }}
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      <span className="muted small">
        Claude writes “moi” only when your name is in the photo's People list, and the relation instead of the name when it fits. Names never come from faces: only from Photos and from you.
      </span>
    </details>
  );
}
