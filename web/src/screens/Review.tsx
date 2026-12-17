import { useEffect, useState } from "react";
import type { InfoLine, PhotoDto, Tone } from "../../../src/shared/types";
import { isEmptyLine, lineName } from "../../../src/shared/lines";
import { formatMeta, LineName, PeopleEditor, StatusChip, Thumb, ToneChecks } from "../ui";

/** Shown in a line that has nothing yet. */
const PLACEHOLDERS: Record<InfoLine["kind"], string> = {
  place: "Add a place",
  art: "Add an artwork",
  fact: "Add a fun fact",
  wiki: "Add a Wikipedia page",
  recipe: "Add a dish",
  extra: "Add a line",
};

type Props = {
  photos: PhotoDto[];
  generating: boolean;
  errors: Record<string, string>;
  committing: boolean;
  onToggleApprove: (id: string) => void;
  onToggleSkip: (id: string) => void;
  /** Returns the lines typed in the text that the server must check with `onEditLine`. */
  onCaption: (id: string, text: string) => { index: number; text: string }[];
  /** Adds one line to the text shown in the caption box, or removes it; doesn't regenerate. */
  onLine: (id: string, text: string, index: number, on: boolean) => void;
  /** Another proposal for one line, or the first one if it is empty. Resolves to a message when something couldn't be done. */
  onRefreshLine: (id: string, index: number) => Promise<string | null>;
  /** The user's own name for one line. */
  onEditLine: (id: string, index: number, text: string) => Promise<string | null>;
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
  /** Whether one photo's caption may mention people: rewrites the caption, keeps its lines. */
  onNames: (id: string, names: boolean) => void;
  /** Whether one photo's caption may say when it was taken: rewrites the caption, keeps its lines. */
  onShowDate: (id: string, showDate: boolean) => void;
  knownPeople: string[];
  peopleOf: (photo: PhotoDto) => string[];
  /** Edits the names of one photo; used at its next (re)generation. */
  onPeople: (id: string, names: string[]) => void;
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
          onLine={p.onLine}
          onRefreshLine={p.onRefreshLine}
          onEditLine={p.onEditLine}
          onRegenerate={p.onRegenerate}
          generalTones={p.generalTones}
          onTones={p.onTones}
          generalEmoji={p.generalEmoji}
          onEmoji={p.onEmoji}
          onNames={p.onNames}
          onShowDate={p.onShowDate}
          knownPeople={p.knownPeople}
          people={p.peopleOf(photo)}
          onPeople={p.onPeople}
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
  onCaption: (id: string, text: string) => { index: number; text: string }[];
  onLine: (id: string, text: string, index: number, on: boolean) => void;
  onRefreshLine: (id: string, index: number) => Promise<string | null>;
  onEditLine: (id: string, index: number, text: string) => Promise<string | null>;
  onRegenerate: (id: string, feedback: string) => void;
  generalTones: Tone[];
  onTones: (id: string, tones: Tone[]) => void;
  generalEmoji: boolean;
  onEmoji: (id: string, emoji: boolean) => void;
  onNames: (id: string, names: boolean) => void;
  onShowDate: (id: string, showDate: boolean) => void;
  knownPeople: string[];
  people: string[];
  onPeople: (id: string, names: string[]) => void;
};

