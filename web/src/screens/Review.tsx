import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { TONE_LABELS, type InfoLine, type PhotoDto, type Tone } from "../../../src/shared/types";
import { isEmptyLine, joinText, lineName, splitText } from "../../../src/shared/lines";
import {
  Card,
  formatCoords,
  formatDate,
  formatDay,
  Icon,
  type IconName,
  LineName,
  PeopleEditor,
  Pill,
  RoundButton,
  Section,
  Switch,
  Thumb,
  TonePicker,
} from "../ui";

/** How each kind of line looks in the Lines section: its icon, its name, and what it says when it has nothing yet. */
const LINES: Record<InfoLine["kind"], { icon: IconName; color: string; name: string; empty: string }> = {
  place: { icon: "pin", color: "#d70015", name: "Place", empty: "Add a place" },
  art: { icon: "picture", color: "#8944ab", name: "Artwork", empty: "Add an artwork" },
  fact: { icon: "bulb", color: "#c93400", name: "Fun fact", empty: "Add a fun fact" },
  wiki: { icon: "book", color: "#0062cc", name: "Learn more", empty: "Add a Wikipedia page" },
  recipe: { icon: "fork", color: "#248a3d", name: "Food", empty: "Add a dish" },
  extra: { icon: "plus", color: "#6e6e73", name: "Extra", empty: "Add a line" },
};

/** The foldable sections of a card. The ones left open stay open on every photo, and the next time. */
type SectionId = "lines" | "people" | "style" | "info";
const SECTIONS_KEY = "captionist.review.sections";

function useSections() {
  const [open, setOpen] = useState<SectionId[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "[]");
      return Array.isArray(saved) ? (saved as SectionId[]) : [];
    } catch {
      return [];
    }
  });
  const toggle = (id: SectionId) => {
    const next = open.includes(id) ? open.filter((x) => x !== id) : [...open, id];
    setOpen(next);
    try {
      localStorage.setItem(SECTIONS_KEY, JSON.stringify(next));
    } catch {
      // Private browsing: remembered until the page is closed
    }
  };
  return { open, toggle };
}

type Props = {
  /** The context of the batch: its first words are the title. */
  batchContext: string;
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

/** "Long weekend in Lisbon with Camille. Too many…" → "Long weekend in Lisbon". */
function batchTitle(context: string): string {
  const words = (context.trim().split(/[.!?;:\n]/)[0] ?? "").trim().split(/\s+/).slice(0, 4);
  // No title ending with "in" or "avec"
  while (words.length > 1 && /^(a|an|and|at|by|for|in|of|on|the|to|with|à|au|aux|avec|chez|de|des|du|en|et|la|le|les|un|une)$/i.test(words.at(-1) ?? "")) words.pop();
  return words.join(" ").replace(/,$/, "").slice(0, 60);
}

const isTextField = (el: EventTarget | null): el is HTMLElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type !== "checkbox");
/** Something that has its own use of Enter and of clicks. */
const isControl = (el: EventTarget | null): boolean => el instanceof Element && el.closest("button, a, input, textarea, label, summary") !== null;

