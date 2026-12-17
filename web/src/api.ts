import type {
  ArchiveResponse,
  CommitResponse,
  ConfigResponse,
  DraftDto,
  DraftPatch,
  EditLineRequest,
  ExamplesResponse,
  GenerateEvent,
  GenerateRequest,
  LineResponse,
  PhotosResponse,
  Profile,
  RefreshLineRequest,
  SelectionProgress,
} from "../../src/shared/types";

async function failure(res: Response): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return new Error(body?.error ?? `${res.status} ${res.statusText}`);
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

function postInit(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

async function post<T>(path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(path, postInit(body));
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

/** Streaming generation: the server sends one SSE event per photo. */
async function generate(req: GenerateRequest, onEvent: (event: GenerateEvent) => void): Promise<void> {
  const res = await fetch("/api/generate", postInit(req));
  if (!res.ok || !res.body) throw await failure(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.search(/\r?\n\r?\n/);
    while (end >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (data) onEvent(JSON.parse(data) as GenerateEvent);
      end = buffer.search(/\r?\n\r?\n/);
    }
  }
}

export const api = {
  config: () => get<ConfigResponse>("/api/config"),
  photos: () => get<PhotosResponse>("/api/photos"),
  loadSelection: () => post<PhotosResponse>("/api/selection"),
  profile: () => get<{ profile: Profile }>("/api/profile"),
  saveProfile: async (profile: Profile) => {
    const res = await fetch("/api/profile", { ...postInit(profile), method: "PUT" });
    if (!res.ok) throw await failure(res);
    return (await res.json()) as { profile: Profile };
  },
  selectionProgress: () => get<SelectionProgress>("/api/selection/progress"),
  /** `examples`: number of style examples saved after this edit. */
  saveDraft: (patch: DraftPatch) => post<{ draft: DraftDto; examples: number }>("/api/draft", patch),
  /** "Propose another" for one line under a caption. */
  refreshLine: (req: RefreshLineRequest) => post<LineResponse>("/api/line", req),
  /** The user's own name for one line. */
  editLine: (req: EditLineRequest) => post<LineResponse>("/api/line/edit", req),
  examples: () => get<ExamplesResponse>("/api/examples"),
  clearExamples: () => post<ExamplesResponse>("/api/examples/clear"),
  commit: (ids?: string[]) => post<CommitResponse>("/api/commit", { ids }),
  undo: (ids: string[]) => post<CommitResponse>("/api/undo", { ids }),
  /** Captions written to Photos, newest first. */
  archive: (offset: number, limit: number) => get<ArchiveResponse>(`/api/archive?offset=${offset}&limit=${limit}`),
  generate,
};
