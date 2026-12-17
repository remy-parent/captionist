import { useRef } from "react";
import type { PhotoDto } from "../../../src/shared/types";
import { useCopy } from "../copy";
import { Icon, Pill, Thumb } from "../ui";

type Props = {
  photos: PhotoDto[];
  busy: boolean;
  onUndo: (ids: string[]) => void;
  onReview: () => void;
  onArchive: () => void;
};

export function Done({ photos, busy, onUndo, onReview, onArchive }: Props) {
  const written = photos.filter((p) => p.draft?.status === "written");
  const pending = photos.filter((p) => p.draft && (p.draft.status === "draft" || p.draft.status === "approved")).length;
  const skipped = photos.filter((p) => p.draft?.status === "skipped").length;
  const n = written.length;
  const { copy, label, announcement } = useCopy();
  const captionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const allRef = useRef<HTMLTextAreaElement>(null);
  // Captions can have several lines: a blank line separates the photos
  const allText = written.map((p) => p.draft?.caption ?? "").join("\n\n");
  const copyOne = (p: PhotoDto) => void copy(p.id, p.draft?.caption ?? "", captionRefs.current[p.id] ?? null);

  const back = pending > 0 ? `Review the ${pending} other${pending !== 1 ? "s" : ""}` : "Back to review";

  return (
    <main className="done">
      <div className="done-head">
        {n > 0 ? (
          <span className="done-icon">
            <Icon name="check" size={28} width={3} />
          </span>
        ) : null}
        <h1 className="title">{n === 0 ? "Nothing added yet" : `${n} caption${n !== 1 ? "s" : ""} added to Photos`}</h1>
        <p>{n > 0 ? "In Photos, select a photo and press ⌘I to see its caption." : "Approve some captions, then add them to Photos."}</p>
      </div>

      {n > 0 ? (
        <ul className="list">
          {written.map((p) => (
            <li key={p.id} title={p.filename}>
              <Thumb photo={p} />
              {/* Mouse shortcut; the Copy button next to it is the keyboard path */}
              <div
                ref={(el) => {
                  captionRefs.current[p.id] = el;
                }}
                className="copyable"
                title="Click to copy"
                onClick={() => copyOne(p)}
              >
                {p.draft?.caption}
              </div>
              <div className="list-actions">
                <Pill size="sm" aria-label={`Copy the caption of ${p.filename}`} onClick={() => copyOne(p)}>
                  {label(p.id, "Copy")}
                </Pill>
                <Pill size="sm" kind="link" aria-label={`Undo the caption of ${p.filename}`} disabled={busy} onClick={() => onUndo([p.id])}>
                  Undo
                </Pill>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="done-actions">
        {n > 0 ? (
          <Pill title="A blank line separates the photos" onClick={() => void copy("all", allText, allRef.current)}>
            {label("all", "Copy all")}
          </Pill>
        ) : null}
        <Pill kind={pending > 0 ? "brand" : "gray"} onClick={onReview}>{back}</Pill>
      </div>

      <div className="done-note">
        {n > 0 ? (
          <p>
            Undo puts back the caption the photo had before (empty if it had none).{" "}
            <Pill size="sm" kind="link" disabled={busy} onClick={() => onUndo(written.map((p) => p.id))}>
              {n === 1 ? "Undo it" : `Undo all ${n}`}
            </Pill>
          </p>
        ) : null}
        {pending + skipped > 0 ? (
          <p>
            {[pending > 0 ? `${pending} not added yet` : "", skipped > 0 ? `${skipped} skipped` : ""].filter(Boolean).join(", ")}: they stay
            saved, you can resume later.
          </p>
        ) : null}
        <Pill size="sm" kind="link" onClick={onArchive}>See the archive</Pill>
      </div>

      {/* Holds every caption so it can be selected for ⌘C if the clipboard API is refused */}
      <textarea ref={allRef} className="copy-buffer" readOnly tabIndex={-1} aria-hidden="true" value={allText} />
      {/* Announces the result to screen readers */}
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
    </main>
  );
}
