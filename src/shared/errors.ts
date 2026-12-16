// Shared by the server (src/server) and the front end (web/src).
// No imports here: this file is compiled by both tsconfigs.

/** Message of a thrown value, whether or not it is an Error. */
export const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
