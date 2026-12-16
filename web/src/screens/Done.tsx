import { useEffect, useRef, useState } from "react";
import type { PhotoDto } from "../../../src/shared/types";
import { Thumb } from "../ui";

type CopyState = { key: string; ok: boolean } | null;

/** Selects an element's text (fallback when the clipboard API is refused): the user can press ⌘C. */
function selectText(el: HTMLElement) {
  if (el instanceof HTMLTextAreaElement) {
    el.focus();
    el.select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** Copies text; `state` says which item was copied (or only selected) for ~1.5 s. */
function useCopy() {
  const [state, setState] = useState<CopyState>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(key: string, text: string, fallback: HTMLElement | null) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      if (fallback) selectText(fallback);
    }
    setState({ key, ok });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState(null), 1500);
  }

  const label = (key: string, idle: string) =>
    state?.key === key ? (state.ok ? "Copied ✓" : "Press ⌘C") : idle;
  return { state, copy, label };
}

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
  const { state, copy, label } = useCopy();
  const captionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const allRef = useRef<HTMLTextAreaElement>(null);
  // Captions can have several lines: a blank line separates the photos
  const allText = written.map((p) => p.draft?.caption ?? "").join("\n\n");
  const copyOne = (p: PhotoDto) => void copy(p.id, p.draft?.caption ?? "", captionRefs.current[p.id] ?? null);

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
            <div className="copy-bar">
              <button type="button" className="btn" onClick={() => void copy("all", allText, allRef.current)}>
                {label("all", `Copy all (${n})`)}
              </button>
              <span className="muted small">A blank line separates the photos. Click a caption to copy it.</span>
              {/* Holds every caption so it can be selected for ⌘C if the clipboard API is refused */}
              <textarea ref={allRef} className="copy-buffer" readOnly tabIndex={-1} aria-hidden="true" value={allText} />
            </div>
            <ul className="list">
              {written.map((p) => (
                <li key={p.id}>
                  <div className="li-thumb"><Thumb photo={p} /></div>
                  <div className="li-text">
                    <strong>{p.filename}</strong>
                    {/* Mouse shortcut; the Copy button next to it is the keyboard path */}
                    <div
                      ref={(el) => {
                        captionRefs.current[p.id] = el;
                      }}
                      className="muted copyable"
                      title="Click to copy"
                      onClick={() => copyOne(p)}
                    >
                      {p.draft?.caption}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Copy the caption of ${p.filename}`}
                    onClick={() => copyOne(p)}
                  >
                    {label(p.id, "Copy")}
                  </button>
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
        {/* Announces the result to screen readers */}
        <span className="sr-only" aria-live="polite">
          {state ? (state.ok ? "Copied to the clipboard." : "Copy failed: the text is selected, press Command C.") : ""}
        </span>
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
