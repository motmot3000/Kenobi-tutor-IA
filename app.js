"use strict";

const C = window.KenobiCore;
const mainContent = document.getElementById("main-content");
const contextPanel = document.getElementById("context-panel");
const saveStatus = document.getElementById("save-status");
const toast = document.getElementById("toast");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const narrowScreen = window.matchMedia("(max-width: 960px)");
const sidebarDrawer = window.matchMedia("(max-width: 760px)");
const phoneScreen = window.matchMedia("(max-width: 560px)");
// Under this width the terminal drawer is hidden (styles.css): no terminal on phones.
const noTerminalScreen = window.matchMedia("(max-width: 760px)");
// Only the exercise cards depend on it.
noTerminalScreen.addEventListener?.("change", () => redrawExercises());
const settingsUi = window.KenobiSettings || null;
const callUi = window.KenobiCall || null;
const sounds = window.KenobiSounds || null;
const LAYOUT_KEY = "kenobi.layout.v1";
// Where the progress is saved: on the learner's account (online version) or on this computer or browser.
const SAVED_LABEL = window.KENOBI_BACKEND === "cloud" ? "Enregistré sur ton compte" : "Enregistré localement";

// Help the learner can ask for in one click (help-seeking stays their decision); core.js counts them for the memory.
const QUICK_ACTIONS = C.QUICK_ACTIONS;

let state = null;
// The saved state this page last read or wrote: its version tag, and its text, from which both this page's changes and
// those saved elsewhere are told (see adoptSavedState).
let stateTag = null;
let syncedState = "";
// The last saves sent without an answer, { updatedAt, body }: one of them may have gone through all the same.
let unanswered = [];
let checkingRemote = false;
let health = null;
// The last health check got no answer. The page keeps the previous answer then: a request that fails says nothing
// about whether a model is plugged.
let serverDown = false;
let settingsInfo = null;
// The page opens on the home page. « home » and « recalls » belong to no course: they show them all, without the
// lesson panel.
let currentView = "home";
const GLOBAL_VIEWS = new Set(["home", "recalls"]);
let activeSessionId = null;
let renderedChatSessionId = null;
let memoryText = "";
let memoryError = "";
let memoryRequest = 0;
let saveQueue = Promise.resolve();
// Every change asks for a save: how many did, and how many of them the saved state holds.
let changes = 0;
let savedChanges = 0;
const hasUnsaved = () => savedChanges < changes;
// A save that failed is tried again after this delay, which grows from one try to the next.
const RETRY_FIRST_MS = 5000;
const RETRY_LONGEST_MS = 30000;
let retryDelay = RETRY_FIRST_MS;
let retryTimer = null;
// Why the last save failed, as the learner was told: it is only said again if it changes.
let saveFailure = "";
let toastTimer = null;
let flashTimer = null;
// Button that opened the sliding panel now open: the focus returns to it on close.
let panelOpener = null;
let scrollChatAfterRender = false;
// The conversation is read from its bottom: it stays there through every redraw and resize, unless the learner
// scrolls up to read; sending a message brings it back down.
let chatPinned = true;
// The reply being written: { controller, messageId, sessionId, stoppable }. One at a time, whatever the session.
let streaming = null;
let pendingFrame = 0;
const terminal = window.KenobiTerminal || null;
// Files explicitly attached to the next message of a session, by session.
const drafts = new Map();
let dragDepth = 0;
const e = C.escapeHtml;
const icon = (name, className = "") => `<svg class="icon ${className}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const newId = (prefix) => `${prefix}-${crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
const plural = C.plural;
const layout = readLayout();
const isBusy = () => Boolean(streaming);
const learnerName = () => settingsInfo?.learner?.name?.trim() || "Toi";

function readLayout() {
  try {
    return { sidebar: "open", context: true, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) || "{}") };
  } catch {
    return { sidebar: "open", context: true };
  }
}

// The side panels fold to leave the middle to the conversation and the terminal; the choice is remembered.
function applyLayout({ store = false } = {}) {
  document.body.classList.toggle("sidebar-rail", layout.sidebar === "rail");
  document.body.classList.toggle("context-hidden", !layout.context);
  if (!store) return;
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    /* Private mode: the layout simply does not persist. */
  }
  window.dispatchEvent(new Event("resize"));
}

// Chosen in another tab: followed here, or the next change made in this one would undo it.
window.addEventListener("storage", ({ key }) => {
  if (key === LAYOUT_KEY || key === null) {
    Object.assign(layout, readLayout());
    applyLayout();
    window.dispatchEvent(new Event("resize"));
  }
  if (key === START_KEY || key === null) render();
});
const capitalize = (text) => String(text || "").replace(/^\s*\p{Ll}/u, (letter) => letter.toUpperCase());

// A request that never gets an answer must not freeze the save queue or the check for a newer state: it fails
// after a delay. Whatever it carries is only used once the whole answer has arrived in time.
const REQUEST_TIMEOUT_MS = 20000;
// A large state needs more than that to travel on a slow link, and a save that always fails blocks the conversation:
// one more second for every 32 KiB sent, then for every 32 KiB the answer announces.
const SLOW_LINK_BYTES_PER_SECOND = 32 * 1024;
const requestDelay = (bytes) => REQUEST_TIMEOUT_MS + Math.ceil((Number(bytes) || 0) / SLOW_LINK_BYTES_PER_SECOND) * 1000;

const readJson = (response) => response.json().catch(() => ({}));

// Resolves to { response, data }, `data` being what `read` made of the body.
function fetchWithin(path, options, read = readJson) {
  const controller = new AbortController();
  let timer;
  let over = false;
  let giveUp;
  const expired = new Promise((resolve, reject) => { giveUp = reject; });
  // Called again when the answer starts: its body gets the time its size needs.
  const allow = (bytes) => {
    clearTimeout(timer);
    if (over) return;
    timer = setTimeout(() => {
      controller.abort();
      giveUp(new Error(C.ERROR_TEXT.noAnswer));
    }, requestDelay(bytes));
  };
  allow(typeof options?.body === "string" ? options.body.length : 0);
  const answered = fetch(path, { ...options, signal: controller.signal })
    .then(async (response) => {
      allow(response.headers?.get("Content-Length"));
      return { response, data: await read(response) };
    });
  return Promise.race([answered, expired]).finally(() => {
    over = true;
    clearTimeout(timer);
  });
}

async function requestJson(path, options) {
  const { response, data } = await fetchWithin(path, options);
  if (!response.ok) throw C.httpError(response, data);
  return data;
}

function course() {
  return C.getCourse(state);
}

function activeSession() {
  return course()?.sessions.find((item) => item.id === activeSessionId) || null;
}

function courseOf(session) {
  return state.courses.find((item) => item.sessions.includes(session)) || null;
}

// `iconId`: the mark before the message, a check by default (« repeat » for something to try again).
function showToast(message, iconId = "check") {
  clearTimeout(toastTimer);
  toast.querySelector("span").textContent = message;
  toast.querySelector("use")?.setAttribute("href", `#i-${iconId}`);
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 5200);
}

const panelsOpen = () => document.body.classList.contains("sidebar-open") || document.body.classList.contains("context-open");

// A panel that slides over the page is modal while it is open: what lies under the veil is out of reach of the keyboard
// and of screen readers. Once closed the panel is out of reach itself, before the end of its movement.
function syncPanels() {
  const open = ["sidebar", "context"].find((name) => document.body.classList.contains(`${name}-open`));
  const setInert = (node, inert) => { if (node) node.inert = inert; };
  document.getElementById("page-backdrop").hidden = !open;
  setInert(document.getElementById("sidebar"), open ? open !== "sidebar" : sidebarDrawer.matches);
  setInert(contextPanel, open ? open !== "context" : narrowScreen.matches);
  setInert(document.querySelector(".main-shell"), open === "sidebar");
  for (const selector of [".topbar", ".terminal-drawer", ".primary-panel"]) setInert(document.querySelector(selector), open === "context");
}

// A sliding panel hides for good once closed, so the focus it held goes back to the button that opened it.
function closePanels() {
  const wasOpen = panelsOpen();
  document.body.classList.remove("sidebar-open", "context-open");
  syncPanels();
  if (!wasOpen) return;
  const active = document.activeElement;
  const lost = !active || active === document.body || active.closest(".sidebar, .context-panel, #page-backdrop");
  if (lost && panelOpener?.isConnected) panelOpener.focus({ preventScroll: true });
  panelOpener = null;
}

function openPanel(name, opener) {
  closePanels();
  panelOpener = opener;
  document.body.classList.add(`${name}-open`);
  syncPanels();
  const first = name === "sidebar" ? document.querySelector(".sidebar-close") : contextPanel.querySelector(".context-close");
  first?.focus({ preventScroll: true });
}

// A panel left open when the window grows past its breakpoint is a plain column again, but its veil would stay.
function dropPanelsOutOfRange() {
  if (!sidebarDrawer.matches) document.body.classList.remove("sidebar-open");
  if (!narrowScreen.matches) document.body.classList.remove("context-open");
  syncPanels();
}
narrowScreen.addEventListener("change", dropPanelsOutOfRange);
sidebarDrawer.addEventListener("change", dropPanelsOutOfRange);
syncPanels();

function transitionRender(update) {
  if (document.startViewTransition && !reducedMotion.matches) document.startViewTransition(update);
  else update();
}

// A view other than the conversation opens at its top; the conversation opens at its bottom (render). The view changes at
// once: only its drawing waits for the transition, which starts one frame later. The title takes the focus: a screen
// reader says where one has landed, and Tab goes on from there instead of the navigation. A panel closes first, since
// what it covers cannot have the focus.
function setView(view) {
  currentView = view;
  closePanels();
  transitionRender(() => {
    render();
    if (view !== "chat") mainContent.scrollTop = 0;
    mainContent.querySelector("h1")?.focus({ preventScroll: true });
  });
  if (view === "memory" && course()) loadMemory();
}

// Pending (streaming) replies never reach the disk: the server reads the saved state as context.
function snapshotState() {
  return JSON.stringify(state, (key, value) => (key === "messages" && Array.isArray(value) ? value.filter((message) => !message.pending) : value));
}