export function Review(p: Props) {
  const count = (status: string) => p.photos.filter((x) => x.draft?.status === status).length;
  const approved = count("approved");
  const drafts = count("draft");
  const skipped = count("skipped");
  const ready = approved + count("written");
  const total = p.photos.length;
  const none = total - ready - drafts - skipped;

  /** The card being worked on: the first one to read, at the start. */
  const [focusedId, setFocusedId] = useState<string | null>(() => (p.photos.find((x) => x.draft?.status === "draft") ?? p.photos[0])?.id ?? null);
  const sections = useSections();
  const cards = useRef<Record<string, HTMLElement | null>>({});

  /** Cards change height: the one that was clicked stays where it is on the screen. */
  function focusCard(id: string | null, how: "click" | "edit" | "key") {
    const card = cards.current[id ?? focusedId ?? ""];
    const before = card?.getBoundingClientRect().top ?? 0;
    flushSync(() => setFocusedId(id));
    if (!card) return;
    if (how === "key") card.scrollIntoView({ block: "nearest" });
    else window.scrollBy({ top: card.getBoundingClientRect().top - before, behavior: "instant" });
    const target = how === "edit" ? (card.querySelector<HTMLElement>("textarea") ?? card) : card;
    target.focus({ preventScroll: true });
  }

  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === "Escape") {
      const field = isTextField(e.target) ? e.target : null;
      field?.blur(); // saves what was typed
      if (!field || field.classList.contains("post-text")) if (focusedId) focusCard(null, "key");
      return;
    }
    if (isTextField(e.target) || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key === "Enter" && e.metaKey) {
      e.preventDefault();
      if (!e.repeat && approved > 0 && !p.committing) p.onCommit();
      return;
    }
    if (e.metaKey) return;
    const key = e.key.toLowerCase();
    const move = key === "arrowright" || key === "j" ? 1 : key === "arrowleft" || key === "k" ? -1 : 0;
    if (move !== 0) {
      const at = p.photos.findIndex((x) => x.id === focusedId);
      const next = p.photos[at < 0 ? 0 : at + move];
      e.preventDefault();
      if (next) focusCard(next.id, "key");
    } else if (key === "enter" && focusedId && !e.repeat && !isControl(e.target)) {
      // Enter only approves: pressing it twice doesn't take the approval back
      const status = p.photos.find((x) => x.id === focusedId)?.draft?.status;
      if (status === "draft" || status === "skipped") p.onToggleApprove(focusedId);
    }
  }
  const latestOnKey = useRef(onKey);
  useLayoutEffect(() => {
    latestOnKey.current = onKey;
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => latestOnKey.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const summary = [
    `${total} photo${total !== 1 ? "s" : ""}`,
    `${ready} ready`,
    `${drafts} to read`,
    ...(skipped > 0 ? [`${skipped} skipped`] : []),
    ...(none > 0 ? [`${none} without a caption`] : []),
  ];

  return (
    <main className="review">
      <div className="review-head">
        <div className="grow">
          <h1 className="title">{batchTitle(p.batchContext) || "Review"}</h1>
          <p>
            {summary.join(" · ")} <span className="small">· Nothing is written until you add them</span>
          </p>
        </div>
        <div className="progress" aria-hidden="true">
          <span className="progress-done" style={{ width: `${(ready / total) * 100}%` }} />
          <span className="progress-skipped" style={{ width: `${(skipped / total) * 100}%` }} />
        </div>
        <Pill disabled={drafts === 0} onClick={p.onApproveAll}>
          Approve all ({drafts})
        </Pill>
      </div>

      <div className="posts">
        {p.photos.map((photo) => (
          <PostCard
            key={photo.id}
            cardRef={(el) => {
              cards.current[photo.id] = el;
            }}
            focused={photo.id === focusedId}
            onFocusCard={(how) => focusCard(photo.id, how)}
            sections={sections}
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
      </div>
      <p className="shortcuts">← → to move between photos · Return to approve · ⌘Return to add to Photos</p>
    </main>
  );
}

type CardProps = Pick<
  Props,
  | "generating"
  | "onToggleApprove"
  | "onToggleSkip"
  | "onCaption"
  | "onLine"
  | "onRefreshLine"
  | "onEditLine"
  | "onRegenerate"
  | "generalTones"
  | "onTones"
  | "generalEmoji"
  | "onEmoji"
  | "onNames"
  | "onShowDate"
  | "knownPeople"
  | "onPeople"
> & {
  photo: PhotoDto;
  error: string | undefined;
  people: string[];
  focused: boolean;
  onFocusCard: (how: "click" | "edit") => void;
  cardRef: (el: HTMLElement | null) => void;
  sections: ReturnType<typeof useSections>;
};

const URLS = /(https?:\/\/\S+)/;

/** "https://fr.wikipedia.org/wiki/…" → "wikipedia.org", "https://www.google.com/maps/…" → "google.com/maps". */
function shortUrl(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    const host = hostname.replace(/^www\./, "").replace(/^[a-z-]+\.(?:m\.)?(wikipedia\.org)$/, "$1");
    return host === "google.com" && pathname.startsWith("/maps") ? "google.com/maps" : host;
  } catch {
    return "link";
  }
}

const ShortLink = ({ url }: { url: string }) => (
  <a href={url} title={url} target="_blank" rel="noreferrer">
    {shortUrl(url)}
  </a>
);

/** The lines under the caption, as they will be written, with short links: "📍 Alfama · google.com/maps". */
function LinesPreview({ rows, lines }: { rows: { index: number; row: string }[]; lines: InfoLine[] }) {
  if (rows.length === 0) return null;
  return (
    <ul className="preview" aria-label="Lines in the caption">
      {rows.map(({ index, row }) => {
        const line = lines[index];
        // A page without a title of its own: the one in its address
        const text = line && !line.text && line.url ? `${line.emoji} ${lineName(line)} : ${line.url}` : row;
        return (
          <li key={index}>
            {text.split(URLS).map((part, i) => (i % 2 === 1 ? <ShortLink key={i} url={part} /> : part.replace(/\s*:\s*$/, " · ")))}
          </li>
        );
      })}
    </ul>
  );
}

function PostCard({
  photo,
  generating,
  error,
  people,
  focused,
  onFocusCard,
  cardRef,
  sections,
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
  onPeople,
}: CardProps) {
  const draft = photo.draft;
  const status = draft?.status;
  const ready = status === "approved" || status === "written";
  // The tones the current caption was written with (drafts saved before tones existed: funny)
  const tones: Tone[] = draft ? (draft.tones?.length ? draft.tones : ["funny"]) : generalTones;
  const emoji = draft ? (draft.emoji ?? false) : generalEmoji;
  // Names edited since this caption was written: they only apply after regenerating
  const peopleChanged = Boolean(draft) && people.join("\n") !== (draft?.people ?? photo.people).join("\n");
  const lines = draft?.lines ?? [];
  const split = splitText(draft?.caption ?? "", lines);
  const saved = split.own.join("\n");
  /** The caption box: the text without its lines, which are shown under it. */
  const [own, setOwn] = useState(saved);
  /** The whole text, as it will be saved. */
  const text = joinText(draft?.caption ?? "", lines, own);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  /** The line being changed on the server. */
  const [working, setWorking] = useState<number | null>(null);
  const [lineMessage, setLineMessage] = useState<{ index: number; text: string } | null>(null);
  const captionId = useId();
  /** This card asked for the generation that is running. */
  const [asked, setAsked] = useState(false);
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
    setOwn(saved);
  }, [draft?.caption, saved]);
  useEffect(() => {
    if (!generating) setAsked(false);
  }, [generating]);

  /** Runs a request that writes this photo's caption again. */
  const ask = (request: () => void) => {
    setAsked(true);
    request();
  };
  const regenerate = (why: string) => ask(() => onRegenerate(photo.id, why));

  const replaces = draft && photo.description && photo.description !== draft.caption ? photo.description : null;
  const isOpen = (id: SectionId) => sections.open.includes(id);

  const names = draft?.names ?? false;
  const showDate = Boolean(photo.date && draft?.showDate);
  const linesOn = [...new Set(lines.filter((l) => l.on).map((l) => LINES[l.kind].name))].join(", ") || "None";
  // Closed, the section still says what is happening to a line typed in the caption box
  const linesSummary = isOpen("lines") ? linesOn : working !== null ? "Updating…" : (lineMessage?.text ?? linesOn);
  const peopleSummary = [
    people.join(", ") || "No names",
    peopleChanged ? "names changed" : names ? "mentioned" : "not mentioned",
    ...(showDate ? ["date"] : []),
  ].join(" · ");
  const styleSummary = [tones.map((t) => TONE_LABELS[t]).join(", "), ...(emoji ? ["emoji"] : [])].join(" · ");
  // Only what Photos knows: a place typed by the user isn't
  const placeName = [draft?.placeSource === "owner" ? "" : draft?.place, draft?.city].filter((x, i, all) => x && all.indexOf(x) === i).join(", ");
  const info: [string, string][] = [
    ["File", photo.filename],
    ["Taken", photo.date ? new Date(photo.date).toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" }) : "No date"],
    ["Place", [placeName, photo.location ? formatCoords(photo.location.lat, photo.location.lon) : ""].filter(Boolean).join(" · ") || "No location"],
  ];

  const placeholder = draft ? null : (
    <div className="placeholder">
      {photo.error ? (
        <span className="error">{photo.error}</span>
      ) : error ? (
        <>
          <span className="error">{error}</span>
          <Pill size="sm" onClick={() => regenerate("")}>Retry</Pill>
        </>
      ) : generating ? (
        <div className="writing" role="status">
          <i />
          <i />
          <span className="sr-only">Writing a caption…</span>
        </div>
      ) : (
        <>
          <span className="muted">No caption yet</span>
          <Pill size="sm" onClick={() => regenerate("")}>Generate</Pill>
        </>
      )}
    </div>
  );
  const rewriting = draft && generating && asked;

  return (
    <Card
      ref={cardRef}
      tabIndex={-1}
      focused={focused}
      dimmed={!focused && status === "skipped"}
      aria-label={photo.filename}
      aria-current={focused || undefined}
      onClick={(e) => {
        if (!focused && !isControl(e.target)) onFocusCard("click");
      }}
    >
      <Thumb photo={photo} />
      <div className="card-body">
        {placeholder}

        {draft && !focused ? (
          <button type="button" className={rewriting ? "post-text rewriting" : "post-text"} title="Work on this caption" onClick={() => onFocusCard("click")}>
            {saved.split(URLS).map((part, i) => (i % 2 === 1 ? <span key={i} className="muted">{shortUrl(part)}</span> : part))}
          </button>
        ) : null}
        {draft && focused ? (
          <div className="caption">
            <label className="group-title" htmlFor={captionId}>Caption</label>
            <div className={rewriting ? "post-edit post-text rewriting" : "post-edit post-text"} data-text={own}>
              <textarea
                id={captionId}
                className="post-text"
                rows={1}
                aria-label={`Caption for ${photo.filename}`}
                value={own}
                disabled={working !== null}
                onChange={(e) => setOwn(e.target.value)}
                onBlur={() => void saveCaption()}
              />
            </div>
          </div>
        ) : null}
        {draft ? <LinesPreview rows={split.shown} lines={lines} /> : null}
        {/* The caption stays as it was when a regeneration fails */}
        {draft && error && !generating ? <span className="error" role="alert">{error}</span> : null}

        {draft && !focused ? (
          <div className="card-foot">
            {ready ? (
              <span className="status-ready"><Icon name="check" width={3} />{status === "written" ? "In Photos" : "Ready"}</span>
            ) : (
              <span className="muted">{status === "skipped" ? "Skipped" : "To read"}</span>
            )}
            <span className="grow" />
            {status === "draft" ? (
              <Pill size="sm" aria-label={`Looks good: ${photo.filename}`} onClick={() => onToggleApprove(photo.id)}>Looks good</Pill>
            ) : (
              <Pill size="sm" kind="link" aria-label={`Edit ${photo.filename}`} onClick={() => onFocusCard("edit")}>Edit</Pill>
            )}
          </div>
        ) : null}

        {draft && focused ? (
          <div className="card-actions">
            <Pill kind={ready ? "gray" : "brand"} className={ready ? "approved" : ""} onClick={() => onToggleApprove(photo.id)}>
              {status === "approved" ? "Approved ✓" : status === "written" ? "Written ✓" : "Looks good"}
            </Pill>
            <RoundButton
              icon="refresh"
              aria-label="Write another caption"
              aria-expanded={feedbackOpen}
              disabled={locked}
              onClick={() => setFeedbackOpen((open) => !open)}
            />
            <RoundButton
              icon="close"
              aria-label="Skip this photo"
              title={status === "skipped" ? "Skipped: click to bring it back" : "Skip this photo"}
              aria-pressed={status === "skipped"}
              onClick={() => onToggleSkip(photo.id)}
            />
          </div>
        ) : null}

        {focused && feedbackOpen && draft ? (
          <div className="feedback">
            <textarea
              className="input area"
              rows={2}
              aria-label="Feedback for regeneration"
              placeholder="Anything to change? e.g. shorter, mention the dog"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
            <Pill
              disabled={locked}
              onClick={() => {
                // The local (possibly edited) text is saved before regenerating
                if (text !== draft.caption) onCaption(photo.id, text);
                regenerate(feedback);
                setFeedback("");
                setFeedbackOpen(false);
              }}
            >
              {feedback.trim() ? "Regenerate with this feedback" : "Regenerate"}
            </Pill>
          </div>
        ) : null}

        {focused ? (
          <div className="sections">
            {draft ? (
              <Section
                title="Lines"
                summary={linesSummary}
                open={isOpen("lines")}
                onToggle={() => {
                  if (isOpen("lines")) setLineMessage(null);
                  sections.toggle("lines");
                }}
              >
                {lines.map((line, i) => (
                  <LineRow
                    key={i}
                    line={line}
                    locked={locked}
                    busy={working === i}
                    message={lineMessage?.index === i ? lineMessage.text : ""}
                    onToggle={(on) => onLine(photo.id, text, i, on)}
                    onEdit={(name) => void change(i, onEditLine(photo.id, i, name))}
                    onRefresh={() => void change(i, onRefreshLine(photo.id, i))}
                  />
                ))}
              </Section>
            ) : null}
            {!photo.error ? (
              <>
                <Section title="People & date" summary={peopleSummary} open={isOpen("people")} onToggle={() => sections.toggle("people")}>
                  <label className="section-row" title="Rewrites the caption only">
                    <span className="grow">Mention them in the caption</span>
                    <Switch
                      aria-label="Mention people"
                      checked={names}
                      disabled={!draft || locked}
                      onChange={(e) => ask(() => onNames(photo.id, e.target.checked))}
                    />
                  </label>
                  <PeopleEditor label={false} names={people} known={knownPeople} disabled={locked} onChange={(list) => onPeople(photo.id, list)} />
                  {peopleChanged ? (
                    <div className="notice">
                      <span className="muted small">Names changed since this caption was written.</span>
                      <Pill size="sm" disabled={locked} onClick={() => regenerate("")}>Regenerate with these names</Pill>
                    </div>
                  ) : null}
                  <label className="section-row section-rule" title={photo.date ? "Rewrites the caption only" : undefined}>
                    <span className="grow">
                      Mention the date <span className="muted">· {formatDate(photo) || "Photos has none"}</span>
                    </span>
                    <Switch
                      aria-label="Mention the date"
                      checked={showDate}
                      disabled={!draft || !photo.date || locked}
                      onChange={(e) => ask(() => onShowDate(photo.id, e.target.checked))}
                    />
                  </label>
                </Section>
                <Section title="Style" summary={styleSummary} open={isOpen("style")} onToggle={() => sections.toggle("style")}>
                  <TonePicker value={tones} disabled={locked} onChange={(next) => ask(() => onTones(photo.id, next))} />
                  <label className="section-row section-rule">
                    <span className="grow">Emoji at the end</span>
                    <Switch
                      aria-label="Emoji at the end"
                      checked={emoji}
                      disabled={locked}
                      onChange={(e) => ask(() => onEmoji(photo.id, e.target.checked))}
                    />
                  </label>
                </Section>
              </>
            ) : null}
            <Section
              title="Photo info"
              summary={[photo.filename.replace(/\.\w+$/, ""), formatDay(photo)].filter(Boolean).join(" · ")}
              open={isOpen("info")}
              onToggle={() => sections.toggle("info")}
            >
              <dl className="info">
                {info.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              {replaces ? <p className="small">Will replace the current caption: “{replaces}”</p> : null}
              <p className="muted small">Read from Photos, can't be edited here.</p>
            </Section>
            <span className="sr-only" role="status">{working !== null ? "Updating…" : (lineMessage?.text ?? "")}</span>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/** One line of the Lines section: what it says, another proposal, and whether it is in the caption. */
function LineRow({
  line,
  locked,
  busy,
  message,
  onToggle,
  onEdit,
  onRefresh,
}: {
  line: InfoLine;
  locked: boolean;
  busy: boolean;
  message: string;
  onToggle: (on: boolean) => void;
  onEdit: (name: string) => void;
  onRefresh: () => void;
}) {
  const { icon, color, name, empty } = LINES[line.kind];
  const nothing = isEmptyLine(line);
  const ask = nothing ? `Ask Claude: ${empty.toLowerCase()}` : `Suggest another ${name.toLowerCase()}`;
  return (
    <div className="line-row">
      <span className="line-icon" style={{ background: color }} aria-hidden="true">
        <Icon name={icon} size={15} width={2.2} />
      </span>
      <div className="grow">
        <LineName
          title={name}
          value={lineName(line)}
          placeholder={empty}
          // An empty place goes back to the one proposed for the photo
          allowEmpty={line.kind === "place"}
          disabled={locked}
          onConfirm={onEdit}
        >
          {line.url ? <> · <ShortLink url={line.url} /></> : null}
        </LineName>
        {busy || message ? <p className="line-message">{busy ? "Updating…" : message}</p> : null}
      </div>
      <button type="button" className="line-refresh" aria-label={ask} title={ask} disabled={locked} onClick={onRefresh}>
        {busy ? <span className="spinner spinner-sm" aria-hidden="true" /> : <Icon name="refresh" size={16} width={2.2} />}
      </button>
      <Switch aria-label={`Add ${name.toLowerCase()}`} checked={line.on} disabled={nothing || locked} onChange={(e) => onToggle(e.target.checked)} />
    </div>
  );
}
