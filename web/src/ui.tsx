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

/** "14 Jul": the short date under a thumbnail. */
export const formatDay = (p: PhotoDto): string =>
  p.date ? new Date(p.date).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";

/** "Alfama", or the file name while the place isn't known (it only is once a caption was written). */
export const photoName = (p: PhotoDto): string => p.draft?.place || p.draft?.city || p.filename;

const ICONS = {
  pin: <><path d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.2" /></>,
  palette: <><path d="M12 3a9 9 0 1 0 0 18c1.5 0 2.2-1 1.8-2.2-.5-1.5.4-2.8 2-2.8H18a3 3 0 0 0 3-3c0-5.5-4-10-9-10z" /><path d="M7.5 12h.01M10 7.8h.01M15 8h.01" /></>,
  bulb: <path d="M9 18h6M10 21h4M8.5 14.5a6 6 0 1 1 7 0c-.6.5-.9 1-.9 1.8V17h-5.2v-.7c0-.8-.3-1.3-.9-1.8z" />,
  link: <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3A4.5 4.5 0 0 0 13 4.6l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" />,
  fork: <path d="M7 3v18M4 3v5a3 3 0 0 0 6 0V3M17 21v-7M17 14c-2 0-3-1.5-3-5s1-6 3-6z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  person: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></>,
  calendar: <><rect x="4" y="5" width="16" height="15" rx="3" /><path d="M4 10h16M8 3v4M16 3v4" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  refresh: <path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" />,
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

const LONG_PRESS_MS = 500;

/**
 * A toggle pill. On: tinted, with its icon. Off: outlined, "+ Food". With `onMore`, a "…" button, a right-click
 * or a long press opens more choices.
 */
export function Chip({
  icon,
  label,
  on,
  ask = false,
  busy = false,
  disabled,
  title,
  onClick,
  onMore,
  moreLabel,
  moreOpen = false,
}: {
  icon: IconName;
  label: string;
  on: boolean;
  /** The click asks Claude for something instead of switching the chip on or off. */
  ask?: boolean;
  busy?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  onMore?: () => void;
  moreLabel?: string;
  moreOpen?: boolean;
}) {
  const timer = useRef<number | undefined>(undefined);
  const pressed = useRef(false);
  const stop = () => window.clearTimeout(timer.current);
  useEffect(() => stop, []);

  return (
    <span className={on ? "chip chip-on" : "chip"}>
      <button
        type="button"
        className="chip-main"
        aria-pressed={ask ? undefined : on}
        aria-label={ask ? `Ask Claude: ${label.toLowerCase()}` : undefined}
        title={title}
        disabled={disabled}
        onPointerDown={(e) => {
          pressed.current = false;
          if (!onMore || e.pointerType === "mouse") return;
          timer.current = window.setTimeout(() => {
            pressed.current = true;
            onMore();
          }, LONG_PRESS_MS);
        }}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onContextMenu={(e) => {
          if (!onMore) return;
          e.preventDefault();
          stop();
          // Touch screens send this event during a long press, which already opened the choices
          if (!pressed.current) onMore();
          pressed.current = true;
        }}
        onClick={() => {
          const wasLongPress = pressed.current;
          pressed.current = false;
          if (!wasLongPress) onClick();
        }}
      >
        {busy ? <span className="spinner spinner-sm" aria-hidden="true" /> : <Icon name={on ? icon : "plus"} size={12} width={2.6} />}
        <span className="ellipsis">{label}</span>
      </button>
      {onMore ? (
        <button
          type="button"
          className="chip-more"
          aria-label={moreLabel}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          disabled={disabled}
          onClick={onMore}
        >
          <Icon name="more" size={12} width={3} />
        </button>
      ) : null}
    </span>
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

/** The slim bar at the top of every screen: the steps in the middle, the actions on the right. */
export function Header({ step, onStep, children }: { step: Step; onStep: (step: Step) => void; children?: ReactNode }) {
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
      <div className="topbar-right">{children}</div>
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

export function Thumb({ photo }: { photo: PhotoDto }) {
  if (photo.thumbUrl) return <img className="thumb" src={photo.thumbUrl} alt={photo.filename} loading="lazy" />;
  return (
    <div className="thumb thumb-empty" role="img" aria-label={photo.filename}>
      Preview unavailable
    </div>
  );
}

/** The tones shown first on a card; "···" reveals the others. */
const MAIN_TONES: Tone[] = ["funny", "tender", "poetic"];

/** Tone buttons. Several can be on; the last one can't be turned off. `compact`: the small version of a card. */
export function TonePicker({
  value,
  onChange,
  disabled = false,
  compact = false,
}: {
  value: Tone[];
  onChange: (tones: Tone[]) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const [all, setAll] = useState(false);
  const others = TONES.filter((t) => !MAIN_TONES.includes(t));
  // A tone that is on is never hidden
  const expanded = !compact || all || others.some((t) => value.includes(t));
  const shown = !compact ? TONES : expanded ? [...MAIN_TONES, ...others] : MAIN_TONES;
  return (
    <div className={compact ? "seg seg-wrap" : "tones"} role="group" aria-label="Tones">
      {shown.map((tone) => {
        const on = value.includes(tone);
        const last = on && value.length === 1;
        const look = compact ? (on ? "seg-item seg-on" : "seg-item") : on ? "tone tone-on" : "tone";
        return (
          <button
            key={tone}
            type="button"
            className={look}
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
      {!expanded ? (
        <button type="button" className="seg-item" aria-label="More tones" aria-expanded={false} disabled={disabled} onClick={() => setAll(true)}>
          <Icon name="more" width={3} />
        </button>
      ) : null}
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
      <span className="muted small">People</span>
      {names.length === 0 ? <span className="muted small">none</span> : null}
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
