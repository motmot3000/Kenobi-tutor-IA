// Welcome screen and guided tour of Kenobi (TourGuide JS).
// First visit of the web version (or while no model is plugged): the welcome screen says what Kenobi is for and how
// to start, then « C'est parti » runs the tour, which ends by plugging an AI. « Comment ça marche » reopens it.
(function () {
  "use strict";

  const DONE_KEY = "kenobi.tour.v1";
  const REPOSITORY = "https://github.com/motmot3000/Kenobi-tutor-IA";
  let hooks = { mode: () => "browser", connected: () => false, openSettings: () => {}, beforeStart: () => {} };
  // The tour on screen: { client, opener, asleep, finished }.
  let tour = null;
  // The welcome screen opened by itself, on a first visit.
  let greeting = false;

  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const mascot = '<img class="tour-mascot" src="assets/kenobi-mascotte.svg" alt="" width="96" height="96">';
  // The first of these elements that is really on screen (on a phone, the navigation is a closed drawer).
  const onScreen = (node) => {
    const box = node && node.getBoundingClientRect();
    return Boolean(box && box.width && box.height && box.right > 0 && box.bottom > 0 &&
      box.left < window.innerWidth && box.top < window.innerHeight);
  };
  const first = (...selectors) => selectors.map((selector) => document.querySelector(selector)).find(onScreen) || null;
  const web = () => hooks.mode() === "browser";
  const cloud = () => hooks.mode() === "cloud";

  function steps() {
    const keyWhere = web()
      ? "Ta clé reste dans ce navigateur, chiffrée, et ne part que chez ce fournisseur."
      : cloud()
        ? "Ta clé est chiffrée sur le serveur de Kenobi, ne revient jamais dans ton navigateur et ne part que chez ce fournisseur."
        : "Ta clé reste sur l’ordinateur qui fait tourner Kenobi et ne part que chez ce fournisseur.";
    return [
      {
        title: "Bienvenue sur Kenobi",
        content: `${mascot}<p><strong>Kenobi est ton tuteur IA de code.</strong> Il te propose des leçons courtes et des exercices. Il te guide et te donne la solution seulement si tu la demandes.</p><p>Petite visite en six étapes.</p>`,
        target: null
      },
      {
        title: "Tes cours",
        content: "<p>Ici, tes cours. Les parcours <strong>Python</strong>, <strong>Linux</strong>, <strong>Git</strong>, <strong>JavaScript</strong> et <strong>C++</strong> sont déjà là pour partir de zéro.</p><p>Tu peux <strong>en ajouter un toi-même</strong> (« Ajouter un cours ») : un document Markdown, ou un cours que ton IA écrit à partir de ce que tu veux apprendre. La bibliothèque officielle des cours de Kenobi arrive bientôt.</p>",
        target: first(".learning-section", "#course-list", ".menu-button")
      },
      {
        title: "Ici, tu parles",
        content: document.querySelector("#message-form")
          ? "<p>Tu écris à Kenobi ici : une question, une réponse, ton code. Souvent, <strong>un clic suffit</strong> : il propose des QCM et des boutons de réponse.</p>"
          : "<p>Ce bouton ouvre la leçon. En bas de la leçon, tu écris à Kenobi : une question, une réponse, ton code. Souvent, <strong>un clic suffit</strong> : il propose des QCM et des boutons de réponse.</p>",
        target: first("#message-form", "[data-action=\"resume-course\"]", "#main-content")
      },
      {
        title: "Ici, il te répond",
        content: "<p>Après <strong>un cours court</strong>, place à la pratique. Quand tu lui montres ton travail, Kenobi te dit ce que tu as réussi et te donne une piste pour la suite.</p><p>À droite, tu retrouves la leçon en cours, sa durée et les étapes du parcours.</p>",
        target: first(".message-list .message:last-child", ".chat-start") // nothing yet: the dialog is centred
      },
      {
        title: "Ici, tu l’appelles",
        content: cloud()
          ? "<p>Parle-lui <strong>à voix haute</strong>, où que tu sois dans Kenobi : il sait où tu en es, répond à tes questions et t’explique les notions. Pour la voix, branche une <strong>clé d’API vocale</strong> dans Réglages › Voix : Mistral (Voxtral) ou ElevenLabs.</p>"
          : "<p>Parle-lui <strong>à voix haute</strong>, où que tu sois dans Kenobi : il sait où tu en es, répond à tes questions et t’explique les notions. Pour la voix, deux options dans Réglages › Voix :</p><ul><li><strong>Whisper sur ton ordinateur</strong> : gratuit, rien ne sort de chez toi ; un petit programme à télécharger et lancer.</li><li><strong>Une clé d’API vocale</strong> : Mistral (Voxtral) ou ElevenLabs.</li></ul>",
        target: first("#call-button")
      },
      {
        title: "Ici, le terminal",
        content: "<p>En Python, en JavaScript et en C++, écris à gauche et teste avec <strong>Run local</strong>. Le résultat s’affiche à droite. Tu peux recommencer autant que tu veux.</p><p><strong>Montrer à Kenobi</strong> envoie le fichier et le résultat du dernier essai. En Linux et Git, tu tapes directement dans le terminal et tu envoies ta sélection ou tes commandes récentes avec leurs sorties.</p>",
        target: first("#terminal-toggle", "#terminal-drawer")
      },
      {
        title: "Ici, tu branches ton IA",
        content: `<p>Kenobi répond avec le modèle que tu branches : choisis un fournisseur (Mistral, OpenAI, Anthropic, Google, OpenRouter…), <strong>colle ta clé d’API</strong> et choisis un modèle. Un modèle rapide suffit.</p><p>${keyWhere}</p>`,
        target: first("#model-button", "#agent-status", ".menu-button")
      }
    ];
  }

  function markDone() {
    try {
      localStorage.setItem(DONE_KEY, new Date().toISOString());
    } catch { /* private mode: the welcome may come back */ }
  }

  function seen() {
    try {
      return Boolean(localStorage.getItem(DONE_KEY));
    } catch {
      return false;
    }
  }

  // TourGuide draws a plain <div> and leaves the keyboard on the page behind it. This makes it the modal dialog it looks
  // like: a name, a real close button, the focus inside, and the rest of the page out of reach until it closes.
  function openAsDialog({ client: { dialog, backdrop }, asleep }) {
    const [title, body, cross, landmarks] = ["title", "body", "close-btn", "footer-sup"].map((part) => dialog.querySelector(`.tg-dialog-${part}`));
    const close = document.createElement("button");
    close.type = "button";
    close.className = cross.className;
    close.innerHTML = cross.innerHTML;
    close.setAttribute("aria-label", "Fermer la visite");
    close.addEventListener("click", leave);
    cross.replaceWith(close);
    const describe = (node, attributes) => { for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value); };
    describe(dialog, { role: "dialog", "aria-modal": "true", "aria-labelledby": title.id, "aria-describedby": body.id, tabindex: "-1" });
    // The focus stays on « Suivant » from one step to the next: what changes above it is said.
    describe(title, { role: "heading", "aria-level": "2", "aria-live": "polite" });
    describe(body, { "aria-live": "polite" });
    describe(landmarks, { "aria-hidden": "true" }); // the dots and « 2/6 »: the title says it in words
    // The toast only speaks: it keeps its voice.
    asleep.push(...[...document.body.children].filter((node) => node !== dialog && node !== backdrop && node.id !== "toast" && !node.inert));
    for (const node of asleep) node.inert = true;
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", measureAgain);
  }

  const leave = () => tour.client.exit();

  // Escape closes, Tab goes round the buttons of the card. The arrows are TourGuide's.
  function onKey(event) {
    if (event.key !== "Tab" && event.key !== "Escape") return;
    event.preventDefault();
    if (event.key === "Escape") return leave();
    const buttons = [...tour.client.dialog.querySelectorAll("button")].filter((button) => !button.disabled);
    const at = buttons.indexOf(document.activeElement);
    buttons[event.shiftKey ? (at > 0 ? at : buttons.length) - 1 : (at + 1) % buttons.length].focus();
  }

  // A step has just been drawn. TourGuide looks for room around its target and may find some outside the window (a phone,
  // a page zoomed in): the card comes back in, without its arrow, which would point at nothing. The focus stays in the
  // card, even when « Retour », which goes off on the first step, held it.
  function settle({ client: { dialog } }) {
    const inside = (start, size, room) => Math.max(Math.min(start, room - size - 8), 8);
    const left = parseFloat(dialog.style.left);
    const top = parseFloat(dialog.style.top);
    const x = inside(left, dialog.offsetWidth, window.innerWidth);
    const y = inside(top, dialog.offsetHeight, window.innerHeight);
    if (x !== left || y !== top) {
      Object.assign(dialog.style, { left: `${x}px`, top: `${y}px` });
      dialog.querySelector(".tg-arrow").style.display = "none";
    }
    const held = document.activeElement;
    if (!dialog.contains(held) || held.disabled) dialog.querySelector("#tg-dialog-next-btn").focus({ preventScroll: true });
  }

  // The target may have moved: another window size, or labels filled in by the health check after the first measure.
  const measureAgain = () => { if (tour) tour.client.updatePositions(); };

  // However the tour ends: last button, close button, Escape, another tour.
  function closed(current) {
    if (tour !== current) return;
    tour = null;
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", measureAgain);
    for (const node of current.asleep) node.inert = false;
    // TourGuide finds its elements by id and leaves them in the page: the next tour would fill in this one's card.
    current.client.dialog.remove();
    current.client.backdrop.remove();
    markDone();
    if (current.opener.isConnected) current.opener.focus({ preventScroll: true });
    if (document.activeElement === document.body) document.getElementById("main-content")?.focus({ preventScroll: true });
    // Last: closing the settings then gives the focus back to the page too.
    if (current.finished && !hooks.connected()) hooks.openSettings("ai");
  }

  // The tour; from the welcome screen it skips its own welcome step.
  async function start({ fromWelcome = false } = {}) {
    const Tour = window.tourguide && window.tourguide.TourGuideClient;
    if (!Tour) return false;
    if (tour) {
      const previous = tour;
      try { await previous.client.exit(); } catch { /* not running */ }
      closed(previous);
    }
    hooks.beforeStart();
    const shown = fromWelcome ? steps().slice(1) : steps();
    const client = new Tour({
      steps: shown.map((step, index) => ({ ...step, title: `${step.title} <span class="sr-only">(étape ${index + 1} sur ${shown.length})</span>` })),
      nextLabel: "Suivant",
      prevLabel: "Retour",
      finishLabel: hooks.connected() ? "C’est parti" : "Brancher mon IA",
      closeButton: true,
      dialogClass: "kenobi-tour",
      backdropColor: "rgba(23, 28, 46, 0.62)",
      targetPadding: 6,
      dialogMaxWidth: 0, // styles.css sets the width
      dialogZ: 1000,
      exitOnClickOutside: false,
      exitOnEscape: false,
      keyboardControls: true,
      showStepDots: true,
      showStepProgress: true,
      completeOnFinish: false,
      rememberStep: false,
      autoScroll: true,
      autoScrollSmooth: false,
      debug: false
    });
    const current = { client, opener: document.activeElement || document.body, asleep: [], finished: false };
    tour = current;
    // TourGuide waits 300 ms for its animation before it listens to anything: here the card answers as soon as it shows.
    const place = client.updatePositions;
    client.updatePositions = () => new Promise((resolve) => {
      place.call(client);
      setTimeout(() => {
        if (tour === current) {
          if (!client.dialog.hasAttribute("role")) openAsDialog(current);
          settle(current);
        }
        resolve(true);
      });
    });
    client.onAfterStepChange(() => { setTimeout(measureAgain, 350); });
    client.onFinish(() => { current.finished = true; });
    client.onAfterExit(() => closed(current));
    await client.start();
    if (tour !== current) { // another tour took its place meanwhile
      client.destroyListeners();
      return false;
    }
    setTimeout(measureAgain, 350);
    return true;
  }

  function welcome({ asked = true } = {}) {
    const dialog = document.getElementById("welcome-dialog");
    if (!dialog) return start();
    greeting = !asked;
    const data = web()
      ? "Pas de compte, pas de serveur Kenobi : tes cours, ta progression et ta clé restent dans ce navigateur."
      : cloud()
        ? "Ton compte garde tes cours, ta progression et la mémoire de Kenobi ; ta clé est chiffrée sur le serveur."
        : "Pas de compte : tes cours, ta progression et ta clé restent sur l’ordinateur qui fait tourner Kenobi.";
    dialog.innerHTML = `
      <div class="sheet-head welcome-head"><span class="welcome-kicker">${icon("spark")}Tuteur IA de code · logiciel libre</span><button class="icon-button" type="button" data-welcome="close" aria-label="Fermer">${icon("close")}</button></div>
      <div class="sheet-body welcome-body" tabindex="-1" autofocus>
        <header class="welcome-hero">
          <img src="assets/kenobi-mascotte.svg" alt="" width="112" height="112">
          <div>
            <h2 id="welcome-title">Kenobi t’apprend à coder</h2>
            <p>Comme un bon prof particulier : <strong>un cours court, puis de la pratique</strong>. Il te guide vers la solution sans te la donner, sauf si tu la demandes.</p>
          </div>
        </header>
        <figure class="welcome-shot">
          <img src="assets/welcome-lesson.webp" alt="Une leçon de Kenobi : le plan du cours à gauche, l’objectif de la leçon et l’exercice au centre, le contrat de la leçon à droite" width="960" height="600" loading="lazy">
        </figure>
        <ul class="welcome-points">
          <li>${icon("book")}<span><strong>Cinq vrais parcours inclus.</strong> Python, Linux, Git, JavaScript et C++ sont prêts dès le départ, du débutant à l’autonomie. Ajoute tes propres cours en Markdown, ou fais-en écrire un par ton IA.</span></li>
          <li>${icon("terminal")}<span><strong>Il te fait pratiquer.</strong> Réponds aux QCM en un clic. Dans le terminal intégré, teste librement puis montre ton travail à Kenobi quand tu veux son avis.</span></li>
          <li>${icon("phone")}<span><strong>Tu peux lui parler.</strong> ${cloud() ? "Un appel vocal, avec une clé vocale (Mistral, ElevenLabs)." : "Un appel vocal, avec Whisper sur ton ordinateur ou une clé vocale (Mistral, ElevenLabs)."}</span></li>
          <li>${icon("lock")}<span><strong>Ton IA, tes données.</strong> Tu branches ta propre clé d’API (Mistral, OpenAI, Anthropic, Google, OpenRouter…). ${data}</span></li>
        </ul>
        <h3 class="welcome-subtitle">Pour commencer</h3>
        <ol class="welcome-steps">
          <li><strong>Branche ton IA</strong> : un fournisseur, ta clé d’API, un modèle rapide.</li>
          <li><strong>Ouvre ta première leçon</strong> (Python, Linux, Git, JavaScript ou C++) : « Commencer la leçon ».</li>
          <li><strong>Apprends</strong> : écris, lance ton code, pose tes questions, à l’écrit ou à voix haute.</li>
        </ol>
        <div class="sheet-actions welcome-actions">
          <a class="text-button" href="${REPOSITORY}" target="_blank" rel="noopener noreferrer">${icon("code")}Le code sur GitHub</a>
          <button class="button ghost" type="button" data-welcome="close">Plus tard</button>
          <button class="button primary" type="button" data-welcome="tour">C’est parti${icon("arrow")}</button>
        </div>
      </div>`;
    if (!dialog.open) dialog.showModal();
    dialog.onclick = (event) => {
      const action = event.target.closest("[data-welcome]")?.dataset.welcome;
      if (!action) return;
      dialog.close();
      if (action === "tour") start({ fromWelcome: true });
      else markDone();
    };
    // Escape is the keyboard's « Plus tard »: seen, whichever way it closes. « Comment ça marche » brings it back.
    dialog.onclose = () => { if (!seen()) markDone(); };
    return true;
  }

  // First visit: the web version always welcomes; the self-hosted one only while no model is plugged.
  function maybeStart() {
    if (seen()) return;
    if (!web() && !cloud() && hooks.connected()) return;
    setTimeout(() => { if (!seen()) welcome({ asked: false }); }, 400);
  }

  // Answered in another tab: nothing left to ask here.
  window.addEventListener("storage", ({ key }) => {
    const dialog = document.getElementById("welcome-dialog");
    if (key === DONE_KEY && greeting && dialog?.open && seen()) dialog.close();
  });

  function init(options = {}) {
    hooks = { ...hooks, ...options };
  }

  window.KenobiTour = { init, start, welcome, maybeStart, seen };
})();
