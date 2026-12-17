import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { InfoLine, PhotoDto, Tone } from "../../../src/shared/types";
import { isEmptyLine, lineName } from "../../../src/shared/lines";
import { Card, Chip, formatMeta, Icon, type IconName, LineName, PeopleEditor, Pill, RoundButton, Switch, Thumb, TonePicker } from "../ui";

/** How each kind of line looks: its icon, its name when it is off, and what it says when it has nothing yet. */
const LINES: Record<InfoLine["kind"], { icon: IconName; name: string; empty: string }> = {
  place: { icon: "pin", name: "Place", empty: "Add a place" },
  art: { icon: "palette", name: "Artwork", empty: "Add an artwork" },
  fact: { icon: "bulb", name: "Fun fact", empty: "Add a fun fact" },
  wiki: { icon: "link", name: "Link", empty: "Add a Wikipedia page" },
  recipe: { icon: "fork", name: "Food", empty: "Add a dish" },
  extra: { icon: "plus", name: "Line", empty: "Add a line" },
};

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
};

/** The caption as it will read, with its links on one short line each. */
const postText = (text: string): ReactNode[] =>
  text.split(/(https?:\/\/\S+)/).map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="post-link">
        {part}
      </span>
    ) : (
      part
    ),
  );

function PostCard({
  photo,
  generating,
  error,
  people,
  focused,
  onFocusCard,
  cardRef,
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
  const [text, setText] = useState(draft?.caption ?? "");
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  /** The line being changed on the server. */
  const [working, setWorking] = useState<number | null>(null);
  const [lineMessage, setLineMessage] = useState<{ index: number; text: string } | null>(null);
  /** The line whose "…" choices are open. */
  const [openLine, setOpenLine] = useState<number | null>(null);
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
    setText(draft?.caption ?? "");
  }, [draft?.caption]);
  useEffect(() => {
    if (!generating) setAsked(false);
  }, [generating]);
  useEffect(() => {
    if (!focused) setOpenLine(null);
  }, [focused]);

  /** Runs a request that writes this photo's caption again. */
  const ask = (request: () => void) => {
    setAsked(true);
    request();
  };
  const regenerate = (why: string) => ask(() => onRegenerate(photo.id, why));

  const replaces = draft && photo.description && photo.description !== draft.caption ? photo.description : null;
  const lines = draft?.lines ?? [];
  const opened = openLine === null ? undefined : lines[openLine];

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
            {postText(draft.caption)}
          </button>
        ) : null}
        {draft && focused ? (
          <div className={rewriting ? "post-edit post-text rewriting" : "post-edit post-text"} data-text={text}>
            <textarea
              className="post-text"
              rows={1}
              aria-label={`Caption for ${photo.filename}`}
              value={text}
              disabled={working !== null}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => void saveCaption()}
            />
          </div>
        ) : null}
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
          <>
            <fieldset className="chips" disabled={locked}>
              <legend className="sr-only">Lines in the caption</legend>
              {lines.map((line, i) => {
                const { icon, name, empty } = LINES[line.kind];
                const nothing = isEmptyLine(line);
                // Off, a fact or a page is too long to say more than what it is
                const short = line.kind === "fact" || line.kind === "recipe" || line.kind === "wiki" ? name : lineName(line) || name;
                return (
                  <Chip
                    key={i}
                    icon={icon}
                    label={nothing ? empty : line.on ? lineName(line) || name : short}
                    on={line.on}
                    ask={nothing}
                    busy={working === i}
                    title={nothing ? "Ask Claude to fill this line" : lineName(line)}
                    onClick={() => {
                      setOpenLine(null);
                      if (nothing) void change(i, onRefreshLine(photo.id, i));
                      else onLine(photo.id, text, i, !line.on);
                    }}
                    onMore={() => setOpenLine((open) => (open === i ? null : i))}
                    moreLabel={`More for ${nothing ? name.toLowerCase() : lineName(line) || name}`}
                    moreOpen={openLine === i}
                  />
                );
              })}
              <Chip
                icon="person"
                label={people.join(", ") || "People"}
                on={draft.names ?? false}
                title="Say who is in the photo. Rewrites the caption only."
                onClick={() => ask(() => onNames(photo.id, !draft.names))}
              />
              <Chip
                icon="calendar"
                label="Date"
                on={Boolean(photo.date && draft.showDate)}
                disabled={!photo.date}
                title={photo.date ? "Say when the photo was taken. Rewrites the caption only." : "Photos has no date for this photo"}
                onClick={() => ask(() => onShowDate(photo.id, !draft.showDate))}
              />
              {opened && openLine !== null ? (
                <LinePopover
                  key={openLine}
                  line={opened}
                  busy={working === openLine}
                  message={lineMessage?.index === openLine ? lineMessage.text : ""}
                  onEdit={(name) => void change(openLine, onEditLine(photo.id, openLine, name))}
                  onRefresh={() => void change(openLine, onRefreshLine(photo.id, openLine))}
                  onClose={() => setOpenLine(null)}
                />
              ) : null}
            </fieldset>
            <div className={working !== null || lineMessage ? "muted small" : "sr-only"} role="status">
              {working !== null ? "Updating…" : (lineMessage?.text ?? "")}
            </div>
          </>
        ) : null}

        {focused && !photo.error ? (
          <div className="card-row card-tone">
            <span className="muted small">Tone</span>
            <TonePicker compact value={tones} disabled={locked} onChange={(next) => ask(() => onTones(photo.id, next))} />
            <label>
              Emoji
              <Switch checked={emoji} disabled={locked} onChange={(e) => ask(() => onEmoji(photo.id, e.target.checked))} />
            </label>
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

        {focused && !photo.error ? (
          <PeopleEditor names={people} known={knownPeople} disabled={locked} onChange={(names) => onPeople(photo.id, names)} />
        ) : null}
        {focused && peopleChanged ? (
          <div className="card-row">
            <span className="muted small">Names changed since this caption was written.</span>
            <Pill size="sm" disabled={locked} onClick={() => regenerate("")}>Regenerate with these names</Pill>
          </div>
        ) : null}
        {focused && replaces ? <div className="muted small">Will replace the current caption: “{replaces}”</div> : null}
        {focused ? <div className="muted small">{[photo.filename, formatMeta(photo)].filter(Boolean).join(" · ")}</div> : null}
      </div>
    </Card>
  );
}

