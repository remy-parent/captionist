import { useCallback, useEffect, useRef, useState } from "react";
import { errMsg } from "../../src/shared/errors";
import { linesToCheck, settleText, type TextAndLines, toggleLine } from "../../src/shared/lines";
import {
  DEFAULT_TONES,
  type ConfigResponse,
  type DraftDto,
  type DraftPatch,
  type LineResponse,
  type PeopleInfo,
  type PhotoDto,
  type Profile,
  type SelectionProgress,
  type Tone,
} from "../../src/shared/types";
import { api } from "./api";
import { Archive } from "./screens/Archive";
import { Done } from "./screens/Done";
import { Review } from "./screens/Review";
import { Select, type Settings } from "./screens/Select";
import { Header, LoadingPanel, Pill, RoundButton, type Step } from "./ui";

/** After this long, the loading panel suggests why Photos may be slow. */
const SLOW_LOAD_MS = 20_000;

const DEFAULT_SETTINGS: Settings = { globalContext: "", includeMeta: true, style: "short", lang: "fr", tones: DEFAULT_TONES, emoji: true };

type Busy = "load" | "generate" | "commit" | "undo" | null;

export default function App() {
  const [step, setStep] = useState<Step>("select");
  /** The archive is a page of its own, over the steps: it needs no photos, and leaving it goes back to a step. */
  const [inArchive, setInArchive] = useState(false);
  const [photos, setPhotos] = useState<PhotoDto[]>([]);
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [perPhoto, setPerPhoto] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  /** Captions the user rewrote, sent to Claude as voice examples. */
  const [examples, setExamples] = useState(0);
  const [profile, setProfile] = useState<Profile>({ readPhotosPeople: false, me: "", relations: [] });
  const [peopleInfo, setPeopleInfo] = useState<PeopleInfo>({ source: "off", known: [] });
  /** Names of the people in each photo as edited by the user (default: the draft's, then Photos'). */
  const [perPhotoPeople, setPerPhotoPeople] = useState<Record<string, string[]>>({});
  const [loadProgress, setLoadProgress] = useState<SelectionProgress | null>(null);
  const [slowLoad, setSlowLoad] = useState(false);
  /** Draft edits are saved one after the other, and before anything that uses the saved text. */
  const saving = useRef<Promise<void>>(Promise.resolve());

  // Replaces the photo list and restores the contexts of existing drafts
  const adopt = useCallback((list: PhotoDto[]) => {
    setPhotos(list);
    setSelectedId((current) => (current && list.some((p) => p.id === current) ? current : (list[0]?.id ?? null)));
    setPerPhoto((current) => {
      const next = { ...current };
      for (const p of list) if (next[p.id] === undefined && p.draft?.photoContext) next[p.id] = p.draft.photoContext;
      return next;
    });
    setPerPhotoPeople((current) => {
      const next = { ...current };
      for (const p of list) if (next[p.id] === undefined && p.draft?.people) next[p.id] = p.draft.people;
      return next;
    });
  }, []);

  useEffect(() => {
    api.config().then(setConfig).catch((e: unknown) => setBanner(errMsg(e)));
    api.examples().then((r) => setExamples(r.count)).catch(() => undefined);
    // If the server already has a selection in memory (page reload), pick it up
    api.profile().then((r) => setProfile(r.profile)).catch(() => undefined);
    api
      .photos()
      .then((r) => {
        adopt(r.photos);
        setPeopleInfo(r.people);
      })
      .catch(() => undefined);
  }, [adopt]);

  // While the selection loads: poll the server's progress, and flag a long wait
  useEffect(() => {
    if (busy !== "load") return;
    setLoadProgress(null);
    setSlowLoad(false);
    const poll = window.setInterval(() => {
      api.selectionProgress().then(setLoadProgress).catch(() => undefined);
    }, 500);
    const slow = window.setTimeout(() => setSlowLoad(true), SLOW_LOAD_MS);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(slow);
    };
  }, [busy]);

  async function loadSelection() {
    setBusy("load");
    setBanner(null);
    setErrors({});
    try {
      const r = await api.loadSelection();
      adopt(r.photos);
      setPeopleInfo(r.people);
      setStep("select");
      if (r.photos.length === 0) setBanner("No photos selected in Photos.");
    } catch (e) {
      setBanner(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  /** The names used for a photo: edited by the user, else those of its draft, else those from Photos. */
  const peopleOf = (p: PhotoDto): string[] => perPhotoPeople[p.id] ?? p.draft?.people ?? p.people;

  async function saveProfile(next: Profile) {
    try {
      setProfile((await api.saveProfile(next)).profile);
    } catch (e) {
      setBanner(errMsg(e));
    }
  }

  /**
   * `perPhotoTones` and `perPhotoEmoji` set the tones and emoji of some photos; the others use the general ones.
   * `perPhotoNames`: whether the caption may mention people (default: the draft's choice). `perPhotoShowDate`: same, for the date. `onlyCaption` keeps the lines.
   * From the review screen, `keepChoices` keeps each photo's current tones and emoji (those of its draft).
   */
  async function generate(
    ids: string[],
    opts: {
      feedback?: Record<string, string>;
      perPhotoTones?: Record<string, Tone[]>;
      perPhotoEmoji?: Record<string, boolean>;
      perPhotoNames?: Record<string, boolean>;
      perPhotoShowDate?: Record<string, boolean>;
      onlyCaption?: boolean;
      keepChoices?: boolean;
    } = {},
  ) {
    if (ids.length === 0) return;
    const perPhotoTones: Record<string, Tone[]> = {};
    const perPhotoEmoji: Record<string, boolean> = {};
    if (opts.keepChoices) {
      for (const p of photos) {
        if (!ids.includes(p.id) || !p.draft) continue;
        if (p.draft.tones?.length) perPhotoTones[p.id] = p.draft.tones;
        perPhotoEmoji[p.id] = p.draft.emoji ?? false;
      }
    }
    Object.assign(perPhotoTones, opts.perPhotoTones);
    Object.assign(perPhotoEmoji, opts.perPhotoEmoji);
    setBusy("generate");
    setBanner(null);
    setErrors((current) => {
      const next = { ...current };
      for (const id of ids) delete next[id];
      return next;
    });
    try {
      const people: Record<string, string[]> = {};
      for (const p of photos) if (ids.includes(p.id)) people[p.id] = peopleOf(p);
      await saving.current;
      await api.generate(
        {
          ids,
          ...settings,
          perPhoto,
          perPhotoTones,
          perPhotoEmoji,
          perPhotoNames: opts.perPhotoNames,
          perPhotoShowDate: opts.perPhotoShowDate,
          onlyCaption: opts.onlyCaption,
          perPhotoPeople: people,
          feedback: opts.feedback,
        },
        (event) => {
          if (event.type === "draft") {
            setPhotos((ps) => ps.map((p) => (p.id === event.id ? { ...p, draft: event.draft } : p)));
          } else if (event.type === "error") {
            setErrors((current) => ({ ...current, [event.id]: event.message }));
          }
        },
      );
    } catch (e) {
      setBanner(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  // Photos already approved or written are never regenerated by "Generate"
  const eligibleIds = photos
    .filter((p) => !p.error && p.draft?.status !== "approved" && p.draft?.status !== "written")
    .map((p) => p.id);

  function startReview() {
    setStep("review");
    void generate(eligibleIds);
  }

  const patchLocal = (id: string, patch: Partial<DraftDto>) =>
    setPhotos((ps) => ps.map((p) => (p.id === id && p.draft ? { ...p, draft: { ...p.draft, ...patch } } : p)));

  function updateDraft(id: string, patch: Omit<DraftPatch, "id">): Promise<void> {
    patchLocal(id, patch);
    saving.current = saving.current.then(async () => {
      try {
        const r = await api.saveDraft({ id, ...patch });
        setExamples(r.examples);
      } catch (e) {
        setBanner(errMsg(e));
      }
    });
    return saving.current;
  }

  const draftOf = (id: string) => photos.find((p) => p.id === id)?.draft ?? null;

  function toggleApprove(id: string) {
    const draft = draftOf(id);
    if (!draft || draft.status === "written") return;
    void updateDraft(id, { status: draft.status === "approved" ? "draft" : "approved" });
  }

  function toggleSkip(id: string) {
    const draft = draftOf(id);
    if (!draft || draft.status === "written") return;
    void updateDraft(id, { status: draft.status === "skipped" ? "draft" : "skipped" });
  }

  /** Shows the new text and lines at once, and saves the text (the server works out the same lines from it). */
  function saveText(id: string, { text, lines }: TextAndLines) {
    patchLocal(id, { lines });
    // Text edited after writing: it will have to be written to Photos again
    void updateDraft(id, draftOf(id)?.status === "written" ? { caption: text, status: "approved" } : { caption: text });
  }

  /** Returns the lines typed in the text that the server must check: their link, or their Wikipedia page. */
  function editCaption(id: string, caption: string): { index: number; text: string }[] {
    const draft = draftOf(id);
    if (!draft) return [];
    const settled = settleText(caption, draft.lines ?? [], draft.lang ?? "fr", draft.city);
    saveText(id, settled);
    return linesToCheck(draft.lines ?? [], settled.lines);
  }

  /** `text`: what the caption box shows, saved or not. */
  function checkLine(id: string, text: string, index: number, on: boolean) {
    const draft = draftOf(id);
    const line = draft?.lines?.[index];
    if (!draft || !line) return;
    const settled = settleText(text, draft.lines ?? [], draft.lang ?? "fr", draft.city);
    saveText(id, toggleLine(settled.text, settled.lines, index, on));
  }

  /** Changes one line on the server, after the pending edits. Returns a message when something couldn't be done. */
  function changeLine(id: string, call: () => Promise<LineResponse>): Promise<string | null> {
    const result = saving.current.then(async () => {
      try {
        const r = await call();
        setPhotos((ps) =>
          ps.map((p) => {
            if (p.id !== id || !p.draft) return p;
            const { caption, lines, city } = r.draft;
            const status = p.draft.status === "written" ? r.draft.status : p.draft.status;
            return { ...p, draft: { ...p.draft, caption, lines, city, status } };
          }),
        );
        return r.message ?? null;
      } catch (e) {
        return errMsg(e);
      }
    });
    saving.current = result.then(() => undefined);
    return result;
  }

  const { includeMeta, globalContext } = settings;
  /** Another proposal for one line, or the first one if it is empty (a place typed by the user is checked again instead). */
  const refreshLine = (id: string, index: number) => changeLine(id, () => api.refreshLine({ id, index, includeMeta, globalContext }));
  const editLine = (id: string, index: number, text: string) => changeLine(id, () => api.editLine({ id, index, text, includeMeta }));

  function approveAll() {
    for (const p of photos) if (p.draft?.status === "draft") void updateDraft(p.id, { status: "approved" });
  }

  async function forgetExamples() {
    if (!window.confirm(`Forget the ${examples} caption${examples !== 1 ? "s" : ""} you rewrote? Claude will stop imitating them.`)) return;
    try {
      setExamples((await api.clearExamples()).count);
    } catch (e) {
      setBanner(errMsg(e));
    }
  }

  async function commit() {
    setBusy("commit");
    setBanner(null);
    try {
      await saving.current;
      const r = await api.commit();
      setPhotos(r.photos);
      const failed = r.results.filter((x) => !x.ok);
      if (failed.length > 0) setBanner(`${failed.length} write(s) failed: ${failed[0]?.error ?? "unknown error"}`);
      else setStep("done");
    } catch (e) {
      setBanner(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  async function undo(ids: string[]) {
    setBusy("undo");
    setBanner(null);
    try {
      const r = await api.undo(ids);
      setPhotos(r.photos);
    } catch (e) {
      setBanner(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  const current: Step = photos.length === 0 ? "select" : step;
  const approved = photos.filter((p) => p.draft?.status === "approved").length;

  function goTo(next: Step) {
    setInArchive(false);
    setStep(next);
  }
  function openArchive() {
    setInArchive(true);
    window.scrollTo(0, 0);
  }

  return (
    <div className="app">
      <Header step={inArchive ? null : current} onStep={goTo} onArchive={openArchive}>
        {inArchive || photos.length === 0 ? null : current === "review" ? (
          <>
            <RoundButton icon="refresh" aria-label="Reload from Photos" disabled={busy !== null} onClick={() => void loadSelection()} />
            <Pill
              kind="brand"
              size="sm"
              aria-label={busy === "commit" ? undefined : `Add ${approved} to Photos`}
              disabled={approved === 0 || busy === "commit"}
              onClick={() => void commit()}
            >
              {busy === "commit" ? "Adding…" : <span>Add {approved}<span className="wide-only"> to Photos</span></span>}
            </Pill>
          </>
        ) : (
          <Pill size="sm" disabled={busy !== null} onClick={() => void loadSelection()}>
            {current === "done" ? "New selection" : <span>Reload<span className="wide-only"> from Photos</span></span>}
          </Pill>
        )}
      </Header>

      {config && !config.hasApiKey ? (
        <div className="banner" role="alert">
          <span>ANTHROPIC_API_KEY is missing: set it in the terminal before running <code>npm start</code>.</span>
        </div>
      ) : null}
      {banner ? (
        <div className="banner" role="alert">
          <span>{banner}</span>
          <Pill size="sm" onClick={() => setBanner(null)}>Close</Pill>
        </div>
      ) : null}

      {/* Loaded again after a write or an undo that ends while it is open */}
      {inArchive ? <Archive key={busy === "commit" || busy === "undo" ? "writing" : "idle"} onBack={() => goTo("select")} /> : null}

      {!inArchive && busy === "load" ? <LoadingPanel progress={loadProgress} slow={slowLoad} /> : null}

      {!inArchive && busy !== "load" && current === "select" ? (
        <Select
          photos={photos}
          selectedId={selectedId}
          onSelect={setSelectedId}
          settings={settings}
          onSettings={setSettings}
          perPhoto={perPhoto}
          onPerPhoto={(id, text) => setPerPhoto((cur) => ({ ...cur, [id]: text }))}
          noKey={config ? !config.hasApiKey : false}
          eligible={eligibleIds.length}
          examples={examples}
          profile={profile}
          peopleInfo={peopleInfo}
          onSaveProfile={saveProfile}
          peopleOf={peopleOf}
          onPeople={(id, names) => setPerPhotoPeople((cur) => ({ ...cur, [id]: names }))}
          onForgetExamples={() => void forgetExamples()}
          onLoad={() => void loadSelection()}
          onGenerate={startReview}
        />
      ) : null}

      {!inArchive && busy !== "load" && current === "review" ? (
        <Review
          batchContext={settings.globalContext}
          photos={photos}
          generating={busy === "generate"}
          errors={errors}
          committing={busy === "commit"}
          onToggleApprove={toggleApprove}
          onToggleSkip={toggleSkip}
          onCaption={editCaption}
          onLine={checkLine}
          onRefreshLine={refreshLine}
          onEditLine={editLine}
          generalTones={settings.tones}
          generalEmoji={settings.emoji}
          knownPeople={peopleInfo.known}
          peopleOf={peopleOf}
          onPeople={(id, names) => setPerPhotoPeople((cur) => ({ ...cur, [id]: names }))}
          onRegenerate={(id, feedback) =>
            void generate([id], { feedback: feedback.trim() ? { [id]: feedback.trim() } : undefined, keepChoices: true })
          }
          onTones={(id, tones) => void generate([id], { perPhotoTones: { [id]: tones }, keepChoices: true })}
          onEmoji={(id, emoji) => void generate([id], { perPhotoEmoji: { [id]: emoji }, keepChoices: true })}
          onNames={(id, names) => void generate([id], { perPhotoNames: { [id]: names }, onlyCaption: true, keepChoices: true })}
          onShowDate={(id, showDate) => void generate([id], { perPhotoShowDate: { [id]: showDate }, onlyCaption: true, keepChoices: true })}
          onApproveAll={approveAll}
          onCommit={() => void commit()}
        />
      ) : null}

      {!inArchive && busy !== "load" && current === "done" ? (
        <Done
          photos={photos}
          busy={busy === "undo"}
          onUndo={(ids) => void undo(ids)}
          onReview={() => setStep("review")}
          onArchive={openArchive}
        />
      ) : null}
    </div>
  );
}
