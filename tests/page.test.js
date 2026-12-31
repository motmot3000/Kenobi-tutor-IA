// The static page: index.html and config.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("config.js announces every backend value the interface tests", () => {
  const config = read("config.js");
  const header = config.split("window.KENOBI_BACKEND")[0];
  const used = new Set();
  for (const file of ["app.js", "settings.js", "call.js", "tour.js", "account/account.js", "browser/backend.js"]) {
    for (const match of read(file).matchAll(/KENOBI_BACKEND\s*[!=]==\s*"(\w+)"/g)) used.add(match[1]);
  }
  assert.ok(used.has("cloud") && used.has("browser"), "the scan finds the values");
  for (const value of used) assert.ok(header.includes(`"${value}"`), `config.js does not describe "${value}"`);
  assert.match(config, /^window\.KENOBI_BACKEND = "browser";$/m, "build_site.py looks for this exact line");
});

test("a page without JavaScript says so instead of loading for ever", () => {
  const html = read("index.html");
  const main = html.match(/<main[^>]*id="main-content"[\s\S]*?<\/main>/)[0];
  assert.match(main, /<noscript>[\s\S]*Kenobi a besoin de JavaScript pour s’ouvrir/);
  assert.match(html, /<noscript><style>[^<]*\.loading-state \{ display: none; \}<\/style><\/noscript>/);
  for (const id of ["save-status", "model-button-label", "agent-status-text", "agent-status-badge"]) {
    const initial = html.match(new RegExp(`id="${id}"[^>]*>([^<]*)<`))[1];
    assert.doesNotMatch(initial, /Connexion|Chargement|…/, `${id} suggests a load in progress: « ${initial} »`);
  }
});

test("every label in index.html sits on an element that accepts a name", () => {
  const html = read("index.html");
  const bare = [...html.matchAll(/<(div|span|p|ul|ol|li)\b[^>]*aria-label=[^>]*>/g)].filter((match) => !/role=/.test(match[0]));
  assert.deepEqual(bare.map((match) => match[0]), []);
  assert.match(html, /<section class="call-thread" id="call-thread" role="log" aria-live="off" aria-label="[^"]+" hidden><\/section>/);
});
