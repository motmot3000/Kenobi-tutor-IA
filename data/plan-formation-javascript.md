# Parcours de formation JavaScript — maîtriser le langage, le web moderne et l'IA

**Programme de tutorat progressif, pratique et fondé sur des projets**  
**Organisation :** par modules et compétences acquises, **sans calendrier ni date limite**.  
**Durées indicatives :** une leçon dure 15 à 35 minutes, cours compris ; un mini-projet 45 à 90 minutes, en une ou plusieurs séances. Ce sont des repères : on avance par maîtrise, pas par heures.  
**Langage et outils :** JavaScript moderne (ES2024+, Node.js et navigateur) dans l'éditeur et le terminal intégré de Kenobi (`exercice.js`, lancé par `node`).

> **Notre ambition** : construire des modèles mentaux solides du langage JavaScript — valeurs et références, closures, prototypes, Event Loop, DOM, asynchronisme, HTTP et Node.js — pour créer des applications web fiables, déboguer sans deviner, écrire des tests et garder la main face aux assistants IA.

---

## 1. Philosophie et fonctionnement de la formation

### Principes pédagogiques

1. **Le cours d'abord.** Chaque leçon s'ouvre par un cours condensé (la notion, à quoi elle sert, un exemple concret et sa sortie, les pièges et l'objectif du jour), puis passe immédiatement à la pratique dans l'éditeur et le terminal.
2. **Des modèles mentaux justes avant la syntaxe.** En JavaScript, la majorité des bugs vient d'une fausse image mentale (variables vues comme des « boîtes » au lieu de liens vers des valeurs, `this` deviné au hasard, asynchronisme mal tracé). On pose le vrai fonctionnement sous le capot dès le début.
3. **Node.js d'abord, puis le navigateur, puis le lien complet.** Les modules 0 à 3 tournent dans Node.js avec `Run local` pour un retour immédiat sans bruit HTML/CSS. Les modules 4 à 7 passent dans le navigateur (DOM, API, Canvas) avec DevTools. Les modules 8 à 10 réunissent architecture, tests `node:test`, back-end Node.js, sécurité et travail avec l'IA.
4. **JavaScript moderne (2026), jamais « de 2019 ».** On apprend d'emblée `const`/`let`, `===`, `?.`, `??`, les méthodes non mutantes (`toSorted`, `toReversed`, `with`), `structuredClone`, `Object.groupBy`, `AbortSignal.timeout`, `replaceChildren`, `<dialog>`, ESM et `node:test`. Les anciens motifs (`var`, `innerHTML`, `JSON.parse(JSON.stringify(...))`) ne sont montrés que pour les repérer et les éviter.
5. **Apprendre à la main pour rester architecte à l'ère de l'IA.** Un assistant génère du JavaScript qui « a l'air juste » en deux secondes, mais y glisse souvent failles XSS, *race conditions*, mutations silencieuses ou oublis de `response.ok`. On pratique sans génération de code pour savoir lire, tracer, tester et auditer tout code, humain ou IA.
6. **Progression par projets et récapitulatif de chaque module.** Chaque module retire les aides pas à pas, se conclut par un récapitulatif de toutes ses leçons puis un projet concret qui prouve l'autonomie.

### Pièges récurrents à réviser dans le parcours

- Confondre `=` (affectation), `==` (coercition trompeuse : `0 == ""`, `"5" == 5`) et `===` (égalité stricte).
- Croire que `const` rend un objet ou un tableau immuable, ou muter un tableau partagé par erreur (`.sort()` au lieu de `.toSorted()`).
- Confondre `console.log()` (affiche) et `return` (renvoie une valeur exploitable).
- Injecter des données utilisateur avec `innerHTML` (faille XSS) au lieu de `textContent` ou `createElement` + `replaceChildren`.
- Oublier `await` devant une promesse, oublier de vérifier `response.ok` après `fetch()` (404 et 500 ne rejettent pas la promesse), ou lancer des `await` en série dans une boucle au lieu de `Promise.all`.
- Laisser passer des réponses réseau dans le désordre sur une recherche en direct faute d'`AbortController`.
- Masquer une panne avec un `catch {}` vide ou stocker des secrets/jetons dans `localStorage` ou dans le code client.

### Critères pour valider un module

Un module est acquis lorsque l'apprenant peut, sur **une tâche nouvelle et sans aide** :

- [ ] prédire la sortie et l'ordre d'exécution d'un extrait de code avant de le lancer ;
- [ ] écrire le cœur de la solution seul, avec un code lisible et sans effet de bord surprise ;
- [ ] lire une erreur ou un comportement anormal dans le terminal ou DevTools et corriger la cause ;
- [ ] tester au moins un cas normal et un cas limite, puis expliquer ses choix avec ses mots.

---

## 2. Vue d'ensemble du parcours

| Étape | Module | Compétence centrale | Réalisation principale |
|---|---|---|---|
| 0 | **Premiers pas en JavaScript** | Syntaxe moderne, types, conditions, boucles, fonctions | Jeu du nombre mystère en CLI |
| 1 | **Modèles mentaux, valeurs, tableaux et objets** | Références, copies sûres, tableaux, objets, JSON | Inventaire RPG & moteur de stats |
| 2 | **Fonctions, pipelines de données et closures** | Callbacks, `map`/`filter`/`reduce`, portée, closures | Moteur de quiz adaptatif |
| 3 | **Prototypes, classes modernes et gestion d'erreurs** | `this`, prototypes, classes `#privé`, contrats d'erreur | Arène de duel tactique modulaire |
| 4 | **Le DOM, les événements et les interfaces accessibles** | DOM sûr, délégation, formulaires, État → Rendu, `<dialog>` | Tableau Kanban & minuteur Pomodoro |
| 5 | **Asynchronisme, Event Loop et Promises** | Microtâches, `async`/`await`, concurrence, annulation | Orchestrateur de tâches asynchrones |
| 6 | **HTTP, API Web, fetch et persistance navigateur** | `URL`, `fetch`, `AbortController`, `localStorage`, `Intl` | Tableau de bord Météo (Open-Meteo) |
| 7 | **Jeux interactifs, Canvas 2D et animations fluides** | Machine à états, `<canvas>`, `requestAnimationFrame`, collisions | Jeu d'arcade Snake / Casse-Briques |
| 8 | **Modules ES, débogage, tests et qualité** | ESM, npm, DevTools, `node:test`, JSDoc / TypeScript | Sauvetage d'une base de code boguée |
| 9 | **Node.js, API REST et sécurité web** | `node:fs`, `node:http`, validation, XSS/CSP, Full-Stack | Appli Full-Stack « Boîte à liens » |
| 10 | **JavaScript à l'ère de l'IA** | Frontière de délégation, audit de code IA, tests d'abord | Audit, réparation et livraison complète |

---

# PARTIE A — FONDATIONS DU LANGAGE ET MODÈLES MENTAUX

## Module 0 — Premiers pas en JavaScript

**Question centrale :** comment écrire, lancer et comprendre ses premiers scripts JavaScript avec Node.js ?

**Principe :** un premier tour complet des briques de base, une notion par leçon de 20 à 25 minutes dans l'éditeur et `Run local` (`node exercice.js`).

| # | Leçon | Ce qu'elle apprend |
|---|---|---|
| 1 | Premiers pas avec Node.js, `const` et `let` | lancer `node exercice.js`, `console.log`, `const` par défaut, `let` si réassignation, pourquoi éviter `var` |
| 2 | Types primitifs, chaînes et égalité stricte `===` | `number`, `string`, `boolean`, `null`, `undefined`, `` `${...}` ``, `===` vs `==`, `Number()` / `String()` |
| 3 | Conditions et logique booléenne | `if` / `else if` / `else`, valeurs *truthy*/*falsy*, `&&`, `\|\|`, `!`, opérateur ternaire |
| 4 | Boucles et répétitions maîtrisées | `for`, `while`, `for...of`, `break`, `continue`, accumulateurs, éviter la boucle infinie |
| 5 | Premières fonctions et fonctions fléchées | `function`, paramètres, `return` vs `console.log`, fonctions fléchées `() =>` |
| 6 | Mini-projet : jeu du nombre mystère en terminal | tirage aléatoire, compteur d'essais, indices, validation des entrées, boucle de partie |

**Pièges à surveiller :** confondre `=` et `===`, concaténer `"5" + 2` en `"52"`, oublier `return` (la fonction renvoie `undefined`), modifier une variable `const`.

**Mini-projet — Le nombre mystère en terminal :** un script Node.js tire un entier aléatoire, guide le joueur (« plus grand », « plus petit », chaud/froid), refuse proprement les saisies non numériques sans planter, compte les tentatives et propose de rejouer.

**Validation :** prédire la sortie de trois petits scripts piégés (`===`, *truthy*, `return`), écrire une fonction de calcul et terminer seul le mini-projet.

---

## Module 1 — Modèles mentaux, valeurs, tableaux et objets

**Question centrale :** comment JavaScript stocke-t-il les données en mémoire, et comment manipuler tableaux et objets sans effets de bord cachés ?

**Compétences :**

- Adopter le modèle mental juste : une variable est un **fil** relié à une valeur (pas une boîte) ; les primitifs se copient par valeur, les objets et tableaux se partagent par référence (`const` verrouille le fil, pas le contenu).
- Manipuler des tableaux avec `length`, `at(-1)`, `includes`, `push`/`pop` et privilégier les méthodes modernes non mutantes (`toSorted`, `toReversed`, `toSpliced`, `with`) pour éviter d'altérer une donnée partagée.
- Modéliser des entités par objets littéraux : lecture/écriture `.` et `[]`, `Object.keys`/`values`/`entries`, `Object.hasOwn`, et copie profonde sûre avec `structuredClone()`.
- Écrire un code concis et lisible grâce à la déstructuration d'objets/tableaux, aux opérateurs *spread*/*rest* (`...`), au chaînage optionnel (`?.`) et à la coalescence nulle (`??`).
- Choisir `Set` (unicité), `Map` (clés quelconques), `Object.groupBy()` (regroupement) et échanger des données en JSON (`JSON.stringify` / `JSON.parse`).

**Pièges à surveiller :** appeler `arr.sort()` sur des nombres sans comparateur `(a, b) => a - b` (tri alphabétique par défaut : `[10, 2]`), croire que `{ ...obj }` fait une copie profonde, confondre `||` et `??` quand la valeur légitime vaut `0` ou `""`.

**Mini-projet — Inventaire RPG & moteur de stats en CLI :** représenter un sac d'objets (nom, catégorie, poids, rareté, valeur), ajouter/retirer des objets sans muter l'état précédent, filtrer, trier par valeur avec `toSorted`, regrouper par catégorie avec `Object.groupBy` et exporter un bilan JSON propre.

**Validation :** expliquer pourquoi deux variables modifiant un même objet s'affectent mutuellement, corriger un tri numérique bogué et transformer une collection inédite sans mutation.

---

## Module 2 — Fonctions, pipelines de données et closures

**Question centrale :** pourquoi les fonctions sont-elles l'outil central de JavaScript, et comment composer des transformations propres avec `map`, `filter`, `reduce` et les closures ?

**Compétences :**

- Traiter les fonctions comme des valeurs de première classe : les passer en argument (*callbacks*), les renvoyer depuis d'autres fonctions et écrire des fonctions d'ordre supérieur.
- Construire des pipelines de données lisibles avec `map`, `filter`, `find`, `findLast`, `some`, `every` et `flatMap` — et reconnaître quand une boucle `for...of` reste plus claire.
- Agréger des données avec `reduce` (totaux, compteurs, indexation) en gardant l'accumulateur simple et explicite.
- Comprendre la portée lexicale, le *hoisting*, la zone morte temporelle (TDZ) et les **closures** : comment une fonction mémorise l'environnement où elle a été créée (compteurs, fabriques avec état privé).
- Séparer fonctions pures (même entrée → même sortie, sans effet de bord) et effets de bord (affichage, fichiers, réseau) pour rendre le code prévisible et testable.

**Pièges à surveiller :** oublier `return` dans un bloc `{ ... }` de fonction fléchée, enchaîner cinq méthodes qui masquent un bug au lieu de nommer les étapes, créer une closure involontaire dans une boucle ou muter l'accumulateur à l'aveugle.

**Mini-projet — Moteur de quiz adaptatif et analyseur de scores :** gérer une banque de questions, filtrer par thème et niveau, encapsuler l'état d'une session (score, série en cours, questions ratées) dans une closure fabrique, puis produire des statistiques par thème avec `reduce` et `Object.groupBy`.

**Validation :** prédire le comportement d'une closure, réécrire une boucle impérative en pipeline `filter`/`map` (et inversement quand c'est plus clair) et concevoir une fabrique sans variable globale.

