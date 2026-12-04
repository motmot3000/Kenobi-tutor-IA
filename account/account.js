// « Mon compte », dans la version en ligne : profil, mot de passe, appareils connectés, messages avec l'équipe,
// export et suppression des données. Sans effet dans les autres versions (navigateur seul, auto-hébergée).
"use strict";

(function () {
  if (window.KENOBI_BACKEND !== "cloud") return;

  // Session expirée ou fermée ailleurs : retour à l'accueil, qui le dit.
  const nativeFetch = window.fetch.bind(window);
  let leaving = false;
  // The API sits next to the page, in whatever folder the app is served from (« /Kenobi-tutor-IA/api/… » online).
  function endsSession(url) {
    const base = new URL("api/", document.baseURI);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return false;
    const route = url.pathname.slice(base.pathname.length);
    return !route.startsWith("auth/");
  }
  window.fetch = async (input, init) => {
    const response = await nativeFetch(input, init);
    if (response.status === 401 && !leaving) {
      const url = new URL(input instanceof Request ? input.url : String(input), document.baseURI);
      if (endsSession(url)) {
        leaving = true;
        window.location.replace("./?session=expiree");
      }
    }
    return response;
  };

  const e = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const $ = (id) => document.getElementById(id);
  const formatDate = (value, time = true) => {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("fr-CH", time ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "long" }).format(date);
  };
  let account = null;
  let unread = 0;
  let tab = "account";
  let messages = [];
  // Actions in flight: a second click on the same one must not send it twice.
  const busy = new Set();
  const TAB_SELECTOR = "#account-dialog [role=tab]";
  const tabButtons = () => [...document.querySelectorAll(TAB_SELECTOR)];

  const NO_ANSWER = "Pas de réponse : vérifie ta connexion, puis réessaie.";
  const HTTP_PROBLEM = "Le serveur n’a pas répondu correctement : réessaie dans un instant.";
  const UNEXPECTED = "Quelque chose n’a pas marché : réessaie dans un instant.";

  // Offline, fetch rejects with the browser's own English text (« Failed to fetch »): the page says it in French.
  async function send(path, init) {
    try {
      return await fetch(path, init);
    } catch {
      throw new Error(NO_ANSWER);
    }
  }

  // The sentence of the server, or the status in the console for an answer without one.
  function failure(response, data) {
    if (!data.error) console.warn("Kenobi : réponse HTTP", response.status);
    return Object.assign(new Error(data.error || HTTP_PROBLEM), { status: response.status });
  }

  // The sentences above and the server's are plain Errors; anything else the browser throws stays out of sight.
  const reason = (error) => (error?.constructor === Error && error.message ? error.message : UNEXPECTED);

  async function request(path, body) {
    const response = await send(path, body === undefined ? { cache: "no-store" } : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw failure(response, data);
    return data;
  }

  function toast(message) {
    window.dispatchEvent(new CustomEvent("kenobi:toast", { detail: message }));
  }

  function setStatus(id, text, tone = "") {
    const node = $(id);
    if (!node) return;
    node.textContent = text;
    if (tone) node.dataset.tone = tone;
    else delete node.dataset.tone;
  }

  function updateTabBadge() {
    const badge = $("account-tab-badge");
    if (!badge) return;
    badge.textContent = String(unread);
    badge.hidden = !unread;
  }

  function updateButton() {
    updateTabBadge();
    const button = $("account-button");
    if (!button || !account) return;
    button.hidden = false;
    $("account-button-label").textContent = account.name || "Mon compte";
    button.title = `Mon compte · ${account.email}`;
    const badge = $("account-badge");
    badge.textContent = String(unread);
    badge.hidden = !unread;
    button.setAttribute("aria-label", unread ? `Mon compte, ${unread} message${unread > 1 ? "s" : ""} non lu${unread > 1 ? "s" : ""}` : "Mon compte");
  }

  // ── Onglets ───────────────────────────────────────────────────────────────

  function renderAccount() {
    const methods = [account.hasPassword ? "mot de passe" : "", account.google ? "Google" : ""].filter(Boolean).join(" et ");
    const passwordTitle = account.hasPassword ? "Changer de mot de passe" : "Choisir un mot de passe";
    return `
      <p class="sheet-intro">Tu te connectes avec ${e(methods || "ton adresse e-mail")}. Ton parcours, la mémoire de Kenobi et tes réglages sont enregistrés sur ce compte.</p>
      <div class="account-facts">
        <div><span>Adresse e-mail</span><strong>${e(account.email)}</strong></div>
        <div><span>Compte créé le</span><strong>${e(formatDate(account.createdAt, false))}</strong></div>
      </div>
      <section class="account-section" aria-labelledby="account-name-title">
        <h3 id="account-name-title">Prénom</h3>
        <div class="field"><label class="field-label" for="account-name">Kenobi t’appelle ainsi</label><div class="field-row"><input id="account-name" type="text" maxlength="40" autocomplete="given-name" value="${e(account.name)}"><button class="button secondary" type="button" data-account="save-name">${icon("check")}Enregistrer</button></div></div>
        <span class="sheet-status" id="account-name-status" role="status"></span>
      </section>
      <section class="account-section" aria-labelledby="account-password-title">
        <h3 id="account-password-title">${passwordTitle}</h3>
        ${account.google && !account.hasPassword ? `<p class="field-hint">Tu te connectes avec Google. Un mot de passe te permet aussi d’entrer avec ton adresse e-mail.</p>` : ""}
        <div class="account-grid">
          ${account.hasPassword ? `<div class="field"><label class="field-label" for="account-current">Mot de passe actuel</label><input id="account-current" type="password" autocomplete="current-password"></div>` : ""}
          <div class="field"><label class="field-label" for="account-new">Nouveau mot de passe</label><input id="account-new" type="password" autocomplete="new-password" minlength="8" placeholder="8 caractères au moins"></div>
        </div>
        <div class="sheet-actions"><span class="sheet-status" id="account-password-status" role="status"></span><button class="button secondary" type="button" data-account="save-password">${icon("lock")}${passwordTitle}</button></div>
      </section>
      <section class="account-section" aria-labelledby="account-devices-title">
        <h3 id="account-devices-title">Appareils connectés</h3>
        <ul class="account-devices" id="account-devices"><li class="field-hint">Chargement…</li></ul>
        <div class="sheet-actions"><span class="sheet-status" id="account-devices-status" role="status"></span><button class="button ghost" type="button" data-account="logout-others">Déconnecter les autres appareils</button><button class="button secondary" type="button" data-account="logout">${icon("logout")}Se déconnecter</button></div>
      </section>`;
  }

  function renderMessages() {
    const thread = messages.length ? messages.map((item) => `
      <li class="account-message ${item.from === "team" ? "from-team" : "from-me"}">
        <div class="account-message-head"><strong>${item.from === "team" ? "L’équipe Kenobi" : "Toi"}</strong><time datetime="${e(item.at)}">${e(formatDate(item.at))}</time></div>
        ${item.subject ? `<p class="account-message-subject">${e(item.subject)}</p>` : ""}
        <p class="account-message-body">${e(item.body)}</p>
      </li>`).join("") : `<li class="field-hint">Aucun message pour l’instant. Une question, un bug, une idée ? Écris-nous ci-dessous.</li>`;
    return `
      <p class="sheet-intro">Tes échanges avec l’équipe de Kenobi. Elle te répond ici, ou par e-mail à ${e(account.email)}.</p>
      <ol class="account-thread" id="account-thread">${thread}</ol>
      <section class="account-section" aria-labelledby="account-write-title">
        <h3 id="account-write-title">Écrire à l’équipe</h3>
        <div class="field"><label class="field-label" for="account-subject">Objet <span class="field-hint">(facultatif)</span></label><input id="account-subject" type="text" maxlength="120"></div>
        <div class="field"><label class="field-label" for="account-body">Message</label><textarea id="account-body" rows="4" maxlength="4000" placeholder="Ce qui se passe, ce que tu attendais…"></textarea></div>
        <div class="sheet-actions"><span class="sheet-status" id="account-message-status" role="status"></span><button class="button primary" type="button" data-account="send-message">${icon("send")}Envoyer</button></div>
      </section>`;
  }

  function renderData() {
    const confirm = account.hasPassword
      ? `<div class="field"><label class="field-label" for="account-delete-check">Ton mot de passe, pour confirmer</label><input id="account-delete-check" type="password" autocomplete="current-password"></div>`
      : `<div class="field"><label class="field-label" for="account-delete-check">Écris ton adresse e-mail pour confirmer</label><input id="account-delete-check" type="text" autocomplete="off" spellcheck="false" placeholder="${e(account.email)}"></div>`;
    return `
      <section class="account-section" aria-labelledby="account-export-title">
        <h3 id="account-export-title">Exporter mes données</h3>
        <p class="sheet-intro">Un fichier avec tes cours, tes séances, ta progression, la mémoire de Kenobi et tes réglages, sans aucune clé d’API. Il s’ouvre aussi dans la version sans compte.</p>
        <div class="sheet-actions"><a class="button secondary" href="api/backup" download>${icon("download")}Télécharger ma sauvegarde</a></div>
      </section>
      <section class="account-section" aria-labelledby="account-import-title">
        <h3 id="account-import-title">Reprendre une sauvegarde</h3>
        <p class="sheet-intro">Tu utilisais Kenobi sans compte ? Exporte ta sauvegarde (Réglages › Données), puis dépose-la ici : elle <strong>remplace</strong> le parcours de ce compte. L’état actuel est gardé en copie sur le serveur.</p>
        <div class="field-row"><input id="account-import-file" type="file" accept="application/json,.json"><button class="button secondary" type="button" data-account="import">${icon("upload")}Importer</button></div>
        <span class="sheet-status" id="account-import-status" role="status"></span>
      </section>
      <section class="account-section account-danger" aria-labelledby="account-delete-title">
        <h3 id="account-delete-title">Supprimer mon compte</h3>
        <p class="sheet-intro">Ton compte, ton parcours et tes clés sont retirés tout de suite. Une copie reste 30 jours pour une récupération sur demande, puis tout est effacé.</p>
        ${confirm}
        <div class="sheet-actions"><span class="sheet-status" id="account-delete-status" role="status"></span><button class="button danger" type="button" data-account="delete">${icon("trash")}Supprimer mon compte</button></div>
      </section>`;
  }

  // Only the selected tab stays in the Tab order; the arrow keys move between the three (see the keydown below).
  function syncTabs() {
    tabButtons().forEach((button) => {
      const selected = button.dataset.tab === tab;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    $("account-body-panel")?.setAttribute("aria-labelledby", `account-tab-${tab}`);
  }

  function showPanelError(error) {
    const body = $("account-body-panel");
    if (body) body.innerHTML = `<p class="sheet-warning is-error">${icon("info")}<span>${e(reason(error))}</span></p>`;
  }

  function selectTab(name, { focus = false } = {}) {
    tab = name;
    syncTabs();
    if (focus) tabButtons().find((button) => button.dataset.tab === name)?.focus();
    if (name === "messages") {
      request("api/account/messages").then((data) => { messages = data.messages; renderPanel(); }).catch(showPanelError);
    } else renderPanel();
  }

  async function renderPanel() {
    const body = $("account-body-panel");
    if (!body) return;
    syncTabs();
    if (tab === "messages") {
      body.innerHTML = renderMessages();
      const list = $("account-thread");
      if (list) list.scrollTop = list.scrollHeight;
      if (unread) {
        request("api/account/messages/read", {}).then(() => { unread = 0; updateButton(); }).catch(() => {});
      }
    } else if (tab === "data") {
      body.innerHTML = renderData();
    } else {
      body.innerHTML = renderAccount();
      loadDevices();
    }
  }

  async function loadDevices() {
    const list = $("account-devices");
    try {
      const { sessions } = await request("api/account/sessions");
      if (!list) return;
      list.innerHTML = sessions.map((item) => `<li><span class="account-device-name">${e(item.agent || "Navigateur")}${item.current ? ` <em>cet appareil</em>` : ""}</span><span class="field-hint">${item.method === "google" ? "Google · " : ""}vu le ${e(formatDate(item.lastSeenAt))}</span></li>`).join("");
    } catch (error) {
      if (list) list.innerHTML = `<li class="field-hint">${e(reason(error))}</li>`;
    }
  }

  async function open(wanted) {
    tab = ["account", "messages", "data"].includes(wanted) ? wanted : "account";
    let dialog = $("account-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "account-dialog";
      dialog.className = "sheet-dialog account-dialog";
      dialog.setAttribute("aria-labelledby", "account-title");
      document.body.append(dialog);
    }
    dialog.innerHTML = `
      <div class="sheet-head"><h2 id="account-title">Mon compte</h2><button class="icon-button" type="button" data-account="close" aria-label="Fermer">${icon("close")}</button></div>
      <div class="sheet-tabs" role="tablist" aria-label="Mon compte">
        <button type="button" role="tab" id="account-tab-account" data-tab="account" aria-controls="account-body-panel">${icon("user")}Compte</button>
        <button type="button" role="tab" id="account-tab-messages" data-tab="messages" aria-controls="account-body-panel">${icon("mail")}Messages<span class="account-tab-badge" id="account-tab-badge"${unread ? "" : " hidden"}>${unread}</span></button>
        <button type="button" role="tab" id="account-tab-data" data-tab="data" aria-controls="account-body-panel">${icon("download")}Mes données</button>
      </div>
      <div class="sheet-body" id="account-body-panel" role="tabpanel" tabindex="-1"></div>`;
    syncTabs();
    if (!dialog.open) dialog.showModal();
    try {
      await refresh();
      if (tab === "messages") messages = (await request("api/account/messages")).messages;
      renderPanel();
    } catch (error) {
      showPanelError(error);
    }
  }

  async function refresh() {
    const data = await request("api/account");
    account = data.account;
    unread = data.unread || 0;
    updateButton();
    return data;
  }

  // ── Actions ───────────────────────────────────────────────────────────────

  async function act(action, trigger) {
    if (action === "close") return $("account-dialog")?.close();
    if (action === "open") return open(unread ? "messages" : "account");
    if (busy.has(action)) return;
    busy.add(action);
    const hadFocus = Boolean(trigger) && document.activeElement === trigger;
    if (trigger) trigger.disabled = true;
    try {
      await perform(action);
    } finally {
      busy.delete(action);
      if (trigger) trigger.disabled = false;
      // Disabling a focused button can drop the focus: give it back, unless a handler moved it on purpose.
      if (hadFocus && trigger.isConnected && (!document.activeElement || document.activeElement === document.body)) trigger.focus();
    }
  }

  async function perform(action) {
    if (action === "save-name") {
      try {
        const data = await request("api/account/profile", { name: $("account-name").value });
        account = data.account;
        updateButton();
        setStatus("account-name-status", "Enregistré.", "ok");
        window.dispatchEvent(new CustomEvent("kenobi:profile", { detail: account }));
      } catch (error) { setStatus("account-name-status", reason(error), "error"); }
    } else if (action === "save-password") {
      const next = $("account-new").value;
      if (next.length < 8) return setStatus("account-password-status", "Le mot de passe doit faire au moins 8 caractères.", "error");
      try {
        const data = await request("api/account/password", { current: $("account-current")?.value || "", password: next });
        account = data.account;
        renderPanel();
        setStatus("account-password-status", "Mot de passe enregistré. Tes autres appareils ont été déconnectés.", "ok");
        // The panel was redrawn: the focus goes back to the field that was just emptied.
        $("account-new")?.focus();
      } catch (error) { setStatus("account-password-status", reason(error), "error"); }
    } else if (action === "logout-others") {
      try {
        const data = await request("api/account/logout-others", {});
        setStatus("account-devices-status", data.revoked ? `${data.revoked} autre${data.revoked > 1 ? "s" : ""} appareil${data.revoked > 1 ? "s" : ""} déconnecté${data.revoked > 1 ? "s" : ""}.` : "Aucun autre appareil n’était connecté.", "ok");
        loadDevices();
      } catch (error) { setStatus("account-devices-status", reason(error), "error"); }
    } else if (action === "logout") {
      try {
        await request("api/auth/logout", {});
      } catch (error) {
        // Not confirmed by the server: the session may still be valid here, so the page does not say goodbye.
        // A 401 is the one exception: the session was already over.
        if (error.status !== 401) return setStatus("account-devices-status", reason(error), "error");
      }
      leaving = true;
      window.location.replace("./?au-revoir=1");
    } else if (action === "send-message") {
      const body = $("account-body").value.trim();
      if (!body) return setStatus("account-message-status", "Écris d’abord ton message.", "error");
      try {
        const data = await request("api/account/messages", { subject: $("account-subject").value.trim(), body });
        messages.push(data.message);
        renderPanel();
        setStatus("account-message-status", "Message envoyé. L’équipe te répond ici ou par e-mail.", "ok");
        $("account-body")?.focus();
      } catch (error) { setStatus("account-message-status", reason(error), "error"); }
    } else if (action === "import") {
      const file = $("account-import-file").files?.[0];
      if (!file) return setStatus("account-import-status", "Choisis d’abord le fichier de sauvegarde.", "error");
      try {
        const text = await file.text();
        JSON.parse(text);
        const response = await send("api/backup", { method: "POST", headers: { "Content-Type": "application/json" }, body: text });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw failure(response, data);
        setStatus("account-import-status", `Sauvegarde reprise : ${data.courses} cours. Rechargement…`, "ok");
        setTimeout(() => window.location.reload(), 900);
      } catch (error) {
        setStatus("account-import-status", error instanceof SyntaxError ? "Ce fichier n’est pas une sauvegarde de Kenobi." : reason(error), "error");
      }
    } else if (action === "delete") {
      const check = $("account-delete-check").value;
      if (!check) return setStatus("account-delete-status", account.hasPassword ? "Indique ton mot de passe." : "Écris ton adresse e-mail.", "error");
      try {
        await request("api/account/delete", account.hasPassword ? { password: check } : { confirm: check });
        leaving = true;
        window.location.replace("./?compte=supprime");
      } catch (error) { setStatus("account-delete-status", reason(error), "error"); }
    }
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-account]");
    if (button) {
      event.preventDefault();
      act(button.dataset.account, button);
      return;
    }
    const tabButton = event.target.closest(TAB_SELECTOR);
    if (tabButton) selectTab(tabButton.dataset.tab);
  });

  // Arrow keys, Home and End move between the tabs and select the one reached.
  document.addEventListener("keydown", (event) => {
    const current = event.target.closest?.(TAB_SELECTOR);
    if (!current) return;
    const names = tabButtons().map((button) => button.dataset.tab);
    const index = names.indexOf(current.dataset.tab);
    const next = { ArrowRight: names[(index + 1) % names.length], ArrowLeft: names[(index + names.length - 1) % names.length], Home: names[0], End: names[names.length - 1] }[event.key];
    if (!next) return;
    event.preventDefault();
    selectTab(next, { focus: true });
  });

  function start() {
    refresh().then((data) => {
      if (data.unread) toast(`Tu as ${data.unread > 1 ? `${data.unread} messages` : "un message"} de l’équipe Kenobi : ouvre « Mon compte ».`);
    }).catch(() => { /* hors ligne : l'application le dira */ });
    const params = new URLSearchParams(window.location.search);
    if (params.get("compte") === "relie") {
      history.replaceState(null, "", window.location.pathname);
      setTimeout(() => toast("Ton compte est maintenant relié à Google. Pour entrer aussi avec un mot de passe, choisis-en un dans « Mon compte »."), 800);
    }
    setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 120000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  window.KenobiAccount = { open };
})();
