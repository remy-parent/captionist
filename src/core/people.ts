// Person names from the Photos library database (Photos' scripting dictionary has no People data). Names only.
// Column names are detected, and an unknown schema is reported instead of guessed.
import type { DatabaseSync } from "node:sqlite";
import { columnsOf, openPhotosDatabase, uuidOf } from "./photos-db.js";

export type PeopleResult =
  | { ok: true; byUuid: Record<string, string[]>; known: string[] }
  | { ok: false; message: string };

const pick = (columns: string[], candidates: string[]) => candidates.find((c) => columns.includes(c));

export function readPeople(photoIds: string[], dbPath?: string): PeopleResult {
  let db: DatabaseSync;
  try {
    db = openPhotosDatabase(dbPath);
  } catch {
    return {
      ok: false,
      message:
        "Can't read the Photos library to get names and places. Give Full Disk Access to the app running Captionist (for example Terminal) " +
        "in System Settings › Privacy & Security › Full Disk Access, then restart it.",
    };
  }
  try {
    const asset = columnsOf(db, "ZASSET");
    const person = columnsOf(db, "ZPERSON");
    const face = columnsOf(db, "ZDETECTEDFACE");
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