---

## Module 3 — Prototypes, classes modernes et gestion d'erreurs

**Question centrale :** comment fonctionnent vraiment `this`, les prototypes et les classes en JavaScript, et comment gérer les erreurs sans jamais les étouffer ?

**Compétences :**

- Déterminer la valeur de `this` selon la façon dont une fonction est appelée (méthode d'objet, fonction libre en mode strict, fonction fléchée qui capture le `this` englobant, liaison explicite `bind`/`call`/`apply`).
- Comprendre la chaîne de prototypes : les objets délèguent leurs méthodes au lieu de les copier ; situer `Object.getPrototypeOf` et pourquoi on ne modifie jamais `Array.prototype` ou `Object.prototype`.
- Écrire des classes ES6+ propres : `constructor`, champs privés `#solde`, accesseurs `get`/`set`, méthodes statiques et héritage mesuré (`extends`, `super`).
- Arbitrer lucidement entre fonction simple, fabrique (*factory*), composition d'objets et classe — sans créer de hiérarchies d'héritage rigides.
- Concevoir des contrats d'erreurs explicites : `try`/`catch`/`finally`, sous-classes de `Error`, chaînage de la cause originale `new Error(msg, { cause: err })` et validation des entrées aux frontières.

**Pièges à surveiller :** perdre `this` en passant une méthode comme callback (`btn.addEventListener("click", obj.save)`), avaler une exception dans un `catch {}` vide qui transforme un échec en succès apparent, abuser de l'héritage là où la composition suffit.

**Mini-projet — Arène de duel tactique modulaire :** modéliser personnages, effets et compétences avec des classes à état privé `#hp` et de la composition (armes/sorts comme objets injectés), valider chaque action (cible valide, énergie suffisante) avec des erreurs métier explicites et faire jouer un duel complet en terminal.

**Validation :** expliquer pourquoi `this` vaut `undefined` dans un callback détaché et le corriger de deux façons, valider une entrée invalide avec une erreur chaînée `{ cause }` et justifier un choix composition vs héritage.

---

# PARTIE B — LE NAVIGATEUR : DOM, ASYNCHRONISME ET WEB MODERNE

## Module 4 — Le DOM, les événements et les interfaces accessibles

**Question centrale :** comment JavaScript rend-il une page web vivante, réactive, sûre et utilisable au clavier ?

**Principe :** à partir de ce module, on crée des pages `index.html` + `style.css` + `app.js` dans le dossier de leçon, servies localement (`npx serve` ou `python3 -m http.server` dans le terminal, puis l'adresse affichée) et inspectées dans les DevTools du navigateur. `Run local` lance `node`, sans page ni DOM : il reste utile pour la logique pure.

**Compétences :**

- Explorer et modifier l'arbre DOM : `querySelector`/`querySelectorAll`, `textContent`, `classList`, `dataset`, attributs et propriétés.
- Construire et mettre à jour le DOM **sans faille XSS** : `createElement`, `<template>`, `DocumentFragment` et `replaceChildren()` — jamais `innerHTML` avec des données non fiables.
- Maîtriser les événements : `addEventListener`, objet `Event`, `preventDefault()`, bouillonnement (*bubbling*) et **délégation d'événements** sur un conteneur parent (`event.target.closest(...)`).
- Traiter formulaires et clavier proprement : événement `submit`, `new FormData(form)`, validation HTML native et raccourcis clavier sans gêner la saisie.
- Appliquer l'architecture **État → Rendu** : garder les données dans une structure JS unique et redessiner l'interface à partir de cet état, jamais en relisant le DOM comme base de données.
- Utiliser la plateforme web moderne et accessible : `<dialog>` natif (`showModal()`), retour du focus au déclencheur, `aria-live` pour les annonces dynamiques et respect de `prefers-reduced-motion`.

**Pièges à surveiller :** concaténer une saisie utilisateur dans `innerHTML`, attacher un écouteur sur chaque ligne d'une liste dynamique au lieu de déléguer, oublier `event.preventDefault()` sur un formulaire, casser la navigation clavier sur une modale maison.

**Mini-projet — Tableau Kanban & minuteur Pomodoro interactif :** ajouter, déplacer et filtrer des tâches, ouvrir un formulaire d'édition dans un `<dialog>` natif, piloter un minuteur Pomodoro, gérer les actions par délégation d'événements et tout rendre depuis un état JS unique.

**Validation :** repérer et corriger une faille XSS dans un extrait DOM, mettre en place une délégation d'événements sur une liste dynamique et ajouter un filtre en modifiant uniquement l'état et sa fonction de rendu.

---

## Module 5 — Asynchronisme, Event Loop et Promises

**Question centrale :** comment JavaScript exécute-t-il des tâches longues sans jamais figer la page, et comment orchestrer plusieurs opérations concurrentes sans bug ?

**Compétences :**

- Tracer l'Event Loop avec précision : fil d'exécution unique, pile d'appels (*call stack*), Web APIs / libuv, file des **microtâches** (Promises) exécutée avant la file des **macrotâches** (`setTimeout`).
- Utiliser les minuteurs proprement (`setTimeout`, `setInterval`, `clearInterval`) et écrire soi-même un *debounce* et un *throttle* pour contrôler la cadence d'événements fréquents.
- Comprendre les Promises (`pending`, `fulfilled`, `rejected`), leur chaînage `.then()`/`.catch()`/`.finally()`, et l'intérêt de `Promise.withResolvers()` pour les promesses pilotées de l'extérieur.
- Écrire un code asynchrone lisible avec `async`/`await` et `try`/`catch`, en sachant qu'une fonction `async` renvoie toujours une promesse.
- Orchestrer la concurrence et l'annulation : `Promise.all` (tout réussit en parallèle), `Promise.allSettled` (tolérer les échecs partiels), `Promise.race`, `AbortController`, `AbortSignal.timeout()` et `AbortSignal.any()`.

**Pièges à surveiller :** lancer des `await` l'un après l'autre dans une boucle `for` alors que les opérations sont indépendantes ; oublier `return` ou `await` (promesse flottante non gérée) ; croire que `Promise.all` annule les autres tâches quand l'une échoue ; oublier d'arrêter un `setInterval`.

**Mini-projet — Orchestrateur de tâches asynchrones & file de téléchargements simulés :** lancer un lot de tâches à durées variables avec limite de concurrence, afficher la progression en direct, appliquer un délai maximal via `AbortSignal.timeout()`, permettre l'annulation par l'utilisateur (`AbortController`) et résumer succès et échecs via `Promise.allSettled`.

**Validation :** prédire l'ordre exact d'affichage d'un mélange `console.log`, `setTimeout(..., 0)` et `Promise.resolve().then(...)`, paralléliser une boucle séquentielle et annuler proprement une opération asynchrone en cours.

---

## Module 6 — HTTP, API Web, fetch et persistance navigateur

**Question centrale :** comment dialoguer de manière fiable avec des API HTTP et conserver l'état d'une application côté navigateur ?

**En pratique :** comme au module 4, une page `index.html` et ses scripts dans le dossier de leçon, servis localement (`npx serve` ou `python3 -m http.server`) et ouverts dans le navigateur ; `Run local` garde la logique pure, sans DOM.

**Compétences :**

- Maîtriser l'essentiel de HTTP côté client (méthodes GET/POST/PUT/DELETE, statuts 2xx/4xx/5xx, en-têtes `Content-Type`/`Accept`, CORS) et construire des requêtes sûres avec `new URL()` et `URLSearchParams`.
- Exploiter `fetch()` rigoureusement : vérifier **systématiquement** `response.ok`, lire `response.json()`, envoyer un corps JSON en POST, imposer un timeout et modéliser les quatre états d'écran (*chargement*, *erreur*, *vide*, *données*).
- Éliminer les *race conditions* dans une recherche en direct (*type-ahead*) en combinant *debounce* et annulation de la requête précédente par `AbortController`.
- Persister proprement côté navigateur : `localStorage` / `sessionStorage` (avec `try`/`catch` et JSON validé), synchronisation entre onglets via l'événement `storage`, limites de sécurité (aucun secret ni jeton sensible) et aperçu d'IndexedDB.
- Utiliser les API web natives du quotidien : `Intl.DateTimeFormat` et `Intl.NumberFormat` (formatage français propre), Clipboard API, `IntersectionObserver` et `TextEncoder`/`TextDecoder`.

**Pièges à surveiller :** oublier `if (!response.ok) throw ...` (une erreur 404 passe dans le chemin « succès » de `fetch`), concaténer des paramètres d'URL à la main au lieu de `URLSearchParams`, afficher une ancienne réponse lente par-dessus une recherche plus récente, faire confiance au JSON relu depuis `localStorage` sans validation.

**Mini-projet — Tableau de bord Météo & Explorateur de villes (Open-Meteo) :** interroger une API publique sans clé (géocodage + prévisions Open-Meteo), rechercher une ville en direct sans *race condition*, gérer l'état hors-ligne et les timeouts, formater dates et températures avec `Intl` et sauvegarder des villes favorites dans `localStorage`.

**Validation :** corriger un appel `fetch` qui avale les erreurs 404 et reste bloqué sans timeout, empêcher une *race condition* sur deux requêtes concurrentes et synchroniser un réglage entre deux onglets.

---

## Module 7 — Jeux interactifs, Canvas 2D et animations fluides

**Question centrale :** comment structurer un jeu fluide en JavaScript pur en séparant règles, boucle temporelle, entrées et rendu ?

**En pratique :** comme au module 4, une page `index.html` et ses scripts dans le dossier de leçon, servis localement (`npx serve` ou `python3 -m http.server`) et ouverts dans le navigateur ; `Run local` garde la logique pure, sans DOM.

**Compétences :**

- Concevoir une **machine à états** claire (`menu`, `playing`, `paused`, `gameover`) et représenter un plateau ou un niveau par une grille 2D indépendante du rendu graphique.
- Dessiner sur `<canvas>` 2D : contexte `2d`, formes, texte, transformations, effacement propre et netteté sur écrans haute densité (`devicePixelRatio`).
- Piloter une boucle de jeu avec `requestAnimationFrame` et un pas de temps (*delta time*, borné en cas de changement d'onglet) pour que la vitesse ne dépende jamais de la fréquence de l'écran.
- Gérer un clavier réactif (ensemble `Set` de touches maintenues, prévention du défilement), détecter les collisions (grilles, rectangles AABB, cercles) et ajouter des sons synthétisés légers via la Web Audio API.

**Pièges à surveiller :** lier la vitesse d'un personnage au nombre d'images par seconde (deux fois trop vite sur écran 120 Hz), mélanger logique de collision et appels `ctx.fillRect`, oublier d'arrêter `requestAnimationFrame` en pause ou fin de partie.

**Mini-projet — Jeu d'arcade complet en Canvas 2D (Snake ou Casse-Briques) :** bâtir un jeu jouable au clavier avec écran titre, boucle *delta time*, difficulté progressive, collisions propres, pause/reprise, effets sonores désactivables et meilleur score sauvegardé dans `localStorage`.

**Validation :** séparer le moteur de règles (testable sous Node.js) de son affichage Canvas, corriger une animation liée au framerate et ajouter une règle de jeu sans réécrire la boucle principale.

---

# PARTIE C — ARCHITECTURE, NODE.JS, QUALITÉ ET ÈRE DE L'IA

## Module 8 — Modules ES, débogage, tests et qualité

**Question centrale :** comment organiser, déboguer, tester et fiabiliser un vrai projet JavaScript prêt à grandir ?

**Compétences :**

- Découper un projet en **modules ES** (`import` / `export`, `"type": "module"`, exports nommés explicites) avec des responsabilités claires — sans fichier fourre-tout `utils.js` ni abstractions prématurées.
- Lire et piloter `package.json` (`scripts`, dépendances vs `devDependencies`, lockfile, versionnement sémantique) et savoir quand une API native évite d'ajouter un paquet npm.
- Déboguer avec méthode : reproduire minimalement, formuler une hypothèse, poser des points d'arrêt dans DevTools ou `node --inspect` (`debugger`), inspecter la pile d'appels et l'onglet Network.
- Écrire des **tests automatisés** rapides avec le lanceur natif de Node (`node:test` et `node:assert/strict`) : tester les contrats observables, les cas limites, les erreurs attendues et le code asynchrone.
- Introduire le contrôle qualité continu : linter/formateur (ESLint/Prettier ou Biome), documentation de contrats par JSDoc (`// @ts-check`) et compréhension des apports de TypeScript (sans migration forcée).

**Pièges à surveiller :** tester les détails internes au lieu du comportement observable, corriger un bug au hasard par `console.log` sans hypothèse, installer une dépendance de 500 Ko pour trois lignes de JavaScript natif.

**Mini-projet — Sauver et tester un projet JavaScript bogué :** recevoir une petite application mal découpée comportant quatre bugs subtils (mutation, asynchrone, cas limite, erreur avalée) ; écrire d'abord les tests de régression avec `node:test`, découper en modules ES cohérents, corriger chaque défaut et prouver que tout passe.

**Validation :** écrire seul une suite de quatre tests `node:test` (normal, limite, erreur, asynchrone) sur un module neuf et localiser un bug via un point d'arrêt plutôt qu'en tâtonnant.

---

## Module 9 — Node.js, API REST et sécurité web

**Question centrale :** comment créer des scripts et une API serveur en Node.js, relier front-end et back-end et protéger son application contre les failles courantes ?

**Compétences :**

- Écrire des outils Node.js fiables : `node:fs/promises`, `node:path`, lecture de `process.argv` et `process.env`, codes de sortie et gestion propre des erreurs de fichier.
- Construire une API REST JSON avec `node:http` (routage par méthode et chemin, lecture bornée du corps JSON, codes de statut exacts, en-têtes `Content-Type` et CORS) pour maîtriser les mécanismes avant Express ou Fastify.
- Valider systématiquement les données entrantes aux frontières du serveur et persister les données proprement (écriture atomique JSON, aperçu de SQLite).
- Appliquer les bases de sécurité JavaScript : défense contre le XSS (jamais d'`innerHTML` non assaini, en-tête CSP), secrets strictement côté serveur (jamais dans le JS envoyé au navigateur), validation des URL/redirections et vigilance sur les paquets npm.
- Relier front-end et back-end et situer lucidement l'écosystème moderne (React, Vue, Svelte, Vite, TypeScript) : reconnaître ce qu'un framework apporte (état complexe, composants partagés) et quand le JavaScript vanilla reste plus simple et durable.

**Pièges à surveiller :** faire confiance à la validation du navigateur côté serveur, exposer une clé API dans le code front-end, lire un corps HTTP sans limite de taille, oublier de gérer une erreur disque ou un JSON mal formé.

**Mini-projet — Application Full-Stack « Boîte à liens / Notes » :** créer une API REST Node.js (`GET`/`POST`/`DELETE`) avec validation stricte et stockage JSON atomique, la connecter à un client web vanilla JS via `fetch()` (anti-XSS, états de chargement et d'erreur), puis couvrir les routes par des tests d'intégration `node:test`.

**Validation :** repérer trois failles dans une petite API + page web (clé exposée, XSS, entrée non validée), écrire une route POST validée et justifier dans un cas concret le choix vanilla JS vs framework.

---

## Module 10 — JavaScript à l'ère de l'IA : garder la main jusqu'au projet final

**Question centrale :** comment travailler efficacement avec des assistants et agents IA en JavaScript sans perdre sa compréhension, la qualité ni la sécurité de ses applications ?

**Compétences :**

- **Tracer la frontière de délégation (sortir du « vibe coding ») :**
  - *Ce qui se délègue bien (avec relecture)* : squelettes HTML/CSS, brouillons de tests, JSDoc, regex commentées, refactoring mécanique sous couverture de tests, explication d'une API.
  - *Ce qui reste à la main* : modèle de données, flux d'état, contrats entre modules, asynchronisme et annulation, frontières de sécurité (XSS, secrets, CORS), choix des dépendances et vérification réelle.
- **Débusquer les bugs récurrents du JS généré par IA :** `innerHTML` vulnérable au XSS, `fetch()` sans vérification de `response.ok`, promesses oubliées ou *race conditions*, mutations silencieuses, `catch {}` vides, API inventées, oublis d'accessibilité (focus, clavier, mouvement réduit), jetons en `localStorage` et motifs « de 2019 ».
- **Relire un diff IA comme un ingénieur :** lire avant d'exécuter, tracer cas limites et erreurs, vérifier qu'aucune logique existante n'a sauté et qu'aucun paquet inutile n'a été ajouté.
- **Piloter l'IA par contrat et tests :** préciser entrées, sorties et erreurs attendues ; écrire les tests `node:test` d'abord et juger la sortie réelle plutôt que le discours du modèle.
- **Utiliser l'IA en copilote de débogage :** isoler un cas minimal, formuler sa propre hypothèse, retirer tout secret avant partage et valider chaque piste par preuve.

**Projet final — Auditer, réparer et livrer une application JavaScript complète :** partir d'une appli web + API Node.js partiellement « générée par IA » contenant une faille XSS, deux bugs asynchrones (`fetch` et *race condition*), une mutation d'état, un oubli clavier et un `catch` vide. Auditer, écrire les tests `node:test`, tout corriger, ajouter une fonctionnalité complète conçue seul et justifier chaque choix de délégation.

**Validation :** auditer seul trois extraits JS produits par une IA (en détectant chaque bug caché) et mener le projet final jusqu'aux tests verts.

---

## 3. Évaluation du parcours

Le parcours JavaScript est réussi lorsque l'apprenant, seul devant un problème ou un dépôt qu'il ne connaît pas, sait :

- raisonner avec des modèles mentaux justes (valeurs/références, closures, `this`/prototypes, Event Loop) ;
- manipuler le DOM de manière sûre et accessible, gérer l'asynchrone et les appels API `fetch` sans *race condition* ;
- structurer un projet en modules ES, déboguer méthodiquement dans DevTools/Node et écrire des tests automatisés `node:test` ;
- concevoir une petite API Node.js sécurisée et relire, tester et corriger du JavaScript produit par une IA avant de l'intégrer.

---

## 4. Inspirations et références

Ce parcours synthétise la progression pédagogique et les pratiques des principaux cursus et références modernes :

- **The Odin Project** (Foundations & Full Stack JavaScript) : ossature par projets progressifs, travail en environnement local, tests et architecture.
- **The Modern JavaScript Tutorial (`javascript.info`)** : progression rigoureuse des mécanismes du langage, de l'Event Loop et du navigateur.
- **Just JavaScript** (Dan Abramov & Maggie Appleton) : modèles mentaux visuels des valeurs, variables comme « fils », références et prototypes.
- **MDN Web Docs** & **Modern Web Guidance 1.0 (Chrome / Edge / Firefox / MDN, 2026)** : standard de référence, API natives modernes (`structuredClone`, `toSorted`, `Object.groupBy`, `AbortSignal.timeout`, `replaceChildren`, `<dialog>`) et prévention des erreurs fréquentes des IA en développement web.
- **Eloquent JavaScript** (Marijn Haverbeke) & **JavaScript30** (Wes Bos) : fonctions d'ordre supérieur, projets vanilla JS concrets et ludiques.
- **Full Stack Open** (Université d'Helsinki) : pont structuré vers les API Node.js, les tests et les frameworks modernes.
- **Bastani et al. (2025)** : apprentissage autonome encadré face aux risques d'illusion de compétence avec les assistants IA non cadrés.

*Cours rédigé pour Kenobi — licence MIT.*
