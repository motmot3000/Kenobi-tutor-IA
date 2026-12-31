// The static page: index.html and config.js. Then the way of the keyboard from the navigation to the content.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { bootApp } = require("./support/app_harness.js");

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

test("the static page only opens in a frame of its own origin", () => {
  // `chain`: the origin of each page that holds the next one, the outermost first.
  const opened = (...chain) => {
    let parent = null;
    for (const origin of [...chain, "https://kenobi.example"]) {
      const view = { origin, document: { body: { innerHTML: "Kenobi" } }, stopped: false, stop() { view.stopped = true; } };
      view.parent = parent || view;
      // Like a browser: a page of another origin has no readable address.
      view.location = { get origin() { if (origin !== "https://kenobi.example") throw new Error("SecurityError"); return origin; } };
      view.window = view;
      parent = view;
    }
    vm.runInNewContext(read("config.js"), parent);
    return parent;
  };
  for (const page of [opened(), opened("https://kenobi.example")]) assert.equal(page.document.body.innerHTML, "Kenobi");
  for (const page of [opened("https://autre.example"), opened("https://autre.example", "https://kenobi.example")]) {
    assert.match(page.document.body.innerHTML, /<a class="button primary" href="" target="_blank" rel="noopener">Ouvrir Kenobi<\/a>/);
    assert.ok(page.stopped);
  }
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

test("Tab starts with a link past the navigation, which holds neither a heading nor a second « Mes cours » landmark", () => {
  const html = read("index.html");
  const body = html.slice(html.indexOf("<body>"));
  const [first] = /<(a|button|input|select|textarea|summary)\b[^>]*>/.exec(body);
  assert.match(first, /^<a class="skip-link" href="#main-content">$/);
  assert.match(body, /<main [^>]*id="main-content" tabindex="-1">/);
  const before = body.slice(0, body.indexOf("<main"));
  assert.doesNotMatch(before, /<h[1-6]\b|role="heading"/, "the title of the view comes first");
  assert.match(before, /<div class="learning-section" role="group" aria-labelledby="learning-title">/, "a group is no landmark");
});

test("a new view gives the focus to its title, once the panel that covered it is closed", async () => {
  const app = await bootApp({ matches: (query) => ["(max-width: 960px)", "(max-width: 760px)"].includes(query) });
  const main = app.node("main-content");
  const find = main.querySelector.bind(main);
  const landed = [];
  const covered = () => app.run("Boolean(document.querySelector('.main-shell').inert || document.querySelector('.primary-panel').inert)");
  main.querySelector = (selector) => {
    const node = find(selector);
    if (selector === "h1") node.focus = () => landed.push({ view: main.dataset.screen, focusable: node.getAttribute("tabindex"), covered: covered() });
    return node;
  };
  app.run("openPanel('sidebar', document.getElementById('menu'))");
  assert.ok(covered());
  app.run("setView('recalls')");
  app.run("switchCourse(course().id)");
  app.run("openChat(course().sessions[0])");
  assert.deepEqual(landed, ["recalls", "overview", "chat"].map((view) => ({ view, focusable: "-1", covered: false })));
  app.run("render()");
  assert.equal(landed.length, 3, "drawing again does not move the focus");
});

test("a conversation starts with a link to its message box, when it has one", async () => {
  const app = await bootApp();
  const link = /<h1 [^>]*>[^<]*<\/h1>\s*<a class="skip-link" href="#message-input">/;
  assert.match(app.html(), link);
  app.run("health = { ...health, agent: { configured: false } }; render()");
  assert.doesNotMatch(app.html(), /skip-link/);
});
