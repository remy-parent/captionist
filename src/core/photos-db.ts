// Access to the Photos library database, the way osxphotos does it: read-only and "immutable" (no lock, no
// journal, nothing written). Needs Full Disk Access for the app that runs Captionist. The schema is
// undocumented and varies across macOS versions: check the columns before using them.
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export function photosDatabasePath(): string {
  const library = process.env.CAPTIONIST_PHOTOS_LIBRARY ?? join(homedir(), "Pictures", "Photos Library.photoslibrary");
  return join(library, "database", "Photos.sqlite");
}

/** Throws if the file can't be read. Close it after use. */
export function openPhotosDatabase(path = photosDatabasePath()): DatabaseSync {
  const url = pathToFileURL(path);
  url.search = "?mode=ro&immutable=1";
  return new DatabaseSync(url, { readOnly: true });
}

export const columnsOf = (db: DatabaseSync, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

/** The UUID of a Photos id ("UUID/L0/001"), as stored in the database. */
export const uuidOf = (photoId: string): string => photoId.split("/")[0] ?? photoId;
