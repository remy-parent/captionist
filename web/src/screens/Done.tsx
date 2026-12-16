import type { PhotoDto } from "../../../src/shared/types";
import { Thumb } from "../ui";

type Props = {
  photos: PhotoDto[];
  busy: boolean;
  onUndo: (ids: string[]) => void;
  onReview: () => void;
  onNew: () => void;
};

export function Done({ photos, busy, onUndo, onReview, onNew }: Props) {
  const written = photos.filter((p) => p.draft?.status === "written");
  const pending = photos.filter((p) => p.draft && (p.draft.status === "draft" || p.draft.status === "approved")).length;
  const skipped = photos.filter((p) => p.draft?.status === "skipped").length;
  const rest = pending + skipped;
  const n = written.length;

  return (
    <main className="done">
      <section className="panel-card">
        <div className="done-head">
          <div className="done-icon" aria-hidden="true">✓</div>
          <div>
            <h1>
              {n === 0
                ? "Nothing written yet"
                : `${n} caption${n !== 1 ? "s" : ""} written to Photos`}
            </h1>
            {n > 0 ? (
              <p className="muted">To check: in Photos, select a photo and open Info with ⌘I.</p>
            ) : null}
          </div>
        </div>

        {n > 0 ? (
          <>
            <ul className="list">
              {written.map((p) => (
                <li key={p.id}>
                  <div className="li-thumb"><Thumb photo={p} /></div>
                  <div className="li-text">
                    <strong>{p.filename}</strong>
                    <div className="muted">{p.draft?.caption}</div>
                  </div>
                  <button type="button" className="btn" disabled={busy} onClick={() => onUndo([p.id])}>
                    Undo
                  </button>
                </li>
              ))}
            </ul>
            <div className="done-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => onUndo(written.map((p) => p.id))}>
                Undo {n} write{n !== 1 ? "s" : ""}
              </button>
              <span className="muted small">The previous caption is restored (empty if the photo had none).</span>
            </div>
          </>
        ) : null}
      </section>

      <section className="panel-card">
        <h2>{rest > 0 ? `${rest} photo${rest !== 1 ? "s" : ""} not written yet` : "All done"}</h2>
        {rest > 0 ? (
          <p className="muted">
            {pending} draft or approved, {skipped} skipped.
            They stay saved: you can resume later.
          </p>
        ) : null}
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={onReview}>Back to review</button>
          <button type="button" className="btn" onClick={onNew}>New selection</button>
        </div>
      </section>
    </main>
  );
}
