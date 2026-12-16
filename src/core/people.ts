// Person names from the Photos library database. Photos' scripting dictionary has no
// People data, so we read Photos.sqlite like osxphotos does: read-only and "immutable"
// (no lock, no journal, nothing written), names only. Needs Full Disk Access for the app
// that runs Captionist. The schema is undocumented and varies across macOS versions:
// column names are detected, and an unknown schema is reported instead of guessed.
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export type PeopleResult =
  | { ok: true; byUuid: Record<string, string[]>; known: string[] }
  | { ok: false; message: string };

export function photosDatabasePath(): string {
  const library = process.env.CAPTIONIST_PHOTOS_LIBRARY ?? join(homedir(), "Pictures", "Photos Library.photoslibrary");
  return join(library, "database", "Photos.sqlite");
}

/** The UUID of a Photos id ("UUID/L0/001"), as stored in the database. */
export const uuidOf = (photoId: string): string => photoId.split("/")[0] ?? photoId;

const pick = (columns: string[], candidates: string[]) => candidates.find((c) => columns.includes(c));

export function readPeople(photoIds: string[], dbPath = photosDatabasePath()): PeopleResult {
  let db: DatabaseSync;
  try {
    const url = pathToFileURL(dbPath);
    url.search = "?mode=ro&immutable=1";
    db = new DatabaseSync(url, { readOnly: true });
  } catch {
    return {
      ok: false,
      message:
        "Can't read the Photos library to get names. Give Full Disk Access to the app running Captionist (for example Terminal) " +
        "in System Settings › Privacy & Security › Full Disk Access, then restart it.",
    };
  }
  try {
    const columnsOf = (table: string) =>
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    const asset = columnsOf("ZASSET");
    const person = columnsOf("ZPERSON");
    const face = columnsOf("ZDETECTEDFACE");
    const faceAsset = pick(face, ["ZASSETFORFACE", "ZASSET"]);
    const facePerson = pick(face, ["ZPERSONFORFACE", "ZPERSON"]);
    const nameCols = ["ZDISPLAYNAME", "ZFULLNAME"].filter((c) => person.includes(c));
    if (!asset.includes("ZUUID") || !faceAsset || !facePerson || nameCols.length === 0) {
      return { ok: false, message: "This version of the Photos library isn't recognized: names can't be read from it." };
    }
    // Display name ("Julie") first, full name ("Julie Martin") otherwise; unnamed faces are skipped
    const name = `COALESCE(${nameCols.map((c) => `NULLIF(TRIM(p.${c}), '')`).join(", ")})`;
    const uuids = [...new Set(photoIds.map(uuidOf))];
    const byUuid: Record<string, string[]> = {};
    if (uuids.length > 0) {
      const rows = db
        .prepare(
          `SELECT DISTINCT a.ZUUID AS uuid, ${name} AS name FROM ZDETECTEDFACE f ` +
            `JOIN ZASSET a ON f.${faceAsset} = a.Z_PK JOIN ZPERSON p ON f.${facePerson} = p.Z_PK ` +
            `WHERE a.ZUUID IN (${uuids.map(() => "?").join(", ")}) AND ${name} IS NOT NULL ORDER BY name`,
        )
        .all(...uuids) as { uuid: string; name: string }[];
      for (const row of rows) (byUuid[row.uuid] ??= []).push(row.name);
    }
    const known = (
      db.prepare(`SELECT DISTINCT ${name} AS name FROM ZPERSON p WHERE ${name} IS NOT NULL ORDER BY name LIMIT 500`).all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    return { ok: true, byUuid, known };
  } catch {
    return { ok: false, message: "This version of the Photos library isn't recognized: names can't be read from it." };
  } finally {
    db.close();
  }
}