function Row({
  photo,
  generating,
  error,
  onToggleApprove,
  onToggleSkip,
  onCaption,
  onLine,
  onRefreshLine,
  onEditLine,
  onRegenerate,
  generalTones,
  onTones,
  generalEmoji,
  onEmoji,
  onNames,
  onShowDate,
  knownPeople,
  people,
  onPeople,
}: RowProps) {
  const draft = photo.draft;
  // The tones the current caption was written with (drafts saved before tones existed: funny)
  const tones: Tone[] = draft ? (draft.tones?.length ? draft.tones : ["funny"]) : generalTones;
  const emoji = draft ? (draft.emoji ?? false) : generalEmoji;
  // Names edited since this caption was written: they only apply after regenerating
  const peopleChanged = Boolean(draft) && people.join("\n") !== (draft?.people ?? photo.people).join("\n");
  const [text, setText] = useState(draft?.caption ?? "");
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  /** The line being changed on the server. */
  const [working, setWorking] = useState<number | null>(null);
  const [lineMessage, setLineMessage] = useState<{ index: number; text: string } | null>(null);
  const locked = generating || working !== null;

  async function change(index: number, request: Promise<string | null>) {
    setWorking(index);
    setLineMessage(null);
    const message = await request;
    setWorking(null);
    if (message) setLineMessage({ index, text: message });
  }

  async function saveCaption() {
    if (text === draft?.caption) return;
    const typed = onCaption(photo.id, text);
    for (const { index, text: name } of typed) await change(index, onEditLine(photo.id, index, name));
  }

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
                disabled={locked}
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
            // Links usually wrap onto a second row
            rows={Math.max(2, text.split("\n").reduce((n, row) => n + (row.length > 90 ? 2 : 1), 0))}
            aria-label={`Caption for ${photo.filename}`}
            value={text}
            disabled={working !== null}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => void saveCaption()}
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

        {/* The caption stays as it was when a regeneration fails */}
        {draft && error && !generating ? <span className="error">{error}</span> : null}

        {draft ? (
          <fieldset className="lines" disabled={locked}>
            <legend className="muted small">Lines in the caption: check to add, uncheck to remove, click a name to edit it or an empty line to fill it</legend>
            <div className="line">
              <label className="check">
                <input type="checkbox" checked={draft.names ?? false} onChange={(e) => onNames(photo.id, e.target.checked)} />
                People
              </label>
              <label className="check" title={photo.date ? undefined : "Photos has no date for this photo"}>
                <input
                  type="checkbox"
                  checked={Boolean(photo.date && draft.showDate)}
                  disabled={!photo.date}
                  onChange={(e) => onShowDate(photo.id, e.target.checked)}
                />
                Date
              </label>
              <span className="muted small">Say who is in the photo, or when it was taken. Rewrites the caption only.</span>
            </div>
            {(draft.lines ?? []).map((line, i) => (
              <div key={i} className="line">
                <label className="check">
                  <input
                    type="checkbox"
                    aria-label={`${line.emoji} ${lineName(line) || "empty"}`}
                    checked={line.on}
                    disabled={isEmptyLine(line)}
                    onChange={(e) => onLine(photo.id, text, i, e.target.checked)}
                  />
                  <span aria-hidden="true">{line.emoji}</span>
                </label>
                <LineName
                  value={lineName(line)}
                  placeholder={PLACEHOLDERS[line.kind]}
                  // An empty place goes back to the one proposed for the photo
                  allowEmpty={line.kind === "place"}
                  onConfirm={(name) => void change(i, onEditLine(photo.id, i, name))}
                />
                {line.url ? (
                  <a className="small" href={line.url} target="_blank" rel="noreferrer">
                    Open link
                  </a>
                ) : null}
                <button
                  type="button"
                  className="refresh"
                  aria-label={isEmptyLine(line) ? `Ask Claude: ${PLACEHOLDERS[line.kind].toLowerCase()}` : "Propose another"}
                  title={isEmptyLine(line) ? "Ask Claude to fill this line" : "Propose another"}
                  onClick={() => void change(i, onRefreshLine(photo.id, i))}
                >
                  <span className={working === i ? "refresh-icon spinning" : "refresh-icon"} aria-hidden="true">
                    ↻
                  </span>
                </button>
                <span className="muted small" role="status">
                  {working === i ? "Updating…" : lineMessage?.index === i ? lineMessage.text : ""}
                </span>
              </div>
            ))}
          </fieldset>
        ) : null}

        {!photo.error ? (
          <ToneChecks
            legend="Tones"
            compact
            value={tones}
            disabled={locked}
            onChange={(next) => onTones(photo.id, next)}
          />
        ) : null}
        {!photo.error ? (
          <div className="tones-compact">
            <label className="check">
              <input type="checkbox" checked={emoji} disabled={locked} onChange={(e) => onEmoji(photo.id, e.target.checked)} />
              Emoji
            </label>
          </div>
        ) : null}

        {!photo.error ? (
          <PeopleEditor names={people} known={knownPeople} disabled={locked} onChange={(names) => onPeople(photo.id, names)} />
        ) : null}
        {peopleChanged ? (
          <div className="people">
            <span className="muted small">Names changed since this caption was written.</span>
            <button type="button" className="btn btn-tint" disabled={locked} onClick={() => onRegenerate(photo.id, "")}>
              Regenerate with these names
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
              disabled={locked}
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
