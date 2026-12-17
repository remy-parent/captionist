// Integration tests for the local API: real server process, fake `osascript`/`sips`, fake Anthropic.
// Run with `npm test`. They cover the Node side only; the JXA layer needs a real Mac (see README).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { tsImport } from "tsx/esm/api";
import { photosPlace } from "./photos-place.mjs";
import { startMockAnthropic } from "./mock-anthropic.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let base;
let mock;
let child;
let tmp;
let stale; // export folder of a process that no longer runs
let setLog;
let serverOutput = "";
// A draft from before the lines were part of the caption text, with the photo's position in its link
const OLD_DRAFT = {
  id: "OLD/L0/001",
  caption: "Une légende",
  status: "draft",
  updatedAt: "",
  lines: [
    { emoji: "📍", text: "La Croisette, Cannes", url: "https://www.google.com/maps/search/?api=1&query=43.55131%2C7.01749", on: true },
    { emoji: "🧐", text: "Un fait.", on: false },
    { emoji: "🎬", text: "Un film", on: true },
  ],
};
// Written to Photos before the archive existed (the fake Photos exports nothing for P3…)
const WRITTEN_DRAFT = { id: "P3-SEEN/L0/001", caption: "Déjà publiée", status: "written", updatedAt: "", writtenAt: "2026-01-02T10:00:00.000Z", place: "Dijon", lang: "fr", previousDescription: null };
let photos; // from POST /api/selection
let library; // fake Photos library folder
let data; // fake Wikidata: { url, requests, fail }
let wiki; // fake Wikipedia: { url, requests, fail }
let near; // fake Photon (landmarks nearby): { url, requests, fail, places }
let geo; // fake Nominatim: { url, requests, fail }

// Fake OpenStreetMap Nominatim /reverse, keyed by latitude
function startFakeNominatim() {
  const state = { requests: [], fail: false };
  const places = {
    43.7314: { name: "Place du Palais", address: { quarter: "Monaco-Ville", city: "Monaco", country: "Monaco" } },
    38.7223: { name: "", address: { suburb: "Baixa", city: "Lisboa", country: "Portugal" } },
    43.5513: { category: "highway", name: "Boulevard de la Croisette", address: { road: "Boulevard de la Croisette", quarter: "La Croisette", suburb: "La Lepre", city: "Cannes", country: "France" } },
    43.6954: { category: "tourism", name: "Cascade du château", address: { road: "Rue Cachée", quarter: "Vieux Nice", suburb: "Carabacel", city: "Nice", country: "France" } },
    48.858: { category: "tourism", name: "Tour Saint-Jacques", address: { quarter: "Quartier Saint-Merri", city: "Paris", country: "France" } },
    44.21: { category: "place", name: "", address: { house_number: "2", road: "Place des Exemples", suburb: "Centre", city: "Dijon", country: "France" } },
    43.52: { category: "boundary", name: "Aix-en-Provence", address: { city: "Aix-en-Provence", country: "France" } },
    45.1885: { name: "Bastille", address: { city: "Grenoble", country: "France" } },
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    state.requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams), ua: req.headers["user-agent"] });
    if (state.fail) {
      res.writeHead(503).end();
      return;
    }
    const body = places[Number(Number(url.searchParams.get("lat")).toFixed(4))] ?? { error: "Unable to geocode" };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(Object.assign(state, { server, url: `http://127.0.0.1:${server.address().port}` }))),
  );
}

// Fake Photon /reverse: `places` is keyed by rounded position, as [name, "key=value", lat, lon]
function startFakePhoton() {
  const state = { requests: [], fail: false, places: {} };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    state.requests.push({ path: url.pathname, params: url.searchParams, ua: req.headers["user-agent"] });
    if (state.fail) return void res.writeHead(502).end("busy");
    const list = state.places[`${url.searchParams.get("lat")},${url.searchParams.get("lon")}`] ?? [];
    const asked = url.searchParams.getAll("osm_tag");
    const features = list.filter(([, tag]) => asked.includes(tag.replace("=", ":")) || /hotel|building/.test(tag)).map(([name, tag, lat, lon]) => {
      const [osm_key, osm_value] = tag.split("=");
      return { type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { name, osm_key, osm_value } };
    });
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "FeatureCollection", features }));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(Object.assign(state, { server, url: `http://127.0.0.1:${server.address().port}` }))),
  );
}

// Fake MediaWiki API, at /fr/w/api.php and /en/w/api.php
function startFakeWikipedia() {
  const state = { requests: [], fail: false, busy: 0 };
  const pages = {
    "fr:Palais des festivals": { ns: 0, title: "Palais des festivals", pageprops: { disambiguation: "" } },
    "fr:Palais des festivals et des congrès de Cannes": { ns: 0, title: "Palais des festivals et des congrès de Cannes" },
    "fr:Boulevard de la Croisette": { ns: 0, title: "Boulevard de la Croisette" },
    "fr:Pan-bagnat": { ns: 0, title: "Pan-bagnat" },
    "fr:La Joconde": { ns: 0, title: "La Joconde", extract: "La Joconde est un tableau de Léonard de Vinci." },
    "fr:Guernica": { ns: 0, title: "Guernica", extract: "Guernica est une commune de Biscaye. Son bombardement a inspiré Picasso." },
    "fr:Guernica (Picasso)": { ns: 0, title: "Guernica (Picasso)", extract: "Guernica est une peinture de Pablo Picasso." },
    "fr:Les Nymphéas": { ns: 0, title: "Les Nymphéas", extract: "Les Nymphéas sont une série de tableaux (peinture à l'huile) de Claude Monet." },
    "fr:Le Baiser": { ns: 0, title: "Le Baiser", extract: "Le Baiser est une sculpture d'Auguste Rodin." },
    "fr:Jean d'Exemple": { ns: 0, title: "Jean Dexemple", extract: "Jean Dexemple est un sculpteur français." },
    "fr:Jean Homonyme": { ns: 0, title: "Jean Homonyme", extract: "Jean Homonyme est un footballeur français." },
    "en:Balloon Girl": { ns: 0, title: "Girl with Balloon", extract: "Girl with Balloon is a series of murals by Banksy." },
    "fr:Socca": { ns: 0, title: "Socca" },
    "fr:Parc Jourdan": { ns: 0, title: "Parc Jourdan", coordinates: [{ lat: 43.521, lon: 5.4484 }] },
    "fr:Parc Lointain": { ns: 0, title: "Parc Lointain", coordinates: [{ lat: 48.85, lon: 2.35 }] },
    "fr:Le Grand Bleu": { ns: 0, title: "Le Grand Bleu" }, // a film: no position
    "fr:Mercure": { ns: 0, title: "Mercure", pageprops: { disambiguation: "" } },
    "en:Bocca della Verità": { ns: 0, title: "Bocca della Verità" },
    "en:Eiffel Tower": { ns: 0, title: "Eiffel Tower", langlinks: [{ lang: "fr", title: "Tour Eiffel" }] },
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const lang = url.pathname.split("/")[1];
    const search = url.searchParams.get("srsearch");
    const withPages = url.searchParams.get("gsrsearch");
    const title = url.searchParams.get("titles") ?? `search ${search ?? withPages}`;
    state.requests.push(`${lang}:${title}`);
    if (state.fail) return void res.writeHead(503).end();
    if (state.busy-- > 0) return void res.writeHead(429, { "retry-after": "0" }).end();
    if (search) {
      // Same order as the real one: close titles first, not always the right place
      const results = lang !== "fr" ? [] : ["Palais des festivals", "Palais des festivals de Bayreuth", "Palais des festivals et des congrès de Cannes"];
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ query: { search: results.map((t) => ({ ns: 0, title: t })) } }));
    }
    const titles = withPages ? (lang === "fr" && withPages.startsWith("Guernica") ? ["Guernica (Picasso)", "Guernica"] : []) : title.split("|");
    const found = titles.map((t, i) => ({ ...(pages[`${lang}:${t}`] ?? { ns: 0, title: t, missing: true }), ...(withPages ? { index: titles.length - i } : {}) }));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ query: { pages: found } }));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(Object.assign(state, { server, url: `http://127.0.0.1:${server.address().port}/{lang}` }))),
  );
}
// Fake Wikidata: search by name, then the items and their creators
function startFakeWikidata() {
  const state = { requests: [], fail: false };
  const claims = (o) => Object.fromEntries(Object.entries(o).map(([k, value]) => [k, [{ mainsnak: { datavalue: { value } } }]]));
  const at = (latitude, longitude) => ({ latitude, longitude });
  const items = {
    Q1: { name: "fontaine des Dragons", claims: claims({ P625: at(44.2121, 4.3348), P380: "PA00000001", P373: "Fontaine des Dragons (Dijon)" }) },
    Q2: { name: "Cascade du château", claims: claims({ P625: at(43.6955, 7.28), P373: "Cascade du château (Nice)" }) },
    Q3: { name: "Sphère Bleue", claims: claims({ P170: { id: "Q9" } }) },
    Q4: { name: "Tour Bellanda", claims: claims({ P625: at(43.695, 7.279) }), sitelinks: { frwiki: { title: "Tour Bellanda (Nice)" } } },
    Q9: { name: "Anna Exemple", claims: {}, labels: { fr: { value: "Anna Exemple" } } },
  };
  const server = http.createServer((req, res) => {
    const q = new URL(req.url, "http://x").searchParams;
    state.requests.push(Object.fromEntries(q));
    if (state.fail) return void res.writeHead(503).end();
    const wanted = q.get("search")?.toLowerCase();
    const body = wanted
      ? { search: Object.entries(items).filter(([, i]) => i.name.toLowerCase() === wanted).map(([id, i]) => ({ id, label: i.name })) }
      : { entities: Object.fromEntries(q.get("ids").split("|").map((id) => [id, items[id]])) };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(Object.assign(state, { server, url: `http://127.0.0.1:${server.address().port}` }))),
  );
}

const photosDb = () => path.join(library, "database", "Photos.sqlite");
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// Places as Photos stores them: [data, still valid]
const PALACE = { poi: "Palace of the Popes", area: "Centre", street: "1 Place du Palais", city: "Avignon" };
const PHOTOS_PLACES = {
  A1: [photosPlace(PALACE), 1],
  A2: [photosPlace({ district: "Vieux Nice", area: "Carabacel", street: "28 Rue Cachée", city: "Nice" }), 1],
  A3: [photosPlace({ street: "5 Chemin Secret", city: "Gordes" }), 1],
  A4: [photosPlace({ poi: "Résidence Bleue", district: "Mon Quartier", street: "9 Rue Privée", city: "Lyon", home: true }), 1],
  A5: [null, 0], // not worked out by Photos yet
  A6: [photosPlace(PALACE), 0], // the photo was moved since
  A7: [Buffer.from("bplist00 damaged data that is long enough to have a trailer"), 1],
  A8: [photosPlace({ poi: "12 Rue Cachée", area: "La Croix-Rousse", street: "12 Rue Cachée", city: "Lyon" }), 1],
  A10: [photosPlace({ poi: "3 Rue Voisine", street: "1 Rue Cachée", city: "Lyon" }), 1],
  A9: [photosPlace({ country: "Atlantic Ocean" }), 1],
  // Photos gives the square both as the street and as the named place
  B1: [photosPlace({ poi: "Place des Exemples", street: "Place des Exemples", city: "Dijon" }), 1],
  B2: [photosPlace({ district: "Centre", street: "12 bis Quai des Essais", city: "Lyon" }), 1],
  B3: [photosPlace({ poi: "3 Place du 8 Mai 1945", street: "3 Place du 8 Mai 1945", city: "Lyon" }), 1],
  B4: [photosPlace({ poi: "Place Privée", street: "4 Place Privée", city: "Lyon", home: true }), 1],
  B5: [photosPlace({ poi: "12 Rue de la Place", street: "12 Rue de la Place", city: "Lyon" }), 1],
  B6: [photosPlace({ street: "4 Place Privée", home: true }), 1], // home, and Photos has no city
};

// A tiny Photos.sqlite with the tables Captionist reads (same names as Photos' own schema).
// P1: Remy, Julie and one unnamed face. P2: Léo (full name only). P3: no faces.
function makeFakePhotosLibrary(dir) {
  fs.mkdirSync(path.join(dir, "database"), { recursive: true });
  const db = new DatabaseSync(path.join(dir, "database", "Photos.sqlite"));
  db.exec(`
    CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZUUID TEXT);
    CREATE TABLE ZPERSON (Z_PK INTEGER PRIMARY KEY, ZDISPLAYNAME TEXT, ZFULLNAME TEXT);
    CREATE TABLE ZDETECTEDFACE (Z_PK INTEGER PRIMARY KEY, ZASSETFORFACE INTEGER, ZPERSONFORFACE INTEGER);
    CREATE TABLE ZADDITIONALASSETATTRIBUTES (Z_PK INTEGER PRIMARY KEY, ZASSET INTEGER, ZREVERSELOCATIONDATA BLOB, ZREVERSELOCATIONDATAISVALID INTEGER);
    INSERT INTO ZASSET VALUES (1, 'P1'), (2, 'P2'), (3, 'P3'), (4, 'OTHER');
    INSERT INTO ZPERSON VALUES (1, 'Remy', 'Remy Parent'), (2, 'Julie', NULL), (3, '', 'Léo'), (4, NULL, NULL), (5, 'Hors sélection', NULL);
    INSERT INTO ZDETECTEDFACE VALUES (1, 1, 1), (2, 1, 2), (3, 1, 4), (4, 2, 3), (5, 4, 5), (6, 1, NULL);
  `);
  const asset = db.prepare("INSERT INTO ZASSET VALUES (?, ?)");
  const extra = db.prepare("INSERT INTO ZADDITIONALASSETATTRIBUTES (ZASSET, ZREVERSELOCATIONDATA, ZREVERSELOCATIONDATAISVALID) VALUES (?, ?, ?)");
  Object.entries(PHOTOS_PLACES).forEach(([uuid, [data, valid]], i) => {
    asset.run(100 + i, uuid);
    extra.run(100 + i, data, valid);
  });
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
  fs.writeFileSync(path.join(tmp, "drafts.json"), JSON.stringify({ [OLD_DRAFT.id]: OLD_DRAFT, [WRITTEN_DRAFT.id]: WRITTEN_DRAFT }));
  // An answer cached before public places were kept
  const oldPlace = { name: "Centre, Dijon, France", spot: "Centre, Dijon", city: "Dijon", road: "Place des Exemples" };
  fs.writeFileSync(path.join(tmp, "places.json"), JSON.stringify({ "44.2100,4.3300,fr": oldPlace }));
  // As earlier versions left them: readable by other accounts
  for (const name of ["drafts.json", "places.json"]) fs.chmodSync(path.join(tmp, name), 0o644);
  // Exports left by a process that crashed, and those of one that still runs (this one)
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  for (const pid of [gone, process.pid]) fs.mkdirSync(path.join(tmp, `captionist-${pid}-abc123`, "0"), { recursive: true });
  stale = path.join(tmp, `captionist-${gone}-abc123`);
  mock = await startMockAnthropic();
  geo = await startFakeNominatim();
  near = await startFakePhoton();
  wiki = await startFakeWikipedia();
  data = await startFakeWikidata();
  ({ child, base } = await startServer(tmp, (d) => (serverOutput += d)));
});

