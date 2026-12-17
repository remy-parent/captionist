import { useEffect, useId, useState } from "react";
import type { PeopleInfo, Profile, Relation } from "../../../src/shared/types";
import { DisclosureRow, Pill, RoundButton, SwitchRow } from "../ui";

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

  const names = [profile.me, ...profile.relations.map((r) => r.name)].filter(Boolean).join(", ");

  return (
    <div>
      <DisclosureRow label="Who's who" value={names || "Nobody yet"}>
        <SwitchRow
          label="Read names and places from Photos (needs Full Disk Access)"
          checked={form.readPhotosPeople}
          onChange={(readPhotosPeople) => setForm({ ...form, readPhotosPeople })}
        />
      <>
        <div className="relation">
          <input
            className="input"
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
              className="input"
              list={listId}
              aria-label={`Person ${i + 1}: name`}
              placeholder="Name (e.g. Julie)"
              value={r.name}
              onChange={(e) => setRelation(i, { name: e.target.value })}
            />
            <input
              className="input"
              aria-label={`Person ${i + 1}: relation`}
              placeholder="Relation (e.g. ma sœur)"
              value={r.label}
              onChange={(e) => setRelation(i, { label: e.target.value })}
            />
            <RoundButton
              icon="close"
              aria-label={`Remove person ${i + 1}`}
              onClick={() => setForm({ ...form, relations: form.relations.filter((_, j) => j !== i) })}
            />
          </div>
        ))}
        <datalist id={listId}>
          {people.known.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
      </>

        <div className="actions">
          <Pill size="sm" onClick={() => setForm({ ...form, relations: [...form.relations, { name: "", label: "" }] })}>
            Add a person
          </Pill>
          <Pill
            size="sm"
            disabled={!dirty || saving}
            onClick={() => {
              setSaving(true);
              void onSave(form).finally(() => setSaving(false));
            }}
          >
            {saving ? "Saving…" : "Save"}
          </Pill>
        </div>
        <span className="muted small">
          Claude writes “moi” only when your name is in the photo's People list, and the relation instead of the name when it fits. Names never come from faces: only from Photos and from you.
        </span>
      </DisclosureRow>
      {/* Problems stay visible while the row is closed */}
      {people.source === "error" ? <p className="group-note small">{people.message}</p> : null}
      {people.source === "photos" && people.placesMessage ? <p className="group-note small">{people.placesMessage}</p> : null}
      {profile.readPhotosPeople && people.source === "off" ? (
        <p className="group-note muted small">Reload the selection to read names and places from Photos.</p>
      ) : null}
    </div>
  );
}
