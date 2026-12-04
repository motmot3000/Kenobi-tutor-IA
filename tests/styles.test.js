// styles.css and account/account.css: the contrast ratios (WCAG 2.2: 4.5:1 for text, 3:1 for focus outlines and
// graphics that carry a state) and the few rules that keep closed panels and toasts out of the way.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const STYLES = read("styles.css");
const ACCOUNT = read("account/account.css");

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Declarations of the first rule that starts a line (or follows a block) with exactly `selector { … }`.
function rule(css, selector) {
  const match = new RegExp(`(?:^|\\n|\\})\\s*${escape(selector)}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(match, `rule not found: ${selector}`);
  return match[1];
}

// Content of the first `@media (query) { … }`, with its nested braces.
function media(css, query) {
  const start = css.indexOf(`@media (${query}) {`);
  assert.notEqual(start, -1, `media query not found: ${query}`);
  let depth = 0;
  for (let index = css.indexOf("{", start); index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}" && --depth === 0) return css.slice(css.indexOf("{", start) + 1, index);
  }
  throw new Error(`unterminated media query: ${query}`);
}

const declaration = (block, property) => new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*([^;]+)`).exec(block)?.[1].trim();

const TOKENS = Object.fromEntries([...rule(STYLES, ":root").matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
const resolve = (value) => {
  const token = /^var\(--([\w-]+)\)$/.exec(value);
  return token ? resolve(TOKENS[token[1]]) : value;
};

function rgb(value) {
  const color = resolve(value);
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const full = hex[1].length === 3 ? [...hex[1]].map((digit) => digit + digit).join("") : hex[1];
    return { channels: [0, 2, 4].map((offset) => parseInt(full.slice(offset, offset + 2), 16)), alpha: 1 };
  }
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(color);
  assert.ok(rgba, `color not understood: ${value}`);
  return { channels: rgba.slice(1, 4).map(Number), alpha: Number(rgba[4]) };
}

const luminance = ([red, green, blue]) => {
  const linear = (channel) => (channel / 255 <= 0.03928 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
};

// Contrast of `foreground` (alpha blended over the background) against `background`.
function contrast(foreground, background) {
  const back = rgb(background).channels;
  const front = rgb(foreground);
  const mixed = front.channels.map((channel, index) => channel * front.alpha + back[index] * (1 - front.alpha));
  const [light, dark] = [luminance(mixed), luminance(back)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const DARK_SURFACES = ["#10142a", "#171c2e", "#232627"];

test("placeholders and line numbers on the dark surfaces reach 4.5:1", () => {
  for (const [selector, property] of [[".plug-code input::placeholder", "color"], [".editor-input::placeholder", "color"], [".editor-gutter", "color"]]) {
    const color = declaration(rule(STYLES, selector), property);
    for (const surface of DARK_SURFACES) assert.ok(contrast(color, surface) >= 4.5, `${selector} on ${surface}: ${contrast(color, surface).toFixed(2)}`);
  }
});

test("hovered buttons and chips keep their text at 4.5:1", () => {
  const run = declaration(rule(STYLES, ".run-button:hover:not(:disabled)"), "background");
  assert.ok(contrast("#ffffff", run) >= 4.5, `Run on hover: ${contrast("#ffffff", run).toFixed(2)}`);
  const chip = rule(STYLES, ".attachment-chip button:hover");
  const surface = declaration(chip, "background");
  assert.ok(contrast(declaration(chip, "color"), surface) >= 4.5, "attachment action on hover");
});

test("the check of a finished « Bien démarrer » step is a 3:1 graphic", () => {
  const mark = rule(STYLES, ".start-step.is-done .start-mark");
  assert.ok(contrast(declaration(mark, "color"), declaration(mark, "background")) >= 3);
});

test("focus outlines reach 3:1 on the surface they sit on", () => {
  const tour = rule(STYLES, ".kenobi-tour .tg-dialog-footer button.tg-dialog-btn:focus-visible");
  assert.ok(contrast(declaration(tour, "outline").split(" ").pop(), "var(--panel)") >= 3, "tour buttons on the panel");
  const code = rule(STYLES, ".code-block :is(button, a):focus-visible");
  assert.ok(contrast(declaration(code, "outline").split(" ").pop(), "var(--code-surface)") >= 3, "copy button on the code head");
  assert.ok(contrast("var(--blue)", "var(--panel)") >= 3, "global outline on the panel");
});

test("the numbers of the welcome steps are text in the ink colour", () => {
  const marker = declaration(rule(STYLES, ".welcome-steps li::marker"), "color");
  assert.ok(contrast(marker, "var(--panel)") >= 4.5);
});

test("checkboxes, radios and file inputs of the dialogs keep the global focus outline", () => {
  assert.ok(!/\.sheet-dialog :is\(input, select, textarea\):focus-visible/.test(STYLES));
  const focus = /\.sheet-dialog :where\(([^)]*\)?[^)]*)\):focus-visible/.exec(STYLES);
  assert.ok(focus, "focus rule of the text fields");
  assert.ok(!/checkbox|radio|file/.test(focus[1]));
});

test("a toast never takes a click and does not sit over the input", () => {
  const toast = rule(STYLES, ".toast");
  assert.equal(declaration(toast, "pointer-events"), "none");
  assert.ok(declaration(toast, "top"));
  assert.ok(!declaration(toast, "bottom"));
});

test("a closed sliding panel is hidden, not only moved aside, and only an open one has a shadow", () => {
  for (const [query, selector, open] of [["max-width: 960px", ".context-panel", "body.context-open .context-panel"], ["max-width: 760px", ".sidebar", "body.sidebar-open .sidebar"]]) {
    const block = media(STYLES, query);
    const closed = rule(block, selector);
    assert.equal(declaration(closed, "visibility"), "hidden", selector);
    assert.match(declaration(closed, "transition"), /visibility 0s linear 220ms/, "hiding waits for the slide");
    assert.ok(!declaration(closed, "box-shadow"), `${selector} has no shadow while closed`);
    assert.equal(declaration(rule(block, open), "visibility"), "visible", open);
    assert.ok(declaration(rule(block, open), "box-shadow"), `${open} has the shadow`);
  }
});

test("the failed-save mark stays visible under 1180 px", () => {
  const block = media(STYLES, "max-width: 1180px");
  assert.ok(block.includes(".save-status:not(.is-error) { display: none; }"));
  assert.ok(!/\.save-status \{ display: none; \}/.test(block));
});

test("the folded rail shows the unread badge of « Mon compte »", () => {
  // Like the rail itself, only from 761 px.
  const badge = rule(media(ACCOUNT, "min-width: 761px"), "body.sidebar-rail .account-nav .account-badge");
  assert.match(declaration(badge, "display"), /^(inline-)?(grid|block|flex)$/);
});

test("a message subject wraps inside its bubble like the body", () => {
  assert.equal(declaration(rule(ACCOUNT, ".account-message-subject"), "overflow-wrap"), "anywhere");
});

test("the top bar actions never shrink, so the breadcrumb is the one that gives way", () => {
  assert.equal(declaration(rule(STYLES, ".topbar-actions"), "flex"), "none");
  assert.match(rule(STYLES, ".crumb-course"), /overflow:\s*hidden/);
});

test("the tabs of a dialog scroll instead of being cut, and the rule under them is not a border", () => {
  const tabs = rule(STYLES, ".sheet-tabs");
  assert.equal(declaration(tabs, "overflow-x"), "auto");
  assert.ok(!declaration(tabs, "border-bottom"));
});
