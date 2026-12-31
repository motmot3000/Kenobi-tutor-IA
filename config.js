// Which version of Kenobi runs this page.
// - Served as a plain file (GitHub Pages, any static hosting): "browser". Everything runs in the browser
//   (browser/backend.js), with the learner's own API key.
// - Served by server.py: the server answers this file itself with "server", and the page uses its API.
// - The online version (account/account.js): it answers with "cloud". Same API as the server, plus « Mon compte »
//   and progress saved on the learner's account. Nothing in this repository produces this value.
window.KENOBI_BACKEND = "browser";

// A static host does not always send the header that keeps the page out of the frames of other sites
// (docs/self-hosting.md), where it could be laid under a decoy and clicked without knowing it. There, nothing of Kenobi
// opens but a link to its own tab. A page of the same origin may frame it.
(function () {
  "use strict";
  try {
    // Reading the address of a page of another origin throws.
    for (let view = window; view !== view.parent; view = view.parent) if (view.parent.location.origin !== view.location.origin) throw new Error();
  } catch {
    document.body.innerHTML = `
      <main class="error-state">
        <h1>Ouvre Kenobi dans son propre onglet</h1>
        <p>Cette page est affichée dans le cadre d’un autre site. Par sécurité, Kenobi ne s’ouvre pas ici : tu pourrais cliquer sans voir sur quoi.</p>
        <a class="button primary" href="" target="_blank" rel="noopener">Ouvrir Kenobi</a>
      </main>`;
    window.stop(); // the scripts that follow do not run, or find no page to run on
  }
})();