/** The "…" choices of one line: its name, another proposal, its link. Closes with Escape or a click elsewhere. */
function LinePopover({
  line,
  busy,
  message,
  onEdit,
  onRefresh,
  onClose,
}: {
  line: InfoLine;
  busy: boolean;
  message: string;
  onEdit: (name: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });

  // Right below its chip, wherever the chips wrap
  useLayoutEffect(() => {
    const chip = box.current?.parentElement?.querySelector<HTMLElement>('.chip-more[aria-expanded="true"]')?.closest<HTMLElement>(".chip");
    if (chip) setTop(chip.offsetTop + chip.offsetHeight + 6);
  }, []);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    const onDown = (e: PointerEvent) => {
      const at = e.target as Element;
      // The chip's own "…" closes it by itself
      if (box.current?.contains(at) || at.closest('.chip-more[aria-expanded="true"]')) return;
      // A name being typed is confirmed before its field goes away
      if (box.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      close.current();
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      const more = box.current?.parentElement?.querySelector<HTMLElement>('.chip-more[aria-expanded="true"]');
      close.current();
      more?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onEscape);
    };
  }, []);

  const { icon, name, empty } = LINES[line.kind];
  const nothing = isEmptyLine(line);
  return (
    <div ref={box} className="popover" role="dialog" aria-label={name} style={{ top }}>
      <div className="popover-head">
        <span className="group-title grow">{name}</span>
        <RoundButton icon="close" className="popover-close" aria-label="Close" onClick={onClose} />
      </div>
      <LineName
        value={lineName(line)}
        placeholder={empty}
        // An empty place goes back to the one proposed for the photo
        allowEmpty={line.kind === "place"}
        onConfirm={onEdit}
      />
      <button type="button" className="popover-item" onClick={onRefresh}>
        {busy ? <span className="spinner spinner-sm" aria-hidden="true" /> : <Icon name="refresh" />}
        {nothing ? "Ask Claude" : "Suggest another"}
      </button>
      {line.url ? (
        <a className="popover-item" href={line.url} target="_blank" rel="noreferrer">
          <Icon name={icon} />
          Open link
        </a>
      ) : null}
      {busy || message ? <p className="group-note muted small">{busy ? "Updating…" : message}</p> : null}
    </div>
  );
}
