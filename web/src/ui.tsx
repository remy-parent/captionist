import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import {
  normalizeNames,
  TONE_LABELS,
  TONES,
  type PhotoDto,
  type SelectionProgress,
  type Tone,
} from "../../src/shared/types";

export type Step = "select" | "review" | "done";

export function formatCoords(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
}

/** "Jul 12, 2026 · 38.72°N 9.14°W": the date and location Photos exposes. */
export function formatMeta(p: PhotoDto): string {
  const parts: string[] = [];
  if (p.date) parts.push(new Date(p.date).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" }));
  if (p.location) parts.push(formatCoords(p.location.lat, p.location.lon));
  return parts.join(" · ");
}

/** "14 Jul 2026". */
export const formatDate = (p: PhotoDto): string =>
  p.date ? new Date(p.date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";

/** "14 Jul": the short date under a thumbnail. */
export const formatDay = (p: PhotoDto): string =>
  p.date ? new Date(p.date).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";

/** "Alfama", or the file name while the place isn't known (it only is once a caption was written). */
export const photoName = (p: PhotoDto): string => p.draft?.place || p.draft?.city || p.filename;

const ICONS = {
  pin: <><path d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.5" /></>,
  picture: <><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M4 16l5-5 4 4 3-3 4 4" /></>,
  bulb: <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" />,
  book: <><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 19V5" /></>,
  fork: <path d="M7 3v8M5 3v4a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 0-3 2-3 5s1 4 3 4v9" />,
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  refresh: <path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  copy: <><rect x="9" y="9" width="12" height="12" rx="2.5" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>,
  chevron: <path d="M9 5l7 7-7 7" />,
};
export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 14, width = 2.4 }: { name: IconName; size?: number; width?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}

/** `brand` is the gradient, for the main action of a screen only. */
export function Pill({
  kind = "gray",
  size = "md",
  className = "",
  ...props
}: ComponentProps<"button"> & { kind?: "brand" | "gray" | "link"; size?: "sm" | "md" | "lg" }) {
  return <button type="button" {...props} className={`pill pill-${kind} pill-${size} ${className}`.trim()} />;
}

/** A round button with only an icon: always give it an aria-label. */
export function RoundButton({ icon, className = "", ...props }: ComponentProps<"button"> & { icon: IconName; "aria-label": string }) {
  return (
    <button type="button" title={props["aria-label"]} {...props} className={`round ${className}`.trim()}>
      <Icon name={icon} size={16} />
    </button>
  );
}

/** iOS-style switch: a real checkbox. */
export function Switch(props: Omit<ComponentProps<"input">, "type" | "role">) {
  return <input {...props} className="switch" type="checkbox" role="switch" />;
}

/** iOS-style grouped list: its children are rows. */
export function GroupedList({ children }: { children: ReactNode }) {
  return <div className="group">{children}</div>;
}

export function SwitchRow({ label, title, checked, onChange }: { label: string; title?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="group-row" title={title}>
      <span className="grow">{label}</span>
      <Switch checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** A row that opens in place: "Who's who   Camille, Julien ›". */
export function DisclosureRow({ label, value, children }: { label: string; value?: string; children: ReactNode }) {
  return (
    <details className="disclosure">
      <summary className="group-row">
        <span className="grow">{label}</span>
        {value ? <span className="muted ellipsis">{value}</span> : null}
        <Icon name="chevron" size={12} />
      </summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}

export function Card({ focused = false, dimmed = false, className = "", ...props }: ComponentProps<"article"> & { focused?: boolean; dimmed?: boolean }) {
  return <article {...props} className={`card${focused ? " card-focused" : ""}${dimmed ? " card-dimmed" : ""} ${className}`.trim()} />;
}

/** One foldable part of a card: its title, a summary on one line, and its content when open. */
export function Section({ title, summary, open, onToggle, children }: { title: string; summary: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const id = useId();
  return (
    <div className="section">
      <button type="button" className="section-head" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
        <span className="section-title">{title}</span>
        <span className="section-summary ellipsis" title={summary}>{summary}</span>
        <Icon name="chevron" size={12} width={2.6} />
      </button>
      {open ? <div id={id} className="section-body" role="group" aria-label={title}>{children}</div> : null}
    </div>
  );
}

/** The app's icon: a photo (sun and hill) with its caption below. Same drawing as the tab icon in index.html. */
function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="logo-brand" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#e11d48" />
          <stop offset="0.55" stopColor="#c026d3" />
          <stop offset="1" stopColor="#7c3aed" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#logo-brand)" />
      <circle cx="21.5" cy="9.5" r="2.5" fill="#fff" />
      <path d="M6.5 18.5l5.7-7.2a1.5 1.5 0 0 1 2.3 0l5.7 7.2z" fill="#fff" />
      <path d="M8 22.5h16M8 26h9" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

/** The slim bar at the top of every screen: the steps in the middle, the actions and the archive on the right. `step` is null in the archive. */
export function Header({ step, onStep, onArchive, children }: { step: Step | null; onStep: (step: Step) => void; onArchive: () => void; children?: ReactNode }) {
  const steps: [Step, string][] = [
    ["select", "Select"],
    ["review", "Review"],
    ["done", "Done"],
  ];
  return (
    <header className="topbar">
      <div className="brand">
        <Logo />
        <span className="brand-name">Captionist</span>
      </div>
      <nav className="seg" aria-label="Steps">
        {steps.map(([s, label]) => (
          <button
            key={s}
            type="button"
            className={s === step ? "seg-item seg-on" : "seg-item"}
            aria-current={s === step ? "step" : undefined}
            onClick={() => onStep(s)}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="topbar-right">
        {children}
        <button type="button" className="archive-button" aria-label="Archive" title="Archive" aria-current={step === null ? "page" : undefined} onClick={onArchive}>
          <Icon name="clock" size={15} width={2.2} />
          <span className="wide-only">Archive</span>
        </button>
      </div>
    </header>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          className={v === value ? "seg-item seg-on" : "seg-item"}
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** `alt`: empty when the caption is right next to the photo. */
export function Thumb({ photo, alt = photo.filename }: { photo: Pick<PhotoDto, "thumbUrl" | "filename">; alt?: string }) {
  if (photo.thumbUrl) return <img className="thumb" src={photo.thumbUrl} alt={alt} loading="lazy" />;
  return (
    <div className="thumb thumb-empty" {...(alt ? { role: "img", "aria-label": alt } : { "aria-hidden": true })}>
      {alt ? "Preview unavailable" : <Icon name="picture" size={22} width={1.6} />}
    </div>
  );
}

/** Tone buttons. Several can be on; the last one can't be turned off. */
export function TonePicker({ value, onChange, disabled = false }: { value: Tone[]; onChange: (tones: Tone[]) => void; disabled?: boolean }) {
  return (
    <div className="tones" role="group" aria-label="Tones">
      {TONES.map((tone) => {
        const on = value.includes(tone);
        const last = on && value.length === 1;
        return (
          <button
            key={tone}
            type="button"
            className={on ? "tone tone-on" : "tone"}
            aria-pressed={on}
            aria-disabled={last || undefined}
            title={last ? "At least one tone" : undefined}
            disabled={disabled}
            onClick={() => {
              if (!last) onChange(TONES.filter((t) => (t === tone ? !on : value.includes(t))));
            }}
          >
            {TONE_LABELS[tone]}
          </button>
        );
      })}
    </div>
  );
}

/** Shown in place of the screen while the selection is read from Photos. */
export function LoadingPanel({ progress, slow }: { progress: SelectionProgress | null; slow: boolean }) {
  const exporting = progress?.phase === "exporting" && progress.total > 0;
  return (
    <main className="loading" aria-busy="true">
      <div className="loading-card" role="status" aria-live="polite">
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
  label = true,
}: {
  names: string[];
  known: string[];
  /** Not needed where a title already says these are people. */
  label?: boolean;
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
      {label ? <span className="muted small">People</span> : null}
      {label && names.length === 0 ? <span className="muted small">none</span> : null}
      {names.map((name) => (
        <span key={name} className="person">
          {name}
          <button
            type="button"
            className="chip-x"
            aria-label={`Remove ${name}`}
            disabled={disabled}
            onClick={() => onChange(names.filter((n) => n !== name))}
          >
            <Icon name="close" size={10} width={3} />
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
          } else if (e.key === "Escape" && draft) {
            e.preventDefault();
            setDraft("");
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

/**
 * What a line says, under its title: click either to edit, Enter or leaving the field confirms, Escape cancels.
 * `children`: what follows the value, such as its link.
 */
export function LineName({
  title,
  value,
  placeholder,
  allowEmpty,
  disabled,
  onConfirm,
  children,
}: {
  title: string;
  value: string;
  /** Shown when there is no value yet. */
  placeholder: string;
  allowEmpty: boolean;
  disabled?: boolean;
  onConfirm: (name: string) => void;
  children?: ReactNode;
}) {
  const [text, setText] = useState<string | null>(null);
  const cancelled = useRef(false);

  if (text === null) {
    return (
      // The title and the space around are a larger target for the mouse and fingers; the button is the keyboard path
      <div className="line-name" onClick={(e) => !disabled && !(e.target as Element).closest("a") && setText(value)}>
        <span className="line-title">{title}</span>
        <span className="line-value">
          <button
            type="button"
            className={value ? "" : "line-empty"}
            title={value ? `${value} (click to edit)` : "Click to fill in"}
            aria-label={value ? `Edit ${value}` : placeholder}
            disabled={disabled}
          >
            {value || placeholder}
          </button>
          {children}
        </span>
      </div>
    );
  }
  return (
    <div className="line-name">
      <span className="line-title">{title}</span>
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
    </div>
  );
}
