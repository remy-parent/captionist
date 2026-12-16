// Integration tests for the local API: real server process, fake `osascript`/`sips`, fake Anthropic.
// Run with `npm test`. They cover the Node side only; the JXA layer needs a real Mac (see README).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { startMockAnthropic } from "./mock-anthropic.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let base;
let mock;
let child;
let tmp;
let setLog;
let serverOutput = "";
let photos; // from POST /api/selection
let library; // fake Photos library folder
let geo; // fake Nominatim: { url, requests, fail }

// Fake OpenStreetMap Nominatim /reverse, keyed by latitude
function startFakeNominatim() {
  const state = { requests: [], fail: false };
  const places = {
    43.7314: { name: "Place du Palais", address: { quarter: "Monaco-Ville", city: "Monaco", country: "Monaco" } },
    38.7223: { name: "", address: { suburb: "Baixa", city: "Lisboa", country: "Portugal" } },
    45.1885: { name: "Bastille", address: { city: "Grenoble", country: "France" } },
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    state.requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams), ua: req.headers["user-agent"] });
    if (state.fail) {
      res.writeHead(503).end();
      return;
    }
    const body = places[Number(url.searchParams.get("lat")).toFixed(4)] ?? { error: "Unable to geocode" };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(Object.assign(state, { server, url: `http://127.0.0.1:${server.address().port}` }))),
  );
}
const photosDb = () => path.join(library, "database", "Photos.sqlite");
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// A tiny Photos.sqlite with the tables Captionist reads (same names as Photos' own schema).
// P1: Remy, Julie and one unnamed face. P2: Léo (full name only). P3: no faces.
function makeFakePhotosLibrary(dir) {
  fs.mkdirSync(path.join(dir, "database"), { recursive: true });
  const db = new DatabaseSync(path.join(dir, "database", "Photos.sqlite"));
  db.exec(`
    CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZUUID TEXT);
    CREATE TABLE ZPERSON (Z_PK INTEGER PRIMARY KEY, ZDISPLAYNAME TEXT, ZFULLNAME TEXT);
    CREATE TABLE ZDETECTEDFACE (Z_PK INTEGER PRIMARY KEY, ZASSETFORFACE INTEGER, ZPERSONFORFACE INTEGER);
    INSERT INTO ZASSET VALUES (1, 'P1'), (2, 'P2'), (3, 'P3'), (4, 'OTHER');
    INSERT INTO ZPERSON VALUES (1, 'Remy', 'Remy Parent'), (2, 'Julie', NULL), (3, '', 'Léo'), (4, NULL, NULL), (5, 'Hors sélection', NULL);
    INSERT INTO ZDETECTEDFACE VALUES (1, 1, 1), (2, 1, 2), (3, 1, 4), (4, 2, 3), (5, 4, 5), (6, 1, NULL);
  `);
  db.close();
}

const post = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const getJson = async (url) => (await fetch(base + url)).json();
const postJson = async (url, body) => (await fetch(base + url, post(body))).json();
const readSets = () => (fs.existsSync(setLog) ? fs.readFileSync(setLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const draftOf = (list, id) => list.find((p) => p.id === id)?.draft;
// A scripted model answer (text block) for mock.queue
const reply = (text) => ({ content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, stop_details: null, usage: { input_tokens: 1, output_tokens: 1 } });

async function generate(body) {
  const res = await fetch(base + "/api/generate", post(body));
  assert.equal(res.status, 200);
  return [...(await res.text()).matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]));
}

