import { useEffect, useState } from "react";
import type { PhotoDto, Tone } from "../../../src/shared/types";
import { formatMeta, PeopleEditor, PlaceEditor, StatusChip, Thumb, ToneChecks } from "../ui";

type Props = {
  photos: PhotoDto[];
  generating: boolean;
  errors: Record<string, string>;
  committing: boolean;
  onToggleApprove: (id: string) => void;
  onToggleSkip: (id: string) => void;
  onCaption: (id: string, text: string) => void;
  /** Empty feedback = plain regeneration. */
  onRegenerate: (id: string, feedback: string) => void;
  /** Tones checked when a photo has no draft of its own yet. */
  generalTones: Tone[];
  /** New tones for one photo: regenerates its caption. */
  onTones: (id: string, tones: Tone[]) => void;
  /** Emoji choice shown when a photo has no draft of its own yet. */
  generalEmoji: boolean;
  /** New emoji choice for one photo: regenerates its caption. */
  onEmoji: (id: string, emoji: boolean) => void;
  knownPeople: string[];
  peopleOf: (photo: PhotoDto) => string[];
  /** Edits the names of one photo; used at its next (re)generation. */
  onPeople: (id: string, names: string[]) => void;
  /** The place for a photo: typed by the user, else the one its caption was written with. */
  placeOf: (photo: PhotoDto) => string;
  /** Edits the place of one photo; used at its next (re)generation. */
  onPlace: (id: string, place: string) => void;
  onApproveAll: () => void;
  onCommit: () => void;
};

export function Review(p: Props) {
  const count = (status: string) => p.photos.filter((x) => x.draft?.status === status).length;
  const approved = count("approved");
  const drafts = count("draft");
  const skipped = count("skipped");
  const written = count("written");

  return (
    <main className="review">
      <div className="toolbar">
        <div className="toolbar-title">
          <h1>Review · {p.photos.length} photo{p.photos.length !== 1 ? "s" : ""}</h1>
          <div className="muted small">Nothing is written to Photos until you click “Write”.</div>
        </div>
        <div className="chips" aria-label="Summary">
          <span className="chip chip-ok">{approved + written} approved</span>
          <span className="chip chip-draft">{drafts} draft{drafts !== 1 ? "s" : ""}</span>
          <span className="chip chip-skip">{skipped} skipped</span>
        </div>
        <button type="button" className="btn" disabled={drafts === 0} onClick={p.onApproveAll}>
          Approve all ({drafts})
        </button>
        <button type="button" className="btn btn-primary" disabled={approved === 0 || p.committing} onClick={p.onCommit}>
          {p.committing ? "Writing…" : `Write ${approved} caption${approved !== 1 ? "s" : ""} to Photos →`}
        </button>
      </div>

      {p.photos.map((photo) => (
        <Row
          key={photo.id}
          photo={photo}
          generating={p.generating}
          error={p.errors[photo.id]}
          onToggleApprove={p.onToggleApprove}
          onToggleSkip={p.onToggleSkip}
          onCaption={p.onCaption}
          onRegenerate={p.onRegenerate}
          generalTones={p.generalTones}
          onTones={p.onTones}
          generalEmoji={p.generalEmoji}
          onEmoji={p.onEmoji}
          knownPeople={p.knownPeople}
          people={p.peopleOf(photo)}
          onPeople={p.onPeople}
          place={p.placeOf(photo)}
          onPlace={p.onPlace}
        />
      ))}
    </main>
  );
}

type RowProps = {
  photo: PhotoDto;
  generating: boolean;
  error: string | undefined;
  onToggleApprove: (id: string) => void;
  onToggleSkip: (id: string) => void;
  onCaption: (id: string, text: string) => void;
  onRegenerate: (id: string, feedback: string) => void;
  generalTones: Tone[];
  onTones: (id: string, tones: Tone[]) => void;
  generalEmoji: boolean;
  onEmoji: (id: string, emoji: boolean) => void;
  knownPeople: string[];
  people: string[];
  onPeople: (id: string, names: string[]) => void;
  place: string;
  onPlace: (id: string, place: string) => void;
};

