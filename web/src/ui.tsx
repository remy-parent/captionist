import { useId, useRef, useState, type ReactNode } from "react";
import {
  normalizeNames,
  TONE_LABELS,
  TONES,
  type DraftStatus,
  type PhotoDto,
  type SelectionProgress,
  type Tone,
} from "../../src/shared/types";

export type Step = "select" | "review" | "done";

function formatCoords(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
}

/** "Jul 12, 2026 · 38.72°N 9.14°W": the date and location Photos exposes. */
export function formatMeta(p: PhotoDto): string {
  const parts: string[] = [];
  if (p.date) parts.push(new Date(p.date).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" }));
  if (p.location) parts.push(formatCoords(p.location.lat, p.location.lon));
  return parts.join(" · ");
}

export const STATUS_LABEL: Record<DraftStatus, string> = {
  draft: "draft",
  approved: "approved",
  skipped: "skipped",
  written: "written",
};

const STATUS_TONE: Record<DraftStatus, "draft" | "ok" | "skip"> = {
  draft: "draft",
  approved: "ok",
  skipped: "skip",
  written: "ok",
};

export function StatusChip({ status }: { status: DraftStatus }) {
  return <Chip tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Chip>;
}

export function Chip({ tone, children }: { tone: "draft" | "ok" | "skip" | "info"; children: ReactNode }) {
  return <span className={`chip chip-${tone}`}>{children}</span>;
}

export function Header({
  step,
  onStep,
  children,
}: {
  step: Step;
  onStep: (step: Step) => void;
  children?: ReactNode;
}) {
  const steps: [Step, string][] = [
    ["select", "1 · Select"],
    ["review", "2 · Review"],
    ["done", "3 · Done"],
  ];
  return (
    <header className="topbar">
      <div className="brand">Captionist</div>
      <nav className="steps" aria-label="Steps">
        {steps.map(([s, label]) => (
          <button
            key={s}
            type="button"
            className={s === step ? "pill pill-active" : "pill"}
            aria-current={s === step ? "step" : undefined}
            onClick={() => onStep(s)}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="topbar-right">{children}</div>
    </header>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  return (
    <div className="seg">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          className={v === value ? "btn btn-dark" : "btn"}
          onClick={() => onChange(v)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Thumb({ photo }: { photo: PhotoDto }) {
  if (photo.thumbUrl) return <img className="thumb" src={photo.thumbUrl} alt={photo.filename} loading="lazy" />;
  return (
    <div className="thumb thumb-empty" role="img" aria-label={photo.filename}>
      preview unavailable
    </div>
  );
}

/** Tone checkboxes. Several can be checked; the last checked one can't be unchecked. */
export function ToneChecks({
  legend,
  value,
  onChange,
  disabled = false,
  compact = false,
}: {
  legend: string;
  value: Tone[];
  onChange: (tones: Tone[]) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <fieldset className={compact ? "tones tones-compact" : "tones"} disabled={disabled}>
      <legend className={compact ? "muted small" : "label"}>{legend}</legend>
      <div className="tones-list">
        {TONES.map((tone) => {
          const checked = value.includes(tone);
          const last = checked && value.length === 1;
          return (
            <label key={tone} className="check" title={last ? "At least one tone" : undefined}>
              <input
                type="checkbox"
                checked={checked}
                disabled={last}
                onChange={(e) => onChange(TONES.filter((t) => (t === tone ? e.target.checked : value.includes(t))))}
              />
              {TONE_LABELS[tone]}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Shown in place of the screen while the selection is read from Photos. */
export function LoadingPanel({ progress, slow }: { progress: SelectionProgress | null; slow: boolean }) {
  const exporting = progress?.phase === "exporting" && progress.total > 0;
  return (
    <main className="loading" aria-busy="true">
      <div className="panel-card loading-card" role="status" aria-live="polite">
        <div className="spinner" aria-hidden="true" />
        <div>
          <h1>Reading the selection from Photos…</h1>
          <p className="muted">
            {exporting
              ? `${progress.ready} / ${progress.total} photo${progress.total !== 1 ? "s" : ""} ready`
              : "Asking Photos for the selected photos"}
          </p>
          {slow ? (
            <p className="hint">
              This is taking a while. Photos may be waiting for a permission: look for a dialog in Photos, or allow this app
              in System Settings › Privacy &amp; Security › Automation. RAW files (.DNG) are also slower to export.
            </p>
          ) : null}
        </div>
      </div>
    </main>
  );
}

/**
 * Names of the people in a photo: one chip per name (✕ removes it) and a field to add one.
 * `known` feeds the suggestions (named people in the Photos library).
 */
export function PeopleEditor({
  names,
  known,
  onChange,
  disabled = false,
}: {
  names: string[];
  known: string[];
  onChange: (names: string[]) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const listId = useId();
  const add = () => {
    const next = normalizeNames([...names, draft]);
    if (next.length !== names.length) onChange(next);
    setDraft("");
  };
  return (
    <div className="people">
      <span className="muted small">People:</span>
      {names.length === 0 ? <span className="muted small">none</span> : null}
      {names.map((name) => (
        <span key={name} className="chip chip-info person">
          {name}
          <button
            type="button"
            className="chip-x"
            aria-label={`Remove ${name}`}
            disabled={disabled}
            onClick={() => onChange(names.filter((n) => n !== name))}
          >
            ✕
          </button>
        </span>
      ))}
      <input
        className="person-input"
        list={listId}
        placeholder="Add a name"
        aria-label="Add a name"
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add();
          }
        }}
        onBlur={() => draft.trim() && add()}
      />
      <datalist id={listId}>
        {known.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </div>
  );
}

/** The name of a line under the caption: click to edit, Enter or leaving the field confirms, Escape cancels. */
export function LineName({
  value,
  placeholder,
  allowEmpty,
  onConfirm,
}: {
  value: string;
  /** Shown when there is no value yet. */
  placeholder: string;
  allowEmpty: boolean;
  onConfirm: (name: string) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const cancelled = useRef(false);

  if (text === null) {
    return (
      <button
        type="button"
        className={value ? "line-name" : "line-name line-empty"}
        title={value ? "Click to edit" : "Click to fill in"}
        aria-label={value ? `Edit ${value}` : placeholder}
        onClick={() => setText(value)}
      >
        {value || placeholder}
      </button>
    );
  }
  return (
    <input
      className="line-input"
      aria-label={value ? `New name for ${value}` : placeholder}
      placeholder={placeholder}
      autoFocus
      value={text}
      onFocus={(e) => {
        cancelled.current = false;
        e.target.select();
      }}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        // Enter also validates accents and characters being composed: not the name yet
        if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
        e.preventDefault();
        cancelled.current = e.key === "Escape";
        e.currentTarget.blur();
      }}
      onBlur={() => {
        const name = text.trim();
        setText(null);
        if (!cancelled.current && name !== value && (name || allowEmpty)) onConfirm(name);
      }}
    />
  );
}
