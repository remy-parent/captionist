import type { Lang, PeopleInfo, PhotoDto, Profile, Style, Tone } from "../../../src/shared/types";
import { Chip, formatMeta, PeopleEditor, Segmented, StatusChip, Thumb, ToneChecks } from "../ui";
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

export function Select(p: Props) {
  if (p.photos.length === 0) {
    return (
      <main className="empty">
        <h1>No photos loaded</h1>
        <p>Select photos in the Photos app, then load the selection here.</p>
        <button type="button" className="btn btn-primary btn-lg" onClick={p.onLoad}>
          Load selection
        </button>
      </main>
    );
  }

  const selected = p.photos.find((x) => x.id === p.selectedId) ?? null;
  const { settings } = p;
  const kept = p.photos.length - p.eligible;

  return (
    <main className="layout">
      <section className="main" aria-labelledby="sel-title">
        <div className="section-head">
          <h1 id="sel-title">Selected photos</h1>
          <span className="muted">Date and location read from Photos</span>
        </div>
        <div className="grid">
          {p.photos.map((photo) => (
            <button
              key={photo.id}
              type="button"
              className={photo.id === p.selectedId ? "card card-selected" : "card"}
              aria-pressed={photo.id === p.selectedId}
              onClick={() => p.onSelect(photo.id)}
            >
              <Thumb photo={photo} />
              <div className="card-body">
                <div className="card-line">
                  <strong>{photo.filename}</strong>
                  <span className="chips">
                    {p.perPhoto[photo.id]?.trim() ? <Chip tone="info">context added</Chip> : null}
                    {photo.draft ? <StatusChip status={photo.draft.status} /> : null}
                  </span>
                </div>
                <div className="muted small">{formatMeta(photo) || "no date or location"}</div>
                {p.peopleOf(photo).length > 0 ? <div className="small">{p.peopleOf(photo).join(" · ")}</div> : null}
                {photo.error ? <div className="error small">{photo.error}</div> : null}
              </div>
            </button>
          ))}
        </div>
      </section>

      <aside className="panel" aria-label="Context">
        <h2>Context sent to Claude</h2>

        <div className="field">
          <label htmlFor="ctx-global">For the whole batch</label>
          <textarea
            id="ctx-global"
            rows={3}
            placeholder="e.g. weekend in Lisbon in July, with Camille and Julien."
            value={settings.globalContext}
            onChange={(e) => p.onSettings({ ...settings, globalContext: e.target.value })}
          />
        </div>

        <label className="check">
          <input
            type="checkbox"
            checked={settings.includeMeta}
            onChange={(e) => p.onSettings({ ...settings, includeMeta: e.target.checked })}
          />
          Add each photo's date and location
        </label>

        <div className="row-fields">
          <div>
            <div className="label">Style</div>
            <Segmented
              value={settings.style}
              options={[["short", "Short"], ["rich", "Rich"]]}
              onChange={(style) => p.onSettings({ ...settings, style })}
            />
          </div>
          <div>
            <div className="label">Language</div>
            <Segmented
              value={settings.lang}
              options={[["fr", "FR"], ["en", "EN"]]}
              onChange={(lang) => p.onSettings({ ...settings, lang })}
            />
          </div>
        </div>

        <div className="field">
          <ToneChecks legend="Tones" value={settings.tones} onChange={(tones) => p.onSettings({ ...settings, tones })} />
          <span className="muted small">
            Checked for every photo; you can change them per photo when reviewing. Several tones are blended into one caption.
          </span>
          {settings.tones.includes("obvious") && settings.style === "rich" ? (
            <span className="muted small">Obvious is always one line, even with the Rich style.</span>
          ) : null}
        </div>

        <div className="field">
          <label className="check">
            <input
              type="checkbox"
              checked={settings.emoji}
              onChange={(e) => p.onSettings({ ...settings, emoji: e.target.checked })}
            />
            Emoji
          </label>
          <span className="muted small">
            On: every caption ends with one emoji. Off: none. You can change it per photo when reviewing.
          </span>
        </div>

        <div className="field">
          <span className="muted small">
            Your rewrites teach Claude your voice: {p.examples} style example{p.examples !== 1 ? "s" : ""} saved.
          </span>
          <button type="button" className="btn" disabled={p.examples === 0} onClick={p.onForgetExamples}>
            Forget my examples ({p.examples})
          </button>
        </div>

        <hr />

        <div className="field">
          <label htmlFor="ctx-photo">{selected ? `For ${selected.filename} only` : "For one photo only"}</label>
          <textarea
            id="ctx-photo"
            rows={2}
            disabled={!selected}
            placeholder="e.g. on the left, Camille."
            value={selected ? (p.perPhoto[selected.id] ?? "") : ""}
            onChange={(e) => selected && p.onPerPhoto(selected.id, e.target.value)}
          />
          <span className="muted small">Names come from Photos and from you: Claude doesn't identify people.</span>
          {selected && !selected.error ? (
            <PeopleEditor names={p.peopleOf(selected)} known={p.peopleInfo.known} onChange={(names) => p.onPeople(selected.id, names)} />
          ) : null}
        </div>

        <WhoIsWho profile={p.profile} people={p.peopleInfo} onSave={p.onSaveProfile} />

        <button
          type="button"
          className="btn btn-primary btn-lg"
          disabled={p.eligible === 0 || p.noKey}
          onClick={p.onGenerate}
        >
          Generate {p.eligible} caption{p.eligible !== 1 ? "s" : ""} →
        </button>
        {kept > 0 ? (
          <p className="muted small">
            {kept} photo{kept !== 1 ? "s" : ""} already approved or written: kept as is.
          </p>
        ) : null}
        <p className="muted small">
          Photos are downscaled (1568 px) before being sent to Claude. Nothing is written to Photos until you approve.
        </p>
      </aside>
    </main>
  );
}
