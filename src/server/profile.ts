// Who's who, in ~/.captionist/profile.json (next to the drafts, never in the repo):
// the owner's name in Photos, relations ("Julie" = "ma sœur"), and whether to read
// names from the Photos library.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { normalizeNames, type Profile, type Relation } from "../shared/types.js";
import { DATA_DIR } from "./store.js";

const FILE = join(DATA_DIR, "profile.json");
const EMPTY: Profile = { readPhotosPeople: false, me: "", relations: [] };

let profile: Profile = EMPTY;

/** Keeps only well-formed values: trimmed names, relations with both a name and a label. */
export function cleanProfile(value: unknown): Profile {
  const v = (value ?? {}) as Partial<Record<keyof Profile, unknown>>;
  const relations: Relation[] = [];
  for (const r of Array.isArray(v.relations) ? v.relations : []) {
    const name = normalizeNames([(r as Partial<Relation>)?.name])[0];
    const label = typeof (r as Partial<Relation>)?.label === "string" ? (r as Relation).label.replace(/\s+/g, " ").trim().slice(0, 60) : "";
    if (name && label && !relations.some((x) => x.name.toLowerCase() === name.toLowerCase())) relations.push({ name, label });
  }
  return {
    readPhotosPeople: v.readPhotosPeople === true,
    me: normalizeNames([v.me])[0] ?? "",
    relations: relations.slice(0, 50),
  };
}

export async function loadProfile(): Promise<void> {
  try {
    profile = cleanProfile(JSON.parse(await readFile(FILE, "utf8")));
  } catch {
    profile = EMPTY;
  }
}

export function getProfile(): Profile {
  return profile;
}

export async function saveProfile(value: unknown): Promise<Profile> {
  profile = cleanProfile(value);
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(FILE, JSON.stringify(profile, null, 2));
  return profile;
}
