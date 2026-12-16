# AI-assisted development log

This project was built in a single long working session between its author and Claude (Anthropic), from the first "is this even possible?" question to a tested local app. This document records how that went: what the author decided, what the AI did, how the result was checked, and what remains unverified.

It is written to be accurate rather than flattering. Where something was never run, it says so.

## Summary

- **Goal:** a tool that adds captions to photos on a Mac (and possibly iPhone) using AI.
- **Method:** brainstorm and feasibility research first, UX design second, code last. No code was written until the constraints and the user flow were settled.
- **Outcome:** a TypeScript app (Node server + React UI + a 3-command JXA script), 12 automated integration tests, a CI workflow.
- **Biggest open risk:** the macOS scripting layer has never run on a real Photos library.

## Tools used

- **Claude** as the pair-programmer, researcher and designer, in a session with a sandboxed Linux workspace (shell, file tools, web search and fetch).
- **A design canvas** (artboards rendered in the browser) for UI mockups.
- **Not available in the sandbox:** macOS, Photos.app, a real Anthropic API call. This shaped what could be verified (see below).

## Process

### 1. Feasibility and options (no code)

The author asked for ideas, then deliberately kept the conversation in brainstorm mode ("don't create anything yet") until the shape of the project was clear.

Questions that were researched rather than assumed:

- **Where do captions live, and can they be written programmatically?** Photos stores a per-photo Description. It is writable through AppleScript/JXA. PhotoKit does not expose it, and iOS Shortcuts had no action to edit it according to the (older) sources found; that last point is worth re-checking on a current iOS.
- **Could this be a Photos plugin?** Photos extensions exist (editing, project, share) but none writes captions, so a true in-app plugin isn't possible. The closest alternative is a menu-bar app with a global shortcut.
- **What metadata does a photo carry?** EXIF, IPTC/XMP, and Photos' own library metadata (title, description, keywords, people, ML scene labels). This informed what context to give the model.

### 2. Decisions (made by the author)

| Decision | Choice |
| --- | --- |
| Platforms | Mac only (iPhone can't write captions; it receives them via iCloud sync) |
| Vision model | Claude API |
| Scope | Only the photos currently selected in Photos |
| Control | The user adds context before sending and reviews results before anything is written |
| First deliverable | A local web UI; menu-bar app and terminal review mode come later |

### 3. UX before code

The author described the desired flow ("let the user add context, then verify the results before writing"). The AI turned it into step-by-step user journeys for three form factors (web UI, menu-bar app, terminal), then produced **five mockup artboards**. The author reviewed them and chose to start with the web UI and iterate ("c'est un bon début, on ajustera").

### 4. Architecture (proposed by the AI, accepted by the author)

- Keep the untestable surface tiny: all logic in TypeScript, three commands in JXA.
- Separate **draft** from **commit**, with drafts persisted to disk so work survives a closed tab.
- Stream drafts to the UI as they complete; isolate failures per photo.
- Treat the local HTTP API as a security boundary (Host allowlist, Origin check, JSON-only writes) because it can modify the user's photo library.

### 5. Implementation

Built incrementally: a CLI first (shared modules for Photos access, image preparation and the Claude call), then the server and API on top of the same modules, then the React front end ported from the mockups.

## Who did what

| Area | Author | AI |
| --- | --- | --- |
| Problem framing, scope, platform and model choices | ✔ | proposed options and trade-offs |
| Pace and sequencing (research → design → build) | ✔ | |
| Technical feasibility research | | ✔ (with web search) |
| UX flows and mockups | reviewed, approved direction | ✔ |
| Architecture and security model | accepted | ✔ |
| Code, tests, documentation | reviewed | ✔ |

## Verification

### What was actually run

| Check | Result |
| --- | --- |
| `tsc` strict typecheck, server and web | passes |
| Production build (`vite build`) | passes |
| 12 integration tests (`npm test`) | pass |
| Server-side render of the three React screens with sample data (one-off, not in the repo) | passes |

The integration tests start the real server and call it over HTTP, with fake `osascript`/`sips` executables and a fake Anthropic API. They assert, among other things, that nothing is written before commit, that only approved drafts are written, that the prompt contains the right context and metadata, that undo restores the original description, and that the security guards reject bad Host, Origin and content-type values.

### What was NOT verified

- **The JXA script on real macOS.** It follows Photos' scripting dictionary but has only been exercised through a fake. Details such as how `location` and `description` read back through JXA are the likeliest things to need fixing.
- **A real call to the Claude API.** Only a fake was used, so caption quality is unknown and there is no evaluation set.
- **The UI in a browser.** The front end compiles and renders on the server, but clicks, optimistic updates and SSE consumption in a real browser were not exercised.
- **Real exports** (HEIC, Live Photos, iCloud-only originals) and the real `sips` resize.
- **The CI workflow on GitHub.** It runs the same commands used locally but hasn't run on GitHub yet.

## Refactor

Once the features were stable, the code was restructured without changing behavior:

- **`src/server/index.ts` split up** (243 → 45 lines). Configuration, the security guard, the in-memory session and the routes (three Hono sub-apps: selection, generation, drafts) each moved to their own file. The commit and undo logic left the HTTP handlers for `drafts-service.ts`, so the only code that writes to Photos sits in two named functions. The concurrency value, previously hard-coded in two places, became one constant.
- **`errMsg` deduplicated** into `src/shared/errors.ts`, used by both the server and the front end.
- **`src/` reorganized** into `core/` (Photos, images, Claude, worker pool), `server/`, `cli/` and `shared/`.

Why: one 243-line file mixed config, security, state, HTTP and Photos writes, which made each concern harder to read and review on its own.

The safety net was the integration suite: the 12 tests were not modified and stayed green after every step (`npm run typecheck && npm run build && npm test`).

## Mistakes along the way

These are listed because catching and fixing them is part of working with an AI, not a side note.

- **Module system.** The first typecheck failed on top-level `await` and `import.meta` because `package.json` lacked `"type": "module"`.
- **Mockup layout.** Two artboard rows overlapped the canvas' minimum gap; spacing was recalculated and republished.
- **Test bugs, not server bugs.** When the tests moved into the repo, two failed. One used `fetch` to send a custom `Host` header (the HTTP client silently ignores it); the other expected a 200 from an endpoint that correctly answers 400 when no selection is loaded. In both cases the server was right and the tests were rewritten, after reading the route code rather than loosening assertions.
- **An over-claim caught while documenting.** A first draft of the README implied caption quality had been spot-checked; the model had never been called for real. It was corrected before publishing.

## Lessons

Observations from this session, not universal rules:

- **Research the constraint that kills the idea first.** "Captions are only writable through AppleScript" decided Mac-only, the plugin question and the architecture before any code existed.
- **Design the review step before the generation step.** Making "nothing is written without approval" a structural property (separate draft and commit, server-enforced) is stronger than a UI convention.
- **Keep the part you can't test tiny and say so.** Three JXA commands, everything else covered by tests.
- **Make the AI state what it could not run.** The sandbox had no Mac and no live API; the documentation separates "verified" from "plausible".
- **Fix tests by understanding failures.** Both test failures here pointed at the tests; reading the code first avoided weakening a correct security check.
- **Stay in control of pace.** The author kept the conversation in brainstorm mode until the options were clear, which prevented building the wrong thing.