/** A server with its data in `dir`. */
async function startServer(dir, onOutput) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["--import", "tsx", "src/server/index.ts"], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${path.join(root, "test/fixtures/bin")}${path.delimiter}${process.env.PATH}`,
      TMPDIR: tmp,
      PORT: String(port),
      CAPTIONIST_NO_OPEN: "1",
      CAPTIONIST_TEST_SETLOG: setLog,
      CAPTIONIST_DRAFTS: path.join(dir, "drafts.json"),
      CAPTIONIST_PHOTOS_LIBRARY: library,
      CAPTIONIST_GEOCODER_URL: geo.url,
      CAPTIONIST_WIKIPEDIA_URL: wiki.url,
      CAPTIONIST_NEARBY_URL: near.url,
      CAPTIONIST_WIKIDATA_URL: data.url,
      CAPTIONIST_NEARBY_INTERVAL_MS: "0",
      CAPTIONIST_NEARBY_PAUSE_MS: "500",
      CAPTIONIST_WIKIPEDIA_INTERVAL_MS: "0",
      CAPTIONIST_GEOCODER_INTERVAL_MS: "0",
      ANTHROPIC_BASE_URL: mock.url,
      ANTHROPIC_API_KEY: "test",
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
    },
  });
  let output = "";
  const read = (d) => ((output += d), onOutput?.(d));
  server.stdout.on("data", read);
  server.stderr.on("data", read);
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(`${url}/api/config`);
      return { child: server, base: url, output: () => output };
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`server did not start:\n${output}`);
}

/** Another server, for the time of `use(url, output)`. */
async function withServer(dir, use) {
  const server = await startServer(dir);
  try {
    await use(server.base, server.output);
  } finally {
    const closed = new Promise((resolve) => server.child.once("exit", resolve));
    server.child.kill();
    await closed;
  }
}

after(() => {
  child?.kill();
  mock?.server.close();
  geo?.server.close();
  near?.server.close();
  wiki?.server.close();
  data?.server.close();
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

describe("private data", () => {
  const modeOf = (file) => (fs.statSync(file).mode & 0o777).toString(8);

  it("makes local files readable by this account only, including old ones", async () => {
    for (const name of ["drafts.json", "places.json"]) assert.equal(modeOf(path.join(tmp, name)), "600", name);
    const url = `${base}/api/profile`;
    const { profile } = await (await fetch(url)).json();
    const saved = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
    assert.equal(saved.status, 200);
    assert.equal(modeOf(path.join(tmp, "profile.json")), "600");
  });

  it("deletes the photos left by a crash, not those of a running process", () => {
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(path.join(tmp, `captionist-${process.pid}-abc123`)), true);
  });
});

describe("draft → review → commit workflow", () => {
  it("reports the API key and starts with no session", async () => {
    assert.equal((await getJson("/api/config")).hasApiKey, true);
    assert.deepEqual((await getJson("/api/photos")).photos, []);
  });

  it("serves the archive without a selection, starting with the captions already written", async () => {
    const { entries, total } = await getJson("/api/archive");
    assert.equal(total, 1);
    const [{ id, ...entry }] = entries;
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(entry, { photoId: WRITTEN_DRAFT.id, filename: "", caption: "Déjà publiée", writtenAt: WRITTEN_DRAFT.writtenAt, place: "Dijon", lang: "fr", thumbUrl: null });
    assert.equal((await fetch(`${base}/api/archive/thumb/${id}`)).status, 404, "no thumbnail was kept");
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

  it("sends the picture without its position, date, camera or anything else hidden in the file", async () => {
    const exported = fs.readdirSync(tmp).filter((n) => /^captionist-\d+-/.test(n)).map((n) => path.join(tmp, n, "0", "photo.jpeg")).find((f) => fs.existsSync(f));
    const secrets = ["SECRET-GPS", "SECRET-XMP", "SECRET-IPTC", "SECRET-COMMENT", "SECRET-MPF", "SECRET-AFTER"];
    const original = fs.readFileSync(exported, "latin1");
    assert.ok(secrets.every((x) => original.includes(x)), "the export has them");
    const before = mock.calls.length;
    await generate({ ids: [photos[0].id], globalContext: "", includeMeta: false, style: "short", lang: "fr", tones: ["funny"], perPhoto: {} });
    const { image, text } = mock.calls[before];
    const sent = Buffer.from(image, "base64").toString("latin1");
    assert.ok(!sent.includes("SECRET"), "nothing hidden is sent");
    assert.ok(!text.includes("38.72"));
    assert.ok(sent.startsWith("\xff\xd8\xff\xe0") && sent.endsWith("\xff\xd9"), "still a JPEG");
    assert.ok(sent.includes("ICC_PROFILE"), "colours kept");
    assert.ok(sent.includes("Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06"), "orientation kept, so the photo isn't sideways");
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
    assert.match(withContext.system, /du point de vue du propriétaire/);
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

    it("asks for JSON with the caption and the fields behind the lines", async () => {
      await one(photos[0]);
      const { format } = mock.calls.at(-1);
      assert.equal(format.type, "json_schema");
      const fields = ["caption", "landmark_name", "landmark_city", "art_title", "art_artist", "art_wiki", "fun_fact", "wiki_title", "wiki_lang", "food_name", "extras"];
      assert.deepEqual(format.schema.required, fields);
      assert.deepEqual(Object.keys(format.schema.properties), fields);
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
      assert.ok(system.indexOf("Mais ceci") < system.indexOf("Le champ caption contient uniquement la légende."));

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

    it("\"moi\" only when the owner is in the People list; otherwise they are behind the camera", async () => {
      const ask = async (names, extra = {}) => {
        await genOne("P1/L0/001", { tones: ["obvious"], perPhotoPeople: { "P1/L0/001": names }, perPhotoNames: { "P1/L0/001": true }, ...extra });
        return mock.calls.at(-1);
      };
      const FIRST_PERSON = /à la première personne \(je, on, moi\)/;
      const BEHIND = /N'écris jamais comme si le propriétaire était sur l'image.* Si tu as besoin de « je », c'est la personne derrière l'appareil/;

      // In the photo, whatever the case of the name
      for (const me of ["Remy", "remy"]) {
        const { text, system } = await ask([me, "Julie"]);
        assert.ok(text.includes(`Personnes sur la photo : ${me} (c'est le propriétaire : « moi »), Julie (« ma sœur » pour le propriétaire)`));
        assert.ok(system.includes(`Le propriétaire est sur la photo : ${me}. « Je » et « moi » désignent uniquement cette personne`));
        assert.match(system, FIRST_PERSON);
        assert.doesNotMatch(system, BEHIND);
      }

      // Only someone else
      const other = await ask(["Zélie"]);
      assert.match(other.text, /^Personnes sur la photo : Zélie$/m);
      assert.match(other.system, /Le propriétaire n'est pas sur la photo : les personnes présentes sont celles indiquées/);
      assert.match(other.system, BEHIND);
      assert.doesNotMatch(other.system, FIRST_PERSON);
      assert.doesNotMatch(other.system, /Moi, avec|Préfère « on »/, "no model sentence putting the owner in the photo");
      const sister = await ask(["Julie"]);
      assert.match(sister.text, /^Personnes sur la photo : Julie \(« ma sœur » pour le propriétaire\)$/m);
      assert.match(sister.system, BEHIND);

      // Nobody listed
      const nobody = await ask([]);
      assert.doesNotMatch(nobody.text, /Personnes sur la photo/);
      assert.match(nobody.system, /si on y voit quelqu'un, ne suppose pas que c'est le propriétaire/);
      assert.match(nobody.system, BEHIND);
      assert.doesNotMatch(nobody.system, /Moi, avec|Le propriétaire n'est pas sur la photo/);

      // English
      const me = await ask(["Remy"], { lang: "en" });
      assert.match(me.text, /^People in the photo : Remy \(the owner: "me"\)$/m);
      assert.match(me.system, /in the first person \(I, we, me\)[^]*The owner is in the photo: Remy\./);
      const en = await ask(["Zélie"], { lang: "en" });
      assert.match(en.system, /The owner is not in the photo.*Never write as if the owner were in the picture.*the person behind the camera/);
      assert.doesNotMatch(en.system, /first person|Me, in sunglasses/);
      assert.match((await ask([], { lang: "en" })).system, /if someone can be seen, don't assume it is the owner/);
    });

    it("nobody is \"moi\" when the profile doesn't say who the owner is", async () => {
      const { profile } = await getJson("/api/profile");
      await putProfile({ ...profile, me: "" });
      try {
        await genOne("P1/L0/001", { perPhotoPeople: { "P1/L0/001": ["Remy"] }, perPhotoNames: { "P1/L0/001": true } });
        const { text, system } = mock.calls.at(-1);
        assert.match(text, /^Personnes sur la photo : Remy$/m);
        assert.match(system, /Le propriétaire n'est pas sur la photo/);
      } finally {
        await putProfile(profile);
      }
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

  describe("people in the caption", () => {
    const P1 = "N1/L0/001"; // its own photo: the choice stays in the draft
    let saved;
    const gen = async (captions, extra = {}) => {
      mock.queue.push(...captions.map((c) => reply(JSON.stringify(typeof c === "string" ? { caption: c } : c))));
      const before = mock.calls.length;
      const events = await generate({
        ids: [P1], globalContext: "", includeMeta: false, style: "short", lang: "fr", tones: ["funny"], perPhoto: {},
        perPhotoPeople: { [P1]: ["Remy", "Julie", "Basile Dupont"] }, ...extra,
      });
      assert.equal(mock.queue.length, 0, "every scripted answer is used");
      return { ...events[0], calls: mock.calls.length - before, sent: mock.calls.at(-1) };
    };
    const NEVER = /^La légende ne doit pas dire qu'il y a des personnes sur la photo\. Cette règle passe avant le ton, le contexte et les légendes réécrites\./m;
    const MAY = /^Tu peux parler des personnes indiquées et les nommer, si c'est naturel : glisse les prénoms dans la phrase\. Ne commence jamais par la liste des présents/m;

    before(async () => {
      ({ profile: saved } = await getJson("/api/profile"));
      await fetch(base + "/api/profile", { ...post({ ...saved, me: "Remy", relations: [{ name: "Julie", label: "ma sœur" }] }), method: "PUT" });
      fs.writeFileSync(path.join(tmp, "selection.json"), JSON.stringify([{ id: P1, filename: "N1.HEIC", description: null, date: null, location: null }]));
      await postJson("/api/selection", {});
    });
    after(async () => {
      fs.rmSync(path.join(tmp, "selection.json"), { force: true });
      await fetch(base + "/api/profile", { ...post(saved), method: "PUT" });
      await postJson("/api/selection", {});
    });

    it("unchecked by default: names are sent as context, with the rule not to mention anyone", async () => {
      // Nothing in the prompt may invite Claude to write about the people, or about the owner as one of them
      const INVITES = /utilise-le plutôt que le prénom|par leur prénom|parle donc d'elles|Moi, avec|première personne/;
      for (const names of [["Remy", "Julie", "Basile Dupont"], ["Julie"], []]) {
        const { draft, sent, calls } = await gen(["Une licorne, bien visible"], { perPhotoPeople: { [P1]: names }, tones: ["obvious"] });
        assert.deepEqual([draft.names, calls], [false, 1]);
        assert.match(sent.system, NEVER);
        assert.match(sent.system, /aucun lien \(« ma sœur »\), aucun pronom .* aucun groupe ni nombre .* pas de « moi » sur l'image/);
        assert.doesNotMatch(sent.system, MAY);
        assert.doesNotMatch(sent.system, INVITES);
      }
      const { sent } = await gen(["Une licorne"]);
      assert.match(sent.text, /^Personnes sur la photo : Remy \(c'est le propriétaire : « moi »\), Julie \(« ma sœur » pour le propriétaire\), Basile Dupont$/m);
      const en = (await gen(["A unicorn"], { lang: "en", tones: ["obvious"] })).sent.system;
      assert.match(en, /^The caption must not mention that there are people in the photo\..*no "me" in the picture/m);
      assert.doesNotMatch(en, /rather than the name|by name or relation|Me, in sunglasses|first person/);
    });

    it("unchecked: a caption with a listed name or relation is asked for again, then refused", async () => {
      const ok = await gen(["Remy, Julie et Basile. Devant la mer.", "La mer, rien que la mer"]);
      assert.deepEqual([ok.calls, ok.draft.caption], [2, "La mer, rien que la mer"]);
      const ko = await gen(["BASILE, encore", "Ma sœur devant la mer"]);
      assert.deepEqual([ko.calls, ko.type, ko.message], [2, "error", "the caption mentioned someone (ma sœur), even after a retry"]);
      assert.equal(draftOf((await getJson("/api/photos")).photos, P1).caption, "La mer, rien que la mer", "the earlier caption stays");
    });

    it("unchecked: ordinary words and longer names are not mistaken for a name", async () => {
      const rose = await gen(["Un ciel rose sur Juliette-les-Bains"], { perPhotoPeople: { [P1]: ["Rose", "Juli"] } });
      assert.equal(rose.calls, 1);
    });

    it("checked: names may be woven into the sentence, and the choice is stored", async () => {
      const { draft, sent, calls } = await gen(["Quand Julie et Basile choisissent la plage"], { perPhotoNames: { [P1]: true } });
      assert.deepEqual([calls, draft.names, draft.caption], [1, true, "Quand Julie et Basile choisissent la plage"]);
      assert.match(sent.system, MAY);
      assert.doesNotMatch(sent.system, NEVER);
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, "drafts.json"), "utf8"))[P1].names, true);
      // Kept by later generations that don't say otherwise
      assert.equal((await gen(["Julie a gagné"], { tones: ["tender"] })).draft.names, true);
      assert.match((await gen(["Julie won"], { lang: "en" })).sent.system, /^You may mention the people listed and name them.*Never open with a list of who is there/m);
    });

    it("toggling rewrites the caption only: the lines, their order and their checkboxes stay", async () => {
      const first = await gen([{ caption: "Avant", fun_fact: "Un fait.", food_name: "Socca", extras: [{ emoji: "🎬", text: "Un film" }] }], { perPhotoNames: { [P1]: false } });
      const [, fact, recipe, extra] = first.draft.caption.split("\n");
      // One line unchecked, the others moved and edited by the user
      const { draft: edited } = await postJson("/api/draft", { id: P1, caption: `Avant\n${extra}\n${fact.replace("Un fait.", "Mon fait.")}`, status: "approved" });
      const requests = wiki.requests.length;
      const on = await gen(["Julie en vacances"], { perPhotoNames: { [P1]: true }, onlyCaption: true, lang: "en" });
      assert.equal(on.draft.caption, "Julie en vacances\n🎬 Un film\n🧐 Mon fait.");
      assert.deepEqual(on.draft.lines, edited.lines);
      assert.deepEqual([on.draft.names, on.draft.status, on.draft.generatedCaption], [true, "draft", "Julie en vacances"]);
      assert.deepEqual(Object.keys(on.sent.format.schema.properties), ["caption"], "the other fields aren't asked for");
      assert.match(on.sent.system, MAY, "in the draft's language, like its lines");
      assert.equal(wiki.requests.length, requests);
      const off = await gen(["Les vacances"], { perPhotoNames: { [P1]: false }, onlyCaption: true });
      assert.equal(off.draft.caption, "Les vacances\n🎬 Un film\n🧐 Mon fait.");
      assert.match(off.sent.system, NEVER);
      assert.ok(recipe.startsWith("🍽️ Socca") && !off.draft.caption.includes("Socca"), "an unchecked line stays out");
    });
  });

  describe("date in the caption", () => {
    const D1 = "T1/L0/001";
    const NO_DATE = "T2/L0/001";
    const gen = async (captions, extra = {}, id = D1) => {
      mock.queue.push(...captions.map((c) => reply(JSON.stringify(typeof c === "string" ? { caption: c } : c))));
      const before = mock.calls.length;
      const events = await generate({ ids: [id], globalContext: "", includeMeta: true, style: "short", lang: "fr", tones: ["funny"], perPhoto: {}, ...extra });
      assert.equal(mock.queue.length, 0, "every scripted answer is used");
      return { ...events[0], calls: mock.calls.length - before, sent: mock.calls.at(-1) };
    };
    const NEVER = /^La légende ne doit pas donner la date de la photo : ni jour, ni jour de la semaine, ni mois, ni année/m;
    const SAY = /^Dis quand la photo a été prise, à l'intérieur de la phrase.*« un 4 juin », « un dimanche de juin », « été 2026 ».*n'en invente jamais une/m;
    const on = { perPhotoShowDate: { [D1]: true } };
    const off = { perPhotoShowDate: { [D1]: false } };
    const load = async (date) => {
      const photo = (id, d) => ({ id, filename: `${id.slice(0, 2)}.HEIC`, description: null, date: d, location: { lat: 0, lon: -30 } });
      fs.writeFileSync(path.join(tmp, "selection.json"), JSON.stringify([photo(D1, date), photo(NO_DATE, null)]));
      await postJson("/api/selection", {});
    };

    before(() => load("2026-06-14T12:00:00.000Z")); // a Sunday
    after(async () => {
      fs.rmSync(path.join(tmp, "selection.json"), { force: true });
      await postJson("/api/selection", {});
    });

    it("unchecked by default: the date is sent as context, with the rule not to write it", async () => {
      const { draft, sent, calls } = await gen(["Ça sent l'été"]);
      assert.deepEqual([draft.showDate, calls], [false, 1]);
      assert.match(sent.text, /^Date de prise de vue : 14 juin 2026$/m);
      assert.match(sent.system, NEVER);
      assert.doesNotMatch(sent.system, SAY);
      assert.match((await gen(["Smells like summer"], { lang: "en" })).sent.system, /^The caption must not give the date of the photo/m);
    });

    it("unchecked: a caption with the photo's month or year is asked for again, then refused", async () => {
      for (const dated of ["Un dimanche de juin à la plage", "Été 2026, déjà", "Plage du 14/06"]) {
        const ok = await gen([dated, "La plage, enfin"]);
        assert.deepEqual([ok.calls, ok.draft.caption], [2, "La plage, enfin"], dated);
      }
      const ko = await gen(["Juin à la plage", "Un 14 juin parfait"]);
      assert.deepEqual([ko.type, ko.message], ["error", "the caption gave the date (juin), even after a retry"]);
      assert.equal(draftOf((await getJson("/api/photos")).photos, D1).caption, "La plage, enfin", "the earlier caption stays");
    });

    it("unchecked: other numbers, the fun fact, and words from the owner are not mistaken for the date", async () => {
      const fact = await gen([{ caption: "Plus de 20260 vagues", fun_fact: "Ouvert en juin 2026." }]);
      assert.deepEqual([fact.calls, fact.draft.lines[2].text], [1, "Ouvert en juin 2026."]);
      assert.equal((await gen(["Le festival Juin en fête"], { globalContext: "Festival Juin en fête" })).calls, 1);
      await load("2026-03-08T12:00:00.000Z");
      assert.equal((await gen(["Une photo de la planète Mars"])).calls, 1);
      assert.equal((await gen(["Un 8 mars de rêve", "Un rêve"])).calls, 2);
      await load("2026-05-08T12:00:00.000Z");
      assert.equal((await gen(["May the sea be with you"], { lang: "en" })).calls, 1);
      await load("2026-06-14T12:00:00.000Z");
    });

    it("checked: Claude gets the date with its day, and weaves it in; the choice is stored", async () => {
      const { draft, sent, calls } = await gen(["Un dimanche de juin comme on les aime"], on);
      assert.deepEqual([calls, draft.showDate, draft.caption], [1, true, "Un dimanche de juin comme on les aime"]);
      assert.match(sent.text, /^Date de prise de vue : dimanche 14 juin 2026$/m);
      assert.match(sent.system, SAY);
      assert.doesNotMatch(sent.system, NEVER);
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, "drafts.json"), "utf8"))[D1].showDate, true);
      // Kept by later generations that don't say otherwise
      const en = await gen(["One Sunday in June"], { lang: "en" });
      assert.equal(en.draft.showDate, true);
      assert.match(en.sent.text, /^Date taken : Sunday, June 14, 2026$/m);
      assert.match(en.sent.system, /^Say when the photo was taken, inside the caption sentence/m);
    });

    it("checked with metadata off: the date is sent, not the position", async () => {
      const { sent } = await gen(["Un 14 juin"], { ...on, includeMeta: false });
      assert.match(sent.text, /dimanche 14 juin 2026/);
      assert.doesNotMatch(sent.text, /GPS/);
      assert.doesNotMatch((await gen(["La plage"], { ...off, includeMeta: false })).sent.text, /juin/);
    });

    it("a photo without a date never gets one", async () => {
      const { sent, draft } = await gen(["La plage"], { perPhotoShowDate: { [NO_DATE]: true } }, NO_DATE);
      assert.equal(draft.caption, "La plage");
      assert.match(sent.system, NEVER);
      assert.doesNotMatch(sent.system, SAY);
      assert.doesNotMatch(sent.text, /Date de prise de vue/);
    });

    it("toggling rewrites the caption only, and doesn't change the People choice", async () => {
      const first = await gen([{ caption: "Avant", fun_fact: "Un fait." }], { ...off, perPhotoNames: { [D1]: true } });
      const checked = await gen(["Un dimanche de juin"], { ...on, onlyCaption: true });
      assert.equal(checked.draft.caption, "Un dimanche de juin\n🧐 Un fait.");
      assert.deepEqual(checked.draft.lines, first.draft.lines);
      assert.deepEqual([checked.draft.showDate, checked.draft.names], [true, true]);
      assert.deepEqual(Object.keys(checked.sent.format.schema.properties), ["caption"]);
      const people = await gen(["Toujours en juin"], { perPhotoNames: { [D1]: false }, onlyCaption: true });
      assert.deepEqual([people.draft.showDate, people.draft.names], [true, false], "nor does People change the date");
      const unchecked = await gen(["La plage"], { ...off, onlyCaption: true });
      assert.deepEqual([unchecked.draft.caption, unchecked.draft.showDate], ["La plage\n🧐 Un fait.", false]);
      assert.match(unchecked.sent.system, NEVER);
    });
  });

  describe("place from Photos (Apple)", () => {
    const MAPS = "https://www.google.com/maps/search/?api=1&query=";
    const id = (uuid) => `${uuid}/L0/001`;
    const turnOn = async (readPhotosPeople) => fetch(base + "/api/profile", { ...post({ readPhotosPeople, me: "", relations: [] }), method: "PUT" });
    // Every photo is in Paris for OpenStreetMap: shows which of the two was used
    const load = async (location = { lat: 48.858, lon: 2.349 }) => {
      fs.writeFileSync(
        path.join(tmp, "selection.json"),
        JSON.stringify(Object.keys(PHOTOS_PLACES).map((uuid) => ({ id: id(uuid), filename: `${uuid}.HEIC`, description: null, date: null, location }))),
      );
      return postJson("/api/selection", {});
    };
    const gen = async (uuid, fields = {}, extra = {}) => {
      mock.queue.push(reply(JSON.stringify({ caption: "Une légende", ...fields })));
      const before = geo.requests.length;
      const events = await generate({ ids: [id(uuid)], globalContext: "", includeMeta: true, style: "short", lang: "fr", tones: ["funny"], perPhoto: {}, ...extra });
      const { draft } = events[0];
      const place = draft.lines.find((l) => l.kind === "place");
      return { place, draft, asked: geo.requests.length - before, call: mock.calls.at(-1) };
    };

    before(async () => {
      await turnOn(true);
      await load();
    });
    after(async () => {
      fs.rmSync(path.join(tmp, "selection.json"), { force: true });
      await turnOn(true);
    });

    it("uses the named place and city, unchecked, and doesn't ask OpenStreetMap", async () => {
      const before = sha(photosDb());
      const { place, asked, call } = await gen("A1");
      assert.deepEqual([place.text, place.url, place.on], ["Palace of the Popes, Avignon", `${MAPS}Palace%20of%20the%20Popes%2C%20Avignon`, false]);
      assert.equal(asked, 0);
      assert.match(call.text, /^Lieu d'après Photos \(le nom peut être dans une autre langue\) : Palace of the Popes, Avignon, France$/m);
      assert.equal(sha(photosDb()), before, "the library database is not modified");
    });

    it("shows the well-known name Claude gives in the caption's language", async () => {
      const { place, call } = await gen("A1", { place_name: "Palais des papes, Avignon" });
      assert.deepEqual([place.text, place.url, place.on], ["Palais des papes, Avignon", `${MAPS}Palais%20des%20papes%2C%20Avignon`, false]);
      assert.ok(call.format.schema.required.includes("place_name"));
      assert.match(call.system, /Toujours le même lieu, jamais un autre\. S'il n'a pas de nom français bien connu, laisse vide\./);
      const en = await gen("A1", { place_name: "" }, { lang: "en" });
      assert.equal(en.place.text, "Palace of the Popes, Avignon");
      assert.match(en.call.system, /If it has no well-known English name, leave it empty\./);
      assert.equal((await gen("A1", { place_name: "Voir https://example.com" })).place.text, "Palace of the Popes, Avignon", "links are refused");
    });

    it("a landmark recognized by Claude comes first, checked", async () => {
      const { place } = await gen("A1", { landmark_name: "Palais des papes", landmark_city: "Avignon", place_name: "Autre, Avignon" });
      assert.deepEqual([place.text, place.on], ["Palais des papes", true]);
    });

    it("neighbourhood, then city; at home the city only; never a street or a number", async () => {
      const expected = { A2: "Vieux Nice, Nice", A3: "Gordes", A4: "Lyon", A8: "La Croix-Rousse, Lyon", A10: "Lyon" };
      for (const [uuid, text] of Object.entries(expected)) {
        const { place, draft, asked, call } = await gen(uuid);
        assert.equal(place.text, text);
        assert.equal(asked, 0);
        const sent = call.text + JSON.stringify(draft);
        assert.ok(!/Cachée|Voisine|Secret|Privée|\b(?:28|12) /.test(sent), `no address for ${uuid}`);
        assert.ok(!/Résidence|Mon Quartier/.test(sent), "nothing about the home but its city");
      }
      const list = JSON.stringify((await getJson("/api/photos")).photos.map(({ draft, ...p }) => p));
      assert.ok(!/Popes|Cachée|Privée/.test(list), "places are not sent to the page with the photos");
    });

    it("keeps a public place given as the street, without its number; never at home", async () => {
      const expected = { B1: "Place des Exemples, Dijon", B2: "Quai des Essais, Lyon", B3: "Place du 8 Mai 1945, Lyon", B4: "Lyon", B5: "Lyon" };
      for (const [uuid, text] of Object.entries(expected)) {
        const { place, draft, asked, call } = await gen(uuid);
        assert.deepEqual([place.text, place.on, asked], [text, false, 0], uuid);
        assert.ok(!/Privée|Rue de la Place|\b(?:12|3|4) (?:bis|Place|Rue|Quai)/.test(call.text + JSON.stringify(draft)), `no address for ${uuid}`);
      }
      const { place, asked } = await gen("B6");
      assert.deepEqual([place.text, asked], ["", 0], "home without a city: nothing, and OpenStreetMap isn't asked");
    });

    it("an ordinary street named by Claude is not used", async () => {
      assert.equal((await gen("A3", { landmark_name: "Chemin Secret", landmark_city: "Gordes" })).place.text, "Gordes");
    });

    it("asks OpenStreetMap when Photos has no place, an outdated one, damaged data, or only a country", async () => {
      for (const uuid of ["A5", "A6", "A7", "A9"]) {
        const { place, call } = await gen(uuid);
        assert.equal(place.text, "Tour Saint-Jacques, Paris", uuid);
        assert.match(call.text, /^Lieu d'après le GPS/m);
        assert.ok(!call.format.schema.required.includes("place_name"));
      }
      assert.equal(geo.requests.filter((r) => r.params.lat === "48.858000").length, 1, "once: then from the cache");
    });

    it("no place when metadata is off or the photo has no position", async () => {
      const off = await gen("A1", {}, { includeMeta: false });
      assert.equal(off.place.text, "");
      assert.ok(!off.call.text.includes("Avignon"));
      await load(null);
      assert.equal((await gen("A1")).place.text, "");
      await load();
    });

    it("↻ also tells Claude the place from Photos", async () => {
      await gen("A1", { fun_fact: "Un fait." });
      const before = geo.requests.length;
      mock.queue.push(reply(JSON.stringify({ fun_fact: "Un autre fait." })));
      await postJson("/api/line", { id: id("A1"), index: 2, includeMeta: true, globalContext: "" });
      assert.match(mock.calls.at(-1).text, /^Lieu d'après Photos .* : Palace of the Popes, Avignon, France$/m);
      assert.equal(geo.requests.length, before);
    });

    it("reads nothing when the option is off", async () => {
      await turnOn(false);
      await load();
      const { place, call } = await gen("A1");
      assert.equal(place.text, "Tour Saint-Jacques, Paris");
      assert.ok(!call.text.includes("Popes"));
      await turnOn(true);
    });

    it("says so when the format isn't recognized, keeps the names, and uses OpenStreetMap", async () => {
      const db = photosDb();
      const changes = {
        "column missing": "ALTER TABLE ZADDITIONALASSETATTRIBUTES RENAME COLUMN ZREVERSELOCATIONDATA TO ZOTHER",
        "every entry unreadable": "UPDATE ZADDITIONALASSETATTRIBUTES SET ZREVERSELOCATIONDATA = x'00', ZREVERSELOCATIONDATAISVALID = 1",
      };
      for (const [name, sql] of Object.entries(changes)) {
        fs.copyFileSync(db, `${db}.away`);
        const odd = new DatabaseSync(db);
        odd.exec(sql);
        odd.close();
        try {
          const body = await load();
          assert.equal(body.people.source, "photos", name);
          assert.match(body.people.placesMessage, /places can't be read from it\. OpenStreetMap is used instead/, name);
          assert.equal((await gen("A1")).place.text, "Tour Saint-Jacques, Paris", name);
        } finally {
          fs.rmSync(db);
          fs.renameSync(`${db}.away`, db);
        }
      }
      assert.equal((await load()).people.placesMessage, undefined);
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
      assert.deepEqual(cache["43.7314,7.4201,fr"], { name: "Place du Palais, Monaco-Ville, Monaco", spot: "Place du Palais, Monaco", city: "Monaco" });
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

    it("uses the place typed in the 📍 line instead of GPS, and keeps it for later generations", async () => {
      const before = geo.requests.length;
      await postJson("/api/draft", { id: G1, caption: "Ma légende\n📍 Rocher   de Monaco" });
      assert.deepEqual([(await draft(G1)).place, (await draft(G1)).placeSource], ["Rocher de Monaco", "owner"]);
      for (let i = 0; i < 2; i++) {
        await gen(G1);
        assert.match(mock.calls.at(-1).text, /^Lieu indiqué par le propriétaire : Rocher de Monaco$/m);
        assert.ok(!mock.calls.at(-1).text.includes("Place du Palais"));
        assert.match((await draft(G1)).caption, /^Test caption \d+\.\n📍 Rocher   de Monaco : https:/);
      }
      assert.equal(geo.requests.length, before, "a typed place never asks OpenStreetMap");
    });
  });

  describe("landmarks nearby (OpenStreetMap, through Photon)", () => {
    const id = (uuid) => `${uuid}/L0/001`;
    const SQUARE = { lat: 44.212, lon: 4.3348 };
    const LIST =
      "Lieux connus à proximité, du plus proche au plus éloigné (pas forcément sur la photo) : " +
      "Fontaine des Dragons (œuvre d'art, fontaine, 4 m) ; Musée Un (musée, 22 m) ; Parc Deux (parc, 33 m) ; Monument Trois (monument, 44 m) ; Vue Quatre (point de vue, 55 m) ; Pont Proche (pont, 197 m)";
    const load = async (list) => {
      fs.writeFileSync(
        path.join(tmp, "selection.json"),
        JSON.stringify(list.map(([uuid, location]) => ({ id: id(uuid), filename: `${uuid}.HEIC`, description: null, date: null, location }))),
      );
      await postJson("/api/selection", {});
    };
    const gen = async (uuid, fields = {}, extra = {}) => {
      mock.queue.push(reply(JSON.stringify({ caption: "Une légende", ...fields })));
      const before = near.requests.length;
      const [{ draft }] = await generate({ ids: [id(uuid)], globalContext: "", includeMeta: true, style: "short", lang: "fr", tones: ["funny"], ...extra });
      return { draft, place: draft.lines.find((l) => l.kind === "place"), requests: near.requests.slice(before), call: mock.calls.at(-1) };
    };

    before(async () => {
      near.places["44.2120,4.3348"] = [
        ["Trop Loin", "tourism=attraction", 44.213072, 4.3348],
        ["Pont Proche", "man_made=bridge", 44.213772, 4.3348],
        ["Pont Trop Loin", "man_made=bridge", 44.215772, 4.3348],
        ["Cinquième", "leisure=garden", 44.2126, 4.3348],
        ["Vue Quatre", "tourism=viewpoint", 44.212495, 4.3348],
        ["Monument Trois", "historic=memorial", 44.212396, 4.3348],
        ["Parc Deux", "leisure=park", 44.212297, 4.3348],
        ["Musée  Un", "tourism=museum", 44.212198, 4.3348],
        ["Hôtel Privé", "tourism=hotel", 44.212002, 4.3348],
        ["Immeuble Privé", "historic=building", 44.212002, 4.3348],
        ["Fontaine des Dragons", "tourism=artwork", 44.211964, 4.3348],
        ["Fontaine Des Dragons", "amenity=fountain", 44.211964, 4.3348],
      ];
      await load([["B1", SQUARE], ["B4", { lat: 43.7, lon: 4 }], ["N9", null], ["N8", { lat: 44.21, lon: 3.9 }], ["N7", { lat: 43.1, lon: 3.1 }], ["N6", { lat: 43.2, lon: 3.2 }]]);
    });
    after(() => fs.rmSync(path.join(tmp, "selection.json"), { force: true }));

    it("sends Claude the 5 closest, and proposes the one it recognizes, checked", async () => {
      const { place, requests, call } = await gen("B1", { landmark_name: "Fontaine des Dragons", landmark_city: "Dijon" });
      assert.ok(call.text.split("\n").includes(LIST), call.text);
      assert.match(call.text, /^Lieu d'après Photos .* : Place des Exemples, Dijon, France$/m);
      assert.match(call.system, /que si l'image le montre clairement/);
      assert.match(call.system, /Être le plus proche ne suffit pas/);
      assert.deepEqual([place.text, place.on], ["Fontaine des Dragons", true]);
      assert.match(place.url, /query=Fontaine%20des%20Dragons%2C%20Dijon$/);
      assert.deepEqual(requests.map((q) => [q.params.get("radius"), q.params.getAll("osm_tag").includes("man_made:bridge")]), [["0.1", false], ["0.3", true]], "bridges from farther away");
      const [{ path: asked, params, ua }] = requests;
      assert.deepEqual([asked, params.get("lat"), params.get("lon"), params.get("radius"), params.get("lang")], ["/reverse", "44.2120", "4.3348", "0.1", "fr"], "position rounded to ~10 m");
      assert.ok(params.getAll("osm_tag").includes("amenity:fountain") && !params.getAll("osm_tag").some((t) => /hotel|building/.test(t)));
      assert.equal(ua, "Captionist/0.1");
    });

    it("falls back to the square, unchecked, when Claude isn't sure; answers are cached", async () => {
      const { place, requests, call } = await gen("B1");
      assert.deepEqual([place.text, place.on, requests.length], ["Place des Exemples, Dijon", false, 0]);
      assert.ok(call.text.includes(LIST));
      assert.ok(JSON.parse(fs.readFileSync(path.join(tmp, "landmarks.json"), "utf8"))["44.2120,4.3348,fr"]);
    });

    it("is written in English for an English caption", async () => {
      const { call } = await gen("B1", {}, { lang: "en" });
      assert.match(call.text, /^Landmarks nearby, closest first \(not necessarily in the photo\) : Fontaine des Dragons \(artwork, fountain, 4 m\) ;/m);
      assert.match(call.system, /Being the closest is not enough/);
    });

    it("↻ on 📍 gets them too", async () => {
      await gen("B1");
      mock.queue.push(reply(JSON.stringify({ landmark_name: "Fontaine des Dragons", landmark_city: "Dijon" })));
      const { draft } = await postJson("/api/line", { id: id("B1"), index: 0, includeMeta: true, globalContext: "" });
      assert.ok(mock.calls.at(-1).text.includes(LIST));
      assert.equal(draft.lines[0].text, "Fontaine des Dragons");
    });

    it("asks nothing at home, without metadata or a position, or for a place typed by the owner", async () => {
      assert.equal((await gen("B4")).requests.length, 0, "home");
      assert.equal((await gen("N9")).requests.length, 0, "no position");
      const off = await gen("N8", {}, { includeMeta: false });
      assert.equal(off.requests.length, 0, "metadata off");
      assert.ok(!/proximité/.test(off.call.text + off.call.system));
      await postJson("/api/draft", { id: id("N8"), caption: "Ma légende\n📍 Mon lieu" });
      assert.equal((await gen("N8")).requests.length, 0, "typed place");
    });

    it("captions without them when the service fails, leaves it alone for a moment, then asks again", async () => {
      near.fail = true;
      try {
        const { draft, requests, call } = await gen("N7");
        assert.equal(draft.generatedCaption, "Une légende");
        assert.equal(requests.length, 1);
        assert.ok(!/proximité/.test(call.text + call.system), "no list, no rule");
        assert.equal((await gen("N6")).requests.length, 0, "paused");
      } finally {
        near.fail = false;
      }
      await new Promise((r) => setTimeout(r, 600));
      assert.equal((await gen("N7")).requests.length, 2, "errors are not cached");
      assert.equal((await gen("N7")).requests.length, 0, "nothing there: cached");
    });

    it("OpenStreetMap's nearest street also gives the public place, and an older cached answer is asked again", async () => {
      const file = path.join(tmp, "places.json");
      await load([["N5", { lat: 44.21, lon: 4.33 }]]);
      const { place, call } = await gen("N5");
      assert.deepEqual([place.text, place.on], ["Place des Exemples, Dijon", false]);
      assert.ok(!/Rue la plus proche|\b2\b Place/.test(call.text));
      assert.equal(JSON.parse(fs.readFileSync(file, "utf8"))["44.2100,4.3300,fr"].road, undefined);
    });
  });

  describe("lines under the caption", () => {
    const CANNES = "L1/L0/001";
    const NO_GPS = "L2/L0/001";
    const NICE = "L3/L0/001";
    const REFRESHED = "L4/L0/001"; // same place
    const PLAIN = "L5/L0/001";
    const MAPS = "https://www.google.com/maps/search/?api=1&query=";
    const empty = { caption: "Une légende", landmark_name: "", landmark_city: "", fun_fact: "", wiki_title: "", wiki_lang: "fr", food_name: "", extras: [] };
    const gen = async (id, fields, extra = {}) => {
      mock.queue.push(reply(JSON.stringify({ ...empty, ...fields })));
      const events = await generate({ ids: [id], globalContext: "", includeMeta: true, style: "short", lang: "fr", tones: ["funny"], perPhoto: {}, ...extra });
      assert.equal(events[0].type, "draft", events[0].message);
      const { caption, lines } = events[0].draft;
      assert.deepEqual(lines.slice(0, 5).map((l) => l.kind), ["place", "art", "fact", "wiki", "recipe"], "always there");
      assert.ok(lines.every((l) => filled(l) || !l.on), "an empty line is never checked");
      assert.equal(caption, ["Une légende", ...text(lines.filter((l) => l.on))].join("\n"), "checked lines are in the text");
      return lines.filter(filled);
    };
    const filled = (l) => Boolean(l.text || l.url);
    // Where each line is in a draft; extras come after
    const [PLACE, ART, FACT, WIKI, RECIPE, EXTRA] = [0, 1, 2, 3, 4, 5];
    const text = (lines) => lines.map((l) => `${l.emoji} ${[l.text, l.url].filter(Boolean).join(" : ")}`);
    const save = async (id, caption) => (await postJson("/api/draft", { id, caption })).draft;
    const draft = async (id) => draftOf((await getJson("/api/photos")).photos, id);

    before(async () => {
      const photo = (id, location) => ({ id, filename: `${id.slice(0, 2)}.HEIC`, description: null, date: null, location });
      fs.writeFileSync(path.join(tmp, "selection.json"), JSON.stringify([photo(CANNES, { lat: 43.55131, lon: 7.01749 }), photo(NO_GPS, null), photo(NICE, { lat: 43.69541, lon: 7.27981 }), photo(REFRESHED, { lat: 43.69541, lon: 7.27981 }), photo(PLAIN, null)]));
      assert.equal((await fetch(base + "/api/selection", post({}))).status, 200);
    });
    after(() => fs.rmSync(path.join(tmp, "selection.json"), { force: true }));

    it("tells Claude to leave out what it isn't sure of, and never to write URLs", async () => {
      await gen(CANNES, {});
      assert.match(mock.calls.at(-1).system, /ne remplis un champ que si tu es sûr de toi/);
      assert.match(mock.calls.at(-1).system, /N'écris jamais d'URL/);
      await gen(CANNES, {}, { lang: "en" });
      assert.match(mock.calls.at(-1).system, /fill one in only when you are sure/);
      assert.match(mock.calls.at(-1).system, /Never write a URL/);
    });

    it("landmark: Maps searches its name and city, and Wikipedia is that landmark's page", async () => {
      const lines = await gen(CANNES, {
        landmark_name: "Palais des Festivals", landmark_city: "Cannes", wiki_title: "Palais des Festivals",
        fun_fact: "Il accueille le Festival de Cannes.", food_name: "Socca", extras: [{ emoji: "🎬", text: "Festival en mai" }],
      });
      assert.deepEqual(text(lines), [
        `📍 Palais des Festivals : ${MAPS}Palais%20des%20Festivals%2C%20Cannes`,
        "🧐 Il accueille le Festival de Cannes.",
        "📜 https://fr.wikipedia.org/wiki/Palais_des_festivals_et_des_congr%C3%A8s_de_Cannes",
        "🍽️ Socca : https://www.google.com/search?q=recette%20Socca",
        "🎬 Festival en mai",
      ]);
      assert.ok(lines.every((l) => l.on), "checked by default");
    });

    it("landmark without a Wikipedia title: looks up the landmark's own name", async () => {
      const lines = await gen(NO_GPS, { landmark_name: "Palais des Festivals", landmark_city: "Cannes" });
      assert.equal(lines.length, 2, "a landmark needs no GPS");
      assert.match(lines[1].url, /Palais_des_festivals_et_des_congr%C3%A8s_de_Cannes$/);
    });

    it("never links a landmark to a similar page about another city", async () => {
      const lines = await gen(NO_GPS, { landmark_name: "Palais des Festivals", landmark_city: "Biarritz", wiki_title: "Palais des Festivals" });
      assert.deepEqual(lines.map((l) => l.emoji), ["📍"]);
    });

    it("no landmark: nearest named place, or the neighbourhood rather than the street; searched by name, unchecked", async () => {
      const nice = await gen(NICE, { fun_fact: "Un fait." });
      assert.deepEqual(text(nice), [`📍 Cascade du château, Nice : ${MAPS}Cascade%20du%20ch%C3%A2teau%2C%20Nice`, "🧐 Un fait."]);
      assert.deepEqual(nice.map((l) => l.on), [false, true]);
      assert.match(mock.calls.at(-1).text, /^Rue la plus proche \(ne la nomme que si elle est très connue\) : Rue Cachée$/m);
      const cannes = await gen(CANNES, {});
      assert.deepEqual(text(cannes), [`📍 La Croisette, Cannes : ${MAPS}La%20Croisette%2C%20Cannes`]);
      assert.ok(!JSON.stringify([nice, cannes]).match(/43\.|7\.\d|Rue Cachée/), "no position, no street");
    });

    it("a famous street is named if it has a Wikipedia page, but stays unchecked; another street is not", async () => {
      const famous = await gen(CANNES, { landmark_name: "Boulevard de la Croisette", landmark_city: "Cannes" });
      assert.deepEqual(famous.map((l) => [l.emoji, l.text, l.on]), [["📍", "Boulevard de la Croisette", false], ["📜", "", true]]);
      const ordinary = await gen(NICE, { landmark_name: "Rue cachée", landmark_city: "Nice" });
      assert.deepEqual(ordinary.map((l) => l.text), ["Cascade du château, Nice"]);
    });

    it("no GPS, metadata off, no food: no such lines", async () => {
      assert.deepEqual(await gen(NO_GPS, {}), []);
      assert.deepEqual(await gen(CANNES, {}, { includeMeta: false }), []);
    });

    it("recipe search in the caption's language", async () => {
      assert.deepEqual(text(await gen(NO_GPS, { food_name: "Mac & cheese" }, { lang: "en" })), [
        "🍽️ Mac & cheese : https://www.google.com/search?q=Mac%20%26%20cheese%20recipe",
      ]);
    });

    it("Wikipedia: caption language first, then English, and no line if missing, ambiguous or down", async () => {
      const url = async (wiki_title, wiki_lang = "fr") => (await gen(NO_GPS, { wiki_title, wiki_lang }))[0]?.url;
      assert.equal(await url("Socca"), "https://fr.wikipedia.org/wiki/Socca");
      assert.equal(await url("Bocca della Verità"), "https://en.wikipedia.org/wiki/Bocca_della_Verit%C3%A0");
      assert.equal(await url("Eiffel Tower", "en"), "https://fr.wikipedia.org/wiki/Tour_Eiffel", "English title, French page");
      wiki.requests.length = 0;
      assert.equal(await url("Page Inventée"), undefined);
      assert.deepEqual(wiki.requests, ["fr:Page Inventée", "en:Page Inventée"]);
      assert.equal(await url("Mercure"), undefined, "disambiguation page");
      wiki.fail = true;
      try {
        assert.equal(await url("Pissaladière"), undefined);
      } finally {
        wiki.fail = false;
      }
      wiki.requests.length = 0;
      await url("Socca");
      assert.deepEqual(wiki.requests, [], "pages already checked are not asked again");
    });

    it("drops links written by Claude, look-alike extras, and more than 2 extras", async () => {
      const lines = await gen(NO_GPS, {
        fun_fact: "Voir https://example.com", food_name: "www.recettes.fr", wiki_title: "https://fr.wikipedia.org/wiki/Socca",
        extras: [
          { emoji: "🎵", text: "example.com/chanson" },
          { emoji: "📍", text: "Un lieu inventé" },
          { emoji: "x", text: "Sans emoji" },
          { emoji: "🌡️", text: "Un" }, { emoji: "🎵", text: "Deux" }, { emoji: "🐕", text: "Trois" },
        ],
      });
      assert.deepEqual(text(lines), ["🌡️ Un", "🎵 Deux"]);
    });

    const recipe = "🍽️ Socca : https://www.google.com/search?q=recette%20Socca";

    it("writes the caption text as is, and works out the checked lines from it", async () => {
      await gen(NO_GPS, { fun_fact: "Un fait.", food_name: "Socca" });
      const calls = mock.calls.length;
      const on = (d) => [d.lines[FACT].on, d.lines[RECIPE].on];
      assert.deepEqual(on(await save(NO_GPS, `Une légende\n${recipe}`)), [false, true]);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, "drafts.json"), "utf8"))[NO_GPS].lines.map((l) => l.on), [false, false, false, false, true]);

      const mine = `  Ma légende\n\n${recipe}\n🧐 Un fait, ❤️ à moi.\n#perso `;
      await postJson("/api/draft", { id: NO_GPS, status: "approved" });
      const edited = await save(NO_GPS, mine);
      assert.deepEqual(on(edited), [true, true]);
      assert.equal(edited.lines[FACT].text, "Un fait, ❤️ à moi.", "the user's version is kept");
      await postJson("/api/commit", { ids: [NO_GPS] });
      assert.deepEqual(readSets().at(-1), { id: NO_GPS, text: mine }, "exactly the text of the box");

      const removed = await save(NO_GPS, "Ma légende");
      assert.equal(removed.status, "approved", "to be written again");
      assert.deepEqual(on(removed), [false, false]);
      assert.equal(removed.lines[FACT].text, "Un fait, ❤️ à moi.");
      assert.equal(mock.calls.length, calls, "no call to Claude");
    });

    it("learns the user's style from the caption only, and sends back only the caption", async () => {
      await postJson("/api/examples/clear", {});
      await gen(NO_GPS, { fun_fact: "Un fait." });
      assert.equal((await postJson("/api/draft", { id: NO_GPS, caption: "Une légende" })).examples, 0, "removing a line is not a rewrite");
      const { examples } = await postJson("/api/draft", { id: NO_GPS, caption: "Tout autre chose\n🧐 Un autre fait." });
      assert.equal(examples, 1);
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, "style-examples.json"), "utf8"))[0].edited, "Tout autre chose");
      await gen(NO_GPS, {}, { feedback: { [NO_GPS]: "plus court" } });
      assert.match(mock.calls.at(-1).text, /^Légende précédente : Tout autre chose\nRetour/m);
      await postJson("/api/examples/clear", {});
    });

    it("📍: a new name gets a new link; a removed link stays removed", async () => {
      await gen(NICE, {});
      const line = (name) => `📍 ${name} : ${MAPS}${encodeURIComponent(name)}`;
      const [old] = (await draft(NICE)).lines;
      // Renamed, with the old link still there
      const renamed = await save(NICE, `Une légende\n📍 Chez Mamie, Nice : ${old.url}`);
      assert.equal(renamed.caption, `Une légende\n${line("Chez Mamie, Nice")}`);
      assert.deepEqual([renamed.place, renamed.placeSource], ["Chez Mamie, Nice", "owner"]);
      assert.equal((await save(NICE, renamed.caption)).caption, renamed.caption, "saving again changes nothing");
      // Link removed
      assert.equal((await save(NICE, "Une légende\n📍 Chez Mamie, Nice")).caption, "Une légende\n📍 Chez Mamie, Nice");
      await gen(NICE, { landmark_name: "Tour Bellanda", landmark_city: "Nice" });
      assert.equal((await draft(NICE)).caption, "Une légende\n📍 Chez Mamie, Nice", "kept as typed when regenerating");
    });

    it("📍: typed by hand on a photo without any place", async () => {
      await gen(NO_GPS, { fun_fact: "Un fait." });
      const d = await save(NO_GPS, "Une légende\n🧐 Un fait.\n📍 Nice");
      assert.equal(d.caption, `Une légende\n🧐 Un fait.\n📍 Nice : ${MAPS}Nice`);
      assert.deepEqual(d.lines.map((l) => [l.kind, l.on]), [["place", true], ["art", false], ["fact", true], ["wiki", false], ["recipe", false]]);
    });

    describe("editing the name of a line", () => {
      const AIX = "L6/L0/001";
      const edit = async (id, index, name, extra = {}) => {
        const before = mock.calls.length;
        const res = await fetch(base + "/api/line/edit", post({ id, index, text: name, includeMeta: true, ...extra }));
        assert.equal(mock.calls.length, before, "Claude isn't asked");
        return { status: res.status, ...(await res.json()) };
      };
      const TORSE = `📍 Parc de la Torse : ${MAPS}Parc%20de%20la%20Torse%2C%20Aix-en-Provence`;
      const JOURDAN = "📜 https://fr.wikipedia.org/wiki/Parc_Jourdan";

      before(async () => {
        const photo = (id, location) => ({ id, filename: `${id.slice(0, 2)}.HEIC`, description: null, date: null, location });
        const all = JSON.parse(fs.readFileSync(path.join(tmp, "selection.json"), "utf8"));
        fs.writeFileSync(path.join(tmp, "selection.json"), JSON.stringify([...all, photo(AIX, { lat: 43.52, lon: 5.46 })]));
        assert.equal((await fetch(base + "/api/selection", post({}))).status, 200);
      });

      it("📍: my name, searched with the photo's city, and added to the caption", async () => {
        const lines = await gen(AIX, { fun_fact: "Un fait.", wiki_title: "Socca" });
        assert.deepEqual([lines[0].text, lines[0].on], ["Aix-en-Provence", false]);
        const r = await edit(AIX, 0, "  Parc de la   Torse ");
        // The page was about another place: out of the text, but still offered
        assert.equal(r.draft.caption, `Une légende\n${TORSE}\n🧐 Un fait.`);
        assert.deepEqual(r.draft.lines.map((l) => [l.kind, l.on, filled(l)]), [["place", true, true], ["art", false, false], ["fact", true, true], ["wiki", false, true], ["recipe", false, false]]);
        assert.equal(r.message, "No Wikipedia page found for this place. The 📜 line was unchecked.");
        const saved = JSON.parse(fs.readFileSync(path.join(tmp, "drafts.json"), "utf8"))[AIX];
        assert.deepEqual([saved.place, saved.placeSource, saved.city], ["Parc de la Torse", "owner", "Aix-en-Provence"]);
      });

      it("📜 follows the place: its own page, checked again", async () => {
        const r = await edit(AIX, 0, "Parc Jourdan");
        assert.equal(r.draft.caption, `Une légende\n📍 Parc Jourdan : ${MAPS}Parc%20Jourdan%2C%20Aix-en-Provence\n🧐 Un fait.\n${JOURDAN}`);
        assert.equal(r.message, undefined);
      });

      it("fills the empty 📜 line", async () => {
        await edit(AIX, 0, "");
        await gen(AIX, { food_name: "Calisson" });
        const r = await edit(AIX, 0, "Parc Jourdan");
        assert.deepEqual(r.draft.lines.map((l) => [l.kind, l.on]), [["place", true], ["art", false], ["fact", false], ["wiki", true], ["recipe", true]]);
        assert.match(r.draft.caption, new RegExp(`\\n${JOURDAN.replace(/[.]/g, "\\.")}\\n🍽️ Calisson`));
      });

      it("no page far from the photo, nor one that isn't about a place", async () => {
        for (const name of ["Parc Lointain", "Le Grand Bleu"]) {
          const r = await edit(AIX, 0, name);
          assert.match(r.message, /^No Wikipedia page found/, name);
          assert.ok(!r.draft.caption.includes("📜"), name);
        }
      });

      it("a town typed by the user isn't completed", async () => {
        assert.match((await edit(AIX, 0, "Parc Borély, Marseille")).draft.caption, /query=Parc%20Bor%C3%A9ly%2C%20Marseille$/m);
        assert.match((await edit(AIX, 0, "Centre d'Aix en Provence")).draft.caption, /query=Centre%20d%27Aix%20en%20Provence$/m);
      });

      it("Wikipedia down: the place is saved, the 📜 line is left as it was", async () => {
        await edit(AIX, 0, "Parc Jourdan");
        wiki.fail = true;
        try {
          const r = await edit(AIX, 0, "Parc Inconnu");
          assert.match(r.message, /couldn't be reached/);
          assert.deepEqual([r.draft.place, r.draft.caption.includes(JOURDAN)], ["Parc Inconnu", true]);
        } finally {
          wiki.fail = false;
        }
      });

      it("↻ on my place rebuilds it from my text, without Claude", async () => {
        const { caption } = await draft(AIX);
        await save(AIX, caption.replace("Parc Inconnu", "Parc Jourdan"));
        const calls = mock.calls.length;
        const r = await postJson("/api/line", { id: AIX, index: 0, includeMeta: true, globalContext: "" });
        assert.equal(mock.calls.length, calls);
        assert.deepEqual([r.draft.lines[0].text, r.draft.lines[0].url, r.draft.place], ["Parc Jourdan", `${MAPS}Parc%20Jourdan%2C%20Aix-en-Provence`, "Parc Jourdan"]);
        assert.ok(r.draft.caption.includes(JOURDAN));
      });

      it("Regenerate: my place wins over every other one and is sent to Claude", async () => {
        await edit(AIX, 0, "Parc de la Torse");
        const asked = geo.requests.length;
        const lines = await gen(AIX, { landmark_name: "Tour Eiffel", landmark_city: "Paris", fun_fact: "Un autre fait." });
        assert.equal(text(lines)[0], TORSE);
        assert.match(mock.calls.at(-1).text, /^Lieu indiqué.* : Parc de la Torse, Aix-en-Provence$/m);
        assert.equal(geo.requests.length, asked);
        await gen(AIX, {}, { includeMeta: false });
        assert.match(mock.calls.at(-1).text, / : Parc de la Torse$/m, "the photo's city isn't sent when metadata is off");
        assert.equal((await draft(AIX)).city, "Aix-en-Provence");
      });

      it("an empty 📍 goes back to the proposed place, unchecked", async () => {
        const { draft: d } = await edit(AIX, 0, " ");
        assert.equal(d.caption, "Une légende");
        assert.deepEqual([d.lines[0].text, d.lines[0].on, d.placeSource], ["Aix-en-Provence", false, "gps"]);
        await gen(AIX, {});
        assert.doesNotMatch(mock.calls.at(-1).text, /Torse/);
      });

      it("🍽️, 🧐, extras and 📜", async () => {
        await gen(PLAIN, { fun_fact: "Fait.", wiki_title: "Socca", food_name: "Socca", extras: [{ emoji: "🎬", text: "Un film" }] });
        assert.match((await edit(PLAIN, RECIPE, "Pan bagnat")).draft.caption, /^🍽️ Pan bagnat : https:\/\/www\.google\.com\/search\?q=recette%20Pan%20bagnat$/m);
        assert.match((await edit(PLAIN, FACT, "Mon fait")).draft.caption, /^🧐 Mon fait$/m);
        assert.match((await edit(PLAIN, EXTRA, "Mon film")).draft.caption, /^🎬 Mon film$/m);
        assert.match((await edit(PLAIN, WIKI, "Pan-bagnat")).draft.caption, /^📜 https:\/\/fr\.wikipedia\.org\/wiki\/Pan-bagnat$/m);
        assert.match((await edit(PLAIN, WIKI, "https://fr.wikipedia.org/wiki/Socca")).draft.caption, /^📜 https:\/\/fr\.wikipedia\.org\/wiki\/Socca$/m);
        const before = await draft(PLAIN);
        assert.equal((await edit(PLAIN, WIKI, "Page Inventée")).message, "No Wikipedia page called “Page Inventée”.");
        assert.equal((await edit(PLAIN, FACT, "")).status, 400);
        assert.equal((await edit(PLAIN, 9, "x")).status, 404);
        assert.deepEqual(await draft(PLAIN), before);
      });

      it("a photo already written goes back to approved", async () => {
        await postJson("/api/draft", { id: PLAIN, status: "approved" });
        await postJson("/api/commit", { ids: [PLAIN] });
        assert.equal((await draft(PLAIN)).status, "written");
        assert.equal((await edit(PLAIN, FACT, "Encore un fait")).draft.status, "approved");
      });
    });

    describe("empty lines", () => {
      const EMPTY = "L7/L0/001"; // no position
      const PLACED = "L8/L0/001";
      const call = async (route, id, index, extra, ...answers) => {
        mock.queue.push(...answers.map((a) => reply(JSON.stringify(a))));
        const before = mock.calls.length;
        const r = await postJson(route, { id, index, includeMeta: true, globalContext: "", ...extra });
        assert.equal(mock.queue.length, 0, "every scripted answer is used");
        return { ...r, calls: mock.calls.length - before };
      };
      const edit = (id, index, name) => call("/api/line/edit", id, index, { text: name });
      const refresh = (id, index, ...answers) => call("/api/line", id, index, {}, ...answers);

      before(async () => {
        const photo = (id, location) => ({ id, filename: `${id.slice(0, 2)}.HEIC`, description: null, date: null, location });
        const all = JSON.parse(fs.readFileSync(path.join(tmp, "selection.json"), "utf8"));
        fs.writeFileSync(path.join(tmp, "selection.json"), JSON.stringify([...all, photo(EMPTY, null), photo(PLACED, { lat: 43.69541, lon: 7.27981 })]));
        assert.equal((await fetch(base + "/api/selection", post({}))).status, 200);
      });

      it("the standard lines are there, and nothing of them is written to Photos or sent to Claude", async () => {
        assert.deepEqual(await gen(EMPTY, {}), []);
        const d = await draft(EMPTY);
        assert.deepEqual(d.lines, [["place", "📍"], ["art", "🎨"], ["fact", "🧐"], ["wiki", "📜"], ["recipe", "🍽️"]].map(([kind, emoji]) => ({ kind, emoji, text: "", on: false })));
        await postJson("/api/draft", { id: EMPTY, status: "approved" });
        await postJson("/api/commit", { ids: [EMPTY] });
        assert.deepEqual(readSets().at(-1), { id: EMPTY, text: "Une légende" });
      });

      it("typing into one checks it, with its link built or verified, without Claude", async () => {
        await gen(EMPTY, {});
        const answers = [await edit(EMPTY, RECIPE, "Socca"), await edit(EMPTY, WIKI, "Socca"), await edit(EMPTY, FACT, "Mon fait."), await edit(EMPTY, PLACE, "Nice")];
        assert.ok(answers.every((r) => r.calls === 0));
        const { caption, lines } = answers.at(-1).draft;
        assert.ok(lines[FACT].on && lines[RECIPE].on && lines[PLACE].on);
        assert.equal(answers[2].draft.caption, `Une légende\n🧐 Mon fait.\n📜 https://fr.wikipedia.org/wiki/Socca\n${recipe}`, "each at its place");
        assert.match(caption, new RegExp("^Une légende\\n📍 Nice : https://www\\.google\\.com/maps/"));
        await edit(EMPTY, PLACE, ""); // not kept for the next tests
        assert.equal(filled((await draft(EMPTY)).lines[PLACE]), false, "emptied: the line stays, empty");
      });

      it("a title without a page leaves the line empty", async () => {
        await gen(EMPTY, {});
        const r = await edit(EMPTY, WIKI, "Page Inventée");
        assert.equal(r.message, "No Wikipedia page called “Page Inventée”.");
        assert.deepEqual([r.draft.caption, filled(r.draft.lines[WIKI])], ["Une légende", false]);
      });

      it("typed in the caption box: the same lines; 📜 gets its link from ↻, without Claude", async () => {
        await gen(EMPTY, {});
        const typed = await save(EMPTY, "Une légende\n🧐 Mon fait.\n📜 Socca\n🍽️ Socca");
        assert.equal(typed.caption, `Une légende\n🧐 Mon fait.\n📜 Socca\n${recipe}`);
        assert.deepEqual(typed.lines.map((l) => l.on), [false, false, true, true, true]);
        const r = await refresh(EMPTY, WIKI);
        assert.equal(r.calls, 0);
        assert.equal(r.draft.caption, `Une légende\n🧐 Mon fait.\n📜 https://fr.wikipedia.org/wiki/Socca\n${recipe}`);
      });

      it("my 📜 title typed together with a 📍 isn't replaced by the place's page", async () => {
        await gen(PLACED, {});
        await save(PLACED, "Une légende\n📍 Parc Jourdan\n📜 Socca");
        const r = await refresh(PLACED, PLACE); // what the page does after a place is typed
        assert.deepEqual([r.calls, r.draft.lines[WIKI].text, r.message], [0, "Socca", "Your 📜 title has no link yet: click its ↻."]);
        assert.match((await refresh(PLACED, WIKI)).draft.caption, /\n📜 https:\/\/fr\.wikipedia\.org\/wiki\/Socca$/);
        await edit(PLACED, PLACE, "");
      });

      it("↻ asks Claude for that line only, and checks the answer", async () => {
        await gen(EMPTY, { food_name: "Socca" });
        const r = await refresh(EMPTY, FACT, { fun_fact: "La socca est niçoise." });
        assert.equal(r.calls, 1);
        assert.equal(r.draft.caption, `Une légende\n🧐 La socca est niçoise.\n${recipe}`);
        assert.deepEqual(r.draft.lines.map((l) => l.on), [false, false, true, false, true]);
        const { text: sent, system, format } = mock.calls.at(-1);
        assert.deepEqual(Object.keys(format.schema.properties), ["fun_fact"]);
        assert.match(system, /Trouve une anecdote .*ou simplement ce que montre la photo/);
        assert.match(sent, /Autres lignes sous la légende :\n- 🍽️ Socca\nFais une proposition pour cette photo\.$/, "only the filled lines, nothing to avoid");
        assert.ok(!/[{}]/.test(system));
      });

      it("↻ leaves it empty when Claude isn't sure", async () => {
        await gen(EMPTY, {});
        const r = await refresh(EMPTY, RECIPE, { food_name: "" });
        assert.equal(r.message, "Nothing to propose: Claude isn't sure of anything here.");
        assert.deepEqual([r.draft.caption, filled(r.draft.lines[RECIPE])], ["Une légende", false]);
      });

      it("↻ on an empty 📍 falls back to the photo's own place, unchecked", async () => {
        await gen(PLACED, {}, { includeMeta: false });
        const r = await refresh(PLACED, PLACE, { landmark_name: "", landmark_city: "" });
        assert.deepEqual([r.draft.lines[PLACE].text, r.draft.lines[PLACE].on, r.draft.caption], ["Cascade du château, Nice", false, "Une légende"]);
      });

      it("asks for a fun fact about the subject or the place, even without a landmark", async () => {
        await postJson("/api/draft", { id: PLACED, caption: "Une légende\n📍 Métro de Paris" });
        await gen(PLACED, { fun_fact: "Un fait sur le métro." });
        assert.match(mock.calls.at(-1).text, /^Lieu indiqué par le propriétaire : Métro de Paris/m);
        assert.match(mock.calls.at(-1).system, /Pas besoin d'un monument : pour une photo dans le métro de Paris, un fait sur le métro de Paris\./);
        assert.ok((await draft(PLACED)).caption.includes("🧐 Un fait sur le métro."));
        await gen(PLACED, {}, { lang: "en" });
        assert.match(mock.calls.at(-1).system, /It doesn't need a landmark/);
      });
    });

    describe("🎨 artwork", () => {
      const ART1 = "LA/L0/001"; // next to the Fontaine des Dragons
      const ART2 = "LB/L0/001"; // no position
      const ART3 = "LC/L0/001"; // Nice
      const FOUNTAIN = "https://pop.culture.gouv.fr/notice/merimee/PA00000001";
      const call = async (route, id, extra, ...answers) => {
        mock.queue.push(...answers.map((a) => reply(JSON.stringify(a))));
        const before = mock.calls.length;
        const r = await postJson(route, { id, index: ART, includeMeta: true, globalContext: "", ...extra });
        assert.equal(mock.queue.length, 0, "every scripted answer is used");
        return { ...r, line: r.draft.lines[extra.index ?? ART], calls: mock.calls.length - before };
      };
      const edit = (id, name, extra = {}) => call("/api/line/edit", id, { text: name, ...extra });
      const refresh = (id, ...answers) => call("/api/line", id, {}, ...answers);
      const art = async (fields, id = ART2, extra = {}) => (await gen(id, fields, extra)).find((l) => l.kind === "art");

      before(async () => {
        const photo = (id, location) => ({ id, filename: `${id.slice(0, 2)}.HEIC`, description: null, date: null, location });
        const all = JSON.parse(fs.readFileSync(path.join(tmp, "selection.json"), "utf8"));
        fs.writeFileSync(path.join(tmp, "selection.json"), JSON.stringify([...all, photo(ART1, { lat: 44.212, lon: 4.3348 }), photo(ART2, null), photo(ART3, { lat: 43.69541, lon: 7.27981 })]));
        assert.equal((await fetch(base + "/api/selection", post({}))).status, 200);
      });

      it("title, artist and the artwork's own page, after 📍", async () => {
        const lines = await gen(ART2, { landmark_name: "Tour Bellanda", art_title: "La Joconde", art_artist: "Léonard de Vinci", art_wiki: "La Joconde", fun_fact: "Un fait." });
        assert.deepEqual(lines.map((l) => l.kind), ["place", "art", "fact"]);
        assert.equal(text(lines)[1], "🎨 La Joconde, Léonard de Vinci : https://fr.wikipedia.org/wiki/La_Joconde");
        assert.equal(lines[1].on, true);
      });

      it("Claude must recognize it, with the nearby places only as hints", async () => {
        await gen(ART1, {});
        const { system, format, text: sent } = mock.calls.at(-1);
        assert.match(system, /Les œuvres d'art ou musées proches listés dans le message sont des indices, pas des preuves/);
        assert.match(system, /Ne devine jamais un titre ni un artiste/);
        assert.match(sent, /Fontaine des Dragons \(œuvre d'art, fontaine, 4 m\)/);
        assert.ok(["art_title", "art_artist", "art_wiki"].every((f) => format.schema.required.includes(f)));
        assert.equal((await draft(ART1)).lines[ART].text, "", "not sure: empty");
        await gen(ART1, {}, { lang: "en" });
        assert.match(mock.calls.at(-1).system, /Never guess a title or an artist/);
      });

      it("the page must be about the work: not the town of the same name", async () => {
        assert.equal((await art({ art_title: "Guernica", art_artist: "Pablo Picasso" })).url, "https://fr.wikipedia.org/wiki/Guernica_(Picasso)"); 
        assert.equal((await art({ art_title: "Le Baiser", art_artist: "Gustav Klimt" })).url, undefined, "someone else's Kiss");
        assert.equal((await art({ art_title: "La Fille", art_artist: "Banksy", art_wiki: "Balloon Girl" })).url, "https://en.wikipedia.org/wiki/Girl_with_Balloon");
      });

      it("no article: another site, if it is the same artwork (its artist, or the same spot)", async () => {
        const fountain = { art_title: "Fontaine des Dragons", art_artist: "Jean d'Exemple" };
        assert.equal((await art(fountain, ART1)).url, FOUNTAIN);
        assert.ok(!JSON.stringify(data.requests).includes("44.2"), "the position isn't sent");
        assert.equal((await art({ art_title: "Sphère Bleue", art_artist: "Anna Exemple" })).url, "https://www.wikidata.org/wiki/Q3");
        assert.equal((await art({ art_title: "Sphère Bleue", art_artist: "Paul Autre" })).url, undefined);
      });

      it("then the artist's article, if it is an artist; otherwise no link", async () => {
        const fountain = { art_title: "Fontaine des Dragons", art_artist: "Jean d'Exemple" };
        assert.equal((await art(fountain)).url, "https://fr.wikipedia.org/wiki/Jean_Dexemple", "no position to tell which fountain");
        const line = await art({ art_title: "Œuvre Inconnue", art_artist: "Jean Homonyme" });
        assert.deepEqual([line.text, line.url, line.on], ["Œuvre Inconnue, Jean Homonyme", undefined, true]);
        assert.match((await draft(ART2)).caption, /^🎨 Œuvre Inconnue, Jean Homonyme$/m);
      });

      it("asks once more when Wikipedia says there are too many requests", async () => {
        wiki.busy = 1;
        assert.equal((await art({ art_title: "Les Nymphéas", art_artist: "Claude Monet" })).url, "https://fr.wikipedia.org/wiki/Les_Nymph%C3%A9as");
        assert.ok(wiki.busy <= 0);
      });

      it("Wikipedia and Wikidata down: the artwork without a link", async () => {
        wiki.fail = data.fail = true;
        try {
          assert.deepEqual(text([await art({ art_title: "Œuvre Hors Ligne", art_artist: "Anna Exemple" })]), ["🎨 Œuvre Hors Ligne, Anna Exemple"]);
        } finally {
          wiki.fail = data.fail = false;
        }
      });

      it("typed by the user: checked and linked without Claude; ↻ fills or replaces it", async () => {
        await gen(ART2, {});
        const typed = await edit(ART2, "La Joconde, Léonard de Vinci");
        assert.deepEqual([typed.calls, typed.draft.caption], [0, "Une légende\n🎨 La Joconde, Léonard de Vinci : https://fr.wikipedia.org/wiki/La_Joconde"]);
        const alone = await edit(ART2, "La Joconde");
        assert.equal(alone.line.url, "https://fr.wikipedia.org/wiki/La_Joconde");
        const unknown = await edit(ART2, "Dessin de Léa");
        assert.deepEqual([unknown.line.text, unknown.line.url, unknown.line.on, unknown.message], ["Dessin de Léa", undefined, true, "No page found for this artwork: no link."]);
        const next = await refresh(ART2, { art_title: "Le Baiser", art_artist: "Auguste Rodin", art_wiki: "Le Baiser" });
        assert.deepEqual(Object.keys(mock.calls.at(-1).format.schema.properties), ["art_title", "art_artist", "art_wiki"]);
        assert.match(mock.calls.at(-1).text, /Dessin de Léa/, "to avoid");
        assert.equal(next.draft.caption, "Une légende\n🎨 Le Baiser, Auguste Rodin : https://fr.wikipedia.org/wiki/Le_Baiser");
        await gen(ART2, {});
        assert.equal((await refresh(ART2, { art_title: "" })).message, "Nothing to propose: Claude isn't sure of anything here.");
        assert.equal((await refresh(ART2, { art_title: "La Joconde", art_artist: "Léonard de Vinci" })).line.on, true);
      });

      it("renamed in the caption: the old link goes, and the page asks for the new one", async () => {
        const { linesToCheck, standardLines } = await tsImport("../src/shared/lines.ts", import.meta.url);
        await gen(ART2, { art_title: "La Joconde", art_artist: "Léonard de Vinci" });
        const before = await draft(ART2);
        const renamed = await save(ART2, before.caption.replace("La Joconde, Léonard de Vinci", "Le Baiser, Auguste Rodin"));
        assert.equal(renamed.caption, "Une légende\n🎨 Le Baiser, Auguste Rodin");
        assert.deepEqual(linesToCheck(before.lines, renamed.lines), [{ index: ART, text: "Le Baiser, Auguste Rodin" }]);
        assert.equal((await edit(ART2, "Le Baiser, Auguste Rodin")).line.url, "https://fr.wikipedia.org/wiki/Le_Baiser");
        // A 🎨 extra from before this line existed
        const old = standardLines([{ kind: "extra", emoji: "🎨", text: "Expo", on: true }]);
        assert.deepEqual(old.map((l) => [l.kind, l.text]), [["place", ""], ["art", "Expo"], ["fact", ""], ["wiki", ""], ["recipe", ""]]);
        assert.equal(standardLines(old), old);
      });

      it("📜 also looks elsewhere for a landmark without an article, and never repeats the 🎨 link", async () => {
        const lines = await gen(ART3, { landmark_name: "Cascade du château", landmark_city: "Nice" });
        assert.equal(text(lines).at(-1), "📜 Cascade du château : https://commons.wikimedia.org/wiki/Category:Cascade_du_ch%C3%A2teau_(Nice)");
        assert.equal((await gen(ART3, { landmark_name: "Tour Bellanda", landmark_city: "Nice" })).at(-1).url, "https://fr.wikipedia.org/wiki/Tour_Bellanda_(Nice)", "an article under another title");
        const both = await gen(ART1, { landmark_name: "Fontaine des Dragons", landmark_city: "Dijon", art_title: "Fontaine des Dragons" });
        assert.deepEqual(both.map((l) => l.kind), ["place", "art"]);
        const typed = await edit(ART1, "Fontaine des Dragons", { index: PLACE });
        assert.equal(typed.draft.lines[WIKI].url, FOUNTAIN);
        await edit(ART1, "", { index: PLACE });
      });

      it("asks for real names in the caption, whatever the tone", async () => {
        await gen(ART2, {}, { tones: ["obvious"] });
        assert.match(mock.calls.at(-1).system, /appelle-le par son nom \(« le pont du Gard », pas « un pont »\), quel que soit le ton\. .*Sinon, reste général, sans deviner\./);
        await gen(ART2, {}, { lang: "en" });
        assert.match(mock.calls.at(-1).system, /call it by that name .*not "a bridge"/);
      });
    });

    describe("↻ another proposal for one line", () => {
      const refresh = async (id, index, ...answers) => {
        mock.queue.push(...answers.map((a) => reply(JSON.stringify(a))));
        const before = mock.calls.length;
        const res = await fetch(base + "/api/line", post({ id, index, includeMeta: true, globalContext: "Vacances" }));
        assert.equal(mock.queue.length, 0, "every scripted answer is used");
        return { status: res.status, calls: mock.calls.length - before, ...(await res.json()) };
      };

      it("replaces only that line, and sends every earlier value to avoid", async () => {
        await gen(REFRESHED, { fun_fact: "Fait un.", food_name: "Socca" });
        await save(REFRESHED, `Ma légende à moi\n🧐 Fait un.\n${recipe}`);
        const first = await refresh(REFRESHED, FACT, { fun_fact: "Fait deux." });
        assert.equal(first.draft.caption, `Ma légende à moi\n🧐 Fait deux.\n${recipe}`);
        const call = mock.calls.at(-1);
        assert.deepEqual(Object.keys(call.format.schema.properties), ["fun_fact"]);
        assert.equal(call.imageType, "image/jpeg");
        assert.match(call.text, /^Contexte général : Vacances$/m);
        assert.match(call.text, /Déjà proposé, à éviter :\n- Fait un\.\n/);
        assert.match(call.system, /N'écris jamais d'URL/);
        const second = await refresh(REFRESHED, FACT, { fun_fact: "Fait trois." });
        assert.match(mock.calls.at(-1).text, /à éviter :\n- Fait un\.\n- Fait deux\.\n/);
        assert.deepEqual(second.draft.lines.filter(filled).map((l) => [l.text, l.on]), [["Cascade du château, Nice", false], ["Fait trois.", true], ["Socca", true]]);
      });

      it("an unchecked line changes but stays out of the text", async () => {
        const before = (await draft(REFRESHED)).caption;
        const r = await refresh(REFRESHED, 0, { landmark_name: "Tour Bellanda", landmark_city: "Nice" });
        assert.equal(r.draft.caption, before);
        assert.deepEqual([r.draft.lines[0].text, r.draft.lines[0].url, r.draft.lines[0].on], ["Tour Bellanda", `${MAPS}Tour%20Bellanda%2C%20Nice`, false]);
      });

      it("retries once on a repeated answer, then keeps the line", async () => {
        const before = await draft(REFRESHED);
        const ok = await refresh(REFRESHED, 0, { landmark_name: "Cascade du chateau", landmark_city: "Nice" }, { landmark_name: "Port Lympia", landmark_city: "Nice" });
        assert.equal(ok.calls, 2);
        assert.equal(ok.draft.lines[0].text, "Port Lympia");
        const same = await refresh(REFRESHED, FACT, { fun_fact: "Fait un !" }, { fun_fact: "FAIT DEUX" });
        assert.equal(same.message, "Nothing else to propose.");
        assert.deepEqual((await draft(REFRESHED)).lines[FACT], before.lines[FACT]);
      });

      it("says when there is nothing else to propose, without retrying", async () => {
        const before = await draft(REFRESHED);
        const r = await refresh(REFRESHED, RECIPE, { food_name: "" });
        assert.deepEqual([r.status, r.message, r.calls], [200, "Nothing else to propose.", 1]);
        assert.deepEqual(await draft(REFRESHED), before);
      });

      it("📜: only a page that exists", async () => {
        await gen(PLAIN, { wiki_title: "Socca" });
        const ok = await refresh(PLAIN, WIKI, { wiki_title: "Page Inventée", wiki_lang: "fr" }, { wiki_title: "Pan-bagnat", wiki_lang: "fr" });
        assert.equal(ok.draft.caption, "Une légende\n📜 https://fr.wikipedia.org/wiki/Pan-bagnat");
        assert.match(mock.calls.at(-1).text, /- Socca\n- Page Inventée\n/);
        assert.equal((await refresh(PLAIN, WIKI, { wiki_title: "Rien 1" }, { wiki_title: "Rien 2" })).message, "Nothing else to propose.");
      });

      it("extras: another subject, with its own emoji", async () => {
        await gen(PLAIN, { extras: [{ emoji: "🎬", text: "Un film" }, { emoji: "🎵", text: "Une chanson" }] });
        const r = await refresh(PLAIN, EXTRA, { extras: [{ emoji: "🎵", text: "Autre chanson" }] }, { extras: [{ emoji: "📚", text: "Un livre" }] });
        assert.equal(r.draft.caption, "Une légende\n📚 Un livre\n🎵 Une chanson");
      });

      it("a written photo goes back to approved only if its text changed", async () => {
        await gen(REFRESHED, { fun_fact: "Fait un." });
        await postJson("/api/draft", { id: REFRESHED, status: "approved" });
        await postJson("/api/commit", { ids: [REFRESHED] });
        assert.equal((await refresh(REFRESHED, 0, { landmark_name: "Tour Bellanda" })).draft.status, "written");
        assert.equal((await refresh(REFRESHED, FACT, { fun_fact: "Fait deux." })).draft.status, "approved");
      });

      it("rejects an unknown line", async () => {
        assert.equal((await refresh(REFRESHED, 9)).status, 404);
        assert.equal((await refresh("unknown", 0)).status, 404);
      });
    });
  });

  describe("archive", () => {
    const ofPhoto = async (id) => (await getJson("/api/archive?limit=100")).entries.filter((e) => e.photoId === id);
    const thumbOf = (entry) => path.join(tmp, "archive", "thumbs", `${entry.id}.jpg`);
    const write = async (id, caption) => {
      await postJson("/api/draft", { id, caption, status: "approved" });
      return postJson("/api/commit", { ids: [id] });
    };
    let p1;

    before(async () => {
      fs.rmSync(path.join(tmp, "selection.json"), { force: true });
      ({ photos: [p1] } = await postJson("/api/selection", {}));
      // Back to the photo's original caption
      await write(p1.id, "Avant");
      await postJson("/api/undo", { ids: [p1.id] });
    });

    it("a write adds an entry with its caption, place and a thumbnail without metadata", async () => {
      assert.deepEqual(await ofPhoto(p1.id), []);
      const c = await write(p1.id, "Première version\n📍 Alfama");
      const [entry, ...others] = await ofPhoto(p1.id);
      assert.equal(others.length, 0);
      const draft = draftOf(c.photos, p1.id);
      assert.deepEqual(
        [entry.caption, entry.place, entry.filename, entry.writtenAt],
        [draft.caption, "Alfama", "IMG_2041.HEIC", draft.writtenAt],
      );
      assert.equal((await getJson("/api/archive?limit=1")).entries[0].id, entry.id, "newest first");

      const res = await fetch(base + entry.thumbUrl);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "image/jpeg");
      const image = Buffer.from(await res.arrayBuffer());
      assert.equal(image.readUInt16BE(0), 0xffd8);
      assert.ok(!image.includes("SECRET"), "no position, date nor any other hidden data");
      assert.equal((fs.statSync(thumbOf(entry)).mode & 0o777).toString(8), "600");
      assert.equal((fs.statSync(path.join(tmp, "archive.json")).mode & 0o777).toString(8), "600");
    });

    it("writing the same photo again adds another entry, and undo removes both", async () => {
      await write(p1.id, "Deuxième version");
      const both = await ofPhoto(p1.id);
      assert.deepEqual(both.map((e) => e.caption.split("\n")[0]), ["Deuxième version", "Première version"]);
      assert.ok(both.every((e) => fs.existsSync(thumbOf(e))));
      const { total } = await getJson("/api/archive");

      await postJson("/api/undo", { ids: [p1.id] });
      assert.equal(readSets().at(-1).text, "", "Photos has the original caption back");
      assert.deepEqual(await ofPhoto(p1.id), []);
      assert.ok(both.every((e) => !fs.existsSync(thumbOf(e))));
      assert.equal((await getJson("/api/archive")).total, total - 2, "the other photos keep theirs");
    });

    it("undo keeps what was archived before the original caption it restores", async () => {
      // The drafts were lost, not the archive: the caption in Photos is then this photo's original one
      await write(p1.id, "Nouvelle");
      const file = path.join(tmp, "archive.json");
      const older = { id: crypto.randomUUID(), photoId: p1.id, filename: "IMG_2041.HEIC", caption: "Ancienne", writtenAt: "2026-02-01T10:00:00.000Z", thumb: false };
      const dir = path.join(tmp, "older");
      fs.mkdirSync(dir);
      fs.copyFileSync(path.join(tmp, "drafts.json"), path.join(dir, "drafts.json"));
      fs.writeFileSync(path.join(dir, "archive.json"), JSON.stringify([older, ...JSON.parse(fs.readFileSync(file, "utf8"))]));
      await withServer(dir, async (url) => {
        const send = async (to, body) => (await fetch(url + to, post(body))).json();
        await send("/api/selection", {});
        await send("/api/undo", { ids: [p1.id] });
        const { entries } = await (await fetch(`${url}/api/archive?limit=100`)).json();
        assert.deepEqual(entries.filter((e) => e.photoId === p1.id).map((e) => e.caption), ["Ancienne"]);
      });
    });

    it("a problem with the archive doesn't make the write to Photos fail", async () => {
      const blocked = path.join(tmp, "archive.json.tmp"); // a folder where the file has to be written
      fs.mkdirSync(blocked);
      const before = await ofPhoto(p1.id);
      try {
        const c = await write(p1.id, "Écrite quand même");
        assert.deepEqual(c.results, [{ id: p1.id, ok: true }]);
        assert.equal(readSets().at(-1).text.split("\n")[0], "Écrite quand même");
        assert.equal(draftOf(c.photos, p1.id).status, "written");
        assert.match(serverOutput, /The archive wasn't updated/);
      } finally {
        fs.rmdirSync(blocked);
      }
      assert.deepEqual(await ofPhoto(p1.id), before);
      assert.equal(fs.readdirSync(path.join(tmp, "archive", "thumbs")).length, (await getJson("/api/archive?limit=100")).entries.filter((e) => e.thumbUrl).length, "no thumbnail left behind");
    });

    it("rejects anything but the id of a thumbnail", async () => {
      const status = (p) => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port: new URL(base).port, path: p }, (res) => (res.resume(), resolve(res.statusCode))).on("error", reject));
      for (const id of ["../drafts.json", "..%2Fdrafts.json", "..%2F..%2Fdrafts.json", "drafts", crypto.randomUUID()]) {
        assert.equal(await status(`/api/archive/thumb/${id}`), 404, id);
      }
    });

    it("pages: 20 by default, newest first, with the limit and offset kept in range", async () => {
      const dir = path.join(tmp, "pages");
      fs.mkdirSync(dir);
      const saved = Array.from({ length: 25 }, (_, i) => ({
        id: crypto.randomUUID(), photoId: `P${i}`, filename: `${i}.jpg`, caption: `n° ${i}`, writtenAt: new Date(Date.UTC(2026, 0, 1, i)).toISOString(), thumb: false,
      }));
      fs.writeFileSync(path.join(dir, "archive.json"), JSON.stringify(saved));
      await withServer(dir, async (url) => {
        const page = async (query) => {
          const { entries, total } = await (await fetch(`${url}/api/archive${query}`)).json();
          assert.equal(total, 25);
          return entries.map((e) => Number(e.caption.slice(3)));
        };
        const newest = Array.from({ length: 25 }, (_, i) => 24 - i);
        assert.deepEqual(await page(""), newest.slice(0, 20));
        assert.deepEqual(await page("?offset=20&limit=20"), newest.slice(20));
        assert.deepEqual(await page("?limit=0"), [24]);
        assert.deepEqual(await page("?limit=-3&offset=-5"), [24]);
        assert.equal((await page("?limit=5000")).length, 25);
        assert.equal((await page("?limit=abc&offset=x")).length, 20);
        assert.deepEqual(await page("?offset=99"), []);
      });
    });

    it("asks Photos once for the thumbnails of captions written before the archive existed", async () => {
      const dir = path.join(tmp, "recovered");
      fs.mkdirSync(dir);
      const drafts = { "OK/L0/001": { ...WRITTEN_DRAFT, caption: "Retrouvée" }, [WRITTEN_DRAFT.id]: WRITTEN_DRAFT };
      fs.writeFileSync(path.join(dir, "drafts.json"), JSON.stringify(drafts));
      const saved = () => JSON.parse(fs.readFileSync(path.join(dir, "archive.json"), "utf8"));
      const exports = () => fs.readdirSync(tmp).filter((f) => f.startsWith("captionist-")).sort();
      const before = exports();
      await withServer(dir, async (url, output) => {
        for (let i = 0; i < 100 && !output().includes("couldn't be recovered"); i++) await new Promise((r) => setTimeout(r, 50));
        assert.match(output(), /1 of 2 archive thumbnails couldn't be recovered/);
        const { entries } = await (await fetch(`${url}/api/archive`)).json();
        const found = entries.find((e) => e.caption === "Retrouvée");
        const image = Buffer.from(await (await fetch(url + found.thumbUrl)).arrayBuffer());
        assert.equal(image.readUInt16BE(0), 0xffd8);
        assert.ok(!image.includes("SECRET"));
        const other = entries.find((e) => e !== found);
        assert.equal(other.thumbUrl, null);
        assert.ok(!("thumbTried" in other));
      });
      assert.deepEqual(saved().map((e) => [e.thumb, e.thumbTried ?? false]).sort(), [[false, true], [true, false]]);
      assert.deepEqual(exports(), before, "the full size exports are deleted");
      await withServer(dir, async (_, output) => {
        await new Promise((r) => setTimeout(r, 500));
        assert.ok(!output().includes("recovered"), "not asked again");
      });
    });

    it("a damaged archive is put aside, never overwritten, and a new one starts empty", async () => {
      const dir = path.join(tmp, "damaged");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "drafts.json"), JSON.stringify({ [WRITTEN_DRAFT.id]: WRITTEN_DRAFT }));
      fs.writeFileSync(path.join(dir, "archive.json"), '[{"id": "tronqu');
      for (let start = 0; start < 2; start++) {
        await withServer(dir, async (url, output) => {
          assert.deepEqual(await (await fetch(`${url}/api/archive`)).json(), { entries: [], total: 0 });
          assert.equal(/archive can't be read/.test(output()), start === 0);
        });
      }
      const aside = fs.readdirSync(dir).filter((f) => /^archive\.corrupt-\d+\.json$/.test(f));
      assert.equal(aside.length, 1);
      assert.equal(fs.readFileSync(path.join(dir, aside[0]), "utf8"), '[{"id": "tronqu');
    });
  });

  it("splits the text for the review card, and puts it back together as it was", async () => {
    const { splitText, joinText, settleText, standardLines, mapsUrl, linesToCheck } = await tsImport("../src/shared/lines.ts", import.meta.url);
    const url = "https://fr.wikipedia.org/wiki/Dijon";
    const lines = standardLines([
      { kind: "place", emoji: "📍", text: "Dijon", url: mapsUrl("Dijon"), on: true },
      { kind: "fact", emoji: "🧐", text: "Une chouette porte bonheur.", on: false },
      { kind: "wiki", emoji: "📜", text: "", url, on: true },
    ]);
    const [place, wiki] = [`📍 Dijon : ${mapsUrl("Dijon")}`, `📜 ${url}`];
    const text = `La moutarde monte. 🌭\n${place}\n${wiki}`;
    const { own, shown } = splitText(text, lines);
    assert.deepEqual(own, ["La moutarde monte. 🌭"]);
    assert.deepEqual(shown.map((x) => x.row), [place, wiki]);

    // Nothing typed: not one character changes, blank rows and order included
    const odd = `Haut\n\n${wiki}\nMilieu\n${place}\n`;
    assert.equal(joinText(odd, lines, splitText(odd, lines).own.join("\n")), odd);
    // The user's rows change around the lines
    assert.equal(joinText(text, lines, "Autre phrase"), `Autre phrase\n${place}\n${wiki}`);
    assert.equal(joinText(text, lines, "Deux\nrangées"), `Deux\nrangées\n${place}\n${wiki}`);
    assert.equal(joinText(text, lines, ""), `${place}\n${wiki}`);
    assert.equal(joinText(`Haut\n${wiki}\nBas\n${place}`, lines, "Haut\nFin"), `Haut\n${wiki}\nFin\n${place}`);

    // A line typed by hand: fills an empty one…
    const art = joinText(text, lines, "La moutarde monte. 🌭\n🎨 La Liseuse");
    const filled = settleText(art, lines, "fr");
    assert.equal(filled.lines[1].text, "La Liseuse");
    assert.deepEqual(linesToCheck(lines, filled.lines), [{ index: 1, text: "La Liseuse" }]);
    // …or replaces the one there, whose link is built again
    const renamed = settleText(joinText(text, lines, "La moutarde monte. 🌭\n📍 Beaune"), lines, "fr");
    assert.equal(renamed.text, `La moutarde monte. 🌭\n📍 Beaune : ${mapsUrl("Beaune")}\n${wiki}`);
    assert.deepEqual(linesToCheck(lines, renamed.lines), [{ index: 0, text: "Beaune" }]);
    // A page with another title has to be found again: its old link doesn't stay
    const page = settleText(joinText(text, lines, "La moutarde monte. 🌭\n📜 Beaune"), lines, "fr");
    assert.equal(page.lines[3].url, undefined);
  });

  it("converts drafts saved before the lines were part of the text, and checks or unchecks lines in it", async () => {
    const { draft: up } = await postJson("/api/draft", { id: OLD_DRAFT.id }); // loaded when the server started
    const { upgradeDraft, toggleLine, settleText } = await tsImport("../src/shared/lines.ts", import.meta.url);
    const place = "📍 La Croisette, Cannes : https://www.google.com/maps/search/?api=1&query=La%20Croisette%2C%20Cannes";
    assert.equal(up.caption, `Une légende\n${place}\n🎬 Un film`);
    assert.deepEqual(up.lines.map((l) => l.kind), ["place", "art", "fact", "wiki", "recipe", "extra"]);
    assert.equal(upgradeDraft(up), up, "only once");

    // Checkboxes: a line goes back to its own place, around the user's edits
    const typed = `Ma version\n${place}\nune note\n🎬 Un film`;
    const added = toggleLine(typed, up.lines, 2, true);
    assert.equal(added.text, `Ma version\n${place}\n🧐 Un fait.\nune note\n🎬 Un film`);
    assert.equal(toggleLine(added.text, added.lines, 2, false).text, typed);
    const all = up.lines.map((l) => ({ ...l, on: false }));
    assert.equal(toggleLine("Ma version\n🎬 Un film", up.lines, 0, true).text, `Ma version\n${place}\n🎬 Un film`);
    assert.equal(toggleLine("Ma version\n", all, 5, true).text, "Ma version\n🎬 Un film");
    // Nor are an empty line, or the caption itself when it starts with (or is only) one of the emoji
    assert.equal(toggleLine("Ma version", all, 1, true).text, "Ma version", "an empty line can't be checked");
    for (const caption of ["🧐 Mystère.", "🧐", "📜"]) {
      const settled = settleText(caption, [], "fr");
      assert.deepEqual([settled.text, settled.lines.map((l) => l.on)], [caption, [false, false, false, false, false]]);
    }
    assert.equal(settleText("Ma version\n🧐 \n📍\n🎬", all, "fr").text, "Ma version\n🎬", "an emoji without its text is removed");
    assert.deepEqual(upgradeDraft({ caption: "Sans lignes" }).lines.map((l) => l.kind), ["place", "art", "fact", "wiki", "recipe"]);
    // A caption starting with the emoji of an extra is still the caption
    assert.equal(settleText("🎬 Moteur !", all, "fr").lines[5].on, false);
  });
});