// The saved state carries a version tag. It can change elsewhere: a call through the voice gateway adds its turns
// to the session, another tab saves. This page then takes those changes in instead of overwriting them.
async function fetchState() {
  const { response, data: body } = await fetchWithin("api/state", { cache: "no-store" }, (answer) => answer.text());
  let saved = null;
  try {
    saved = JSON.parse(body);
  } catch {
    /* Not a state (a proxy answering in HTML): the error below says so. */
  }
  if (!response.ok || !saved) throw C.httpError(response, saved);
  return { saved, body, tag: (response.headers.get("ETag") || "").replace(/"/g, "") || null };
}

// Joins to this page's state what was saved elsewhere since the version they both come from. Only ever called on a state
// read in the save queue: behind a save of this page, an older answer would pass for changes that undo it.
function adoptSavedState({ saved, body, tag }) {
  const onScreen = course()?.id;
  // This page's own save, whose answer was lost: what it holds is no change from elsewhere.
  const sent = unanswered.find((item) => item.updatedAt === saved.updatedAt);
  const news = C.mergeStates(JSON.parse(sent ? sent.body : syncedState), state, saved);
  drawn.reading = null;
  unanswered = [];
  syncedState = body;
  stateTag = tag;
  if (news.removed.includes(onScreen)) {
    leaveCourse();
    if (!GLOBAL_VIEWS.has(currentView)) currentView = "overview";
  }
  if (!state.courses.some((item) => item.id === state.activeCourseId)) state.activeCourseId = state.courses[0]?.id || "";
  if (news.removed.length) forgetGoneCourses();
  return news;
}

function announceRemote({ changed, messages, added, removed }) {
  if (!changed) return;
  render();
  if (currentView === "memory" && course()) loadMemory();
  const notes = [];
  if (messages) notes.push(messages > 1 ? `${messages} messages sont arrivés d’ailleurs (appel, autre onglet ou appareil).` : "Un message est arrivé d’ailleurs (appel, autre onglet ou appareil).");
  if (added.length) notes.push(added.length > 1 ? `${added.length} cours ont été ajoutés ailleurs (autre onglet ou appareil).` : "Un cours a été ajouté ailleurs (autre onglet ou appareil).");
  if (removed.length) notes.push(removed.length > 1 ? `${removed.length} cours ont été supprimés ailleurs (autre onglet ou appareil).` : "Un cours a été supprimé ailleurs (autre onglet ou appareil).");
  if (notes.length) showToast(notes.join(" "));
}

// One attempt to save the state as it is now; false when the saved state has changed elsewhere.
async function postState() {
  const included = changes;
  const { updatedAt } = state;
  const snapshot = snapshotState();
  const headers = { "Content-Type": "application/json" };
  if (stateTag) headers["If-Match"] = `"${stateTag}"`;
  const { response, data } = await fetchWithin("api/state", { method: "POST", headers, body: snapshot }).catch((error) => {
    unanswered = [...unanswered.slice(-2), { updatedAt, body: snapshot }];
    throw error;
  });
  if (response.status === 409 && data.conflict) return false;
  if (!response.ok) {
    // The server says it in its own words; a proxy in front of it does not.
    const tooHeavy = response.status === 413 && !data.error;
    const error = tooHeavy ? new Error("Ton parcours est trop lourd pour être enregistré : supprime un cours dont tu n’as plus besoin.") : C.httpError(response, data);
    throw Object.assign(error, { status: response.status });
  }
  if (data.tag) stateTag = data.tag;
  unanswered = [];
  syncedState = snapshot;
  savedChanges = included;
  return true;
}

// A save refused because another page has just saved is merged with it, then sent again.
const SAVE_ATTEMPTS = 3;

// Something changed: asks for a save. Resolves to true once the state is saved, false when the save failed.
function persist() {
  if (!state) return saveQueue;
  const timestamp = new Date().toISOString();
  state.updatedAt = timestamp;
  if (course()) course().updatedAt = timestamp;
  if (!hasUnsaved()) window.addEventListener("beforeunload", confirmLeaving);
  changes += 1;
  return save();
}

// The browser asks before it closes the page: only while something is not saved.
function confirmLeaving(event) {
  event.preventDefault();
  event.returnValue = "";
}

// A turn of the save queue, which goes on whether it succeeds or not. The state is read when the turn comes: changes
// that waited together leave together.
function save() {
  saveQueue = saveQueue.then(async () => {
    if (!hasUnsaved()) return true;
    clearTimeout(retryTimer);
    saveStatus.textContent = "Enregistrement…";
    saveStatus.className = "save-status is-saving";
    try {
      let saved = await postState();
      for (let attempt = 1; !saved && attempt < SAVE_ATTEMPTS; attempt += 1) {
        announceRemote(adoptSavedState(await fetchState()));
        saved = await postState();
      }
      if (!saved) throw new Error("l’état change ailleurs en même temps, réessaie dans un instant.");
      saveStatus.textContent = SAVED_LABEL;
      saveStatus.className = "save-status";
      saveStatus.removeAttribute("title");
      saveFailure = "";
      retryDelay = RETRY_FIRST_MS;
      if (!hasUnsaved()) window.removeEventListener("beforeunload", confirmLeaving);
      return true;
    } catch (error) {
      // Refused for what it is (too heavy, not valid), the same state would be refused again: it waits for a change,
      // or for the learner to come back to the page.
      const refused = error.status >= 400 && error.status < 500 && ![408, 409, 429].includes(error.status);
      const reason = C.userMessage(error);
      const told = refused ? reason : `${reason} Kenobi réessaie aussi tout seul.`;
      saveStatus.textContent = "Échec de l’enregistrement";
      saveStatus.className = "save-status is-error";
      // Under 1180 px the bar only shows a mark: the reason stays in its tooltip once the toast is gone.
      saveStatus.title = told;
      if (reason !== saveFailure) showToast(`Modification conservée à l’écran, mais non enregistrée : ${told}`, "info");
      saveFailure = reason;
      if (!refused) {
        retryTimer = setTimeout(save, retryDelay);
        retryDelay = Math.min(retryDelay * 2, RETRY_LONGEST_MS);
      }
      return false;
    }
  });
  return saveQueue;
}

// Back on the page, or online again: what is not saved goes at once, and takes in what changed elsewhere on its way.
function catchUp() {
  if (!hasUnsaved()) return checkRemoteState();
  retryDelay = RETRY_FIRST_MS;
  return save();
}

// Looks for a newer saved state while the page is visible (a call through the voice gateway, another tab).
async function checkRemoteState() {
  if (!state || document.hidden || checkingRemote) return;
  checkingRemote = true;
  try {
    await saveQueue;
    const { tag } = await requestJson("api/state/tag");
    if (!tag || !stateTag || tag === stateTag) return;
    const reading = saveQueue.then(async () => {
      if (tag !== stateTag) announceRemote(adoptSavedState(await fetchState()));
    });
    saveQueue = reading.catch(() => false);
    await reading;
  } catch {
    /* Server unreachable for a moment: the next check will tell. */
  } finally {
    checkingRemote = false;
  }
}

// Drawing again replaces the element that holds the focus. The same one (its data, and its rank among those that carry the
// same) gets it back. When it is gone, or waits for a reply, the message box takes over from the buttons around it (not
// on a phone, whose keyboard would hide the reply) and the page itself from the others: Tab goes on from there, not from
// the top of the window.
function keepFocus() {
  const held = document.activeElement;
  const root = [mainContent, contextPanel, document.getElementById("course-list")].find((panel) => panel !== held && panel.contains(held));
  if (!root) return () => {};
  const data = Object.entries(held.dataset).map(([key, value]) => `[data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}="${CSS.escape(value)}"]`).join("");
  const selector = held.id ? `#${CSS.escape(held.id)}` : data;
  const rank = selector ? [...root.querySelectorAll(selector)].indexOf(held) : -1;
  const writing = Boolean(held.closest(".composer-wrap")) && (!phoneScreen.matches || held.matches(":focus-visible"));
  return () => {
    if (held.isConnected) return;
    const again = rank === -1 ? null : root.querySelectorAll(selector)[rank];
    const next = (again && !again.disabled && again) || (writing && document.getElementById("message-input")) || (root === mainContent && mainContent);
    if (next) next.focus({ preventScroll: true });
  };
}

function render() {
  if (!state) return;
  const giveFocusBack = keepFocus();
  const input = document.getElementById("message-input");
  const sameChat = currentView === "chat" && renderedChatSessionId === activeSessionId;
  const keepDraft = input && sameChat;
  const draft = keepDraft ? { value: input.value, start: input.selectionStart, end: input.selectionEnd, focused: document.activeElement === input, height: input.style.height } : null;
  const readingAt = mainContent.scrollTop;

  const currentCourse = course();
  renderSidebar(currentCourse);
  renderTopbar(currentCourse);
  let content;
  if (!currentCourse) {
    content = renderNoCourse();
    renderedChatSessionId = null;
  } else if (currentView === "chat") {
    const session = activeSession();
    content = renderChat(session);
    renderedChatSessionId = session ? session.id : null;
  } else {
    if (currentView === "home") content = renderHome();
    else if (currentView === "recalls") content = renderRecalls();
    else if (currentView === "sessions") content = renderSessions();
    else if (currentView === "memory") content = renderMemory();
    else content = renderOverview();
    renderedChatSessionId = null;
  }
  const global = Boolean(currentCourse) && GLOBAL_VIEWS.has(currentView);
  mainContent.innerHTML = content;
  mainContent.querySelector("h1")?.setAttribute("tabindex", "-1"); // for setView
  // Not « data-view » : that attribute marks the navigation buttons, and a click anywhere in the conversation
  // would then reopen the view and scroll it back to the top.
  mainContent.dataset.screen = currentCourse ? currentView : "empty";
  document.body.classList.toggle("view-global", global);
  contextPanel.innerHTML = currentCourse && !global ? renderContext() : "";

  const nextInput = document.getElementById("message-input");
  if (draft && nextInput) {
    nextInput.value = draft.value;
    nextInput.style.height = draft.height;
    if (draft.focused) {
      nextInput.focus({ preventScroll: true });
      nextInput.setSelectionRange(draft.start, draft.end);
    }
  }
  giveFocusBack();
  if (currentView === "chat") {
    // Another session, or a message just sent: back to the bottom. Otherwise the reader stays where he was.
    if (scrollChatAfterRender || !sameChat) chatPinned = true;
    scrollChatAfterRender = false;
    if (chatPinned) pinChat();
    else mainContent.scrollTop = readingAt;
  }
  watchChatSize();
  terminal?.setLesson(currentLesson());
  callUi?.syncPlace();
}

function renderSidebar(currentCourse) {
  const sessionCount = document.getElementById("session-count");
  sessionCount.textContent = String(currentCourse?.sessions.length || 0);
  sessionCount.hidden = !currentCourse?.sessions.length;
  document.getElementById("course-count").textContent = String(state.courses.length);
  document.getElementById("course-list").innerHTML = state.courses.map((item) => {
    const progress = C.getProgress(item);
    const active = item.id === currentCourse?.id;
    return `
      <button class="course-button ${active ? "is-active" : ""}" type="button" data-action="switch-course" data-course-id="${e(item.id)}" ${active ? 'aria-current="true"' : ""} title="${e(item.title)}">
        <span class="course-monogram" aria-hidden="true">${e(C.courseMonogram(item))}</span>
        <span class="course-button-copy"><strong>${e(C.courseShort(item))}</strong><span>${progress.percent} % · ${progress.done}/${plural(progress.total, "leçon")}</span></span>
        <span class="course-progress" aria-hidden="true"><span style="width:${progress.percent}%"></span></span>
      </button>`;
  }).join("");
  const waiting = allRecalls().length;
  const recallCount = document.getElementById("recall-count");
  if (recallCount) {
    recallCount.textContent = String(waiting);
    recallCount.hidden = !waiting;
  }
  // A conversation is shown under the entry it belongs to: the plan for a lesson, the recalls for a recall.
  const shown = currentView !== "chat" ? currentView : activeSession()?.recallId ? "recalls" : "overview";
  document.querySelectorAll("[data-view]").forEach((button) => {
    const view = button.dataset.view;
    const active = (Boolean(currentCourse) || GLOBAL_VIEWS.has(view)) && view === shown;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
}

function renderTopbar(currentCourse) {
  const titles = { home: "Accueil", recalls: "Révisions", overview: "Plan du cours", sessions: "Séances de travail", memory: "Mémoire du cours" };
  const session = currentCourse && currentView === "chat" ? activeSession() : null;
  const global = !currentCourse || GLOBAL_VIEWS.has(currentView);
  let sub = "";
  if (session) {
    const validated = C.getLesson(currentCourse, session.lessonId)?.status === "done";
    const label = session.recallId ? (session.status === "active" ? "Révision en cours" : "Révision terminée")
      : session.status === "active" ? "Séance en cours" : validated ? "Leçon validée" : "Séance close";
    sub = `${label} · ${C.formatDate(session.updatedAt)}`;
  }
  // The first crumb leads one level up: the home page from a view of all the courses, the plan from a course.
  const crumb = document.getElementById("topbar-course");
  crumb.textContent = global ? "Kenobi" : C.courseShort(currentCourse);
  crumb.dataset.action = global ? "go-home" : "go-overview";
  crumb.title = global ? "Accueil" : "Plan du cours";
  document.getElementById("topbar-title").textContent = !currentCourse ? "Bienvenue" : session ? session.title : titles[currentView] || titles.overview;
  document.getElementById("topbar-sub").textContent = sub;
  document.title = !currentCourse ? "Kenobi · Tuteur de code" : global ? `Kenobi · ${titles[currentView]}` : `Kenobi · ${C.courseShort(currentCourse)}`;
  // « Théorie » : in a lesson whose opening course has been given.
  const theoryButton = document.getElementById("theory-button");
  if (theoryButton) theoryButton.hidden = !(session && !session.recallId && C.lessonTheory(currentCourse, session.lessonId, session.id));
}

// ── Théorie de la leçon : une fiche par-dessus l'interface, qu'on relit puis qu'on ferme ──

const theoryDialog = document.getElementById("theory-dialog");
let theoryFrom = null;

function renderTheoryCode(content, language) {
  const output = C.isOutputLanguage(language);
  return `<div class="code-block ${output ? "is-output" : ""}"><div class="code-head"><span class="code-language">${icon(output ? "terminal" : "code")}${e(C.languageLabel(language))}</span></div><pre><code>${C.highlightCode(content, language)}</code></pre></div>`;
}

// The sheet grows out of the button that opened it and goes back into it: one sees where to find it again.
// Decoration only: a browser that refuses an animation (`::backdrop` is not animatable everywhere) or does not play
// it simply skips it.
const THEORY_CLOSE_MS = 220;
function theoryMotion(opening) {
  const visible = (node) => Boolean(node?.isConnected && node.getClientRects().length);
  const anchor = visible(theoryFrom) ? theoryFrom : document.getElementById("theory-button");
  const from = visible(anchor) ? anchor.getBoundingClientRect() : null;
  if (!from || reducedMotion.matches || !theoryDialog.animate) return null;
  const box = theoryDialog.getBoundingClientRect();
  const dx = from.left + from.width / 2 - (box.left + box.width / 2);
  const dy = from.top + from.height / 2 - (box.top + box.height / 2);
  const folded = { transform: `translate(${dx}px, ${dy}px) scale(0.06)`, opacity: 0 };
  const open = { transform: "translate(0, 0) scale(1)", opacity: 1 };
  const timing = { duration: opening ? 280 : THEORY_CLOSE_MS, easing: opening ? "cubic-bezier(0.22, 0.61, 0.36, 1)" : "cubic-bezier(0.55, 0, 0.75, 0.2)" };
  try {
    theoryDialog.animate(opening ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], { ...timing, pseudoElement: "::backdrop" });
  } catch { /* ::backdrop not animatable here */ }
  try {
    return theoryDialog.animate(opening ? [folded, open] : [open, folded], timing);
  } catch {
    return null;
  }
}

function openTheory(trigger) {
  const currentCourse = course();
  const session = currentView === "chat" ? activeSession() : null;
  if (!currentCourse || !session || !theoryDialog) return;
  const theory = C.lessonTheory(currentCourse, session.lessonId, session.id);
  if (!theory) return showToast("Pas encore de théorie pour cette leçon : Kenobi la donne au début de la leçon.");
  const lesson = C.getLesson(currentCourse, session.lessonId);
  const criteria = (theory.criteria || []).filter(Boolean);
  theoryDialog.innerHTML = `
    <header class="sheet-head theory-head">
      <div><span class="theory-kicker">${icon("book")}Théorie de la leçon${lesson?.moduleTitle ? ` · ${e(lesson.moduleTitle)}` : ""}</span><h2 id="theory-title">${e(lesson?.title || session.title)}</h2></div>
      <button class="icon-button" type="button" data-action="close-theory" aria-label="Fermer la théorie" title="Fermer (Échap)">${icon("close")}</button>
    </header>
    <div class="sheet-body theory-body">
      <div class="message-text theory-text">${C.renderMarkdown(theory.text, { code: renderTheoryCode })}</div>
      ${theory.objective ? `<section class="lesson-card theory-goal" aria-label="Objectif de la leçon"><div class="card-head">${icon("target")}<span>Objectif de la leçon</span></div><p class="card-objective">${C.inlineMarkdown(capitalize(theory.objective))}</p>${criteria.length ? `<ul class="card-criteria">${criteria.map((item) => `<li>${icon("check")}<span>${C.inlineMarkdown(capitalize(item))}</span></li>`).join("")}</ul>` : ""}</section>` : ""}
    </div>
    <footer class="theory-foot"><span>${icon("info")}Relis, puis ferme la fiche pour répondre de mémoire.</span><button class="button primary" type="button" data-action="close-theory">${icon("check")}J’ai relu</button></footer>`;
  theoryFrom = trigger || document.getElementById("theory-button");
  theoryDialog.showModal();
  theoryDialog.querySelector(".theory-body")?.scrollTo(0, 0);
  theoryDialog.querySelector(".theory-foot .button")?.focus({ preventScroll: true });
  theoryMotion(true);
}

// The sheet always closes: at the end of its animation, or a moment later if the browser never plays it (background
// tab, window that does not paint), so a stuck animation can never keep it on screen.
function closeTheory() {
  if (!theoryDialog?.open || theoryDialog.dataset.closing) return;
  theoryDialog.getAnimations?.({ subtree: true }).forEach((animation) => animation.cancel());
  const motion = theoryMotion(false);
  if (!motion) {
    theoryDialog.close();
    return;
  }
  theoryDialog.dataset.closing = "1";
  const finish = () => {
    if (!theoryDialog.dataset.closing) return;
    delete theoryDialog.dataset.closing;
    theoryDialog.close();
    theoryDialog.getAnimations?.({ subtree: true }).forEach((animation) => animation.cancel());
  };
  motion.finished.then(finish, finish);
  setTimeout(finish, THEORY_CLOSE_MS + 150);
}

theoryDialog?.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeTheory();
});
theoryDialog?.addEventListener("click", (event) => {
  if (event.target === theoryDialog) closeTheory();
});
theoryDialog?.addEventListener("close", () => {
  if (theoryFrom?.isConnected) theoryFrom.focus({ preventScroll: true });
});

// ── Accueil : où tu en es, reprendre, tes cours ─────────────────────────────

function renderEmblem(item) {
  const emblem = C.courseEmblem(item);
  return `<span class="course-emblem" aria-hidden="true">${emblem.kind === "icon" ? icon(emblem.value) : e(emblem.value)}</span>`;
}

// « hier », « aujourd’hui », « le 12 déc. » : a day inside a sentence.
function dayInSentence(value) {
  const day = C.formatDate(value);
  return /^\d/.test(day) ? `le ${day}` : day.toLowerCase();
}

// Where the learning stands, in words: the lesson to take up and its place in its course, then the last session.
function homeSentence(point, summary) {
  if (!summary.sessions && !summary.done) return "Tout est prêt pour ta première leçon : Kenobi commence par un cours court, puis te fait pratiquer.";
  const day = summary.last && !Number.isNaN(new Date(summary.last.session.updatedAt).getTime()) ? dayInSentence(summary.last.session.updatedAt) : "";
  // « le 17 déc. » already ends its sentence.
  const last = day ? ` Dernière séance ${day}${day.endsWith(".") ? "" : "."}` : "";
  if (!point) return `Toutes tes leçons sont validées.${last}`;
  const lessons = C.getLessons(point.course);
  const rank = point.lesson ? lessons.findIndex((entry) => entry.id === point.lesson.id) + 1 : 0;
  const short = e(C.courseShort(point.course));
  const place = rank ? `leçon ${rank} sur ${lessons.length} du cours ${short}` : `dans le cours ${short}`;
  return `${point.session ? "Tu en es à" : "Ta prochaine leçon :"} « ${e(point.lesson?.title || point.session?.title || "")} », ${place}.${last}`;
}

// The lesson to take up: the session in progress, otherwise the next lesson of the plan.
function renderHomeResume(point) {
  if (!point) {
    return `
      <section class="home-resume" aria-labelledby="home-resume-title">
        <h2 id="home-resume-title">Tous tes cours sont validés</h2>
        <p class="home-resume-text">Rouvre une leçon depuis le plan d’un cours pour la retravailler, ou ajoute un nouveau cours.</p>
        <div class="home-resume-actions"><button class="button primary" type="button" data-action="import-course">${icon("plus")}Ajouter un cours</button></div>
      </section>`;
  }
  const { course: item, session, lesson } = point;
  const objectives = (lesson?.objectives || []).filter(Boolean);
  const text = objectives.length ? objectives.map((entry) => capitalize(entry)).join("\u00a0· ")
    : session ? "Ta séance t’attend là où tu l’as laissée." : "Kenobi commence par le cours et l’objectif du jour, puis te fait pratiquer.";
  const next = lesson ? C.upcomingLessons(item, lesson.id)[0] : null;
  return `
    <section class="home-resume" aria-labelledby="home-resume-title">
      <div class="home-resume-head">
        ${renderEmblem(item)}
        <div class="home-resume-course"><strong>${e(C.courseShort(item))}</strong>${lesson?.moduleTitle ? `<span>${e(lesson.moduleTitle)}</span>` : ""}</div>
        <span class="session-state${session ? "" : " completed"}">${session ? "En cours" : "À commencer"}</span>
      </div>
      <h2 id="home-resume-title">${e(lesson?.title || session?.title || "")}</h2>
      <p class="home-resume-text">${e(text)}</p>
      <div class="lesson-meta">${lesson?.duration ? `<span>${icon("clock")}${e(lesson.duration)} min environ</span>` : ""}${next ? `<span>${icon("arrow")}Ensuite : « ${e(next.title)} »</span>` : ""}</div>
      <div class="home-resume-actions">
        <button class="button primary" type="button" data-action="resume-course" data-course-id="${e(item.id)}">${session ? "Reprendre la leçon" : "Commencer la leçon"}${icon("arrow")}</button>
        <button class="button ghost" type="button" data-action="switch-course" data-course-id="${e(item.id)}">Plan du cours</button>
      </div>
    </section>`;
}

// The progress of a course drawn module by module: a segment per module, as wide as it has lessons, filled with
// what is validated.
function renderCourseTrack(item) {
  const progress = C.getProgress(item);
  const segments = C.courseOutline(item).map((module) => {
    const state = module.done === module.total ? " is-done" : module.current ? " is-current" : "";
    return `<span class="track-module${state}" style="flex-grow:${module.total}" title="${e(module.title)} · ${module.done}/${module.total}"><span style="width:${Math.round((module.done * 100) / module.total)}%"></span></span>`;
  }).join("");
  return `<div class="course-track" role="img" aria-label="${plural(progress.done, "leçon")} validée${progress.done > 1 ? "s" : ""} sur ${progress.total}">${segments}</div>`;
}

// Where « Reprendre » leads in a course, and what its cards announce: the session in progress touched last, whatever its
// place in the plan, otherwise the next lesson. The home page picks its lesson the same way among all the courses
// (C.resumePoint).
function resumeTarget(item) {
  const session = C.sortedSessions(item).find((entry) => entry.status === "active" && !entry.recallId) || null;
  // A session whose lesson has left the plan still has its own title.
  return { session, lesson: session ? C.getLesson(item, session.lessonId) || { title: session.title } : C.getProgress(item).current };
}

function renderHomeCourse(item) {
  const progress = C.getProgress(item);
  const { session, lesson } = resumeTarget(item);
  const after = lesson ? C.upcomingLessons(item, lesson.id)[0] : null;
  const tools = C.courseTools(item);
  const facts = [item.level ? capitalize(item.level) : "", tools.terminal ? tools.label : ""].filter(Boolean);
  const row = (label, title) => title ? `<div><dt>${label}</dt><dd>${e(title)}</dd></div>` : "";
  return `
    <article class="home-course">
      <div class="home-course-head">
        ${renderEmblem(item)}
        <div class="home-course-name"><h3>${e(C.courseShort(item))}</h3>${facts.length ? `<span>${e(facts.join(" · "))}</span>` : ""}</div>
        <strong class="home-course-percent">${progress.percent} %</strong>
      </div>
      ${renderCourseTrack(item)}
      <p class="home-course-where"><span>${e(lesson ? lesson.moduleTitle || "Séance en cours" : progress.total ? "Cours terminé" : "Aucune leçon dans ce cours")}</span><span>${progress.done} sur ${plural(progress.total, "leçon")}</span></p>
      ${lesson ? `<dl class="home-course-lessons">${row(session ? "En cours" : "À suivre", lesson.title)}${row("Ensuite", after?.title)}</dl>` : ""}
      <div class="home-course-actions">
        ${lesson ? `<button class="button secondary" type="button" data-action="resume-course" data-course-id="${e(item.id)}">${session ? "Reprendre" : progress.done ? "Continuer" : "Commencer"}${icon("arrow")}</button>` : ""}
        <button class="button ghost" type="button" data-action="switch-course" data-course-id="${e(item.id)}">Plan du cours</button>
      </div>
    </article>`;
}

function renderHome() {
  const point = C.resumePoint(state);
  const summary = C.learningSummary(state);
  const name = settingsInfo?.learner?.name?.trim();
  const title = name ? e(name) : summary.sessions || summary.done ? "voici où tu en es" : "bienvenue dans Kenobi";
  return `
    <section class="home-view" aria-labelledby="home-title">
      <header class="home-hello">
        <img class="home-mascot" src="assets/kenobi-mascotte.svg" alt="" width="84" height="84">
        <div><h1 id="home-title">${C.greeting()}, ${title}</h1><p>${homeSentence(point, summary)}</p></div>
      </header>
      ${renderGetStarted(course())}
      <div class="home-now">${renderHomeResume(point)}${renderHomeRecalls()}</div>
      <section class="home-courses" aria-labelledby="home-courses-title">
        <div class="section-heading"><h2 id="home-courses-title">Mes cours</h2><span>${state.courses.length} cours</span></div>
        <div class="home-course-grid">
          ${state.courses.map(renderHomeCourse).join("")}
          <button class="home-add-course" type="button" data-action="import-course">${icon("plus")}<span><strong>Ajouter un cours</strong><span>Depuis un document Markdown, ou écrit par ton IA à partir de ce que tu veux apprendre.</span></span></button>
        </div>
      </section>
    </section>`;
}

// ── Révisions à la demande : de courtes séances facultatives sur ce que la mémoire note fragile ──

// The packs still to do, course by course, each with what it shows.
function allRecalls() {
  return (state?.courses || []).flatMap((item) => C.pendingRecalls(item).map((recall) => ({ course: item, recall, details: C.recallDetails(item, recall) })));
}

// The weak notions that are in no pack yet, course by course: a course gets its next recall once it has enough.
function waitingNotions() {
  return (state?.courses || []).map((item) => {
    const packed = C.pendingRecalls(item).reduce((sum, recall) => sum + recall.items.length, 0);
    return { course: item, count: Math.max(0, C.weakSkills(item.memory, Infinity).length - packed) };
  }).filter((entry) => entry.count);
}

// On the home page: the way to the recalls, tinted when one is ready.
function renderHomeRecalls() {
  const recalls = allRecalls();
  if (!recalls.length) {
    return `
      <section class="home-recalls" aria-labelledby="home-recalls-title">
        <h2 id="home-recalls-title">${icon("repeat")}Révisions</h2>
        <div class="home-recalls-body"><p>Rien à revoir pour l’instant. Quand quelques notions t’auront résisté, Kenobi en fera une révision de 5 à 10 minutes.</p></div>
        <button class="button secondary" type="button" data-view="recalls">Voir les révisions${icon("arrow")}</button>
      </section>`;
  }
  const several = recalls.length > 1;
  return `
    <section class="home-recalls is-ready" aria-labelledby="home-recalls-title">
      <h2 id="home-recalls-title">${icon("repeat")}Révisions<span class="home-recalls-count">${recalls.length}</span></h2>
      <div class="home-recalls-body">
        <p>${several ? `${recalls.length} révisions prêtes` : "Une révision prête"}, de 5 à 10 minutes${several ? " chacune" : ""}, pour réactiver ce qui t’a résisté. Rien d’obligatoire.</p>
        <ul class="home-recall-list">${recalls.slice(0, 3).map(({ course: item, recall, details }) => `<li><strong>Révision ${e(recall.number)}</strong><span>${e(C.courseShort(item))} · ${plural(details.items.length, "notion")}</span></li>`).join("")}</ul>
        ${several ? "" : `<p class="home-recall-notions">${recalls[0].details.items.map((entry) => C.inlineMarkdown(capitalize(entry.name))).join("\u00a0· ")}</p>`}
      </div>
      <button class="button dark" type="button" data-view="recalls">${icon("repeat")}Voir les révisions${icon("arrow")}</button>
    </section>`;
}

function renderRecallCard({ course: item, recall, details }) {
  const tried = Number(recall.attempts) > 0;
  const running = Boolean(details.session);
  const pill = running ? `<span class="session-state">En cours</span>` : tried ? `<span class="session-state is-retry">À retenter</span>` : "";
  const facts = [plural(details.items.length, "notion"), `${details.minutes} min environ`];
  if (tried && recall.triedAt) facts.push(`dernier essai ${dayInSentence(`${recall.triedAt}T12:00:00`)}`);
  return `
    <article class="recall-pack">
      <div class="recall-pack-head">
        ${renderEmblem(item)}
        <div class="recall-pack-name"><h3>Révision ${e(recall.number)}</h3><span>${e(C.courseShort(item))} · ${e(facts.join(" · "))}</span></div>
        ${pill}
      </div>
      ${details.modules.length ? `<p class="recall-pack-modules">${icon("map")}<span>${details.modules.map((title) => e(title)).join(" · ")}</span></p>` : ""}
      <ul class="recall-notions">${details.items.map((entry) => `<li class="is-${e(entry.level)}"><span>${C.inlineMarkdown(capitalize(entry.name))}</span></li>`).join("")}</ul>
      <div class="recall-pack-actions">
        <button class="button ${running ? "secondary" : "primary"}" type="button" data-action="start-recall" data-course-id="${e(item.id)}" data-recall-id="${e(recall.id)}">${running ? "Reprendre" : tried ? "Réessayer" : "Commencer"}${icon("arrow")}</button>
        ${tried && !running ? `<span class="card-note">Elle est restée telle quelle : mêmes notions, d’autres questions.</span>` : ""}
      </div>
    </article>`;
}

function renderRecalls() {
  const recalls = allRecalls();
  const waiting = waitingNotions();
  const done = state.courses.reduce((count, item) => count + (item.memory?.recalls || []).filter((recall) => recall?.status === "done").length, 0);
  const notes = [];
  if (waiting.length) {
    const list = waiting.map((entry) => `${plural(entry.count, "notion")} en ${e(C.courseShort(entry.course))}`).join(", ");
    notes.push(`En attente : ${list}. Une révision se prépare dès qu’un cours en compte ${C.RECALL_MIN}.`);
  }
  if (done) notes.push(`${plural(done, "révision")} déjà ${done > 1 ? "faites" : "faite"}.`);
  return `
    <section class="recalls-view" aria-labelledby="recalls-title">
      <header class="view-heading"><div><h1 id="recalls-title">Révisions</h1><p>De courtes séances facultatives, de 5 à 10 minutes, sur ce qui t’a résisté pendant tes leçons : des QCM, des questions courtes, de tout petits exercices. Une révision réussie quitte la liste ; ratée, elle reste telle quelle pour un autre jour.</p></div></header>
      ${recalls.length ? `<div class="recall-list">${recalls.map(renderRecallCard).join("")}</div>` : `
        <div class="recall-empty">
          <img src="assets/kenobi-mascotte.svg" alt="" width="96" height="96">
          <h2>Rien à réviser pour l’instant</h2>
          <p>Kenobi note dans sa mémoire ce qui te coûte encore. Dès que ${C.RECALL_MIN} notions fragiles se sont accumulées dans un cours, il en fait une révision ici.</p>
          <button class="button secondary" type="button" data-action="go-home">${icon("back")}Retour à l’accueil</button>
        </div>`}
      ${notes.length ? `<p class="recall-foot">${icon("info")}<span>${notes.join(" ")}</span></p>` : ""}
    </section>`;
}

// Opens a recall: its session in progress, otherwise a new one. The lesson in progress keeps its own session.
function startRecall(courseId, recallId) {
  if (refuseWhileBusy() || !showCourse(courseId)) return;
  const currentCourse = course();
  const recall = C.pendingRecalls(currentCourse).find((item) => item.id === recallId);
  if (!recall) {
    setView("recalls");
    return showToast("Cette révision n’est plus à faire.");
  }
  let session = C.sortedSessions(currentCourse).find((item) => item.recallId === recallId && item.status === "active");
  const created = !session;
  if (!session) {
    session = C.createRecallSession(currentCourse, recall);
    currentCourse.sessions.push(session);
  }
  openChat(session);
  if (created) persist();
}

// The start of a recall session, before the first message.
function renderRecallStart(session) {
  const currentCourse = course();
  const recall = C.pendingRecalls(currentCourse).find((item) => item.id === session.recallId);
  const details = recall ? C.recallDetails(currentCourse, recall) : null;
  const connected = !health || health.agent?.configured;
  return `
    <div class="chat-start">
      <img class="chat-start-mascot" src="assets/kenobi-mascotte.svg" alt="" width="112" height="112">
      <h2>${e(session.title)}</h2>
      ${details ? `<ul class="recall-notions">${details.items.map((entry) => `<li class="is-${e(entry.level)}"><span>${C.inlineMarkdown(capitalize(entry.name))}</span></li>`).join("")}</ul>` : ""}
      <p>${details ? `Rien de nouveau ici : ${details.minutes} minutes environ de questions vives sur ces notions. À la fin, Kenobi dit si la révision est réussie ou s’il vaut mieux la refaire un autre jour.` : "Cette révision n’est plus à faire : ses notions ont progressé depuis."}</p>
      ${details && connected ? `<button class="button primary" type="button" data-action="start-session">Commencer la révision${icon("arrow")}</button>` : ""}
      ${details ? "" : `<button class="button secondary" type="button" data-view="recalls">Voir les révisions</button>`}
    </div>`;
}

const recallOutcome = (session, fields) => C.recallOutcome(C.sessionRecall(courseOf(session) || course(), session)
  || { items: (fields.revu || []).map((line) => String(line).split("|")[0].trim()).filter(Boolean) }, fields);

// How a recall session ended, as it was then: { messageId, passed, items }, null while it goes on. Its pack goes on
// without it (tried again, passed another day), its notions too. A session closed before the result was kept with it is
// read again from the reply that closed it.
function recallEnd(session) {
  if (session.status === "active") return null;
  if (session.recallResult) return session.recallResult;
  for (const message of session.messages) {
    if (C.normalizeRole(message.role) !== "tutor" || message.pending || message.error) continue;
    const fields = C.extractKenobiBlocks(message.content).blocks.map(C.recallFields).find(Boolean);
    if (fields) return { messageId: message.id, ...recallOutcome(session, fields) };
  }
  return null;
}

// Where the pack of a session that did not pass stands now: still to do, passed since, or gone with its notions.
function recallSince(session) {
  const owner = courseOf(session) || course();
  if (C.sessionRecall(owner, session)?.status === "done") return "passed";
  return C.pendingRecalls(owner).some((recall) => recall.id === session.recallId) ? "todo" : "gone";
}

// The icon and its colour say how each notion went: a screen reader hears it in words.
function renderRecallMarks(items, label = "") {
  return `<ul class="recall-marks"${label ? ` aria-labelledby="${label}"` : ""}>${items.map(({ name, ok }) => `<li class="${ok === true ? "is-ok" : ok === false ? "is-miss" : ""}">${icon(ok === true ? "check" : "repeat")}<span>${C.inlineMarkdown(capitalize(name))}<span class="sr-only"> : ${ok === true ? "retrouvée" : ok === false ? "à revoir" : "sans avis"}</span></span></li>`).join("")}</ul>`;
}

// The end of a recall in the conversation: passed, or to be tried again another day, notion by notion.
function renderRecallResult(fields, message, session) {
  const end = recallEnd(session);
  const outcome = end?.messageId === message.id ? end : recallOutcome(session, fields);
  const title = outcome.passed ? "Révision réussie" : "À refaire un autre jour";
  const note = outcome.passed ? "Elle quitte ta liste. Une notion encore fragile reviendra dans une prochaine révision."
    : message.pending || recallSince(session) === "todo" ? "Elle reste dans ta liste, telle quelle. Réessaie demain, ou quand tu veux : rien d’obligatoire."
    : recallSince(session) === "passed" ? "Elle a quitté ta liste : tu l’as réussie depuis."
    : "Elle a quitté ta liste : ses notions ont progressé depuis.";
  return `
    <section class="verdict-card recall-result ${outcome.passed ? "is-ok" : "is-near"}" aria-label="Résultat de la révision : ${title}">
      <p class="verdict-title"><span class="verdict-mark" aria-hidden="true">${icon(outcome.passed ? "check" : "repeat")}</span><strong>${title}</strong></p>
      <div class="verdict-text">
        ${outcome.items.length ? renderRecallMarks(outcome.items) : ""}
        <p class="card-note">${note}</p>
        ${message.pending ? "" : `<div class="card-actions"><button class="button secondary" type="button" data-view="recalls">${icon("repeat")}Révisions</button><button class="button ghost" type="button" data-action="go-home">Accueil</button></div>`}
      </div>
    </section>`;
}

// Under a closed recall, above the input: how it ended, and the way back to the list.
function renderRecallNotice(session) {
  const passed = Boolean(recallEnd(session)?.passed);
  const said = passed ? "Révision réussie." : { todo: "Révision à refaire un autre jour.", passed: "Révision à refaire ce jour-là, réussie depuis.", gone: "Révision à refaire ce jour-là : ses notions ont progressé depuis." }[recallSince(session)];
  return `<div class="closed-notice${passed ? "" : " is-retry"}">${icon(passed ? "check" : "repeat")}<span>${said} Tu peux encore poser une question ici.</span><button class="text-button" type="button" data-view="recalls">Révisions${icon("arrow")}</button></div>`;
}

// The lesson panel during a recall: what is being reviewed, or what was.
function renderRecallContext(session) {
  const currentCourse = course();
  const recall = C.sessionRecall(currentCourse, session);
  const end = recallEnd(session);
  const details = recall && !end ? C.recallDetails(currentCourse, C.pendingRecalls(currentCourse).find((item) => item.id === recall.id) || recall) : null;
  return `<div class="context-head"><h2>${session.status === "active" ? "Révision en cours" : "Révision terminée"}</h2>
    <button class="icon-button context-close" type="button" data-action="close-panels" aria-label="Fermer le panneau">${icon("close")}</button></div>
    <section class="context-lesson">
      <span>${e(C.courseShort(currentCourse))}</span>
      <h3>${e(session.title)}</h3>
      ${details ? `<p>${icon("clock")}${details.minutes} min environ</p>` : ""}
    </section>
    ${end?.items.length ? `<h3 class="path-heading" id="recall-heading">Revu</h3>${renderRecallMarks(end.items, "recall-heading")}` : ""}
    ${details?.items.length ? `<h3 class="path-heading" id="recall-heading">À revoir</h3>
    <ul class="recall-notions" aria-labelledby="recall-heading">${details.items.map((entry) => `<li class="is-${e(entry.level)}"><span>${C.inlineMarkdown(capitalize(entry.name))}</span></li>`).join("")}</ul>` : ""}`;
}

// No course yet: the first step is to add one (and to plug a model).
function renderNoCourse() {
  return `
    <section class="chat-empty-state">
      <img class="chat-start-mascot" src="assets/kenobi-mascotte.svg" alt="" width="120" height="120">
      <h1>Aucun cours pour l’instant</h1>
      <p>Ajoute le document Markdown d’un cours d’informatique ou de code : Kenobi en tire le plan et t’accompagne leçon après leçon.</p>
      ${renderSetupBanner()}
      <button class="button primary" type="button" data-action="import-course">${icon("plus")}Ajouter un cours</button>
    </section>`;
}

function renderSetupBanner() {
  if (!health || health.agent?.configured) return "";
  return `
    <section class="setup-banner" aria-label="Brancher un modèle d’IA">
      <div><strong>Kenobi n’a pas encore de modèle d’IA.</strong><span>Branche une clé d’API (Mistral, OpenAI, Anthropic, OpenRouter…) ou un modèle local : c’est lui qui fait répondre le tuteur.</span></div>
      <button class="button primary" type="button" data-action="open-settings" data-tab="ai">${icon("key")}Brancher un modèle</button>
    </section>`;
}

// « Bien démarrer »: the first steps, until an AI is plugged and a first lesson is open (or the learner hides it).
const START_KEY = "kenobi.start.hidden";
function renderGetStarted(currentCourse) {
  if (!health) return "";
  const connected = Boolean(health.agent?.configured);
  const started = state.courses.some((item) => item.sessions.length);
  let hidden = false;
  try { hidden = localStorage.getItem(START_KEY) === "1"; } catch { /* private mode */ }
  if (hidden || (connected && started)) return renderSetupBanner();
  const step = (done, number, title, text, action) => `
    <li class="start-step ${done ? "is-done" : ""}">
      <span class="start-mark" aria-hidden="true">${done ? icon("check") : number}</span>
      <div><strong>${title}</strong><span>${text}</span></div>
      ${action}
    </li>`;
  const model = connected ? `${e(health.agent.model)} · ${e(health.agent.provider)}` : "";
  return `
    <section class="get-started" aria-labelledby="start-title">
      <div class="get-started-head">
        <div><h2 id="start-title">Bien démarrer avec Kenobi</h2><p>Deux étapes pour ta première leçon ; le reste quand tu veux.</p></div>
        <div class="get-started-links"><button class="text-button" type="button" data-action="open-welcome">${icon("quiz")}Comment ça marche</button><button class="text-button" type="button" data-action="hide-start">Masquer</button></div>
      </div>
      <ol class="start-steps">
        ${step(connected, 1, "Branche ton IA", connected ? `Branchée : ${model}.` : "Choisis un fournisseur (Mistral, OpenAI, Anthropic, Google, OpenRouter…), colle ta clé d’API, choisis un modèle rapide.",
          connected ? "" : `<button class="button primary" type="button" data-action="open-settings" data-tab="ai">${icon("key")}Brancher mon IA</button>`)}
        ${step(started, 2, "Commence la première leçon", `« ${e(C.getProgress(currentCourse).current?.title || currentCourse.title)} » : Kenobi fait d’abord un cours court, puis te fait pratiquer.`,
          started ? "" : `<button class="button ${connected ? "primary" : "secondary"}" type="button" data-action="resume-course">Commencer${icon("arrow")}</button>`)}
        ${step(false, 3, "Ajoute ton propre cours <em>(facultatif)</em>", "Un document Markdown, ou un cours écrit par ton IA à partir de ce que tu veux apprendre.",
          `<button class="button secondary" type="button" data-action="import-course">${icon("plus")}Ajouter un cours</button>`)}
        ${step(false, 4, "Parle-lui à voix haute <em>(facultatif)</em>", "Whisper sur ton ordinateur (gratuit, privé) ou une clé vocale Mistral ou ElevenLabs.",
          `<button class="button secondary" type="button" data-action="open-settings" data-tab="voice">${icon("volume")}Régler la voix</button>`)}
      </ol>
    </section>`;
}

// The lesson whose folder the terminal works in: the open session's, otherwise the next one of the course.
function currentLesson() {
  const currentCourse = course();
  if (!currentCourse) return null;
  const tools = C.courseTools(currentCourse);
  const session = currentView === "chat" ? activeSession() : null;
  // A recall has no lesson: its small exercises share one folder of the course.
  const lesson = session?.recallId ? { id: "revisions", title: session.title }
    : session ? C.getLesson(currentCourse, session.lessonId) : C.getProgress(currentCourse).current;
  return {
    id: lesson?.id || "", title: lesson?.title || "", course: currentCourse.id,
    session: session?.id || "",
    language: tools.language || "python", file: tools.file || "exercice.py", terminal: tools.terminal
  };
}

function renderOverview() {
  const currentCourse = course();
  const progress = C.getProgress(currentCourse);
  const { session, lesson: next } = resumeTarget(currentCourse);
  const tools = C.courseTools(currentCourse);
  const goals = (currentCourse.goals || []).filter(Boolean);
  const hasDocument = Boolean(currentCourse.source) || ["python", "linux", "git", "javascript", "cpp"].includes(currentCourse.id);
  const objectives = (next?.objectives || []).filter(Boolean);
  const intro = objectives.length
    ? objectives.map((item) => capitalize(item)).join(" · ")
    : "Kenobi commence par le cours et l’objectif du jour, te fait pratiquer (exercices, QCM), puis propose de valider la leçon quand tu réussis seul.";
  return `
    <section class="overview-view" aria-labelledby="course-title">
      <header class="course-heading">
        <div><h1 id="course-title">${e(currentCourse.title)}</h1><p>${e(currentCourse.description)}</p></div>
        <div class="course-heading-actions">
          ${hasDocument ? `<a class="button ghost" href="api/courses/source?courseId=${encodeURIComponent(currentCourse.id)}" target="_blank" rel="noopener" aria-label="Document du cours" title="Ouvrir le document Markdown du cours">${icon("file")}<span>Document</span></a>` : ""}
        </div>
      </header>
      ${renderGetStarted(currentCourse)}
      ${next ? `
        <section class="next-lesson" aria-labelledby="next-lesson-title">
          <div class="next-lesson-copy">
            <span class="lesson-position">${icon("play")}${session ? "Séance en cours" : next.kind === "recap" ? "Récapitulatif du module" : "Prochaine étape"}${next.moduleTitle ? ` · ${e(next.moduleTitle)}` : ""}</span>
            <h2 id="next-lesson-title">${e(next.title)}</h2>
            <p class="next-lesson-description">${e(intro)}</p>
            <div class="lesson-meta">${next.duration ? `<span>${icon("clock")}${e(next.duration)} min environ</span>` : ""}${currentCourse.level ? `<span>${icon("book")}${e(capitalize(currentCourse.level))}</span>` : ""}${tools.terminal ? `<span>${icon("terminal")}${e(tools.label)}</span>` : ""}</div>
          </div>
          <div class="next-lesson-action">
            <div class="progress-copy"><strong>${progress.done} sur ${plural(progress.total, "leçon")}</strong><span>${progress.percent} % du cours</span></div>
            <button class="button primary" type="button" data-action="resume-course">${session ? "Reprendre la leçon" : "Commencer la leçon"}${icon("arrow")}</button>
          </div>
        </section>` : `
        <section class="next-lesson"><div><h2>Cours terminé</h2><p class="next-lesson-description">Toutes les leçons sont validées. Tu peux rouvrir une leçon du plan pour réviser.</p></div></section>`}
      ${goals.length ? `
        <section class="course-goals" aria-labelledby="goals-title">
          <h2 id="goals-title">À la fin du cours, tu sais</h2>
          <ul>${goals.slice(0, 8).map((goal) => `<li>${icon("check")}<span>${C.inlineMarkdown(goal)}</span></li>`).join("")}</ul>
        </section>` : ""}
      <section class="curriculum" aria-labelledby="curriculum-title">
        <div class="section-heading"><h2 id="curriculum-title">Le plan du cours</h2><span>${plural(progress.total, "leçon")} · ${plural(currentCourse.modules.length, "module")}</span></div>
        <div class="module-list">${currentCourse.modules.map((module) => renderModule(module, progress.current)).join("")}</div>
      </section>
      <footer class="course-foot"><button class="text-button" type="button" data-action="delete-course" data-course-id="${e(currentCourse.id)}">${icon("trash")}Supprimer ce cours</button></footer>
    </section>`;
}

// Modules the learner folded or unfolded by hand, by course and module: a redraw keeps them as they were left.
// Without a choice, only the module that holds the next lesson is open.
const moduleChoices = new Map();

// « toggle » does not bubble: caught on its way down.
mainContent.addEventListener("toggle", (event) => {
  const details = event.target;
  const key = details?.dataset?.module;
  if (!key) return;
  if (details.open === (details.dataset.current === "1")) moduleChoices.delete(key);
  else moduleChoices.set(key, details.open);
}, true);

function renderModule(module, next) {
  const done = module.lessons.filter((lesson) => lesson.status === "done").length;
  const complete = done === module.lessons.length;
  const current = module.lessons.some((lesson) => lesson.id === next?.id);
  const key = `${course().id}/${module.id}`;
  const open = moduleChoices.has(key) ? moduleChoices.get(key) : current;
  return `
    <details class="module ${complete ? "is-complete" : ""} ${current ? "is-current" : ""}" data-module="${e(key)}" data-current="${current ? 1 : 0}" ${open ? "open" : ""}>
      <summary class="module-summary">
        <span class="module-state">${icon(complete ? "check" : current ? "play" : "book")}</span>
        <span class="module-heading"><span class="module-title">${e(module.title)}</span><span class="module-description">${e(module.description)}</span></span>
        <span class="module-count">${done}/${module.lessons.length}</span>
        ${icon("chevron")}
      </summary>
      <ol class="lesson-list">${module.lessons.map((lesson) => `
        <li class="lesson-row is-${e(lesson.status)}">
          <button class="lesson-check" type="button" data-action="toggle-lesson" data-lesson-id="${e(lesson.id)}" aria-label="${lesson.status === "done" ? `Rouvrir la leçon ${e(lesson.title)}` : `Marquer ${e(lesson.title)} comme validée`}">${icon("check")}</button>
          <button class="lesson-open" type="button" data-action="start-lesson" data-lesson-id="${e(lesson.id)}">${e(lesson.title)}${lesson.kind === "recap" ? `<span class="lesson-tag" title="Récapitulatif du module, avant son projet" aria-hidden="true">${icon("flag")}</span>` : ""}</button>
          <span class="lesson-duration">${e(lesson.duration)} min</span>
        </li>`).join("")}</ol>
    </details>`;
}

// The same course landmark on the plan, in the conversation and in the archives.
function renderContext() {
  const currentCourse = course();
  const { current, total } = C.getProgress(currentCourse);
  const title = current ? "Leçon en cours" : total ? "Cours validé" : "Parcours";
  const head = `<div class="context-head"><h2>${title}</h2>
    <button class="icon-button context-close" type="button" data-action="close-panels" aria-label="Fermer le parcours">${icon("close")}</button></div>`;
  if (!total) return `${head}<p class="context-empty">Aucune leçon dans ce cours.</p>`;

  const session = currentView === "chat" ? activeSession() : resumeTarget(currentCourse).session;
  if (session?.recallId) return renderRecallContext(session);
  const opened = session?.status === "active" && C.getLesson(currentCourse, session.lessonId);
  const focus = opened && opened.status !== "done" ? opened : current;
  if (!focus) return `${head}<p class="path-complete">${icon("check")}Toutes les leçons sont validées.</p>`;
  const [before, after] = C.lessonNeighbours(currentCourse, focus.id);
  const previous = before && before.moduleId !== focus.moduleId
    ? currentCourse.modules.find((item) => item.id === before.moduleId) : null;
  const completed = previous?.lessons.every((item) => item.status === "done");
  const step = (label, item, fallback) => {
    const now = item === focus;
    const done = item?.status === "done";
    const moduleDone = item === before && completed;
    const name = moduleDone ? `${previous.title.split(/\s+[—–-]\s+/)[0]} validé` : item?.title || fallback;
    return `<li class="path-step${now ? " is-now" : done ? " is-done" : ""}"${now ? ' aria-current="step"' : ""}>
      <span class="path-dot" aria-hidden="true">${done ? icon("check") : ""}</span>
      <div class="path-copy"><span class="path-label">${label}${done && !moduleDone ? " · validée" : ""}</span><strong>${e(name)}</strong></div>
    </li>`;
  };
  return `${head}
    <section class="context-lesson">
      <span>${e(focus.moduleTitle)}</span>
      <h3>${e(focus.title)}</h3>
      ${focus.duration ? `<p>${icon("clock")}${e(focus.duration)} min environ</p>` : ""}
    </section>
    <h3 class="path-heading" id="path-heading">Où tu en es</h3>
    <ol class="path-track" aria-labelledby="path-heading">
      ${step("Avant", before, "Début du cours")}
      ${step("Maintenant", focus)}
      ${step("Ensuite", after, "Fin du cours")}
    </ol>`;
}

function codeFence() {
  const language = C.courseTools(course()).language;
  return language === "shell" ? "bash" : ["python", "javascript", "cpp"].includes(language) ? language : "text";
}

// « Envoyer » turns into « Arrêter » only once the reply has started (or takes long): a double click on « Envoyer »
// must not land on « Arrêter ». Only the session that is answering shows it; the others keep « Envoyer ».
const STOP_AFTER_MS = 3000;

function renderSendButton(session) {
  const answering = streaming?.sessionId === session.id;
  if (answering && streaming.stoppable) return `<button class="button secondary stop-button" type="button" data-action="stop" aria-label="Arrêter la réponse">${icon("stop")}<span>Arrêter</span></button>`;
  return `<button class="button primary send-button" type="submit" aria-label="Envoyer" ${answering ? "disabled" : ""}><span>Envoyer</span>${icon("send")}</button>`;
}

function syncSendButton() {
  const session = currentView === "chat" ? activeSession() : null;
  const button = mainContent.querySelector(".send-button, .stop-button");
  if (session && button) button.outerHTML = renderSendButton(session);
}

function armStop(current) {
  if (streaming !== current || current.stoppable) return;
  current.stoppable = true;
  syncSendButton();
}

// One reply at a time: an action refused meanwhile says why instead of doing nothing.
function refuseWhileBusy() {
  if (!streaming) return false;
  showToast(streaming.sessionId === activeSessionId ? "Kenobi répond encore : réessaie dans un instant." : "Kenobi répond encore, dans une autre séance : réessaie dans un instant.");
  return true;
}

function renderComposer(session, tools) {
  if (health && !health.agent?.configured) {
    return `
      <div class="composer-setup">
        <span>${icon("key")}Branche un modèle d’IA pour parler à Kenobi.</span>
        <button class="button primary" type="button" data-action="open-settings" data-tab="ai">Ouvrir les réglages</button>
      </div>`;
  }
  const codeTools = tools.terminal ? `
              <button class="composer-tool" type="button" data-action="insert-code" aria-label="Insérer un bloc de code" title="Insérer un bloc de code">${icon("code")}</button>
              <button class="composer-tool" type="button" data-action="insert-output" aria-label="Insérer ce que ton programme affiche" title="Insérer ce que ton programme affiche">${icon("terminal")}</button>` : "";
  return `
        <form class="composer" id="message-form">
          <div class="composer-attachments" id="composer-attachments">${renderAttachments(session)}</div>
          <div class="composer-row">
            <div class="composer-tools">${codeTools}
              <button class="composer-tool" type="button" data-action="attach-file" aria-label="Joindre des fichiers de ton ordinateur" title="Joindre des fichiers de ton ordinateur, ou les glisser ici">${icon("paperclip")}</button>
              <input id="attach-input" type="file" multiple hidden accept="${e(C.ATTACH_ACCEPT)}">
            </div>
            <label class="sr-only" for="message-input">Ta réponse ou ta question</label>
            <textarea id="message-input" rows="1" maxlength="12000" placeholder="${phoneScreen.matches ? "Écris à Kenobi…" : "Réponds à Kenobi ou pose ta question…"}" title="Entrée : envoyer · Maj+Entrée : nouvelle ligne${terminal ? " · Ctrl+J : terminal" : ""}"></textarea>
            ${renderSendButton(session)}
          </div>
        </form>`;
}

function renderChat(session) {
  if (!session) return `<section class="chat-empty-state"><h1>Aucune séance ouverte</h1><p>Reprends la prochaine leçon pour ouvrir un fil de travail.</p><button class="button primary" type="button" data-action="resume-course">Reprendre le cours</button></section>`;
  const currentCourse = course();
  const lesson = C.getLesson(currentCourse, session.lessonId);
  const tools = C.courseTools(currentCourse);
  const messages = session.messages || [];
  const busy = isBusy();
  const validated = lesson?.status === "done";
  const next = C.getProgress(currentCourse).current;
  const connected = !health || health.agent?.configured;
  return `
    <section class="chat-view" aria-labelledby="chat-title">
      <h1 class="sr-only" id="chat-title">${e(session.title)}</h1>
      ${messages.length && connected ? `<a class="skip-link" href="#message-input">Aller à la zone de message</a>` : ""}
      ${messages.length ? `<h2 class="sr-only">Discussion</h2>` : ""}
      <div class="message-list">
        ${messages.length ? messages.map((message) => renderMessage(message, session)).join("") : session.recallId ? renderRecallStart(session) : renderChatStart(lesson, session)}
      </div>
      <div class="composer-wrap">
        ${session.status !== "active" && validated && next && next.id !== session.lessonId ? `<div class="closed-notice">${icon("check")}<span>Leçon validée. Tu peux encore poser une question ici.</span><button class="text-button" type="button" data-action="start-lesson" data-lesson-id="${e(next.id)}">Leçon suivante${icon("arrow")}</button></div>` : ""}
        ${session.recallId && session.status !== "active" ? renderRecallNotice(session) : ""}
        ${messages.length && connected && !awaitsStart(session) ? `<div class="quick-actions" role="group" aria-label="Demander de l’aide à Kenobi">${QUICK_ACTIONS.filter((action) => !session.recallId || action.id !== "bilan").map((action) => `<button class="quick-action" type="button" data-action="quick" data-quick="${action.id}" ${busy ? "disabled" : ""}>${e(action.label)}</button>`).join("")}</div>` : ""}
        ${renderComposer(session, tools)}
      </div>
    </section>`;
}

// « C'est parti ! » waits under Kenobi's last message: the help pills have nothing to help with yet.
function awaitsStart(session) {
  const last = session.messages[session.messages.length - 1];
  return Boolean(last && !session.recallId && !last.pending && C.normalizeRole(last.role) === "tutor"
    && C.extractKenobiBlocks(last.content).blocks.some((block) => block.type === "pret"));
}

function renderChatStart(lesson, session) {
  const connected = !health || health.agent?.configured;
  const recap = lesson?.kind === "recap";
  // Even a known lesson starts with the course, in a shorter form.
  const knownPrompt = "Je pense déjà savoir faire : fais-moi le cours en version express, puis teste-moi.";
  const objectives = (lesson?.objectives || []).filter(Boolean);
  return `
    <div class="chat-start">
      <img class="chat-start-mascot" src="assets/kenobi-mascotte.svg" alt="" width="112" height="112">
      <h2>${e(lesson?.title || session.title)}</h2>
      ${objectives.length ? `<ul class="chat-start-goals">${objectives.map((item) => `<li>${icon("target")}<span>${C.inlineMarkdown(capitalize(item))}</span></li>`).join("")}</ul>` : ""}
      <p>${recap
        ? "Rien de nouveau ici : Kenobi commence par une fiche récapitulative de tout le module, puis te pose des questions vives (QCM, questions courtes, petits programmes). Le projet qui suit dira si tout est en place."
        : "Kenobi commence par le cours : la notion, à quoi elle sert, des exemples. Tu poses tes questions, puis tu pratiques jusqu’à valider la leçon."}</p>
      ${connected ? `<button class="button primary" type="button" data-action="start-session">Commencer la leçon${icon("arrow")}</button>
      <div class="suggestion-list">
        ${recap ? "" : `<button class="suggestion" type="button" data-action="suggestion" data-prompt="${e(knownPrompt)}">Je pense déjà savoir</button>`}
        <button class="suggestion" type="button" data-action="suggestion" data-prompt="J’ai une question sur cette leçon : ">Poser une question</button>
      </div>` : ""}
    </div>`;
}

function renderRich(text) {
  return C.renderMarkdown(text, { code: renderCodeBlock });
}

function renderCodeBlock(content, language) {
  const output = C.isOutputLanguage(language);
  const code = ["python", "py", "python3", "javascript", "js", "cpp", "c++", "bash", "sh", "shell"].includes(String(language).toLowerCase());
  const tools = C.courseTools(course());
  const toEditor = !output && code && terminal && tools.terminal && tools.runs ? `<button class="copy-code" type="button" data-action="code-to-editor" aria-label="Mettre ce code dans l’éditeur du terminal">${icon("terminal")}<span>Éditeur</span></button>` : "";
  const copy = output ? "" : `<button class="copy-code" type="button" data-action="copy-code" aria-label="Copier ce code">${icon("copy")}<span>Copier</span></button>`;
  return `<div class="code-block ${output ? "is-output" : ""}"><div class="code-head"><span class="code-language">${icon(output ? "terminal" : "code")}${e(C.languageLabel(language))}</span><span class="code-actions">${toEditor}${copy}</span></div><pre><code>${C.highlightCode(content, language)}</code></pre></div>`;
}

function shortCommand(command) {
  return String(command || "").replace(/^cd\s+\S+\s+&&\s+/, "");
}

// An error of the open lesson links to its line in the editor.
function renderRunPill(run) {
  const label = e(C.runLabel(run, run.exit));
  if (!terminal || !run.errorLine || !run.file || !run.lesson || currentLesson()?.id !== run.lesson) return `<span class="run-pill">${label}</span>`;
  return `<button class="run-pill is-link" type="button" data-action="goto-line" data-file="${e(run.file)}" data-line="${e(run.errorLine)}" data-lesson="${e(run.lesson)}" title="Voir la ligne ${e(run.errorLine)} dans l’éditeur">${label}${icon("arrow")}</button>`;
}

// What Kenobi received with the learner's words: run, editor file or joined files.
function receivedPart(message) {
  return (message.text ? message.content.slice(message.text.length) : message.content).trim();
}

function receivedDetails(text) {
  return text ? `<details class="run-card-details"><summary>${icon("chevron")}Ce que Kenobi a reçu</summary><div class="message-text">${renderRich(text)}</div></details>` : "";
}

function renderRunCard(message, { details = true } = {}) {
  const run = message.run;
  const tone = run.status === "ok" ? "ok" : run.status === "interrupted" ? "interrupted" : "error";
  return `
    <section class="run-card is-${tone}" aria-label="Exécution de ${e(run.file || shortCommand(run.cmd))}">
      <div class="run-card-head">${icon("terminal")}<code title="${e(run.cmd)}">${e(shortCommand(run.cmd))}</code>${renderRunPill(run)}</div>
      ${tone === "error" && run.errorMessage ? `<p class="run-card-error">${e(run.errorMessage)}</p>` : ""}
      ${details ? receivedDetails(receivedPart(message)) : ""}
    </section>`;
}

// Whole files joined from the learner's computer: one line per file, their content behind « Ce que Kenobi a reçu ».
function renderFilesCard(message) {
  const rows = message.files.map((item) => `<li>${icon("file")}<code title="${e(item.name)}">${e(item.name)}</code><span>${e(plural(item.lines, "ligne"))}</span></li>`).join("");
  return `
    <section class="run-card is-files" aria-label="Fichiers joints">
      <ul class="file-card-list">${rows}</ul>
      ${receivedDetails(receivedPart(message))}
    </section>`;
}

function renderCheckMessage(message, time) {
  const label = message.content.includes("\nCommandes terminées, dans l’ordre") ? "Activité du terminal" : "Écran du terminal";
  return `
    <article class="message is-user is-run" data-message-id="${e(message.id)}">
      <div class="message-body">
        <div class="message-meta"><strong>${e(learnerName())}</strong><span class="meta-subtle">Vérification n° ${e(message.attempt)}</span>${time}</div>
        <section class="run-card is-ok"><div class="run-card-head">${icon("terminal")}<code>${label}</code></div>${receivedDetails(message.content)}</section>
      </div>
    </article>`;
}

// The option clicked in a QCM, shown as the learner's answer; the card above says why.
function renderQuizAnswer(message, time) {
  const { choice, correct } = message.qcm;
  const tone = correct === true ? "is-right" : correct === false ? "is-wrong" : "";
  return `
    <article class="message is-user is-quiz-answer" data-message-id="${e(message.id)}">
      <div class="message-body">
        <div class="message-meta"><strong>${e(learnerName())}</strong><span class="meta-subtle">Réponse au QCM</span>${time}</div>
        <p class="quiz-answer ${tone}">${correct === true ? icon("check") : correct === false ? icon("close") : ""}<span>${C.inlineMarkdown(choice)}</span></p>
      </div>
    </article>`;
}

// A message that carries a run or the editor file: the learner's words (if any), then what Kenobi received.
const RUN_ORIGINS = {
  error: "Run · erreur envoyée",
  exercise: "Run · tentative",
  fixed: "Run · correction envoyée",
  manual: "Run · envoyé à Kenobi"
};

function renderAttachedMessage(message, time) {
  const run = message.run;
  const files = Array.isArray(message.files) ? message.files : [];
  const origin = files.length ? (files.length > 1 ? `${files.length} fichiers joints` : "Fichier joint")
    : !run ? "Fichier joint"
    : message.reason === "exercise" && run.attempt ? `Run · tentative n° ${run.attempt}`
    : RUN_ORIGINS[message.reason] || (message.auto ? (run.status === "ok" ? RUN_ORIGINS.exercise : RUN_ORIGINS.error) : "Run · joint au message");
  const note = message.text ? `<div class="run-note"><div class="message-text">${renderRich(message.text)}</div></div>` : "";
  const fileDetails = !run && message.file ? `<section class="run-card is-ok"><div class="run-card-head">${icon("file")}<code>${e(message.file)}</code><span class="run-pill">sans sortie jointe</span></div>${receivedDetails(receivedPart(message))}</section>` : "";
  // Joined files carry everything Kenobi received; a run sent along only shows its head.
  const cards = files.length ? `${renderFilesCard(message)}${run ? renderRunCard(message, { details: false }) : ""}` : run ? renderRunCard(message) : fileDetails;
  return `
    <article class="message is-user is-run" data-message-id="${e(message.id)}">
      <div class="message-body">
        <div class="message-meta"><strong>${e(learnerName())}</strong><span class="meta-subtle">${e(origin)}</span>${time}</div>
        ${note}${cards}
      </div>
    </article>`;
}

function renderMessage(message, session) {
  const time = `<time datetime="${e(message.createdAt)}">${C.formatTime(message.createdAt)}</time>`;
  const spoken = message.voice ? `<span class="meta-voice" title="Dit pendant l’appel">${icon("mic")}à voix haute</span>` : "";
  if (C.normalizeRole(message.role) !== "tutor") {
    if (message.qcm) return renderQuizAnswer(message, time);
    if (message.run || message.file || message.files?.length) return renderAttachedMessage(message, time);
    if (message.attempt) return renderCheckMessage(message, time);
    if (typeof message.text === "string" && receivedPart(message).startsWith("[Terminal — activité récente de la séance]")) {
      return `<article class="message is-user is-run" data-message-id="${e(message.id)}">
        <div class="message-body">
          <div class="message-meta"><strong>${e(learnerName())}</strong><span class="meta-subtle">Activité du terminal</span>${time}</div>
          ${message.text ? `<div class="message-text">${renderRich(message.text)}</div>` : ""}
          <section class="run-card">${receivedDetails(receivedPart(message))}</section>
        </div>
      </article>`;
    }
    return `
      <article class="message is-user" data-message-id="${e(message.id)}">
        <div class="message-body">
          <div class="message-meta"><strong>${e(learnerName())}</strong>${spoken}${time}</div>
          <div class="message-text">${renderRich(message.voice ? message.text || "" : message.content)}</div>
        </div>
      </article>`;
  }
  const meta = [];
  if (message.pending) meta.push(`<span class="meta-live">${message.content ? (message.voice ? "parle…" : "écrit…") : "réfléchit…"}</span>`);
  else if (message.firstToken) meta.push(`<span class="meta-subtle" title="Premier mot après ${e(C.formatSeconds(message.firstToken))}, réponse complète en ${e(C.formatSeconds(message.elapsed))}">${e(C.formatSeconds(message.elapsed || message.firstToken))}</span>`);
  if (message.stopped) meta.push(`<span class="meta-subtle">interrompu</span>`);
  return `
    <article class="message is-tutor ${message.pending ? "is-pending" : ""} ${message.error && !message.failure ? "is-error" : ""}" data-message-id="${e(message.id)}">
      <span class="message-avatar" aria-hidden="true"><img src="assets/kenobi.svg" alt="" width="32" height="32"></span>
      <div class="message-body">
        <div class="message-meta"><strong>Kenobi</strong>${spoken}${time}${meta.join("")}</div>
        <div class="message-text">${renderTutorContent(message, session)}</div>
      </div>
    </article>`;
}

// The session being drawn, read once for all its messages (C.readSession), until one joins or leaves it or a reply ends.
let drawn = { session: null, key: "", reading: null };

function readingOf(session) {
  const messages = session?.messages || [];
  const last = messages[messages.length - 1];
  const key = `${messages.length} ${last?.id} ${Boolean(last?.pending)}`;
  if (!drawn.reading || drawn.session !== session || drawn.key !== key) drawn = { session, key, reading: C.readSession(session) };
  return drawn.reading;
}

function renderTutorContent(message, session) {
  if (message.error) {
    const said = message.failure ? `${renderRich(C.extractKenobiBlocks(message.content).text)}<div class="tool-status" role="note">${e(message.failure)}</div>` : `<p>${e(message.content)}</p>`;
    return `${said}<button class="text-button" type="button" data-action="retry-message" data-message-id="${e(message.id)}">${icon("repeat")}Réessayer</button>`;
  }
  // Kenobi thinking: a speech bubble with three dots next to his face, like a chat partner typing.
  if (message.pending && !message.content) {
    return `<div class="thinking" role="status"><span class="typing-bubble" aria-hidden="true"><i></i><i></i><i></i></span><span class="thinking-label">${e(message.status || "Kenobi réfléchit…")}</span></div>`;
  }
  const { text, blocks, pending } = C.extractKenobiBlocks(message.content);
  // The verdict on a run comes first, as a card in its colour: what works or not, and how to fix it. After a
  // success, only Kenobi's first paragraph stays in the card; what follows (the next step) comes after it.
  const verdict = readingOf(session).answering.has(message.id) ? C.replyVerdict(message.content) : null;
  let html = "";
  if (verdict) {
    const [inside, after] = verdict === "reussi" ? C.firstParagraph(C.stripVerdictLead(text)) : [C.stripVerdictLead(text), ""];
    html += renderVerdictCard(verdict, inside);
    html += after ? renderRich(after) : "";
  } else html += text ? renderRich(text) : "";
  if (message.pending && message.status) html += `<div class="tool-status">${e(message.status)}</div>`;
  html += blocks.filter((block) => block.type !== "verdict").map((block) => renderBlock(block, message, session)).join("");
  if (message.pending && pending) html += `<div class="tool-status">Kenobi prépare une fiche…</div>`;
  if (message.truncated && !message.pending) html += `<div class="tool-status" role="note">La réponse de Kenobi a été coupée avant la fin${pending ? " : une fiche n’a pas pu s’afficher" : ""}. Demande-lui de continuer.</div>`;
  // A yes/no question or a reply that asks nothing, without Kenobi's buttons: the interface offers them.
  if (!message.pending) html += renderReplyButtons(C.fallbackReplies(session, message));
  return html;
}

// « Bravo, c'est réussi ! » in green, « La sortie est juste, mais… » in orange, « Pas encore réussi » in red, then
// Kenobi's explanation.
function renderVerdictCard(verdict, text) {
  const info = C.VERDICTS[verdict];
  const mark = info.tone === "ok" ? "check" : info.tone === "near" ? "target" : "close";
  return `
    <section class="verdict-card is-${info.tone}" aria-label="Verdict : ${e(info.title)}">
      <p class="verdict-title"><span class="verdict-mark" aria-hidden="true">${icon(mark)}</span><strong>${e(info.title)}</strong></p>
      ${text ? `<div class="verdict-text">${renderRich(text)}</div>` : ""}
    </section>`;
}

function renderReplyButtons(labels) {
  return labels.length ? `<div class="reply-buttons" role="group" aria-label="Réponses en un clic">${labels.map((label) => `<button class="reply-button" type="button" data-action="quick-reply" data-label="${e(label)}" ${isBusy() ? "disabled" : ""}>${C.inlineMarkdown(label)}</button>`).join("")}</div>` : "";
}

// Answer buttons live under the last message of the conversation, once it is complete.
function replyActive(message, session) {
  return Boolean(session && !message.pending && C.isLastMessage(session, message.id));
}

// A QCM: three options in one click; the card says at once whether the answer is right, and why.
function renderQuiz(block, message, session) {
  const quiz = C.quizOf(block.fields, message.id);
  if (!quiz) return "";
  const question = C.quizPrompt(quiz, C.extractKenobiBlocks(message.content).text);
  const { quizAnswers, latestQuiz } = readingOf(session);
  const answer = quizAnswers.get(message.id) || null;
  const latest = latestQuiz === message.id;
  const open = Boolean(!answer && !message.pending && latest);
  const chosen = answer?.qcm?.choice;
  const options = quiz.options.map((option, index) => {
    let state = "";
    if (answer && option.text === chosen) state = answer.qcm.correct === true ? "is-right" : answer.qcm.correct === false ? "is-wrong" : "is-picked";
    else if (answer) state = quiz.judged && option.correct ? "is-answer" : "is-dim";
    const mark = ["is-right", "is-answer"].includes(state) ? icon("check") : state === "is-wrong" ? icon("close") : "";
    return `<button class="quiz-option ${state}" type="button" data-action="quiz-answer" data-message-id="${e(message.id)}" data-choice="${index}" ${open && !isBusy() ? "" : "disabled"}><span class="quiz-mark" aria-hidden="true">${mark}</span><span class="quiz-text">${C.inlineMarkdown(option.text)}</span></button>`;
  }).join("");
  let feedback = "";
  if (answer && answer.qcm.correct === null) {
    // Kenobi judges it in his reply, which nothing here can read for sure: the card says where to look.
    const replied = session.messages.slice(session.messages.indexOf(answer) + 1).some((item) => C.normalizeRole(item.role) === "tutor" && !item.pending && !item.error);
    feedback = `<p class="quiz-feedback">${icon("info")}<span>${replied ? "Kenobi t’a répondu juste après, dans la discussion." : "Réponse envoyée : Kenobi te dit si c’est juste."}</span></p>`;
  } else if (answer) {
    const right = quiz.options.find((option) => option.correct);
    const correct = answer.qcm.correct === true;
    const verdict = correct ? "Bonne réponse." : right ? `La bonne réponse : ${C.inlineMarkdown(right.text)}.` : "Ce n’est pas la bonne réponse.";
    feedback = `<p class="quiz-feedback ${correct ? "is-right" : "is-wrong"}">${icon(correct ? "check" : "repeat")}<span><strong>${verdict}</strong>${quiz.explanation ? ` ${C.inlineMarkdown(quiz.explanation)}` : ""}</span></p>`;
  } else if (!message.pending && !latest) {
    feedback = `<p class="card-note">Remplacé par un QCM plus récent.</p>`;
  }
  return `
    <section class="quiz-card ${answer ? "is-answered" : ""}" aria-label="QCM">
      <div class="card-head">${icon("quiz")}<span>QCM · une seule bonne réponse</span></div>
      ${question ? `<p class="quiz-question">${C.inlineMarkdown(question)}</p>` : ""}
      <div class="quiz-options" role="group" aria-label="Choix de réponse">${options}</div>
      ${feedback}
    </section>`;
}

function renderBlock(block, message, session) {
  const fields = block.fields;
  // A review has neither a contract nor an opening course to end, whatever the model writes.
  if (session?.recallId && ["lecon", "pret"].includes(block.type)) return "";
  if (block.type === "qcm") return renderQuiz(block, message, session);
  if (block.type === "pret") {
    // End of the course: one click to start practising, or a question first.
    if (!replyActive(message, session)) return "";
    const [label] = C.replyLabels(fields, ["C’est parti !"]);
    return `
      <div class="ready-bar" role="group" aria-label="Prêt à passer à la pratique ?">
        <button class="button primary" type="button" data-action="quick-reply" data-label="${e(label)}" ${isBusy() ? "disabled" : ""}>${e(label)}${icon("arrow")}</button>
        <button class="button secondary" type="button" data-action="suggestion" data-prompt="J’ai une question : ">${icon("quiz")}J’ai une question</button>
      </div>`;
  }
  if (block.type === "boutons") return replyActive(message, session) ? renderReplyButtons(C.replyLabels(fields)) : "";
  if (block.type === "lecon") {
    const criteria = fields.critere || [];
    return `
      <section class="lesson-card" aria-label="Objectif de la leçon">
        <div class="card-head">${icon("target")}<span>Objectif de la leçon</span></div>
        <p class="card-objective">${C.inlineMarkdown(capitalize(fields.objectif))}</p>
        ${criteria.length ? `<ul class="card-criteria">${criteria.map((item) => `<li>${icon("check")}<span>${C.inlineMarkdown(capitalize(item))}</span></li>`).join("")}</ul>` : ""}
      </section>`;
  }
  if (block.type === "exercice") {
    const task = message.pending ? null : readingOf(session).tasks.get(message.id) || null;
    if (message.pending ? C.repeatsOpenTask(session, message.id, fields) : session && !task) return "";
    const file = fields.fichier || C.courseTools(course()).file || "exercice.py";
    const done = Boolean(task?.done);
    const attempts = task?.attempts || 0;
    const tools = C.courseTools(course());
    const drawer = terminal && tools.terminal && !noTerminalScreen.matches;
    const open = !done && (!task || task.open);
    const action = !drawer || !open ? "" : tools.runs
      ? `<button class="button primary" type="button" data-action="open-editor" data-file="${e(file)}">${icon("code")}Ouvrir dans l’éditeur</button>`
      : `<button class="button primary" type="button" data-action="open-terminal">${icon("terminal")}Ouvrir le terminal</button>`;
    const note = done ? `Réussie en ${plural(attempts, "envoi")}.`
      : !open ? "Remplacée par la consigne suivante."
      : !tools.terminal ? "Réponds ici, dans la discussion."
      : !drawer ? "Cette consigne se fait sur ordinateur : il n’y a pas de terminal sur téléphone."
      : tools.runs ? "Teste avec Run, puis clique sur « Montrer à Kenobi »."
      : "Tape tes commandes, puis clique sur « Montrer à Kenobi ».";
    return `
      <section class="exercise-card ${done ? "is-done" : ""}" aria-label="Consigne">
        <div class="card-head">${icon(done ? "check" : "code")}<span>${done ? "Consigne réussie" : "Consigne"}</span>${tools.runs ? `<code>${e(file)}</code>` : ""}</div>
        ${fields.attendu ? `<p class="exercise-expected"><strong>Attendu :</strong> ${C.inlineMarkdown(fields.attendu)}</p>` : ""}
        ${message.pending ? "" : `<div class="card-actions">${action}<span class="card-note">${note}</span></div>`}
      </section>`;
  }
  if (block.type === "memoire") {
    const kept = (fields.retenir || []).map((item) => ({ text: item, label: "Noté" }));
    const trouble = (fields.difficulte || []).map((line) => ({ text: line.split("|")[0].trim(), label: "Difficulté notée" })).filter((item) => item.text);
    const chips = [...kept, ...trouble];
    return chips.length ? `<div class="review-chips">${chips.map((item) => `<span class="review-chip is-note">${icon("memory")}${item.label} · ${C.inlineMarkdown(item.text)}</span>`).join("")}</div>` : "";
  }
  // The spaced reviews of before the module recaps: a reply saved at that time still carries the block, which says nothing now.
  if (block.type === "revision") return "";
  // The end of a recall; a model that closes one with a bilan is read the same way.
  if (block.type === "rappel" || (block.type === "bilan" && session?.recallId)) return session?.recallId ? renderRecallResult(C.recallFields(block), message, session) : "";
  if (block.type !== "bilan") return "";
  const acquired = C.isValidatedStatus(fields.statut);
  const currentCourse = course();
  const lesson = session ? C.getLesson(currentCourse, session.lessonId) : null;
  const next = C.getProgress(currentCourse).current;
  const row = (label, values) => values && values.length ? `<div><dt>${label}</dt><dd>${values.length > 1 ? `<ul>${values.map((value) => `<li>${C.inlineMarkdown(value)}</li>`).join("")}</ul>` : C.inlineMarkdown(values[0])}</dd></div>` : "";
  let actions = "";
  if (message.pending) actions = "";
  else if (lesson && lesson.status !== "done") {
    // Still there once another session has been opened, and never locks the learner out even if a model writes a-consolider.
    const note = acquired
      ? "Kenobi juge la leçon acquise : confirme pour passer à la suivante."
      : "Les points fragiles restent notés dans la mémoire, le récapitulatif du module les reprendra : tu peux valider maintenant ou continuer ici.";
    actions = `<div class="card-actions"><button class="button primary" type="button" data-action="validate-lesson" data-message-id="${e(message.id)}" data-session-id="${e(session.id)}" ${isBusy() ? "disabled" : ""}>${icon("check")}Valider la leçon</button><span class="card-note">${note}</span></div>`;
  } else if (lesson?.status === "done") {
    actions = `<div class="card-actions"><span class="card-done">${icon("check")}Leçon validée</span>${next && next.id !== lesson.id ? `<button class="button primary" type="button" data-action="start-lesson" data-lesson-id="${e(next.id)}">Leçon suivante : ${e(next.title)}${icon("arrow")}</button>` : ""}</div>`;
  }
  return `
    <section class="bilan-card ${acquired ? "is-acquired" : "is-consolidate"}" aria-label="Bilan de la leçon">
      <div class="card-head">${icon("flag")}<span>Bilan de la leçon</span><span class="bilan-status">${acquired ? "Compétence acquise" : "À consolider"}</span></div>
      ${(fields.preuve || []).length ? `<p class="bilan-proof">${C.inlineMarkdown(fields.preuve.join(" "))}</p>` : ""}
      <dl class="bilan-grid">${row("Acquis", fields.acquis)}${row("À revoir", fields.a_revoir)}${fields.prochaine_etape ? row("Ensuite", [fields.prochaine_etape]) : ""}</dl>
      ${actions}
    </section>`;
}

function renderSessions() {
  const sessions = C.sortedSessions(course());
  return `
    <section class="sessions-view" aria-labelledby="sessions-title">
      <header class="view-heading"><div><h1 id="sessions-title">Séances de travail</h1><p>Chaque séance garde son fil, son bilan et sa place dans le cours.</p></div><button class="button primary" type="button" data-action="new-session">${icon("plus")}Nouvelle séance</button></header>
      <div class="session-list">${sessions.length ? sessions.map((session) => {
        const lesson = C.getLesson(course(), session.lessonId);
        const label = session.status === "active" ? "En cours" : session.validatedAt ? "Validée" : "Terminée";
        return `<article class="session-row"><div><div class="session-title-line"><h2>${e(session.title)}</h2><span class="session-state ${session.status === "active" ? "" : session.validatedAt ? "validated" : "completed"}">${label}</span></div><p class="session-summary">${e(session.summary)}</p><div class="session-meta"><span>${C.formatDate(session.startedAt)}</span><span>${e(lesson?.moduleTitle || C.courseShort(course()))}</span><span>${plural(session.messages.length, "message")}</span></div></div><button class="button secondary session-open" type="button" data-action="open-session" data-session-id="${e(session.id)}">Ouvrir${icon("arrow")}</button></article>`;
      }).join("") : `<p class="context-empty">Aucune séance pour l’instant.</p>`}</div>
    </section>`;
}

// Where the data lives depends on the version: a file of the server's data folder, or this browser's storage.
function memoryNote(courseId) {
  const backend = window.KENOBI_BACKEND;
  if (backend === "browser") return "La mémoire est gardée dans ce navigateur, régénérée à chaque enregistrement. « Exporter » en fait un fichier Markdown. Kenobi la met à jour à chaque leçon validée.";
  if (backend === "cloud") return "Document de mémoire du cours, régénéré à chaque enregistrement. Kenobi le met à jour à chaque leçon validée.";
  return `Fichier <code>data/runtime/${e(courseId)}/MEMORY.md</code>, régénéré à chaque enregistrement. Kenobi le met à jour à chaque leçon validée.`;
}

function renderMemory() {
  const body = memoryText.replace(/^---\n[\s\S]*?\n---\n/, "");
  const preview = memoryText ? `<div class="memory-rendered">${C.renderMarkdown(body)}</div>`
    : memoryError ? `<div class="error-state" role="alert"><p>${e(memoryError)}</p><button class="button secondary" type="button" data-action="retry-memory">${icon("repeat")}Réessayer</button></div>`
    : `<div class="loading-state"><span class="loading-line"></span><p>Lecture du document Markdown…</p></div>`;
  return `
    <section class="memory-view" aria-labelledby="memory-title">
      <header class="view-heading"><div><h1 id="memory-title">Mémoire du cours</h1><p>Ce que Kenobi relit à chaque message : ton profil, où tu en es notion par notion, les leçons faites et ce qu’il a retenu de toi.</p></div><div class="memory-toolbar"><button class="button secondary" type="button" data-action="copy-memory" ${memoryText ? "" : "disabled"}>${icon("copy")}<span>Copier</span></button><a class="button primary" href="api/memory?courseId=${encodeURIComponent(course().id)}&download=1" download>${icon("download")}Exporter</a></div></header>
      <div class="markdown-preview">${preview}</div>
      <p class="memory-explanation">${icon("info")}<span>${memoryNote(course().id)}</span></p>
    </section>`;
}

async function loadMemory() {
  const requestId = ++memoryRequest;
  const courseId = course().id;
  // An answer that arrives after the learner changed course must not fill another course's memory.
  const stale = () => requestId !== memoryRequest || course()?.id !== courseId;
  try {
    await saveQueue;
    let answer;
    try {
      answer = await fetchWithin(`api/memory?courseId=${encodeURIComponent(courseId)}`, undefined, (response) => (response.ok ? response.text() : readJson(response)));
    } catch {
      throw new Error(C.ERROR_TEXT.noAnswer);
    }
    const { response, data } = answer;
    if (!response.ok) throw response.status === 404 ? new Error("Le fichier de mémoire n’est pas encore disponible.") : C.httpError(response, data);
    if (stale()) return;
    memoryText = data;
    memoryError = "";
  } catch (error) {
    if (stale()) return;
    memoryText = "";
    memoryError = C.userMessage(error);
  }
  if (currentView === "memory") render();
}

function openChat(session) {
  course().memory.lastSessionId = session.id;
  activeSessionId = session.id;
  scrollChatAfterRender = true;
  setView("chat");
}

function startLesson(lessonId) {
  const currentCourse = course();
  let session = C.sortedSessions(currentCourse).find((item) => item.status === "active" && item.lessonId === lessonId);
  const created = !session;
  if (!session) {
    currentCourse.sessions.forEach((item) => { if (item.status === "active" && !item.recallId) item.status = "completed"; });
    session = C.createSession(currentCourse, lessonId);
    currentCourse.sessions.push(session);
  }
  openChat(session);
  if (created) persist();
}

// From the home page the course is named: it comes on screen first.
function resumeCourse(courseId) {
  if (courseId && !showCourse(courseId)) return;
  const { session, lesson } = resumeTarget(course());
  if (session) openChat(session);
  else if (lesson) startLesson(lesson.id);
  else setView("sessions");
}

function openSession(sessionId) {
  const session = course().sessions.find((item) => item.id === sessionId);
  if (session) openChat(session);
}

function newSession() {
  const next = C.getProgress(course()).current;
  if (!next) return showToast("Toutes les leçons sont validées. Ouvre une leçon du plan pour réviser.");
  const currentCourse = course();
  currentCourse.sessions.forEach((item) => { if (item.status === "active" && !item.recallId) item.status = "completed"; });
  const session = C.createSession(currentCourse, next.id);
  currentCourse.sessions.push(session);
  openChat(session);
  persist();
}

// The last box ticked in the plan and the sessions it closed: a slip undone at once gives them back.
let ticked = { lesson: null, closed: [] };

function toggleLesson(lessonId) {
  const currentCourse = course();
  const lesson = currentCourse.modules.flatMap((module) => module.lessons).find((item) => item.id === lessonId);
  if (!lesson) return;
  const running = currentCourse.sessions.filter((item) => item.status === "active" && !item.recallId);
  if (lesson.status !== "done") {
    // No session in progress on a validated lesson: « Reprendre » would lead back to it.
    lesson.status = "done";
    ticked = { lesson, closed: running.filter((item) => item.lessonId === lessonId) };
    for (const session of ticked.closed) Object.assign(session, { status: "completed", validatedAt: new Date().toISOString() });
  } else {
    lesson.status = "todo";
    if (ticked.lesson === lesson && !running.length) {
      for (const session of ticked.closed) {
        session.status = "active";
        delete session.validatedAt;
      }
    }
    ticked = { lesson: null, closed: [] };
  }
  C.normalizeCourseProgress(currentCourse);
  render();
  // The plan is drawn again: the keyboard focus goes back to the box that was just ticked.
  mainContent.querySelector(`[data-action="toggle-lesson"][data-lesson-id="${CSS.escape(lessonId)}"]`)?.focus({ preventScroll: true });
  persist();
  showToast(ticked.closed.length ? "Leçon validée : sa séance en cours est close." : "Plan du cours mis à jour.");
}

// ── Cours ───────────────────────────────────────────────────────────────────

function leaveCourse() {
  activeSessionId = null;
  memoryText = "";
  memoryError = "";
  memoryRequest += 1;
}

// What this page kept aside for courses that have left the state, deleted here or elsewhere.
function forgetGoneCourses() {
  const sessions = new Set(state.courses.flatMap((item) => item.sessions.map((session) => session.id)));
  for (const id of drafts.keys()) if (!sessions.has(id)) drafts.delete(id);
  const courses = new Set(state.courses.map((item) => item.id));
  for (const key of moduleChoices.keys()) if (!courses.has(key.split("/")[0])) moduleChoices.delete(key);
}

// Puts a course on screen; false when it is not in the state any more.
function showCourse(courseId) {
  if (!state.courses.some((item) => item.id === courseId)) return false;
  if (state.activeCourseId !== courseId) {
    leaveCourse();
    state.activeCourseId = courseId;
    persist();
  }
  return true;
}

function switchCourse(courseId) {
  if (showCourse(courseId)) setView("overview");
}

// A course imported from a Markdown document: it joins the state with its own memory, and opens.
function addCourse(imported) {
  if (!imported?.id || state.courses.some((item) => item.id === imported.id)) return showToast("Ce cours existe déjà.");
  leaveCourse();
  state.courses.push(imported);
  state.activeCourseId = imported.id;
  persist();
  setView("overview");
  const lessons = C.getProgress(imported).total;
  showToast(`Cours ajouté : ${plural(imported.modules.length, "module")}, ${plural(lessons, "leçon")}.`);
}

// Where a deleted course goes, by version. The web version keeps TRASH_MAX (browser/backend.js) copies in the
// browser, and its backup file carries them.
const WEB_TRASH_SIZE = 20;

function trashNote() {
  const backend = window.KENOBI_BACKEND;
  if (backend === "browser") return `Une copie est gardée dans ce navigateur (la corbeille retient les ${WEB_TRASH_SIZE} derniers cours supprimés) et incluse dans la sauvegarde exportée`;
  if (backend === "cloud") return "Une copie est gardée dans la corbeille de Kenobi";
  return "Une copie part dans la corbeille du dossier de données (data/runtime/corbeille/)";
}

async function deleteCourse(courseId) {
  const target = state.courses.find((item) => item.id === courseId);
  if (!target || refuseWhileBusy()) return;
  const sessions = target.sessions.length;
  const confirmed = await settingsUi?.confirm({
    title: `Supprimer « ${C.courseShort(target)} » ?`,
    text: `Le plan, ${sessions ? `${plural(sessions, "séance")} et ` : ""}la mémoire de ce cours quittent Kenobi. ${trashNote()} ; tes fichiers de code restent sur ton ordinateur.`,
    confirmLabel: "Supprimer le cours",
    danger: true
  });
  if (!confirmed) return;
  leaveCourse();
  state.courses = state.courses.filter((item) => item.id !== courseId);
  state.activeCourseId = state.courses[0]?.id || "";
  forgetGoneCourses();
  await persist();
  setView("overview");
  showToast(window.KENOBI_BACKEND === "browser" ? "Cours supprimé. Une copie est gardée dans ce navigateur." : "Cours supprimé. Une copie est dans la corbeille des données.");
}

// ── Conversation ────────────────────────────────────────────────────────────

function isNearBottom() {
  return mainContent.scrollHeight - mainContent.scrollTop - mainContent.clientHeight < 160;
}

function pinChat() {
  mainContent.scrollTop = mainContent.scrollHeight;
}

// Whatever changes the height of the conversation or of its frame (a reply growing, buttons appearing, the
// terminal opening, the keyboard of a phone) keeps a conversation read at its bottom at its bottom.
const chatSize = typeof ResizeObserver === "function"
  ? new ResizeObserver(() => { if (currentView === "chat" && chatPinned) pinChat(); })
  : null;

function watchChatSize() {
  if (!chatSize) return;
  chatSize.disconnect();
  chatSize.observe(mainContent);
  const view = mainContent.querySelector(".chat-view");
  if (view) chatSize.observe(view);
}

// Only the learner's own scrolling unpins the conversation (or pins it again at the bottom).
mainContent.addEventListener("scroll", () => {
  if (currentView === "chat") chatPinned = isNearBottom();
}, { passive: true });

function updateMessageNode(message) {
  const node = mainContent.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`);
  if (!node) return;
  const stick = chatPinned || isNearBottom();
  node.outerHTML = renderMessage(message, course()?.sessions.find((item) => item.messages.includes(message)));
  if (stick) pinChat();
}

function redrawExercises() {
  const session = currentView === "chat" ? activeSession() : null;
  for (const message of session?.messages || []) {
    if (C.normalizeRole(message.role) === "tutor" && C.extractKenobiBlocks(message.content).blocks.some((block) => block.type === "exercice")) updateMessageNode(message);
  }
}

function scheduleMessageUpdate(message) {
  if (pendingFrame) return;
  pendingFrame = requestAnimationFrame(() => {
    pendingFrame = 0;
    updateMessageNode(message);
  });
}

// A connection can die without a word (a laptop that sleeps, a network that changes). The page gives up on an answer
// after a silence longer than the one its server allows a model (providers.py: 180 s to start, a local model that loads
// included, then 90 s between two pieces): the server says so itself when it still can.
const SILENCE_BEFORE_ANSWER_MS = 200000;
const SILENCE_WHILE_ANSWERING_MS = 100000;

// Asks the model and hands over the events of its answer as they arrive, until `onEvent` returns true or the stream ends.
async function readAnswer(body, signal, onEvent) {
  const request = new AbortController();
  const stop = () => request.abort();
  let timer = null;
  let silent = false;
  const allowSilence = (delay) => {
    clearTimeout(timer);
    timer = setTimeout(() => { silent = true; stop(); }, delay);
  };
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop);
  allowSilence(SILENCE_BEFORE_ANSWER_MS);
  try {
    const response = await fetch("api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // `today`: the learner's date, not the server's: the date of the context depends on it.
      body: JSON.stringify({ ...body, today: C.localDate() }),
      signal: request.signal
    });
    if (!response.ok || !response.body) throw C.httpError(response, await response.json().catch(() => ({})));
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const eventsOf = C.eventReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      allowSilence(SILENCE_WHILE_ANSWERING_MS);
      for (const event of eventsOf(decoder.decode(value, { stream: true }))) {
        if (event.type === "error") throw new Error(event.data.message || "Kenobi a rencontré une erreur.");
        if (onEvent(event)) return;
      }
    }
  } catch (error) {
    throw silent ? new Error(C.ERROR_TEXT.noAnswer) : error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

const CUT_SHORT = "La réponse de Kenobi a été coupée.";

async function streamReply(session, reply, text, controller) {
  let finished = false;
  await readAnswer({ sessionId: session.id, message: text, terminal: terminal?.ready() ? "open" : "closed" }, controller.signal, ({ type, data }) => {
    if (type === "delta") {
      reply.content += data.text || "";
      reply.status = "";
      signalVerdict(session, reply);
      if (streaming) armStop(streaming);
    } else if (type === "done") {
      Object.assign(reply, { elapsed: data.elapsed, firstToken: data.firstToken, mode: data.mode });
      // The reply stops before its end (token limit, cut stream): the message says so, a block cut in two is not one.
      if (data.truncated) reply.truncated = true;
      finished = true;
    }
    scheduleMessageUpdate(reply);
    return finished;
  });
  if (!finished) throw new Error(CUT_SHORT);
  if (!reply.content.trim()) throw new Error("Kenobi a renvoyé une réponse vide.");
}

// The verdict on a run is heard as soon as it arrives in the reply (Kenobi writes it first), once per reply: the
// right sound for « réussi » and « sortie juste », the wrong one otherwise.
const heardVerdicts = new WeakSet();
function signalVerdict(session, reply) {
  if (heardVerdicts.has(reply) || !C.answersAttempt(session, reply.id)) return;
  const verdict = C.replyVerdict(reply.content);
  if (!verdict) return;
  heardVerdicts.add(reply);
  sounds?.play(C.VERDICTS[verdict].sound);
}

// Interface blocks from Kenobi: lesson contract, bilan (memory), facts to remember and what gave trouble.
function applyReplyBlocks(message, session) {
  if (message.blocksApplied) return [];
  // The course that owns the session, not the one on screen: the learner may have moved on during the reply.
  const currentCourse = courseOf(session);
  if (!currentCourse) return [];
  const notes = [];
  for (const block of C.extractKenobiBlocks(message.content).blocks) {
    if (session.recallId && ["rappel", "bilan", "lecon"].includes(block.type)) {
      // A recall has no contract and no bilan: its end closes its pack, or leaves it as it is.
      const fields = C.recallFields(block);
      const result = fields ? C.applyRecall(currentCourse, session, fields) : null;
      if (result) {
        session.recallResult = { messageId: message.id, passed: result.passed, items: recallOutcome(session, fields).items };
        notes.push(result.passed ? "Révision réussie : elle quitte ta liste." : "Révision à refaire : elle reste dans ta liste, telle quelle.");
        if (!result.passed) notes.icon = "repeat";
      }
    } else if (block.type === "lecon" && block.fields.objectif) {
      session.contract = { objective: block.fields.objectif, criteria: block.fields.critere || [] };
    } else if (block.type === "bilan") {
      C.applyBilan(currentCourse, session, block.fields, { validate: false });
      notes.push(C.isValidatedStatus(block.fields.statut)
        ? "Leçon prête à valider : confirme sur le bilan pour continuer."
        : "Bilan enregistré : tu peux valider la leçon ou continuer ici.");
    } else if (block.type === "memoire") {
      const facts = C.rememberFacts(currentCourse.memory, block.fields).length;
      const trouble = C.noteDifficulties(currentCourse.memory, block.fields, { today: C.localDate(), lessonId: session.lessonId }).length;
      if (trouble) notes.push("Difficulté notée dans la mémoire du cours.");
      else if (facts) notes.push("Noté dans la mémoire du cours.");
    }
  }
  message.blocksApplied = true;
  // What the reply changed in the memory may call for a new recall.
  C.syncRecalls(currentCourse);
  return notes;
}

function sessionDrafts(session) {
  return drafts.get(session?.id) || [];
}

function renderAttachments(session) {
  const chips = sessionDrafts(session).map((item) => `<span class="attachment-chip is-joined">${icon("file")}<span><strong>${e(item.name)}</strong> · ${e(plural(item.lines, "ligne"))}</span><button class="chip-remove" type="button" data-action="drop-attachment" data-file-id="${e(item.id)}" aria-label="Retirer ${e(item.name)}">${icon("close")}</button></span>`);
  return chips.join("");
}

function updateAttachments() {
  const slot = document.getElementById("composer-attachments");
  if (slot) slot.innerHTML = renderAttachments(currentView === "chat" ? activeSession() : null);
}

// Files from the learner's computer, read here and sent with the next message (text files only, within the limits) of the
// session they were given to: another one may be on screen once they are read.
async function addFiles(list) {
  const session = currentView === "chat" ? activeSession() : null;
  if (!session) return showToast("Ouvre une séance pour joindre un fichier.");
  const others = (name) => sessionDrafts(session).filter((draft) => draft.name !== name);
  const problems = [];
  for (const item of Array.from(list || [])) {
    const name = C.cleanFileName(item.name);
    let problem = C.attachmentProblem({ name, size: item.size }, others(name));
    if (problem) {
      problems.push(problem);
      continue;
    }
    let text;
    try {
      text = await item.text();
    } catch {
      problems.push(`${name} : lecture impossible.`);
      continue;
    }
    // Files may have joined or left the message during the reading.
    problem = C.attachmentProblem({ name, size: item.size }, others(name));
    const result = problem ? { error: problem } : C.readAttachment(name, text, others(name));
    if (result.error) problems.push(result.error);
    else drafts.set(session.id, [...others(name), { id: newId("file"), ...result.file }]);
  }
  updateAttachments();
  if (problems.length) showToast(problems.join(" "));
  if (activeSession() === session) document.getElementById("message-input")?.focus({ preventScroll: true });
}

function dropDraft(fileId) {
  const session = activeSession();
  if (session) drafts.set(session.id, sessionDrafts(session).filter((item) => item.id !== fileId));
  updateAttachments();
}

// Only an explicit click can submit work. A local Run never enters the conversation or its history.
async function handleShow({ run, activity, text, selection, file }) {
  const session = currentView === "chat" ? activeSession() : null;
  if (!session) return showToast("Ouvre une leçon pour montrer ton travail à Kenobi.");
  if (refuseWhileBusy()) return;
  const task = C.openTask(session);
  const attempt = task ? task.attempts + 1 : 0;
  const reason = task ? "exercise" : "manual";
  const options = { reason, attempt, expected: task?.expected || "" };
  const extra = { attach: false, background: true, reason };
  if (file) {
    return sendMessage(C.formatFileForKenobi(file), { ...extra, reason: "manual", file: file.file, text: "" });
  }
  if (run) {
    const record = C.runRecord(run);
    if (attempt) record.attempt = attempt;
    return deliverRun(record, () => sendMessage(C.formatRunForKenobi(run, options), { ...extra, run: record }));
  }
  const content = activity ? C.formatShellActivity(activity, options)
    : task ? C.formatCheckForKenobi(text, { ...options, selection })
    : C.formatTerminalSnapshot(text, { selection });
  const reply = await sendMessage(content, { ...extra, attempt, text: "" });
  if (activity && reply && !reply.error) terminal.acknowledgeShellActivity(activity);
}

// The terminal bar says how the run it shows got to Kenobi, the first time and when it is sent again.
async function deliverRun({ id }, send) {
  terminal?.setDelivery(id, "Envoi…");
  const reply = await send();
  const verdict = reply && !reply.error ? C.replyVerdict(reply.content) : null;
  const label = !reply ? "Modèle à brancher" : reply.error ? "Envoi à réessayer" : verdict ? C.VERDICTS[verdict].short : reply.stopped ? "Réponse interrompue" : "Kenobi a répondu";
  terminal?.setDelivery(id, label, { reply: Boolean(reply && !reply.error), verdict });
}

// From the terminal bar: bring Kenobi's latest answer into view, with a short highlight.
function showLatestReply() {
  if (currentView !== "chat") setView("chat");
  requestAnimationFrame(() => {
    const node = [...mainContent.querySelectorAll(".message.is-tutor")].pop();
    if (!node) return;
    node.scrollIntoView({ behavior: reducedMotion.matches ? "auto" : "smooth", block: "nearest" });
    node.classList.remove("is-flash");
    void node.offsetWidth;
    node.classList.add("is-flash");
    // The animation fades the highlight in 1.8 s; with reduced motion there is none and the highlight is static,
    // so the class has to go in both cases.
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => node.classList.remove("is-flash"), 1800);
  });
}

// What a message of the learner carries besides its text: kept with it, and sent again as it was by « Réessayer ».
const CARRIED = ["run", "auto", "reason", "text", "file", "files", "notice", "voice", "attempt", "qcm"];
const carriedBy = (source) => Object.fromEntries(CARRIED.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));

// Sends a message to Kenobi and resolves with his reply (null when nothing left).
async function sendMessage(override, extra = {}) {
  if (isBusy()) {
    if (override === undefined) refuseWhileBusy();
    return null;
  }
  const input = document.getElementById("message-input");
  const fromComposer = override === undefined;
  const typed = String(fromComposer ? input?.value || "" : override).trim();
  const currentCourse = course();
  const session = activeSession();
  if (!session) return null;
  const joined = extra.attach === false ? [] : sessionDrafts(session);
  if (!typed && !joined.length) return null;
  let text = typed;
  const stored = carriedBy(extra);
  if (joined.length) {
    stored.files = joined.map(({ name, lines, chars }) => ({ name, lines, chars }));
    stored.text = typed;
    text = [typed, ...joined.map(C.formatAttachedFile)].filter(Boolean).join("\n\n");
  }
  const unplugged = Boolean(health && !health.agent?.configured);
  const last = session.messages[session.messages.length - 1];
  // No reply holds the buttons meanwhile: a second click would store the same message again.
  if (unplugged && last?.content === text && C.normalizeRole(last.role) === "user") {
    showToast("Ce message est déjà gardé. Branche un modèle d’IA dans les réglages pour que Kenobi réponde.");
    return null;
  }
  if (joined.length) drafts.delete(session.id);
  const now = new Date().toISOString();
  session.messages.push({ id: extra.id || newId("message"), role: "user", createdAt: now, content: text, ...stored });
  session.updatedAt = now;
  currentCourse.memory.lastSessionId = session.id;
  if (fromComposer && input) {
    input.value = "";
    input.style.height = "";
  }
  scrollChatAfterRender = true;

  if (unplugged) {
    render();
    await persist();
    showToast("Message gardé. Branche un modèle d’IA dans les réglages pour que Kenobi réponde.");
    return null;
  }

  const reply = { id: newId("message"), role: "tutor", createdAt: new Date().toISOString(), content: "", pending: true };
  session.messages.push(reply);
  const controller = new AbortController();
  const current = { controller, messageId: reply.id, sessionId: session.id, stoppable: false };
  streaming = current;
  yieldMemoryTurn();
  const stopTimer = setTimeout(() => armStop(current), STOP_AFTER_MS);
  render();
  try {
    // The backend builds its context from the saved state: no save, no call.
    if (!(await persist())) throw Object.assign(new Error("Ton message n’a pas pu être enregistré, il n’est donc pas parti vers Kenobi."), { notSaved: true });
    await streamReply(session, reply, text, controller);
  } catch (error) {
    if (controller.signal.aborted) {
      reply.content = reply.content || "_Réponse interrompue._";
      reply.stopped = true;
    } else {
      reply.error = true;
      const reason = C.userMessage(error);
      // What was already written stays, with the reason beside it.
      if (reply.content.trim()) reply.failure = reason === CUT_SHORT ? reason : `${CUT_SHORT} ${reason}`;
      else reply.content = error.notSaved ? reason : `Kenobi n’a pas pu répondre : ${reason}`;
      if (!error.notSaved) showToast(reason);
    }
  } finally {
    clearTimeout(stopTimer);
    reply.pending = false;
    delete reply.status;
    streaming = null;
  }
  const notes = reply.error ? [] : applyReplyBlocks(reply, session);
  session.updatedAt = new Date().toISOString();
  render();
  await persist();
  if (notes.length) showToast(notes.join(" "), notes.icon);
  // A run sent from the terminal leaves the focus where the learner is working.
  if (!extra.background) requestAnimationFrame(() => document.getElementById("message-input")?.focus({ preventScroll: true }));
  if (reply.error) refreshHealth();
  nextMemoryTurn();
  return reply;
}

// ── Appel vocal : à part de la discussion, il sait seulement où tu es ───────

// Where the learner is, sent with each call turn: the main menu (no course), a course screen, or a lesson open.
function callPlace() {
  const currentCourse = course();
  if (!currentCourse || GLOBAL_VIEWS.has(currentView)) return { view: "home" };
  const session = currentView === "chat" ? activeSession() : null;
  if (session && !session.recallId) return { view: "lesson", courseId: currentCourse.id, lessonId: session.lessonId, sessionId: session.id };
  return { view: ["sessions", "memory"].includes(currentView) ? currentView : "course", courseId: currentCourse.id };
}

function callPlaceLabel() {
  const currentCourse = course();
  if (!currentCourse) return "Menu général";
  if (GLOBAL_VIEWS.has(currentView)) return "Accueil";
  const place = callPlace();
  const short = C.courseShort(currentCourse);
  if (currentView === "chat" && activeSession()?.recallId) return `${activeSession().title} · ${short}`;
  if (place.view === "lesson") return `${C.getLesson(currentCourse, place.lessonId)?.title || "Leçon"} · ${short}`;
  return `${{ sessions: "Séances", memory: "Mémoire du cours" }[place.view] || "Plan du cours"} · ${short}`;
}

// The call opens where the learner is: no lesson needs to be open, nothing changes on screen.
function openCall() {
  if (!callUi) return showToast("L’appel n’est pas disponible dans ce navigateur.");
  callUi.open();
}

function retryMessage(messageId) {
  const session = activeSession();
  if (!session || refuseWhileBusy()) return;
  const index = session.messages.findIndex((item) => item.id === messageId);
  const previous = session.messages[index - 1];
  if (index < 1 || C.normalizeRole(previous.role) !== "user") return;
  session.messages.splice(index - 1, 2);
  // The same identifier: a save whose answer was lost may already hold this message.
  const send = () => sendMessage(previous.content, { ...carriedBy(previous), attach: false, id: previous.id });
  if (previous.run?.id) deliverRun(previous.run, send);
  else send();
}

// A one-click answer under Kenobi's last message (« C'est parti ! », kenobi-boutons), sent as if typed.
function sendQuickReply(label) {
  if (!label || !activeSession() || refuseWhileBusy()) return;
  sendMessage(label, { attach: false });
}

// A click on a QCM option: the card judges at once (the answer is in the block), with its sound, then Kenobi
// carries on.
function answerQuiz(messageId, index) {
  const session = activeSession();
  if (!session || C.quizAnswer(session, messageId) || C.latestQuiz(session) !== messageId || refuseWhileBusy()) return;
  const quiz = C.messageQuiz(session.messages.find((item) => item.id === messageId));
  const option = quiz?.options[index];
  if (!option) return;
  if (quiz.judged) sounds?.play(option.correct ? "success" : "error");
  const text = C.formatQuizAnswer(quiz, option.text);
  sendMessage(text, { attach: false, qcm: { messageId, choice: option.text, correct: quiz.judged ? option.correct : null } });
}

function validateLesson(sessionId) {
  const currentCourse = course();
  const session = currentCourse?.sessions.find((item) => item.id === sessionId) || activeSession();
  if (!session || refuseWhileBusy()) return;
  const result = C.completeLesson(currentCourse, session);
  C.recordJournal(currentCourse, session);
  currentCourse.memory.lastSessionId = session.id;
  render();
  persist();
  showToast(result.next ? `Leçon validée. Prochaine : « ${result.next.title} ».` : "Leçon validée : cours terminé.");
  updateMemoryAfterLesson(currentCourse.id, session.id);
}

// What Kenobi answers to the turn that updates the memory: only the text of the reply, which never enters a session.
async function requestMemoryUpdate(session, digest, signal) {
  let reply = "";
  await readAnswer({ sessionId: session.id, message: digest, purpose: "memory" }, signal, ({ type, data }) => {
    if (type === "delta") reply += data.text || "";
    return type === "done";
  });
  return reply;
}

// A lesson has just been validated: Kenobi reads the whole session against the memory and updates it (the level of each
// notion, the profile, a line for the journal). Without a model, or if it fails, the memory stays as the bilan left it.
// The model does one thing at a time. These turns wait for each other, so that each starts from the memory the previous
// one left, and for the reply being written. A message sent meanwhile goes first: the turn under way stops, what it
// received is dropped, and it starts again after the reply.
const memoryTurns = [];
let memoryTurn = null;

function updateMemoryAfterLesson(courseId, sessionId) {
  if (health && !health.agent?.configured) return;
  memoryTurns.push({ courseId, sessionId });
  nextMemoryTurn();
}

async function nextMemoryTurn() {
  if (memoryTurn || streaming || !memoryTurns.length) return;
  memoryTurn = { ...memoryTurns.shift(), controller: new AbortController(), answered: false };
  await runMemoryTurn(memoryTurn);
  memoryTurn = null;
  nextMemoryTurn();
}

function yieldMemoryTurn() {
  if (!memoryTurn || memoryTurn.answered || memoryTurn.controller.signal.aborted) return;
  memoryTurns.unshift({ courseId: memoryTurn.courseId, sessionId: memoryTurn.sessionId });
  memoryTurn.controller.abort();
}

async function runMemoryTurn(turn) {
  const { courseId, sessionId, controller } = turn;
  try {
    await saveQueue;
    const lookup = () => {
      const owner = state?.courses.find((item) => item.id === courseId);
      return { owner, session: owner?.sessions.find((item) => item.id === sessionId) };
    };
    const asked = lookup();
    if (!asked.session || controller.signal.aborted) return;
    const reply = await requestMemoryUpdate(asked.session, C.lessonDigest(asked.owner, asked.session), controller.signal);
    turn.answered = true;
    const fields = C.extractKenobiBlocks(reply).blocks.find((block) => block.type === "memoire")?.fields;
    const { owner, session } = lookup();
    if (!session) return; // deleted meanwhile, here or elsewhere
    if (!fields) throw new Error("la réponse de Kenobi n’était pas lisible.");
    const done = C.applyMemoryUpdate(owner, session, fields);
    C.syncRecalls(owner);
    render();
    await persist();
    if (currentView === "memory") loadMemory();
    const parts = [];
    if (done.skills) parts.push(`${plural(done.skills, "notion")} à jour`);
    if (done.profile) parts.push("profil refait");
    showToast(parts.length ? `Mémoire mise à jour : ${parts.join(", ")}.` : "Mémoire relue : rien à changer.");
  } catch (error) {
    if (controller.signal.aborted) return;
    showToast(`Leçon validée. La mémoire n’a pas pu être mise à jour : ${C.userMessage(error)}`);
  }
}

function insertBlock(language, placeholder) {
  const input = document.getElementById("message-input");
  if (!input) return;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  const selected = input.value.slice(start, end).replace(/\n$/, "");
  const before = input.value.slice(0, start);
  const prefix = before && !before.endsWith("\n") ? "\n" : "";
  const opening = `${prefix}\`\`\`${language}\n`;
  const block = `${opening}${selected || placeholder}\n\`\`\`\n`;
  input.value = before + block + input.value.slice(end);
  input.focus({ preventScroll: true });
  const cursor = start + opening.length;
  input.setSelectionRange(cursor, cursor + (selected || placeholder).length);
  autoGrow(input);
}

function autoGrow(input) {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 260)}px`;
}

const copyTimers = new WeakMap();

async function copyText(text, button) {
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      if (!copied) throw new Error("Copie refusée par le navigateur");
    }
    const label = button?.querySelector("span");
    if (label) {
      // The resting label is read once: a second click before the end of the delay must not take « Copié » for it.
      if (!label.dataset.label) label.dataset.label = label.textContent;
      label.textContent = "Copié";
      clearTimeout(copyTimers.get(label));
      copyTimers.set(label, setTimeout(() => { label.textContent = label.dataset.label; }, 1600));
    }
  } catch (error) {
    console.warn("Kenobi : copie impossible", error?.name);
    showToast("Impossible de copier automatiquement : sélectionne le texte, puis copie-le à la main.");
  }
}

// ── Événements ──────────────────────────────────────────────────────────────

async function handleAction(button) {
  const action = button.dataset.action;
  if (action === "go-overview") setView("overview");
  else if (action === "go-home") setView("home");
  else if (action === "switch-course") switchCourse(button.dataset.courseId);
  else if (action === "import-course") settingsUi?.openImport();
  else if (action === "delete-course") deleteCourse(button.dataset.courseId);
  else if (action === "open-settings") settingsUi?.open(button.dataset.tab);
  else if (action === "toggle-sidebar") {
    layout.sidebar = layout.sidebar === "rail" ? "open" : "rail";
    applyLayout({ store: true });
  } else if (action === "toggle-context") {
    if (narrowScreen.matches) openPanel("context", button);
    else {
      layout.context = !layout.context;
      applyLayout({ store: true });
    }
  } else if (action === "resume-course") resumeCourse(button.dataset.courseId);
  else if (action === "start-lesson") startLesson(button.dataset.lessonId);
  else if (action === "open-session") openSession(button.dataset.sessionId);
  else if (action === "new-session") newSession();
  else if (action === "toggle-lesson") toggleLesson(button.dataset.lessonId);
  else if (action === "start-recall") startRecall(button.dataset.courseId, button.dataset.recallId);
  else if (action === "start-session") {
    const lesson = C.getLesson(course(), activeSession()?.lessonId);
    sendMessage(activeSession()?.recallId ? "Commençons la révision." : `Commençons la leçon « ${lesson?.title || activeSession()?.title || ""} ».`);
  } else if (action === "quick") {
    const quick = QUICK_ACTIONS.find((item) => item.id === button.dataset.quick);
    if (quick) sendMessage(quick.prompt);
  } else if (action === "quick-reply") sendQuickReply(button.dataset.label);
  else if (action === "quiz-answer") answerQuiz(button.dataset.messageId, Number(button.dataset.choice));
  else if (action === "validate-lesson") validateLesson(button.dataset.sessionId);
  else if (action === "retry-message") retryMessage(button.dataset.messageId);
  else if (action === "stop") { if (streaming?.stoppable) streaming.controller.abort(); }
  else if (action === "insert-code") insertBlock(codeFence(), "ton code");
  else if (action === "insert-output") insertBlock("text", "ce que ton programme affiche");
  else if (action === "copy-code") {
    const code = button.closest(".code-block")?.querySelector("pre code")?.textContent || "";
    await copyText(code, button);
  } else if (action === "code-to-editor") {
    terminal?.loadCode(button.closest(".code-block")?.querySelector("pre code")?.textContent || "");
  } else if (action === "open-editor") terminal?.openFile(button.dataset.file);
  else if (action === "open-terminal") terminal?.open();
  else if (action === "goto-line") terminal?.goToLine(button.dataset.file, Number(button.dataset.line), button.dataset.lesson);
  else if (action === "attach-file") document.getElementById("attach-input")?.click();
  else if (action === "drop-attachment") dropDraft(button.dataset.fileId);
  else if (action === "copy-memory") await copyText(memoryText, button);
  else if (action === "retry-memory") {
    memoryError = "";
    render();
    loadMemory();
  }
  else if (action === "suggestion") {
    const input = document.getElementById("message-input");
    if (input) {
      input.value = button.dataset.prompt || "";
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
      autoGrow(input);
    }
  } else if (action === "open-sidebar") openPanel("sidebar", button);
  else if (["close-sidebar", "close-panels"].includes(action)) closePanels();
  else if (action === "start-tour") {
    closePanels();
    window.KenobiTour?.start();
  } else if (action === "open-welcome") {
    closePanels();
    window.KenobiTour?.welcome();
  } else if (action === "hide-start") {
    try { localStorage.setItem(START_KEY, "1"); } catch { /* private mode */ }
    render();
  } else if (action === "open-theory") openTheory(button);
  else if (action === "close-theory") closeTheory();
  else if (action === "open-call") openCall();
  else if (action === "close-call") callUi?.close();
  else if (action === "minimize-call") callUi?.minimize();
  else if (action === "retry") window.location.reload();
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action], button[data-view]");
  if (!button || button.disabled) return;
  if (button.dataset.view) setView(button.dataset.view);
  else handleAction(button);
});

document.addEventListener("submit", (event) => {
  if (event.target.id !== "message-form") return;
  event.preventDefault();
  sendMessage();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closePanels();
  if (event.target.id === "message-input" && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendMessage();
  }
});

document.addEventListener("input", (event) => {
  if (event.target.id === "message-input") autoGrow(event.target);
});

document.addEventListener("change", (event) => {
  if (event.target.id !== "attach-input") return;
  addFiles(event.target.files);
  event.target.value = "";
});

// Files copied in the file manager, then pasted in the message box.
document.addEventListener("paste", (event) => {
  if (event.target.id !== "message-input" || !event.clipboardData?.files?.length) return;
  event.preventDefault();
  addFiles(event.clipboardData.files);
});

// Files dropped anywhere on the conversation join the next message; elsewhere the browser must not open them.
function draggingFiles(event) {
  return Array.from(event.dataTransfer?.types || []).includes("Files");
}

function canDropHere(event) {
  return currentView === "chat" && Boolean(activeSession()) && Boolean(event.target.closest?.("#main-content"));
}

function setDropTarget(active) {
  document.getElementById("message-form")?.classList.toggle("is-drop", active);
}

document.addEventListener("dragenter", (event) => {
  if (!draggingFiles(event)) return;
  dragDepth += 1;
  setDropTarget(currentView === "chat" && Boolean(activeSession()));
});

document.addEventListener("dragover", (event) => {
  if (!draggingFiles(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = canDropHere(event) ? "copy" : "none";
});

document.addEventListener("dragleave", (event) => {
  if (!draggingFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) setDropTarget(false);
});

document.addEventListener("drop", (event) => {
  if (!draggingFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  setDropTarget(false);
  if (canDropHere(event)) addFiles(event.dataTransfer.files);
});

// ── Démarrage et état de Kenobi ─────────────────────────────────────────────

function shortModel(model) {
  const name = String(model || "").split("/").pop();
  return name.length > 26 ? `${name.slice(0, 25)}…` : name;
}

function updateAgentIndicator() {
  const info = health?.agent;
  const label = document.getElementById("model-button-label");
  const button = document.getElementById("model-button");
  const statusText = document.getElementById("agent-status-text");
  const statusBadge = document.getElementById("agent-status-badge");
  const statusBox = document.getElementById("agent-status");
  if (!label || !button) return;
  const configured = Boolean(info?.configured);
  const trouble = configured && (Boolean(info.problem) || serverDown);
  const unreachable = window.KENOBI_BACKEND === "browser" ? "Kenobi ne répond pas dans ce navigateur : le dernier état connu est affiché." : "Le serveur ne répond pas : le dernier état connu est affiché.";
  label.textContent = configured ? shortModel(info.model) : "Brancher un modèle";
  button.classList.toggle("is-online", configured && !trouble);
  button.classList.toggle("is-degraded", trouble);
  button.classList.toggle("is-offline", !configured);
  button.title = configured ? `${info.model} · ${info.provider}${trouble ? ` — ${serverDown ? unreachable : info.problem}` : ""}` : serverDown ? unreachable : "Aucun modèle d’IA branché : ouvrir les réglages";
  if (statusText) statusText.textContent = serverDown ? "Serveur injoignable" : configured ? `${shortModel(info.model)} · ${info.provider}` : "Aucun modèle branché";
  if (statusBox) statusBox.title = button.title;
  if (statusBadge) statusBadge.textContent = serverDown ? "Hors ligne" : configured ? (trouble ? "Erreur" : "Prêt") : "À régler";
  if (statusBox) {
    statusBox.classList.toggle("is-online", configured && !trouble);
    statusBox.classList.toggle("is-trouble", trouble || !configured);
  }
}

// True when what the indicator shows changed (the page then redraws).
async function refreshHealth() {
  const before = `${Boolean(health?.agent?.configured)}|${serverDown}`;
  try {
    health = await requestJson("api/health");
    serverDown = false;
  } catch {
    serverDown = true;
  }
  updateAgentIndicator();
  return before !== `${Boolean(health?.agent?.configured)}|${serverDown}`;
}

// Settings saved: the name, the model and the voice may have changed.
async function handleSettingsSaved(info) {
  settingsInfo = info;
  await refreshHealth();
  render();
  callUi?.refresh();
}

async function init() {
  applyLayout();
  try {
    const [opened, ...rest] = await Promise.all([
      fetchState(),
      requestJson("api/health"),
      requestJson("api/settings").catch(() => null)
    ]);
    [health, settingsInfo] = rest;
    ({ saved: state, body: syncedState, tag: stateTag } = opened);
    for (const item of state.courses) for (const session of item.sessions) session.messages = session.messages.filter((message) => !message.pending);
    // A memory that already holds enough weak notions (an older course, a backup) gets its recalls at once.
    for (const item of state.courses) C.syncRecalls(item);
    saveStatus.textContent = SAVED_LABEL;
    saveStatus.className = "save-status";
    updateAgentIndicator();
    settingsUi?.init({ onSaved: handleSettingsSaved, onCourse: addCourse, toast: showToast });
    callUi?.init({
      place: callPlace,
      placeLabel: callPlaceLabel,
      beforeTurn: () => saveQueue,
      toast: showToast,
      openSettings: (tab) => settingsUi?.open(tab)
    });
    terminal?.init({
      lesson: currentLesson(),
      onShow: handleShow,
      toast: showToast,
      onShowReply: showLatestReply
    });
    render();
    persist();
    setInterval(async () => { if (await refreshHealth()) render(); }, 60000);
    setInterval(checkRemoteState, 5000);
    // Leaving the page counts too: on a phone it may never come back.
    document.addEventListener("visibilitychange", catchUp);
    window.addEventListener("focus", catchUp);
    window.addEventListener("online", catchUp);
    window.addEventListener("kenobi:toast", (event) => showToast(String(event.detail || "")));
    // Online version: the first name changed in « Mon compte » is the one Kenobi uses.
    window.addEventListener("kenobi:profile", () => {
      requestJson("api/settings").then((info) => { settingsInfo = info; render(); }).catch(() => {});
    });
    // The voice bridge opens the web version with #voix=<port>-<one-time code> (its token, before version 1.1): taken
    // like a pasted code, then forgotten.
    const voicePairing = /^#voix=(\d{2,5}-[A-Za-z0-9_-]{8,128})$/.exec(window.location.hash);
    if (voicePairing && window.KENOBI_BACKEND === "browser") {
      history.replaceState(null, "", window.location.pathname + window.location.search);
      settingsUi?.pairVoice(voicePairing[1])
        .then(() => { showToast("Pont vocal branché : tu peux appeler Kenobi."); callUi?.refresh(); })
        .catch((error) => showToast(C.userMessage(error)));
    }
    window.KenobiTour?.init({
      mode: () => health?.mode || settingsInfo?.mode || "server",
      connected: () => Boolean(health?.agent?.configured),
      openSettings: (tab) => settingsUi?.open(tab),
      beforeStart: () => {
        closePanels();
        // The tour shows the workspace of a course: its plan, the terminal bar. The home page has neither.
        if (GLOBAL_VIEWS.has(currentView) && course()) {
          currentView = "overview";
          render();
        }
        if (narrowScreen.matches) return;
        if (layout.sidebar === "rail") {
          layout.sidebar = "open";
          applyLayout({ store: true });
        }
      }
    });
    window.KenobiTour?.maybeStart();
  } catch (error) {
    saveStatus.textContent = window.KENOBI_BACKEND === "browser" ? "Stockage indisponible" : "Serveur indisponible";
    const reason = C.userMessage(error);
    const hint = window.KENOBI_BACKEND === "browser"
      ? "Recharge la page. Si le problème revient, ton navigateur refuse peut-être le stockage local (navigation privée, réglages de confidentialité)."
      : window.KENOBI_BACKEND === "cloud"
        ? "Vérifie ta connexion à Internet, puis réessaie. Ton parcours est enregistré sur ton compte."
        : "Vérifie que le serveur tourne (<code>python3 server.py</code>), puis réessaie.";
    mainContent.innerHTML = `<section class="error-state"><h1>Impossible d’ouvrir Kenobi</h1><p>${e(reason)}${/[.!?…]$/.test(reason) ? "" : "."} ${hint}</p><button class="button primary" type="button" data-action="retry">Réessayer</button></section>`;
  }
}

init();
