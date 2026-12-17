import type { DraftStatus, Lang, PeopleInfo, PhotoDto, Profile, Style, Tone } from "../../../src/shared/types";
import {
  DisclosureRow,
  formatDay,
  formatMeta,
  GroupedList,
  Icon,
  PeopleEditor,
  photoName,
  Pill,
  Segmented,
  SwitchRow,
  Thumb,
  TonePicker,
} from "../ui";
import { WhoIsWho } from "./WhoIsWho";

export type Settings = { globalContext: string; includeMeta: boolean; style: Style; lang: Lang; tones: Tone[]; emoji: boolean };

type Props = {
  photos: PhotoDto[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  settings: Settings;
  onSettings: (settings: Settings) => void;
  perPhoto: Record<string, string>;
  onPerPhoto: (id: string, text: string) => void;
  noKey: boolean;
  /** Photos for which "Generate" will create a draft (excluding those already approved or written). */
  eligible: number;
  /** Number of saved style examples (captions the user rewrote). */
  examples: number;
  onForgetExamples: () => void;
  profile: Profile;
  peopleInfo: PeopleInfo;
  onSaveProfile: (profile: Profile) => Promise<void>;
  /** Names used for a photo (edited, from its draft, or from Photos). */
  peopleOf: (photo: PhotoDto) => string[];
  onPeople: (id: string, names: string[]) => void;
  onLoad: () => void;
  onGenerate: () => void;
};

/** Shown on a thumbnail once its caption is settled. */
const STATUS_BADGE: Partial<Record<DraftStatus, string>> = { approved: "Ready", written: "In Photos", skipped: "Skipped" };

export function Select(p: Props) {
  if (p.photos.length === 0) {
    return (
      <main className="empty">
        <h1 className="title">Pick your photos</h1>
        <p>Select some photos in the Photos app, then load them here to write their captions.</p>
        <Pill kind="brand" size="lg" onClick={p.onLoad}>
          Load selection from Photos
        </Pill>
      </main>
    );
  }

  const selected = p.photos.find((x) => x.id === p.selectedId) ?? null;
  const { settings } = p;
  const total = p.photos.length;
  const kept = total - p.eligible;
  const plural = (n: number, word: string) => `${n} ${word}${n !== 1 ? "s" : ""}`;

  return (
    <main className="layout">
      <section className="main" aria-labelledby="sel-title">
        <h1 id="sel-title" className="title">{plural(total, "photo")} from Photos</h1>
        <p>Your current selection in the Photos app. Click a photo to add a hint just for it.</p>
        <div className="photos">
          {p.photos.map((photo) => {
            const badge = photo.draft ? STATUS_BADGE[photo.draft.status] : undefined;
            const people = p.peopleOf(photo);
            return (
              <button
                key={photo.id}
                type="button"
                className="photo"
                aria-pressed={photo.id === p.selectedId}
                title={[photo.filename, formatMeta(photo) || "no date or location"].join(" · ")}
                onClick={() => p.onSelect(photo.id)}
              >
                <span className="photo-image">
                  <Thumb photo={photo} />
                  <span className="photo-badges">
                    {p.perPhoto[photo.id]?.trim() ? <span className="photo-badge">Hint added</span> : null}
                    {badge ? (
                      <span className="photo-badge">
                        {badge !== "Skipped" ? <Icon name="check" size={10} width={3.5} /> : null}
                        {badge}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className="photo-text">
                  <b>{photoName(photo)}</b>
                  {photo.date ? <span className="muted"> · {formatDay(photo)}</span> : null}
                  {people.length > 0 ? <span className="muted"> · {people.join(", ")}</span> : null}
                  {photo.error ? <span className="error"> {photo.error}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <aside className="panel" aria-label="Settings for this batch">
        <div className="field">
          <label className="group-title" htmlFor="ctx-global">What should Claude know?</label>
          <textarea
            id="ctx-global"
            className="input area"
            rows={3}
            placeholder="e.g. weekend in Lisbon in July, with Camille and Julien."
            value={settings.globalContext}
            onChange={(e) => p.onSettings({ ...settings, globalContext: e.target.value })}
          />
        </div>

        <div className="field">
          <div className="group-title">Tone</div>
          <TonePicker value={settings.tones} onChange={(tones) => p.onSettings({ ...settings, tones })} />
          <span className="muted small">
            Several tones are blended into one caption. You can change them per photo when reviewing.
            {settings.tones.includes("obvious") && settings.style === "rich" ? " Obvious is always one line, even with the Rich length." : null}
          </span>
        </div>

        <GroupedList>
          <div className="group-row">
            <span className="grow">Language</span>
            <Segmented
              label="Language"
              value={settings.lang}
              options={[["fr", "FR"], ["en", "EN"]]}
              onChange={(lang) => p.onSettings({ ...settings, lang })}
            />
          </div>
          <div className="group-row">
            <span className="grow">Length</span>
            <Segmented
              label="Length"
              value={settings.style}
              options={[["short", "Short"], ["rich", "Rich"]]}
              onChange={(style) => p.onSettings({ ...settings, style })}
            />
          </div>
          <SwitchRow
            label="Emoji at the end"
            title="On: every caption ends with one emoji. Off: none. You can change it per photo when reviewing."
            checked={settings.emoji}
            onChange={(emoji) => p.onSettings({ ...settings, emoji })}
          />
          <SwitchRow
            label="Use date and place"
            title="Adds each photo's date and location, as read from Photos"
            checked={settings.includeMeta}
            onChange={(includeMeta) => p.onSettings({ ...settings, includeMeta })}
          />
        </GroupedList>

        <GroupedList>
          <WhoIsWho profile={p.profile} people={p.peopleInfo} onSave={p.onSaveProfile} />
          <DisclosureRow label="My writing style" value={plural(p.examples, "example")}>
            <span className="muted small">
              The captions you rewrite teach Claude your voice: {plural(p.examples, "style example")} saved.
            </span>
            <div className="actions">
              <Pill size="sm" disabled={p.examples === 0} onClick={p.onForgetExamples}>
                Forget my examples ({p.examples})
              </Pill>
            </div>
          </DisclosureRow>
        </GroupedList>

        {selected ? (
          <GroupedList>
            <div className="group-note field">
              <label className="group-title" htmlFor="ctx-photo">
                Only for {[photoName(selected), formatDay(selected)].filter(Boolean).join(" · ")}
              </label>
              <textarea
                id="ctx-photo"
                className="input area"
                rows={2}
                placeholder="e.g. on the left, Camille."
                value={p.perPhoto[selected.id] ?? ""}
                onChange={(e) => p.onPerPhoto(selected.id, e.target.value)}
              />
              {!selected.error ? (
                <PeopleEditor names={p.peopleOf(selected)} known={p.peopleInfo.known} onChange={(names) => p.onPeople(selected.id, names)} />
              ) : null}
              <span className="muted small">Names come from Photos and from you: Claude doesn't identify people.</span>
            </div>
          </GroupedList>
        ) : null}

        <p className="muted small">Photos are downscaled (1568 px) before being sent to Claude.</p>
        <div className="panel-end">
          <Pill kind="brand" size="lg" disabled={p.eligible === 0 || p.noKey} onClick={p.onGenerate}>
            Write {plural(p.eligible, "caption")}
          </Pill>
          <p className="muted small">
            Nothing changes in Photos until you approve.
            {kept > 0 ? ` ${plural(kept, "photo")} already approved or written: kept as is.` : null}
          </p>
        </div>
      </aside>
    </main>
  );
}