// fetch() (undici) silently drops a custom Host header, so use node:http for that check.
function statusWithHost(host) {
  return new Promise((resolve, reject) => {
    http.get(`${base}/api/config`, { headers: { Host: host } }, (res) => (res.resume(), resolve(res.statusCode))).on("error", reject);
  });
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pd-test-"));
  setLog = path.join(tmp, "set.log");
  library = path.join(tmp, "Photos Library.photoslibrary");
  makeFakePhotosLibrary(library);
  mock = await startMockAnthropic();
  geo = await startFakeNominatim();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["--import", "tsx", "src/server/index.ts"], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${path.join(root, "test/fixtures/bin")}${path.delimiter}${process.env.PATH}`,
      PORT: String(port),
      CAPTIONIST_NO_OPEN: "1",
      CAPTIONIST_TEST_SETLOG: setLog,
      CAPTIONIST_DRAFTS: path.join(tmp, "drafts.json"),
      CAPTIONIST_PHOTOS_LIBRARY: library,
      CAPTIONIST_GEOCODER_URL: geo.url,
      CAPTIONIST_GEOCODER_INTERVAL_MS: "0",
      ANTHROPIC_BASE_URL: mock.url,
      ANTHROPIC_API_KEY: "test",
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
    },
  });
  child.stdout.on("data", (d) => (serverOutput += d));
  child.stderr.on("data", (d) => (serverOutput += d));
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(`${base}/api/config`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`server did not start:\n${serverOutput}`);
});

after(() => {
  child?.kill();
  mock?.server.close();
  geo?.server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("security", () => {
  it("rejects an unexpected Host header (DNS rebinding)", async () => {
    assert.equal(await statusWithHost("evil.com"), 403);
    assert.equal(await statusWithHost(new URL(base).host), 200);
  });

  it("rejects non-JSON POST bodies (cross-site form posts)", async () => {
    const res = await fetch(`${base}/api/commit`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    assert.equal(res.status, 415);
  });

  it("rejects a foreign Origin, accepts the local one", async () => {
    const headers = (origin) => ({ "content-type": "application/json", origin });
    const evil = await fetch(`${base}/api/commit`, { method: "POST", headers: headers("http://evil.com"), body: "{}" });
    assert.equal(evil.status, 403);
    // Local origin passes the guard and reaches the route (which has no session yet → 400, not 403)
    const local = await fetch(`${base}/api/commit`, { method: "POST", headers: headers(base), body: "{}" });
    assert.equal(local.status, 400);
    assert.match((await local.json()).error, /No selection/);
  });

  it("serves the built front when web/dist exists", { skip: !fs.existsSync(path.join(root, "web/dist")) && "run `npm run build` first" }, async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<title>Captionist<\/title>/);
  });
});

describe("draft → review → commit workflow", () => {
  it("reports the API key and starts with no session", async () => {
    assert.equal((await getJson("/api/config")).hasApiKey, true);
    assert.deepEqual((await getJson("/api/photos")).photos, []);
  });

  it("reports the loading progress of the selection", async () => {
    assert.equal((await getJson("/api/selection/progress")).phase, "idle");
    const slow = path.join(tmp, "slow-export");
    fs.writeFileSync(slow, "");
    try {
      const loading = fetch(`${base}/api/selection`, post({}));
      let seen;
      for (let i = 0; i < 100 && !seen; i++) {
        const p = await getJson("/api/selection/progress");
        if (p.phase === "exporting") seen = p;
        else await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(seen, "the exporting phase is visible while photos are prepared");
      assert.equal(seen.total, 3);
      assert.ok(seen.ready < 3);
      assert.equal((await loading).status, 200);
    } finally {
      fs.rmSync(slow, { force: true });
    }
    assert.deepEqual(await getJson("/api/selection/progress"), { phase: "idle", ready: 3, total: 3 });
  });

  it("loads the selection with thumbnails, metadata, and isolates per-photo export errors", async () => {
    photos = (await postJson("/api/selection", {})).photos;
    const [p1, p2, p3] = photos;
    assert.equal(photos.length, 3);
    assert.ok(p1.thumbUrl && p2.thumbUrl);
    assert.equal(p3.thumbUrl, null);
    assert.match(p3.error, /nothing exported/); // video: error is attached to that photo only
    assert.equal(p2.description, "déjà décrite");
    assert.equal(p1.location.lat, 38.7223);

    const thumb = await fetch(base + p1.thumbUrl);
    assert.equal(thumb.status, 200);
    assert.equal(thumb.headers.get("content-type"), "image/jpeg");
    assert.equal((await fetch(`${base}/api/thumb/unknown/0`)).status, 404);
  });

  it("streams drafts over SSE and builds the prompt from context + metadata", async () => {
    const [p1, p2, p3] = photos;
    const events = await generate({
      ids: [p1.id, p2.id, p3.id], globalContext: "Week-end à Lisbonne", includeMeta: true, style: "short", lang: "fr",
      tones: ["funny"], perPhoto: { [p1.id]: "À gauche : Camille" },
    });
    assert.equal(events.filter((e) => e.type === "draft").length, 2); // the video is skipped
    assert.equal(events.at(-1).type, "done");

    const withContext = mock.calls.find((c) => c.text.includes("À gauche : Camille"));
    assert.match(withContext.text, /Contexte général : Week-end à Lisbonne/);
    assert.match(withContext.text, /Date de prise de vue : 12 juillet 2026/);
    assert.match(withContext.text, /Position GPS \(latitude, longitude\) : 38\.7223, -9\.1393/);
    assert.ok(mock.calls.every((c) => c.imageType === "image/jpeg" && c.model === "claude-haiku-5-5"));
    assert.ok(!mock.calls.find((c) => !c.text.includes("Camille")).text.includes("GPS"), "photo 2 has no location");
    assert.match(withContext.text, /Écris la légende de cette photo en tenant compte du contexte\./);
    // Social-style caption, not a description
    assert.match(withContext.system, /comme son propriétaire la commenterait en la publiant sur un réseau social/);
    assert.match(withContext.system, /première personne/);
    assert.match(withContext.system, /Pas de hashtags, pas de guillemets/);
    assert.match(withContext.system, /^Aucun emoji\.$/m, "no emoji by default");
    assert.match(withContext.system, /N'invente jamais de prénom ni de lieu/);
    assert.match(withContext.system, /^Ton : drôle/m);
    assert.ok(!/Décris|description/.test(withContext.system + withContext.text));

    const list = (await getJson("/api/photos")).photos;
    assert.equal(draftOf(list, p1.id).status, "draft");
    assert.equal(draftOf(list, p1.id).photoContext, "À gauche : Camille");
    assert.deepEqual(draftOf(list, p1.id).tones, ["funny"]);
  });

  it("lets the user edit and approve a draft, and never lets the client set 'written'", async () => {
    const [p1] = photos;
    const res = await postJson("/api/draft", { id: p1.id, caption: "Légende éditée à la main.", status: "approved" });
    assert.equal(res.draft.status, "approved");
    assert.equal((await fetch(`${base}/api/draft`, post({ id: "unknown", status: "approved" }))).status, 404);
    await fetch(`${base}/api/draft`, post({ id: p1.id, status: "written" }));
    assert.equal(draftOf((await getJson("/api/photos")).photos, p1.id).status, "approved");
  });

  it("writes only approved drafts to Photos on commit", async () => {
    const [p1, p2] = photos;
    assert.deepEqual(readSets(), [], "nothing is written before commit");
    const c = await postJson("/api/commit", {});
    assert.deepEqual(c.results, [{ id: p1.id, ok: true }]);
    assert.deepEqual(readSets(), [{ id: p1.id, text: "Légende éditée à la main." }]);
    assert.equal(draftOf(c.photos, p1.id).status, "written");
    assert.equal(draftOf(c.photos, p1.id).previousDescription, null);
    assert.equal(draftOf(c.photos, p2.id).status, "draft", "unapproved photo is untouched");
  });

  it("regenerates with feedback, sending the previous caption back to the model", async () => {
    const [p1] = photos;
    await generate({ ids: [p1.id], globalContext: "", includeMeta: false, style: "rich", lang: "en", tones: ["funny"], perPhoto: {}, feedback: { [p1.id]: "plus court" } });
    const last = mock.calls.at(-1);
    assert.match(last.text, /Previous caption : Légende éditée à la main\./);
    assert.match(last.text, /User feedback : plus court/);
    assert.match(last.system, /You write the caption for a photo the way its owner would comment on it/);
    assert.match(last.system, /^Tone: funny/m);
    assert.match(last.system, /^Length: 2 to 3 sentences\./m);
    assert.ok(!last.text.includes("GPS"));
    const d = draftOf((await getJson("/api/photos")).photos, p1.id);
    assert.equal(d.status, "draft");
    assert.equal(d.previousDescription, null, "the original description is kept for undo");
  });

  it("undoes writes by restoring the original descriptions", async () => {
    const [p1, p2] = photos;
    await postJson("/api/draft", { id: p2.id, status: "approved" });
    await postJson("/api/draft", { id: p1.id, status: "approved" });
    const c = await postJson("/api/commit", {});
    assert.ok(c.results.length === 2 && c.results.every((r) => r.ok));

    const u = await postJson("/api/undo", { ids: [p1.id, p2.id] });
    assert.equal(u.results.length, 2);
    const last = readSets().slice(-2);
    assert.deepEqual(last.find((s) => s.id === p1.id), { id: p1.id, text: "" });
    assert.deepEqual(last.find((s) => s.id === p2.id), { id: p2.id, text: "déjà décrite" });
    assert.equal(u.photos.find((p) => p.id === p2.id).description, "déjà décrite");
  });

  it("flags a written caption as 'approved' again when edited, and persists drafts to disk", async () => {
    const [p1, p2] = photos;
    await postJson("/api/commit", {});
    await postJson("/api/draft", { id: p1.id, caption: "Texte modifié après écriture" });
    assert.equal(draftOf((await getJson("/api/photos")).photos, p1.id).status, "approved");
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, "drafts.json"), "utf8"));
    assert.ok(saved[p1.id] && saved[p2.id]);
  });

  it("blends several tones into one caption and lets one photo use its own tones", async () => {
    const [p1, p2] = photos;
    const events = await generate({
      ids: [p1.id, p2.id], globalContext: "", includeMeta: false, style: "short", lang: "fr",
      tones: ["nostalgic", "funny", "nostalgic", "sarcastic"], // unknown and duplicate tones are dropped
      perPhoto: { [p1.id]: "photo un", [p2.id]: "photo deux" },
      perPhotoTones: { [p1.id]: ["tender"] },
    });
    assert.equal(events.filter((e) => e.type === "draft").length, 2);
    const call = (word) => mock.calls.findLast((c) => c.text.includes(word));
    assert.match(call("photo un").system, /^Ton : tendre/m);
    assert.ok(!call("photo un").system.includes("Mélange"));
    // Blended, in display order whatever the order sent
    assert.match(call("photo deux").system, /^Mélange ces tons dans une seule légende : drôle \(.*\) ; nostalgique \(.*\)\.$/m);

    const list = (await getJson("/api/photos")).photos;
    assert.deepEqual(draftOf(list, p1.id).tones, ["tender"]);
    assert.deepEqual(draftOf(list, p2.id).tones, ["funny", "nostalgic"]);
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, "drafts.json"), "utf8"));
    assert.deepEqual(saved[p2.id].tones, ["funny", "nostalgic"], "tones are stored with the draft");
  });

  it("Obvious states the obvious, is always one line, and keeps its structure when blended", async () => {
    const [p1, p2] = photos;
    await generate({
      ids: [p1.id, p2.id], globalContext: "", includeMeta: false, style: "rich", lang: "fr",
      tones: ["obvious"], perPhoto: { [p1.id]: "photo un", [p2.id]: "photo deux" },
      perPhotoTones: { [p2.id]: ["tender", "obvious"] },
    });
    const call = (word) => mock.calls.findLast((c) => c.text.includes(word)).system;
    const alone = call("photo un");
    assert.match(alone, /^Ton : évidence \(énoncer l'évidence/m);
    assert.match(alone, /Tu énonces ce qui saute aux yeux/);
    assert.ok(!alone.includes("Ne décris pas"), "the 'don't describe' rule is replaced");
    assert.match(alone, /^Longueur : une seule ligne courte/m, "one line even with the rich style");
    assert.match(call("photo deux"), /Garde sa structure littérale et factuelle, et ajoutes-y une pointe de : tendre \(/);
    assert.deepEqual(draftOf((await getJson("/api/photos")).photos, p2.id).tones, ["tender", "obvious"]);
  });

  it("applies the one-line length limit to Obvious even with the rich style", async () => {
    const [p1] = photos;
    const fortyWords = "Une table ".repeat(20).trim();
    const body = { ids: [p1.id], globalContext: "", includeMeta: false, style: "rich", lang: "fr", perPhoto: {} };
    mock.queue.push(reply(JSON.stringify({ caption: fortyWords })));
    let before = mock.calls.length;
    const rich = await generate({ ...body, tones: ["funny"] });
    assert.equal(mock.calls.length - before, 1, "40 words are fine for a rich caption");
    assert.equal(rich[0].draft.caption, fortyWords);

    mock.queue.push(reply(JSON.stringify({ caption: fortyWords })));
    before = mock.calls.length;
    const obvious = await generate({ ...body, tones: ["obvious"] });
    assert.equal(mock.calls.length - before, 2, "too long for Obvious: retried");
    assert.equal(obvious[0].type, "draft");
  });

  it("requires at least one valid tone", async () => {
    const [p1] = photos;
    const calls = mock.calls.length;
    for (const tones of [[], ["sarcastic"], undefined]) {
      const res = await fetch(base + "/api/generate", post({ ids: [p1.id], globalContext: "", includeMeta: false, style: "short", lang: "fr", tones, perPhoto: {} }));
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /At least one tone/);
    }
    assert.equal(mock.calls.length, calls, "nothing is sent to the model");
  });

  it("reports why a response had no caption (thinking used the whole max_tokens)", async () => {
    const [p1] = photos;
    mock.queue.push({
      content: [{ type: "thinking", thinking: "", signature: "sig" }],
      stop_reason: "max_tokens",
      stop_sequence: null,
      stop_details: null,
      usage: { input_tokens: 1, output_tokens: 4000 },
    });
    const before = draftOf((await getJson("/api/photos")).photos, p1.id);
    const events = await generate({ ids: [p1.id], globalContext: "", includeMeta: false, style: "short", lang: "fr", tones: ["funny"], perPhoto: {} });
    assert.deepEqual(events.map((e) => e.type), ["error", "done"]);
    assert.equal(events[0].message, "no caption in the response (stop_reason: max_tokens)");
    assert.ok(mock.calls.at(-1).maxTokens >= 4000, "leaves room for thinking");
    assert.deepEqual(draftOf((await getJson("/api/photos")).photos, p1.id), before, "the existing draft is untouched");
  });

  describe("caption output (structured, single line)", () => {
    const one = async (p, extra = {}) => {
      const before = mock.calls.length;
      const events = await generate({ ids: [p.id], globalContext: "", includeMeta: false, style: "short", lang: "fr", tones: ["funny"], perPhoto: {}, ...extra });
      return { events, calls: mock.calls.length - before };
    };

    it("asks for JSON with a single caption field", async () => {
      await one(photos[0]);
      const { format } = mock.calls.at(-1);
      assert.equal(format.type, "json_schema");
      assert.deepEqual(format.schema.required, ["caption"]);
      assert.deepEqual(Object.keys(format.schema.properties), ["caption"]);
      assert.equal(format.schema.additionalProperties, false);
    });

    it("strips markdown and wrapping quotes from the caption", async () => {
      mock.queue.push(reply(JSON.stringify({ caption: "« **Hum, du chocolat pour moi** 🍫 »" })));
      const { events, calls } = await one(photos[0], { emoji: true });
      assert.equal(calls, 1);
      assert.equal(events[0].draft.caption, "Hum, du chocolat pour moi 🍫");
    });

    it("retries once when reasoning leaks into the caption, and keeps the clean retry", async () => {
      const leaky = "Hum, du chocolat pour moi.\nHmm, wait: I must keep it French and short...\n**Du chocolat, enfin !**";
      mock.queue.push(reply(JSON.stringify({ caption: leaky })));
      const { events, calls } = await one(photos[0]);
      assert.equal(calls, 2, "one retry");
      assert.equal(events[0].type, "draft");
      assert.match(events[0].draft.caption, /^Test caption \d+\.$/);
    });

    it("retries once when the answer is not the expected JSON", async () => {
      mock.queue.push(reply("Here is the caption: Du chocolat pour moi"));
      const { events, calls } = await one(photos[0]);
      assert.equal(calls, 2);
      assert.equal(events[0].type, "draft");
    });

    it("gives up after one retry without touching the existing draft", async () => {
      const [p1] = photos;
      const before = draftOf((await getJson("/api/photos")).photos, p1.id);
      const tooLong = "Du chocolat ".repeat(20).trim(); // 40 words for a short caption
      mock.queue.push(reply(JSON.stringify({ caption: "Brouillon.\nVersion finale." })), reply(JSON.stringify({ caption: tooLong })));
      const { events, calls } = await one(p1);
      assert.equal(calls, 2);
      assert.deepEqual(events.map((e) => e.type), ["error", "done"]);
      assert.equal(events[0].message, "the caption was not a single short line, even after a retry");
      assert.deepEqual(draftOf((await getJson("/api/photos")).photos, p1.id), before);
    });

    it("does not retry a refusal", async () => {
      mock.queue.push({ ...reply(""), content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: null } });
      const { events, calls } = await one(photos[0]);
      assert.equal(calls, 1);
      assert.equal(events[0].message, "the model declined to caption this photo (refusal: cyber)");
    });
  });

  describe("emoji (one at the end, or none)", () => {
    const gen = async (extra = {}, ids = [photos[0].id]) => {
      const before = mock.calls.length;
      const events = await generate({ ids, globalContext: "", includeMeta: false, style: "short", lang: "fr", tones: ["funny"], perPhoto: {}, ...extra });
      return { events, calls: mock.calls.length - before };
    };
    const says = (...captions) => mock.queue.push(...captions.map((caption) => reply(JSON.stringify({ caption }))));

    it("ON: asks for exactly one fitting emoji at the end, in both languages", async () => {
      says("Hum, du chocolat 🍫");
      await gen({ emoji: true });
      const fr = mock.calls.at(-1).system;
      assert.match(fr, /^Termine la légende par exactement un emoji, .* Pas de smiley passe-partout comme 😊 par défaut\.$/m);
      assert.ok(!/Aucun emoji|au maximum un emoji/.test(fr));
      says("Mmm, chocolate 🍫");
      await gen({ emoji: true, lang: "en" });
      assert.match(mock.calls.at(-1).system, /^End the caption with exactly one emoji, .* No generic smiley such as 😊 by default\.$/m);
    });

    it("ON: the caption has exactly one emoji, at the end, whatever the model returns", async () => {
      const cases = [
        ["Hum, du chocolat pour moi 🍫", "Hum, du chocolat pour moi 🍫"],
        ["Hum 😋, du chocolat pour moi ! 😊🍫", "Hum, du chocolat pour moi ! 🍫"],
        ["Du chocolat pour moi 🍫.", "Du chocolat pour moi. 🍫"],
        ["« Toute la bande » 👨‍👩‍👧", "Toute la bande 👨‍👩‍👧"], // several code points, one emoji
        ["Vive les vacances 🇵🇹", "Vive les vacances 🇵🇹"],
        ["Encore 2 parts ❤️", "Encore 2 parts ❤️"], // digits are not emoji
      ];
      for (const [raw, expected] of cases) {
        says(raw);
        const { events, calls } = await gen({ emoji: true });
        assert.equal(calls, 1);
        assert.equal(events[0].draft.caption, expected);
        assert.equal(events[0].draft.emoji, true);
      }
    });

    it("ON: retries once when the emoji is missing, then reports it", async () => {
      says("Du chocolat pour moi", "Du chocolat, enfin 🍫");
      const ok = await gen({ emoji: true });
      assert.equal(ok.calls, 2);
      assert.equal(ok.events[0].draft.caption, "Du chocolat, enfin 🍫");
      says("Du chocolat pour moi", "Toujours du chocolat");
      const ko = await gen({ emoji: true });
      assert.equal(ko.calls, 2);
      assert.equal(ko.events[0].message, "the caption had no emoji, even after a retry");
    });

    it("OFF: asks for no emoji and removes any the model adds", async () => {
      says("Hum 😋, 2 parts de chocolat 🍫 pour moi ! ❤️");
      const { events, calls } = await gen({ emoji: false });
      assert.equal(calls, 1);
      assert.match(mock.calls.at(-1).system, /^Aucun emoji(, même si .*)?\.$/m); // longer when there are style examples
      assert.equal(events[0].draft.caption, "Hum, 2 parts de chocolat pour moi !");
      assert.equal(events[0].draft.emoji, false);
      await gen({ lang: "en" }); // not sent = off
      assert.match(mock.calls.at(-1).system, /^No emoji at all(, even if .*)?\.$/m);
    });

    it("lets one photo override the general choice, and stores it in the drafts", async () => {
      const [p1, p2] = photos;
      says("Un 🍫", "Deux 🍫"); // same emoji in both answers: the order of the calls doesn't matter
      await gen({ emoji: true, perPhotoEmoji: { [p2.id]: false } }, [p1.id, p2.id]);
      const list = (await getJson("/api/photos")).photos;
      assert.match(draftOf(list, p1.id).caption, / 🍫$/);
      assert.match(draftOf(list, p2.id).caption, /^(Un|Deux)$/);
      const saved = JSON.parse(fs.readFileSync(path.join(tmp, "drafts.json"), "utf8"));
      assert.equal(saved[p1.id].emoji, true);
      assert.equal(saved[p2.id].emoji, false);
    });
  });

  describe("style examples (learning from rewrites)", () => {
    const examplesFile = () => path.join(tmp, "style-examples.json");
    const saved = () => JSON.parse(fs.readFileSync(examplesFile(), "utf8"));
    const gen = async (p, lang = "fr", tones = ["funny"]) => {
      const events = await generate({ ids: [p.id], globalContext: "", includeMeta: false, style: "short", lang, tones, perPhoto: {} });
      assert.equal(events[0].type, "draft");
      return events[0].draft;
    };
    const edit = (p, caption) => postJson("/api/draft", { id: p.id, caption });

    it("starts from a clean slate when cleared", async () => {
      assert.deepEqual(await postJson("/api/examples/clear", {}), { count: 0 });
      assert.deepEqual(await getJson("/api/examples"), { count: 0 });
      assert.deepEqual(saved(), []);
    });

    it("stores a real rewrite with Claude's caption, the user's version and the tones", async () => {
      const [p1] = photos;
      const draft = await gen(p1, "fr", ["tender"]);
      assert.equal(draft.generatedCaption, draft.caption);
      const res = await edit(p1, "Hum, du chocolat pour moi 🍫");
      assert.equal(res.examples, 1);
      const [ex] = saved();
      assert.deepEqual(
        { photoId: ex.photoId, original: ex.original, edited: ex.edited, tones: ex.tones, lang: ex.lang },
        { photoId: p1.id, original: draft.caption, edited: "Hum, du chocolat pour moi 🍫", tones: ["tender"], lang: "fr" },
      );
    });

    it("ignores edits that only change spaces, punctuation or case", async () => {
      const [, p2] = photos;
      const draft = await gen(p2);
      const res = await edit(p2, `  ${draft.caption.replace(/\.$/, " !").toUpperCase()}  `);
      assert.equal(res.examples, 1, "still only the previous example");
    });

    it("updates the example on a second edit and removes it when going back to Claude's text", async () => {
      const [p1] = photos;
      const original = saved()[0].original;
      assert.equal((await edit(p1, "Deuxième version, encore mieux")).examples, 1);
      assert.equal(saved()[0].edited, "Deuxième version, encore mieux");
      assert.equal((await edit(p1, original)).examples, 0);
      assert.deepEqual(saved(), []);
    });

    it("keeps only the 10 most recent examples", async () => {
      const [p1] = photos;
      for (let i = 1; i <= 11; i++) {
        await gen(p1);
        await edit(p1, `Ma version numéro ${i}`);
      }
      const list = saved();
      assert.equal(list.length, 10);
      assert.equal(list[0].edited, "Ma version numéro 2");
      assert.equal(list.at(-1).edited, "Ma version numéro 11");
      assert.deepEqual(await getJson("/api/examples"), { count: 10 });
    });

    it("sends at most 5 same-language examples, those sharing the photo's tones first", async () => {
      const [p1, p2] = photos;
      await postJson("/api/examples/clear", {});
      await gen(p1, "fr", ["tender"]);
      await edit(p1, "Version tendre à moi");
      for (let i = 1; i <= 5; i++) {
        await gen(p1, "fr", ["funny"]);
        await edit(p1, `Version drôle ${i}`);
      }
      await gen(p1, "en", ["tender"]);
      await edit(p1, "My English version");

      await gen(p2, "fr", ["tender"]);
      const { system } = mock.calls.at(-1);
      assert.match(system, /^Voici des légendes que le propriétaire a réécrites\. Imite la voix de ses versions/m);
      assert.match(system, /n'en reprends ni les prénoms, ni les lieux, ni les formules/);
      const kept = [...system.matchAll(/^Mais ceci : (.*)$/gm)].map((m) => m[1]);
      assert.deepEqual(kept, ["Version tendre à moi", "Version drôle 5", "Version drôle 4", "Version drôle 3", "Version drôle 2"]);
      assert.equal([...system.matchAll(/^Pas ceci : Test caption \d+\.$/gm)].length, 5);
      assert.ok(!system.includes("My English version"), "other-language examples are left out");
      assert.match(system, /^Aucun emoji, même si les légendes réécrites ci-dessus font autrement\.$/m);
      assert.ok(system.indexOf("Mais ceci") < system.indexOf("Réponds uniquement avec la légende."));

      await gen(p2, "en", ["funny"]);
      const en = mock.calls.at(-1).system;
      assert.match(en, /^Here are captions the owner rewrote\./m);
      assert.deepEqual([...en.matchAll(/^But this: (.*)$/gm)].map((m) => m[1]), ["My English version"]);
    });

    it("forgets every example: the next prompt has no examples section", async () => {
      const [, p2] = photos;
      assert.deepEqual(await postJson("/api/examples/clear", {}), { count: 0 });
      assert.deepEqual(saved(), []);
      await gen(p2);
      assert.ok(!mock.calls.at(-1).system.includes("Pas ceci"));
    });
  });

  describe("people (names from Photos and from the owner)", () => {
    const putProfile = async (profile) =>
      (await fetch(base + "/api/profile", { ...post(profile), method: "PUT" })).json();
    const reload = async () => {
      const res = await fetch(base + "/api/selection", post({}));
      assert.equal(res.status, 200);
      const body = await res.json();
      photos = body.photos;
      return body;
    };
    const people = (body, id) => body.photos.find((p) => p.id === id).people;
    const genOne = (id, extra = {}) =>
      generate({ ids: [id], globalContext: "", includeMeta: false, style: "short", lang: "fr", tones: ["funny"], ...extra });

    it("reads nothing from the library until the owner turns it on", async () => {
      assert.deepEqual((await getJson("/api/profile")).profile, { readPhotosPeople: false, me: "", relations: [] });
      const before = sha(photosDb());
      const body = await reload();
      assert.deepEqual(body.people, { source: "off", known: [] });
      for (const p of body.photos) assert.deepEqual(p.people, []);
      assert.equal(sha(photosDb()), before);
    });

    it("saves a cleaned profile to the data folder", async () => {
      const { profile } = await putProfile({
        readPhotosPeople: true,
        me: "  Remy ",
        relations: [
          { name: "Julie", label: " ma  sœur " },
          { name: "julie", label: "doublon" }, // same name: dropped
          { name: "Léo", label: "" }, // no relation: dropped
          { name: "", label: "personne" },
          "junk",
        ],
      });
      assert.deepEqual(profile, { readPhotosPeople: true, me: "Remy", relations: [{ name: "Julie", label: "ma sœur" }] });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, "profile.json"), "utf8")), profile);
    });

    it("reads named faces from the Photos database, read-only", async () => {
      const before = sha(photosDb());
      const body = await reload();
      assert.equal(body.people.source, "photos");
      assert.deepEqual(people(body, "P1/L0/001"), ["Julie", "Remy"], "unnamed faces are skipped");
      assert.deepEqual(people(body, "P2/L0/001"), ["Léo"], "falls back to the full name");
      assert.deepEqual(people(body, "P3/L0/001"), []);
      assert.deepEqual(body.people.known, ["Hors sélection", "Julie", "Léo", "Remy"]);
      assert.equal(sha(photosDb()), before, "the library database is not modified");
      assert.deepEqual(
        fs.readdirSync(path.join(library, "database")),
        ["Photos.sqlite"],
        "no journal, WAL or lock file is created",
      );
    });

    it("sends the names with the owner's relations, and the rule to use only these names", async () => {
      await genOne("P1/L0/001");
      const { text, system } = mock.calls.at(-1);
      assert.match(text, /^Personnes sur la photo : Julie \(« ma sœur » pour le propriétaire\), Remy \(c'est le propriétaire : « moi »\)$/m);
      assert.match(system, /N'utilise que ces prénoms : n'en devine jamais d'autres, et n'identifie jamais quelqu'un d'après son visage\./);
      assert.deepEqual(draftOf((await getJson("/api/photos")).photos, "P1/L0/001").people, ["Julie", "Remy"]);

      await generate({ ids: ["P2/L0/001"], globalContext: "", includeMeta: false, style: "short", lang: "en", tones: ["funny"] });
      const en = mock.calls.at(-1);
      assert.match(en.text, /^People in the photo : Léo$/m);
      assert.match(en.system, /Only use these names: never guess others, and never identify anyone from their face\./);
    });

    it("uses the names edited by the owner instead of Photos', and none when all are removed", async () => {
      await genOne("P1/L0/001", { perPhotoPeople: { "P1/L0/001": ["Remy", "  Zoé ", "zoé", ""] } });
      const { text } = mock.calls.at(-1);
      assert.match(text, /^Personnes sur la photo : Remy \(c'est le propriétaire : « moi »\), Zoé$/m);
      assert.ok(!text.includes("Julie"), "a removed name is not sent");
      assert.deepEqual(draftOf((await getJson("/api/photos")).photos, "P1/L0/001").people, ["Remy", "Zoé"]);

      await genOne("P1/L0/001", { perPhotoPeople: { "P1/L0/001": [] } });
      const last = mock.calls.at(-1);
      assert.ok(!last.text.includes("Personnes sur la photo"));
      assert.ok(!last.system.includes("N'utilise que ces prénoms"), "no rule when there are no names");
    });

    it("keeps loading the selection when the library can't be read", async () => {
      const db = photosDb();
      fs.renameSync(db, `${db}.away`);
      try {
        const body = await reload();
        assert.equal(body.people.source, "error");
        assert.match(body.people.message, /Full Disk Access/);
        assert.equal(body.photos.length, 3);
        for (const p of body.photos) assert.deepEqual(p.people, []);
      } finally {
        fs.renameSync(`${db}.away`, db);
      }
    });

    it("reports a library schema it doesn't recognize instead of guessing", async () => {
      const db = photosDb();
      fs.renameSync(db, `${db}.away`);
      const odd = new DatabaseSync(db);
      odd.exec("CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZUUID TEXT); CREATE TABLE ZPERSON (Z_PK INTEGER PRIMARY KEY, ZNAME TEXT);");
      odd.close();
      try {
        const body = await reload();
        assert.equal(body.people.source, "error");
        assert.match(body.people.message, /isn't recognized/);
        assert.equal(body.photos.length, 3);
      } finally {
        fs.rmSync(db);
        fs.renameSync(`${db}.away`, db);
      }
    });
  });

  describe("place (from GPS with OpenStreetMap, editable)", () => {
    const G1 = "G1/L0/001"; // Monaco
    const G2 = "G2/L0/001"; // middle of the ocean: nothing found
    const G3 = "G3/L0/001"; // no GPS
    const G4 = "G4/L0/001"; // Grenoble, used when the service is down
    const gen = (id, extra = {}) =>
      generate({ ids: [id], globalContext: "", includeMeta: true, style: "short", lang: "fr", tones: ["funny"], ...extra });
    const draft = async (id) => draftOf((await getJson("/api/photos")).photos, id);
    const at = (lat, lon) => ({ lat, lon });

    before(async () => {
      fs.writeFileSync(
        path.join(tmp, "selection.json"),
        JSON.stringify([
          { id: G1, filename: "IMG_3001.HEIC", description: null, date: null, location: at(43.73142, 7.42008) },
          { id: G2, filename: "IMG_3002.HEIC", description: null, date: null, location: at(0, -30) },
          { id: G3, filename: "IMG_3003.HEIC", description: null, date: null, location: null },
          { id: G4, filename: "IMG_3004.HEIC", description: null, date: null, location: at(45.18851, 5.72502) },
        ]),
      );
      const res = await fetch(base + "/api/selection", post({}));
      assert.equal(res.status, 200);
    });
    after(() => fs.rmSync(path.join(tmp, "selection.json"), { force: true }));

    it("sends the place found from GPS, and asks for a landmark only when sure", async () => {
      const before = geo.requests.length;
      await gen(G1);
      const { text, system } = mock.calls.at(-1);
      assert.match(text, /^Lieu d'après le GPS \(approximatif : le point le plus proche sur la carte\) : Place du Palais, Monaco-Ville, Monaco$/m);
      assert.match(system, /Ne nomme un monument ou une œuvre précise visible sur la photo que si l'image et ce lieu te rendent sûr de toi/);
      assert.match(system, /Le lieu indiqué par le propriétaire dans son contexte passe toujours avant le lieu détecté\./);

      const [request] = geo.requests.slice(before);
      assert.equal(geo.requests.length, before + 1);
      assert.equal(request.path, "/reverse");
      assert.equal(request.ua, "Captionist/0.1", "identifying User-Agent, no personal data");
      assert.deepEqual(
        { lat: request.params.lat, lon: request.params.lon, lang: request.params["accept-language"], zoom: request.params.zoom },
        { lat: "43.731420", lon: "7.420080", lang: "fr", zoom: "18" },
      );
      const d = await draft(G1);
      assert.equal(d.place, "Place du Palais, Monaco-Ville, Monaco");
      assert.equal(d.placeSource, "gps");
    });

    it("asks OpenStreetMap only once per place (cached on disk)", async () => {
      const before = geo.requests.length;
      await gen(G1);
      assert.equal(geo.requests.length, before);
      assert.match(mock.calls.at(-1).text, /Place du Palais/);
      const cache = JSON.parse(fs.readFileSync(path.join(tmp, "places.json"), "utf8"));
      assert.equal(cache["43.7314,7.4201,fr"], "Place du Palais, Monaco-Ville, Monaco");
    });

    it("sends nothing to OpenStreetMap when metadata is off or the photo has no GPS", async () => {
      const before = geo.requests.length;
      await gen(G1, { includeMeta: false, lang: "en" });
      assert.ok(!/Place from GPS|GPS position/.test(mock.calls.at(-1).text));
      assert.ok(!mock.calls.at(-1).system.includes("A place is given"), "no place rule without a place");
      await gen(G3);
      assert.ok(!mock.calls.at(-1).text.includes("Lieu"));
      assert.equal(geo.requests.length, before);
      assert.equal((await draft(G3)).place, "");
    });

    it("captions without a place when nothing is found there, and remembers it", async () => {
      await gen(G2);
      assert.ok(!mock.calls.at(-1).text.includes("Lieu d'après le GPS"));
      const before = geo.requests.length;
      await gen(G2);
      assert.equal(geo.requests.length, before, "'nothing here' is cached too");
    });

    it("still writes the caption when OpenStreetMap is down, and asks again next time", async () => {
      geo.fail = true;
      try {
        const events = await gen(G4);
        assert.equal(events.filter((e) => e.type === "draft").length, 1);
        assert.ok(!mock.calls.at(-1).text.includes("Lieu"));
      } finally {
        geo.fail = false;
      }
      const before = geo.requests.length;
      await gen(G4);
      assert.equal(geo.requests.length, before + 1, "errors are not cached");
      assert.match(mock.calls.at(-1).text, /: Bastille, Grenoble, France$/m);
    });

    it("uses the place typed by the user instead of GPS, and keeps it for later generations", async () => {
      const before = geo.requests.length;
      await gen(G1, { perPhotoPlace: { [G1]: "  Rocher   de Monaco " } });
      assert.match(mock.calls.at(-1).text, /^Lieu indiqué par le propriétaire : Rocher de Monaco$/m);
      assert.ok(!mock.calls.at(-1).text.includes("Place du Palais"));
      assert.deepEqual([(await draft(G1)).place, (await draft(G1)).placeSource], ["Rocher de Monaco", "owner"]);

      await gen(G1); // not sent again (e.g. after a page reload): the typed place is kept
      assert.match(mock.calls.at(-1).text, /^Lieu indiqué par le propriétaire : Rocher de Monaco$/m);

      await gen(G1, { perPhotoPlace: { [G1]: "" } }); // cleared: no place at all, not even GPS
      assert.ok(!mock.calls.at(-1).text.includes("Lieu"));
      assert.deepEqual([(await draft(G1)).place, (await draft(G1)).placeSource], ["", "owner"]);
      assert.equal(geo.requests.length, before, "a typed place never asks OpenStreetMap");
    });
  });
});
