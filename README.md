# Captionist

Write captions for the photos you select in **Photos.app** (macOS) with Claude, the way you would comment them when posting on social media, and **review every caption before anything is written** to your library.

> **Status: alpha.** The Node/TypeScript side is covered by automated tests. The macOS scripting layer (`src/core/photos.jxa.js`) has **not yet been run against a real Photos library** — see [Status and limitations](#status-and-limitations).

## What it does

1. Select photos in Photos.app.
2. Add context in a local web UI (a note for the whole batch, a note per photo), pick tones, then let Claude draft one caption per photo.
3. Edit, approve, regenerate (with feedback) or skip each draft.
4. Write only the approved captions into Photos. Every write can be undone.

Captions don't describe the picture: they react to the moment, in the first person ("Hum, du chocolat pour moi" rather than "Chocolate on a table"), with no hashtags, one emoji at most, and no invented names or places.

Captions are stored in Photos' own **Description** field, so with iCloud Photos they sync to your other devices.

## Features

- **Draft → review → commit.** Nothing touches the library until a caption is explicitly approved.
- **Context you control.** Batch-level and per-photo notes are sent with the image. Claude is instructed never to identify people from their faces; names only come from Photos' People and from you.
- **Who's who (optional).** Turn on "Read names and places from Photos" and Captionist reads the names Photos already has for the faces in each photo, and the place it shows (see the lines under the caption). Photos' scripting interface doesn't expose People, so this reads the library database (`Photos.sqlite`) the way [osxphotos](https://github.com/RhetTbull/osxphotos) does: read-only and "immutable" (no lock, no journal, nothing written), names and places only. It needs **Full Disk Access** for the app that runs Captionist (System Settings › Privacy & Security › Full Disk Access); that access is broad, so you may grant it only while you use the feature. Without it, or if a macOS update changes the database schema, names and places are simply not read and the app says why. Tell it once which name is you and who the others are ("Julie" = "ma sœur"): Claude then writes "ma sœur" instead of the name when it fits, and "moi" only when your name is in the photo's People list. Otherwise you are behind the camera, never in the picture. The profile is stored in `~/.captionist/profile.json`. Names are shown on each photo, where you can remove a wrong one or add one by hand; they are sent to Claude with the rule to use only these names. Names are part of the prompt sent to the Claude API.
- **Optional metadata.** Capture date and GPS position can be included as hints (off with one switch).
- **Tones.** Funny (default), Tender, Nostalgic, Deadpan, Poetic, Obvious. Obvious states the obvious with total seriousness ("A cake. On a table. For me.") and is always one short line; blended with other tones, it keeps its literal structure and takes a hint of them. Turn on several and Claude blends them into one caption. The tones chosen before generating apply to every photo; each photo can then get its own, which regenerates its caption. Tones are saved with the draft.
- **Emoji.** On by default (off in the CLI): every caption ends with exactly one emoji, chosen for the photo or the caption's mood. Off: no emoji at all. Like the tones, the choice made before generating applies to every photo; changing it on one photo regenerates its caption. It is saved with the draft.
- **Lines under the caption (optional).** Five lines are always there: 📍 place and Google Maps link, 🎨 artwork (title, artist, link), 🧐 fun fact, 📜 Wikipedia page, 🍽️ dish and recipe search. Claude fills in those it is sure of (the fun fact and the page can be about a landmark, the place or simply what the photo shows), plus at most two others. On the review screen, the caption box holds only your sentence; the lines that are on show under it, with short links, and the Lines section of the card has one row and one switch per line. An empty line is never in the caption: click ↻ to ask Claude for that line only, or type into it (that turns it on). Claude never writes links: the server builds them, and checks that the Wikipedia page exists (caption language first, then English) and, for an artwork, that it is about that work and its artist. Without an article, it looks in Wikidata for the same place or artwork (same artist, or within 5 km of the photo) and links to France's heritage database, Wikimedia Commons or Wikidata; for an artwork, the artist's article comes last, then no link. Lines that are on are part of the caption text, with their full link: that text is exactly what is written to Photos and copied. A line typed in the caption box ("📍 name") works too, and takes the place of the one already there. Place links always search by name, never by position. Without a landmark, 📍 proposes the place Photos shows (if reading it is turned on), under its well-known name in the caption's language if it has one; OpenStreetMap is only asked when Photos has none. That is the nearest named place, the public place in the address ("Place des Vosges", "Quai…", "Parc…", without the number) or the neighbourhood (an ordinary street only if it is famous), off because it may be someone's home. Claude also gets the 5 closest landmarks within 100 m (fountains, monuments, artworks, museums…, from OpenStreetMap) and the 3 closest bridges, towers, castles or churches within 300 m, and uses one only if the image clearly shows it, in the lines and in the caption ("the Golden Gate Bridge", not "a bridge"). Click the name of a line to edit it (Enter or leaving the field confirms, Escape cancels): its link is built, or its Wikipedia page checked, without asking Claude. Your own 📍 place wins over every other source: it is searched with the photo's city, the 📜 line is checked again for it (turned off if it has no page), and it is sent to Claude at the next regeneration. Empty its name to go back to the proposed place. ↻ proposes something else for one line, with one more call to Claude (on a place you typed, it checks the link and the page again instead). Fun facts are not verified: read them before approving. Not available in the CLI.
- **People in the caption.** Off by default: names are sent to Claude so it understands the scene, but the caption doesn't mention that there are people (no names, no "my sister", no "the whole gang"): it is about the place, the objects or the moment. A caption with a listed name or relation is asked for again. Turn on "Mention them in the caption" (section People & date of the card) to let Claude mention them and weave the names into the sentence. Changing it rewrites the caption only; the lines under it stay. It is saved with the draft.
- **Date in the caption.** Works the same way, with the "Mention the date" switch in the same section. Off by default: the date only helps Claude understand the photo (the season, a holiday), and a caption with its month or year is asked for again. On: Claude weaves the date Photos has into the sentence ("un dimanche de juin"); it is then sent for that photo even if the date and location option is off (the position isn't). Not available for a photo without a date.
- **Regeneration with feedback.** "Shorter", "mention the dog": the previous caption and your remark are sent back to the model.
- **Learns from your rewrites.** When you rewrite a caption on the review screen (more than spaces, punctuation or case), Claude's version and yours are saved as a style example. The 10 most recent are kept in `~/.captionist/style-examples.json`; up to 5 in the same language, those sharing the photo's tones first, are sent with each generation as "not this / but this", so Claude imitates your voice without copying the content. "Forget my examples" on the first screen deletes them. They are sent to the Claude API with your other prompts, so they may include names you typed.
- **Undo.** The original description is saved once, before the first overwrite, and can be restored per photo or for the whole batch.
- **History.** Every caption written to Photos is kept on this Mac, and shown on its own screen: newest first, by day, 20 at a time, ready to copy. Writing a photo again adds an entry; undoing puts the original caption back and removes the entries written since. It lives in `~/.captionist/archive.json`, with a small copy of each photo (288 px, without position or date) in `~/.captionist/archive/thumbs/`. For captions written before the history existed, the photos are asked from Photos once, in the background at the next start. It stays on this Mac and is never sent to Claude; delete both to clear it, with Captionist stopped. A damaged `archive.json` is kept as `archive.corrupt-<timestamp>.json` and a new one is started.
- **Resumable.** Drafts persist in `~/.captionist/drafts.json`, so closing the tab loses nothing.
- **Two styles, two languages.** Short (~15 words) or rich (2–3 sentences); French or English captions.
- **Headless CLI** for scripting, when you don't need the review step.

The web UI is in English; captions can be written in French or English.

## Requirements

- macOS with Photos.app (the project only works on a Mac: captions can only be written through Photos' AppleScript interface)
- Node.js 22.13 or newer (uses the built-in `node:sqlite`)
- An [Anthropic API key](https://console.anthropic.com/)

The first run will trigger a macOS prompt asking whether your terminal may control Photos (Automation permission).

## Quick start

```bash
git clone <this-repo> && cd captionist
npm install
npm run build

export ANTHROPIC_API_KEY=sk-ant-...
npm start          # opens http://127.0.0.1:4173
```

Select photos in Photos.app first, then load the selection in the UI.

### CLI (no review step)

```bash
npm run cli -- --lang en --style rich --tones funny,nostalgic --context "Trip to Lisbon" --with-meta --dry-run
```

| Flag | Default | Meaning |
| --- | --- | --- |
| `--lang fr\|en` | `fr` | Caption language |
| `--style short\|rich` | `short` | Caption length |
| `--tones a,b` | `funny` | Comma-separated tones, blended into one caption: `funny`, `tender`, `nostalgic`, `deadpan`, `poetic`, `obvious` |
| `--emoji` | off | End each caption with exactly one emoji (off: none) |
| `--context "…"` | – | Context applied to the whole batch |
| `--with-meta` | off | Send date and GPS position as hints |
| `--model` | `claude-haiku-5-5` | Claude model |
| `--concurrency` | `3` | Parallel API calls |
| `--overwrite` | off | Replace existing descriptions (skipped by default) |
| `--dry-run` | off | Print captions without writing |

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | – | Required for generation |
| `PORT` | `4173` | Local server port |
| `CAPTIONIST_MODEL` | `claude-haiku-5-5` | Model used by the UI |
| `CAPTIONIST_DRAFTS` | `~/.captionist/drafts.json` | Where drafts are stored (style examples and the profile go in `style-examples.json` and `profile.json` in the same folder, and the history in `archive.json` and `archive/`) |
| `CAPTIONIST_PHOTOS_LIBRARY` | `~/Pictures/Photos Library.photoslibrary` | Photos library whose database is read for names and places (only if turned on) |
| `CAPTIONIST_WIKIPEDIA_URL` | `https://{lang}.wikipedia.org` | Wikipedia address used to check pages |
| `CAPTIONIST_NO_OPEN` | – | Don't open the browser on start |
| `CAPTIONIST_DEV` | – | Also allow the Vite dev origin (see Development) |

## Architecture

TypeScript end to end. A small Node server orchestrates three things: Photos (through a minimal JXA script), image preparation, and the Claude API. A React front end talks to it over a local JSON API.

### Modules

| Path | Role |
| --- | --- |
| `src/core/photos.jxa.js` | The only code that talks to Photos: `list`, `export`, `set` (3 commands) |
| `src/core/photos.ts` | Typed wrapper that runs the JXA script through `osascript` (must stay next to `photos.jxa.js`) |
| `src/core/images.ts` | Exports a rendered JPEG and resizes it with `sips` (1568 px for Claude, 1200 px for the photo cards, 288 px for the history) |
| `src/core/claude.ts` | System prompt, user message assembly, Claude API call |
| `src/core/pool.ts` | Small concurrency-limited worker pool |
| `src/server/index.ts` | Server entry point: assembles the app, serves the front end, starts and shuts down |
| `src/server/config.ts` | Port, host, dev mode, model, limits, concurrency, `web/dist` location |
| `src/server/security.ts` | Host / Origin / JSON-only guard on `/api/*` (CSRF and DNS rebinding) |
| `src/server/session.ts` | In-memory session: the loaded Photos selection and its prepared images |
| `src/core/people.ts`, `apple-places.ts` | Read-only lookup of person names and places in the Photos library database (`photos-db.ts`, `bplist.ts`) |
| `src/server/profile.ts` | Who's who (owner, relations, opt-in) persisted to `~/.captionist/profile.json` |
| `src/server/routes/` | Hono sub-apps: `selection.ts` (config, photos, selection, progress, profile, thumbnails), `generate.ts` (SSE), `drafts.ts` (draft, commit, undo), `lines.ts` (another proposal for one line), `examples.ts` (count, clear), `archive.ts` (pages, thumbnails) |
| `src/server/drafts-service.ts` | `commitApproved` / `undoWritten`: the only code that writes captions to Photos |
| `src/server/archive.ts`, `archive-thumbs.ts` | History of the captions written to Photos, and its thumbnails |
| `src/server/store.ts` | Draft store persisted to `~/.captionist/drafts.json` |
| `src/server/lines.ts`, `wikipedia.ts`, `wikidata.ts`, `places.ts`, `nearby.ts` | Optional lines under a caption: proposals, Wikipedia and Wikidata checks, place names and landmarks nearby (OpenStreetMap) |
| `src/server/examples.ts` | Style examples (rewritten captions) persisted to `~/.captionist/style-examples.json`, and their selection for a prompt |
| `src/shared/` | Code shared by server and front end, with no Node imports: DTO types, `errMsg`, the lines of a caption text (`lines.ts`) |
| `src/cli/describe.ts` | Headless CLI |
| `web/` | React 19 + Vite front end (4 screens: selection and context, review, done, history) |
| `test/` | Integration tests with fakes for macOS tools and the Anthropic API |

### Design decisions

- **Why Mac only?** Photos exposes captions to AppleScript/JXA only. PhotoKit (iOS and macOS) cannot read or write them, and Photos extensions don't write captions either. iPhone gets the captions through iCloud sync.
- **Draft and commit are separate.** Generation only produces drafts in a local store; a distinct `commit` call is the only path that writes to Photos, and it writes only `approved` drafts. The client cannot set the `written` status itself.
- **Minimal scripting surface.** All logic lives in TypeScript; the JXA file is three commands so there's very little untestable code.
- **Streaming.** Drafts are streamed to the UI over Server-Sent Events as each photo completes (concurrency pool of 3), and a failure on one photo (e.g. a video) doesn't affect the others.
- **Photos are downscaled** before upload; originals never leave the machine.

## Security and privacy

The local API can write to your Photos library, so it is treated as a sensitive surface.

- Binds to `127.0.0.1` only.
- `Host` allowlist (defends against DNS rebinding) and `Origin` check on writes.
- Non-GET requests must be `application/json`, which blocks cross-site form posts.
- Photo selection is capped at 60 per batch; temporary exports are deleted on shutdown, and those left by a crash at the next start.
- Files in `~/.captionist` (captions, names, places) can be read by your macOS account only.

What leaves your machine: each photo, downscaled to 1568 px JPEG, without the metadata hidden in the file (position, date, camera; only its orientation is kept), plus the text context you typed and (if enabled) its date and GPS position, sent to the Anthropic API. With that option on, the GPS position is also sent to OpenStreetMap (Nominatim) to find the place name, unless the place was read from Photos, and, rounded to about 10 m, to [Photon](https://photon.komoot.io) (OpenStreetMap data) to find the landmarks nearby, unless Photos says the photo was taken at home. From Photos' place, only the name, neighbourhood, city and country are used, never the street (except a public place, without the number); at home, only the city and country. Titles of proposed articles, names and cities of recognized landmarks, and artworks and their artists are sent to Wikipedia, then to Wikidata if there is no article, to check that they exist (never the position). Review Anthropic's data-handling terms if that matters for your library. The API key is read from the environment and never stored.

## Development

```bash
npm run dev:server   # API with reload, on :4173
npm run dev:web      # Vite dev server on :5173, proxies /api
npm run typecheck    # server + web
npm test             # integration tests (Node's built-in runner)
```

### Tests

`npm test` starts the real server as a child process and exercises it through HTTP, with:

- fake `osascript` and `sips` executables (`test/fixtures/bin`) standing in for macOS;
- a fake Anthropic API that records the prompts it receives.

It covers the full workflow (selection, SSE generation, prompt content, edit/approve, commit of approved drafts only, regeneration with feedback, undo, persistence) and the security guards. It deliberately does **not** cover anything that needs a real Mac.

## Status and limitations

- **JXA layer not validated on real macOS.** `list`/`export`/`set` follow Photos' documented scripting dictionary but have only been exercised through test fakes. Property access details (for instance reading `location` or `description` through JXA) are the first thing to check on a real library.
- The front end is type-checked, built and server-rendered in tests, but its interactive behavior has not been tested in a browser yet.
- **Caption quality is not evaluated.** The real Claude API has only been tried by hand on a few photos. Automated tests use a fake API (request shape and prompt content are asserted), and there is no eval set.
- Videos and photos whose original lives only in iCloud may fail to export; they are reported per photo.
- Single user, local only: no authentication beyond the localhost restrictions.

## Roadmap

- Validate and harden the JXA layer on a real library; add a smoke-test script to run on a Mac.
- Menu-bar app with a global shortcut (⌥⌘D) to caption the current selection, then open the review UI.
- `--interactive` terminal review mode.
- UI internationalization; a setting for "review every photo" vs "approve all by default".
- Caption quality eval on a small labelled set.

## How this was built

Built with AI assistance (Claude), from feasibility research to tests. The process, what was decided by a human versus proposed by the AI, and exactly what was and wasn't verified are documented in [docs/ai-assisted-development.md](docs/ai-assisted-development.md).

## License

[MIT](LICENSE)
