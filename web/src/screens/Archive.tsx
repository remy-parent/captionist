import { useCallback, useEffect, useRef, useState } from "react";
import type { ArchiveEntryDto } from "../../../src/shared/types";
import { errMsg } from "../../../src/shared/errors";
import { api } from "../api";
import { useCopy } from "../copy";
import { ShortLinks } from "../links";
import { Icon, Pill, Thumb } from "../ui";

const PAGE = 20;

const captions = (n: number): string => `${n} caption${n !== 1 ? "s" : ""}`;

/** "Today", "Yesterday", then "Monday 14 December" the way the browser's language writes it; the year if it isn't this one. */
function dayTitle(day: Date, now = new Date()): string {
  if (day.toDateString() === now.toDateString()) return "Today";
  if (day.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return "Yesterday";
  const year = day.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long", year }).format(day);
}

/** "21:04", in this Mac's time zone. */
const timeOf = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Entries are newest first, so those of one day follow each other. */
function byDay(entries: ArchiveEntryDto[]): { day: Date; entries: ArchiveEntryDto[] }[] {
  const groups: { day: Date; entries: ArchiveEntryDto[] }[] = [];
  for (const entry of entries) {
    const day = new Date(entry.writtenAt);
    const last = groups.at(-1);
    if (last?.day.toDateString() === day.toDateString()) last.entries.push(entry);
    else groups.push({ day, entries: [entry] });
  }
  return groups;
}

/** The "History" screen: every caption written to Photos, newest first. Mounted again each time it is opened, so new writes show up. */
export function Archive({ onBack }: { onBack: () => void }) {
  const [entries, setEntries] = useState<ArchiveEntryDto[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState("");
  const { state, copy, label, announcement } = useCopy();
  const buffer = useRef<HTMLTextAreaElement>(null);
  const count = useRef<HTMLDivElement>(null);

  const loadFirst = useCallback(async () => {
    setError(null);
    try {
      const page = await api.archive(0, PAGE);
      setEntries(page.entries);
      setTotal(page.total);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => void loadFirst(), [loadFirst]);

  async function loadMore(shown: ArchiveEntryDto[]) {
    setLoading(true);
    setError(null);
    setAdded("");
    try {
      const page = await api.archive(shown.length, PAGE);
      // Something written in another window since shifts the pages: never show an entry twice
      const more = page.entries.filter((e) => !shown.some((s) => s.id === e.id));
      const all = [...shown, ...more];
      const end = more.length === 0 || all.length >= page.total;
      setEntries(all);
      setTotal(end ? all.length : page.total);
      setAdded(`${more.length} more caption${more.length !== 1 ? "s" : ""} loaded`);
      // The button goes away with the last page: keep the keyboard where it was
      if (end) count.current?.focus();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }

  function copyText(key: string, text: string) {
    // If the clipboard is refused, the whole text (with its full links) is selected here for ⌘C
    if (buffer.current) buffer.current.value = text;
    void copy(key, text, buffer.current);
  }

  if (entries === null) {
    return (
      <main className="archive" aria-busy={error === null}>
        <div className="grow">
          <h1 className="title">History</h1>
          {error === null ? <p className="sr-only" role="status">Loading the history…</p> : null}
        </div>
        {error === null ? (
          <ul className="archive-group" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="archive-row">
                <span className="thumb" />
                <span className="writing"><i /><i /></span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="archive-more" role="alert">
            <p className="error">The history couldn't be loaded: {error}</p>
            <Pill onClick={() => void loadFirst()}>Retry</Pill>
          </div>
        )}
      </main>
    );
  }

  if (entries.length === 0) {
    return (
      <main className="empty">
        <h1 className="title">No captions written yet</h1>
        <p>Every caption you add to Photos is kept here.</p>
        <Pill kind="brand" size="lg" onClick={onBack}>Back to Select</Pill>
      </main>
    );
  }

  return (
    <main className="archive">
      <div className="archive-head">
        <div className="grow">
          <h1 className="title">History</h1>
          <p>{captions(total)}<span className="wide-only"> written to Photos</span>, newest first.</p>
        </div>
        <Pill title="A blank line separates the captions" onClick={() => copyText("all", entries.map((e) => e.caption).join("\n\n"))}>
          {label("all", entries.length === 1 ? "Copy it" : `Copy these ${entries.length}`)}
        </Pill>
      </div>

      {byDay(entries).map(({ day, entries: rows }) => (
        <section key={day.toDateString()} className="archive-day">
          <h2>{dayTitle(day)}</h2>
          <ul className="archive-group">
            {rows.map((e) => (
              <li key={e.id} className="archive-row" title={e.filename || undefined}>
                <Thumb photo={e} alt="" />
                <div className="grow">
                  <div className="archive-text"><ShortLinks text={e.caption} /></div>
                  <div className="archive-meta">{[e.place, timeOf(e.writtenAt)].filter(Boolean).join(" · ")}</div>
                </div>
                <button type="button" className="archive-copy" aria-label="Copy this caption" onClick={() => copyText(e.id, e.caption)}>
                  <span className="wide-only">{label(e.id, "Copy")}</span>
                  <span className="narrow-only">
                    {state?.key === e.id && !state.ok ? "⌘C" : <Icon name={state?.key === e.id ? "check" : "copy"} size={15} width={2} />}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <div className="archive-more">
        <div ref={count} className="archive-count" tabIndex={-1}>Showing {entries.length} of {total}</div>
        <div className="progress" aria-hidden="true">
          <span className="progress-done" style={{ width: `${(100 * entries.length) / total}%` }} />
        </div>
        {error ? <p className="error" role="alert">{error}</p> : null}
        {entries.length < total ? (
          <Pill className="archive-next" disabled={loading} onClick={() => void loadMore(entries)}>
            {loading ? <><span className="spinner spinner-sm" aria-hidden="true" /> Loading…</> : `Show ${Math.min(PAGE, total - entries.length)} more`}
          </Pill>
        ) : null}
        <p>Kept on this Mac only. Undoing a write removes it from the history.</p>
      </div>

      <textarea ref={buffer} className="copy-buffer" readOnly tabIndex={-1} aria-hidden="true" />
      <span className="sr-only" aria-live="polite">{announcement || added}</span>
    </main>
  );
}