function Row({
  photo,
  generating,
  error,
  onToggleApprove,
  onToggleSkip,
  onCaption,
  onRegenerate,
  generalTones,
  onTones,
  generalEmoji,
  onEmoji,
  knownPeople,
  people,
  onPeople,
  place,
  onPlace,
}: RowProps) {
  const draft = photo.draft;
  // The tones the current caption was written with (drafts saved before tones existed: funny)
  const tones: Tone[] = draft ? (draft.tones?.length ? draft.tones : ["funny"]) : generalTones;
  const emoji = draft ? (draft.emoji ?? false) : generalEmoji;
  // Names edited since this caption was written: they only apply after regenerating
  const peopleChanged = Boolean(draft) && people.join("\n") !== (draft?.people ?? photo.people).join("\n");
  const placeChanged = Boolean(draft) && place !== (draft?.place ?? "");
  // Photos without GPS show the place only if one was given
  const showPlace = !photo.error && (photo.location !== null || place !== "" || draft?.placeSource === "owner");
  const [text, setText] = useState(draft?.caption ?? "");
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState("");

  // A regeneration replaces the local text
  useEffect(() => {
    setText(draft?.caption ?? "");
  }, [draft?.caption]);

  const replaces = draft && photo.description && photo.description !== draft.caption ? photo.description : null;

  return (
    <article className={draft?.status === "skipped" ? "row row-skipped" : "row"}>
      <div className="row-thumb">
        <Thumb photo={photo} />
      </div>
      <div className="row-main">
        <div className="row-head">
          <strong>{photo.filename}</strong>
          <span className="muted small grow">{formatMeta(photo)}</span>
          {draft ? <StatusChip status={draft.status} /> : null}
          {draft ? (
            <>
              <button
                type="button"
                className={draft.status === "approved" || draft.status === "written" ? "btn btn-ok" : "btn btn-primary"}
                onClick={() => onToggleApprove(photo.id)}
              >
                {draft.status === "approved" ? "Approved ✓" : draft.status === "written" ? "Written ✓" : "Approve"}
              </button>
              <button
                type="button"
                className="btn"
                aria-expanded={feedbackOpen}
                disabled={generating}
                onClick={() => setFeedbackOpen((open) => !open)}
              >
                Regenerate
              </button>
              <button
                type="button"
                className={draft.status === "skipped" ? "btn btn-muted" : "btn"}
                aria-pressed={draft.status === "skipped"}
                onClick={() => onToggleSkip(photo.id)}
              >
                {draft.status === "skipped" ? "Skipped" : "Skip"}
              </button>
            </>
          ) : null}
        </div>

        {draft ? (
          <textarea
            className="caption"
            rows={2}
            aria-label={`Caption for ${photo.filename}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => text !== draft.caption && onCaption(photo.id, text)}
          />
        ) : (
          <div className="placeholder">
            {photo.error ? (
              <span className="error">{photo.error}</span>
            ) : error ? (
              <>
                <span className="error">{error}</span>
                <button type="button" className="btn" onClick={() => onRegenerate(photo.id, "")}>
                  Retry
                </button>
              </>
            ) : generating ? (
              <span className="muted">Generating…</span>
            ) : (
              <>
                <span className="muted">No caption yet.</span>
                <button type="button" className="btn" onClick={() => onRegenerate(photo.id, "")}>
                  Generate
                </button>
              </>
            )}
          </div>
        )}

        {!photo.error ? (
          <ToneChecks
            legend="Tones"
            compact
            value={tones}
            disabled={generating}
            onChange={(next) => onTones(photo.id, next)}
          />
        ) : null}
        {!photo.error ? (
          <div className="tones-compact">
            <label className="check">
              <input type="checkbox" checked={emoji} disabled={generating} onChange={(e) => onEmoji(photo.id, e.target.checked)} />
              Emoji
            </label>
          </div>
        ) : null}

        {!photo.error ? (
          <PeopleEditor names={people} known={knownPeople} disabled={generating} onChange={(names) => onPeople(photo.id, names)} />
        ) : null}
        {showPlace ? (
          <PlaceEditor
            value={place}
            fromGps={!placeChanged && draft?.placeSource === "gps"}
            disabled={generating}
            onChange={(next) => onPlace(photo.id, next)}
          />
        ) : null}
        {peopleChanged || placeChanged ? (
          <div className="people">
            <span className="muted small">
              {peopleChanged && placeChanged ? "Names and place" : peopleChanged ? "Names" : "Place"} changed since this caption was written.
            </span>
            <button type="button" className="btn btn-tint" disabled={generating} onClick={() => onRegenerate(photo.id, "")}>
              Regenerate with {peopleChanged && placeChanged ? "these names and place" : peopleChanged ? "these names" : "this place"}
            </button>
          </div>
        ) : null}

        {replaces ? <div className="muted small">Will replace the current caption: “{replaces}”</div> : null}

        {feedbackOpen && draft ? (
          <div className="feedback">
            <textarea
              rows={1}
              aria-label="Feedback for regeneration"
              placeholder="e.g. shorter, mention the dog"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-tint"
              disabled={generating}
              onClick={() => {
                // The local (possibly edited) text is saved before regenerating
                if (text !== draft.caption) onCaption(photo.id, text);
                onRegenerate(photo.id, feedback);
                setFeedback("");
                setFeedbackOpen(false);
              }}
            >
              Regenerate with this feedback
            </button>
          </div>
        ) : null}
      </div>
    </article>
  );
}
