# Parcours de formation Git — versionner, collaborer et garder la main

**Programme de tutorat progressif, pratique et fondé sur des mises en situation réelles**  
**Organisation :** par modules et compétences acquises, **sans calendrier ni date limite**.  
**Durées indicatives :** une leçon dure 15 à 35 minutes, cours compris ; un mini-projet 45 à 75 minutes, en une ou plusieurs séances. Ce sont des repères : on avance par maîtrise, pas par heures.  
**Langage et outils :** Git en ligne de commande dans le terminal intégré de Kenobi.

> **Notre ambition** : ne plus taper des commandes Git « par magie » en espérant ne rien casser, mais comprendre le modèle mental de Git — instantanés, zones, pointeurs, graphe de commits — pour travailler proprement, collaborer sereinement, réparer n'importe quelle erreur et utiliser Git comme filet de sécurité à l'ère de l'IA.

---

## 1. Philosophie et fonctionnement de la formation

### Principes pédagogiques

1. **Le cours d'abord.** Chaque leçon s'ouvre par un cours condensé (le concept, à quoi il sert, un exemple concret de commandes et de sortie, les pièges et l'objectif du jour), puis passe immédiatement à la pratique dans un dépôt d'exercice.
2. **Comprendre le modèle mental avant les recettes.** Quand on comprend les trois zones (travail, index, dépôt) et que les branches sont de simples pointeurs mobiles sur des commits, la plupart des commandes deviennent évidentes.
3. **Pratiquer sans peur dans des dépôts dédiés.** Chaque leçon s'exécute dans un dossier de travail isolé : on provoque volontairement des conflits, des erreurs de commit ou des `reset --hard` pour apprendre à en sortir calmement grâce au `reflog`.
4. **Apprendre manuellement pour rester indépendant.** Même ce qui se délègue facilement à une IA (rédaction de brouillons de messages de commit, résumés de PR, recherche dans un grand historique) est pratiqué à la main pour garder un œil critique.
5. **Progression graduée et récapitulatif de chaque module.** Les gestes fondamentaux (`status`, `diff`, `log`) reviennent dans tous les modules ; un récapitulatif reprend tout le module avant son projet, pièges classiques compris.

### Pièges récurrents à réviser dans le parcours

- Confondre répertoire de travail, index (`staged`) et dépôt (commits).
- Lancer `git add .` ou `git add -A` sans regarder `git status`, et embarquer un fichier `.env`, un secret ou un fichier temporaire.
- Confondre `git restore` (annule des fichiers), `git reset` (déplace une branche locale) et `git revert` (crée un commit inverse sûr sur une branche partagée).
- Supprimer un secret dans un nouveau commit en pensant qu'il a disparu de l'historique.
- Réécrire l'historique (`amend`, `rebase`, `reset`) après avoir déjà poussé sur une branche partagée, puis forcer avec `git push --force`.
- Croire qu'un commit est perdu définitivement après un `reset --hard` ou un `HEAD` détaché (alors que `git reflog` le conserve).
- Utiliser `git pull` aveuglément sans comprendre ce que `fetch` + `merge` (ou `rebase`) va faire.

### Critères pour valider un module

Un module est acquis lorsque l'apprenant peut, sur **un dépôt nouveau et sans aide** :

- [ ] inspecter l'état du dépôt (`status`, `log`, `diff`) et décrire exactement où il en est ;
- [ ] choisir la commande adaptée à son intention et prédire son effet sur le graphe ;
- [ ] réussir la manipulation proprement et vérifier le résultat ;
- [ ] expliquer avec ses mots pourquoi cette approche est préférable à une alternative risquée.

---

## 2. Vue d'ensemble du parcours

| Étape | Module | Compétence centrale | Réalisation principale |
|---|---|---|---|
| 0 | **Premiers pas avec Git** | Trois zones, commits, historique, `.gitignore`, retours simples | Historique propre de cinq commits |
| 1 | **Des commits propres et un historique lisible** | Commits atomiques, `add -p`, messages clairs, `stash` | Découpage de changements mêlés |
| 2 | **Branches, fusions et conflits** | Pointeurs, `switch`, `merge`, résolution de conflits, tags | Deux branches fusionnées avec conflit |
| 3 | **Dépôts distants et collaboration** | `remote`, `fetch`/`pull`/`push`, PR, stratégies de branches | Cycle complet entre deux clones |
| 4 | **Réécrire l'historique, annuler et sauver un dépôt** | `reset`, `revert`, `rebase`, `rebase -i`, `reflog`, `--force-with-lease` | Sauvetage d'un dépôt cassé |
| 5 | **Enquêter dans l'historique et outils avancés** | `log -S`, `blame`, `bisect`, `worktree`, hooks et config | Traque d'une régression cachée |
| 6 | **Hygiène, sécurité et gestion des secrets dans Git** | Prévention des fuites, remédiation, binaires, signatures | Audit d'un dépôt avant publication |
| 7 | **Git à l'ère de l'IA** | Délégation raisonnée, filet de sécurité, revue de diffs IA | Pilotage multi-branches et revue tiers |

---

# PARTIE A — FONDATIONS ET GESTES DU QUOTIDIEN

## Module 0 — Premiers pas avec Git

**Question centrale :** comment enregistrer l'évolution d'un projet étape par étape et revenir en arrière sans peur ?

**Principe :** poser un modèle mental juste dès le premier jour (trois zones et instantanés), en leçons courtes de 20 à 25 minutes dans un dépôt d'exercice.

| # | Leçon | Ce qu'elle apprend |
|---|---|---|
| 1 | Les trois zones et la configuration | travail, index, dépôt ; `git config` (`user.name`, `user.email`, `init.defaultBranch`) |
| 2 | Premier dépôt et premiers commits | `git init`, `git status`, `git add`, `git commit -m` |
| 3 | Lire l'historique et les différences | `git log --oneline`, `git diff`, `git diff --staged`, `git show` |
| 4 | Choisir ce qu'on ignore | `.gitignore`, fichiers générés, `.env`, `git rm --cached` |
| 5 | Annuler une erreur locale simple | `git restore`, `git restore --staged`, `git commit --amend` local |
| 6 | Mini-projet : cinq commits propres | mener un petit projet de bout en bout avec un historique clair |

**Pièges à surveiller :** oublier `git add` avant `git commit`, croire que `.gitignore` retire automatiquement un fichier déjà suivi, utiliser `--amend` sur un commit déjà partagé.

**Mini-projet — Construire un historique propre de cinq commits :** initialiser un petit dépôt, configurer un `.gitignore`, faire évoluer deux fichiers sur cinq étapes claires, corriger une fausse manipulation avec `restore` et relire l'histoire du projet via `git log`.

**Validation :** créer un dépôt seul, expliquer la différence entre `git diff` et `git diff --staged`, annuler une modification non souhaitée et justifier chaque commande.

---

## Module 1 — Des commits propres et un historique lisible

**Question centrale :** comment rendre un historique utile à relire six mois plus tard, pour soi comme pour un autre développeur ?

**Compétences :**

- Découper un travail en **commits atomiques** : un commit = une intention logique testable, jamais un commit fourre-tout de fin de journée.
- Utiliser `git add -p` (ajout interactif par morceaux) pour séparer proprement deux changements faits dans un même fichier.
- Rédiger des messages de commit lisibles : sujet court à l'impératif, format Conventional Commits (`type(scope): sujet`), corps réservé au *pourquoi*.
- Mettre de côté un travail inachevé avec `git stash` (`push -m`, `list`, `pop`, `apply`, `drop`) et savoir quand préférer un commit temporaire sur une branche.

**Pièges à surveiller :** tout envoyer en vrac avec `git add .`, écrire des messages vides de sens (« fix », « wip », « maj »), empiler dix `stash` anonymes qu'on oublie.

**Mini-projet — Nettoyer un chantier mêlé :** à partir de deux fichiers contenant à la fois une correction de bug, une nouvelle fonctionnalité et du nettoyage, isoler les changements avec `git add -p` pour produire trois commits atomiques aux messages irréprochables.

**Validation :** découper seul un fichier modifié à deux endroits en deux commits séparés, puis mettre un troisième changement en réserve et le réappliquer proprement.

---

## Module 2 — Branches, fusions et conflits

**Question centrale :** comment développer plusieurs idées en parallèle, les réunir et résoudre un conflit sans rien perdre ?

**Compétences :**

- Comprendre une branche comme un simple **pointeur sur un commit** et `HEAD` comme la position courante (`git switch -c`, `git branch`, `git log --oneline --graph --all`).
- Distinguer une fusion en avance rapide (*fast-forward*) d'un commit de fusion (`git merge`, `--ff-only`, `--no-ff`), puis nettoyer la branche fusionnée (`git branch -d`).
- Lire et résoudre un conflit de fusion calmement : marqueurs `<<<<<<<`, `=======`, `>>>>>>>`, édition propre, vérification, `git add` puis `git merge --continue` (ou `git merge --abort` pour reculer).
- Importer un seul commit d'une autre branche avec `git cherry-pick` en connaissant son cas d'usage et ses limites.
- Poser un repère de version avec `git tag -a` et le versionnement sémantique (`v1.0.0`).

**Pièges à surveiller :** effacer involontairement les marqueurs de conflit sans vérifier le code résultant, confondre `git branch -d` (sûr) et `-D` (forcé), créer des branches imbriquées sans raison.

**Mini-projet — Deux fonctionnalités et un conflit réel :** développer deux modifications qui touchent la même zone d'un fichier sur deux branches, fusionner la première, affronter et résoudre le conflit de la seconde, vérifier le graphe puis poser un tag `v1.0.0`.

**Validation :** prédire si une fusion sera *fast-forward* ou non, résoudre seul un conflit inédit et expliquer le graphe obtenu.

---

## Module 3 — Dépôts distants et collaboration (GitHub / GitLab)

**Question centrale :** comment synchroniser son travail avec un serveur distant et collaborer efficacement avec d'autres personnes ?

**Compétences :**

- Comprendre les dépôts distants (`git clone`, `git remote -v`, `origin`, branches de suivi `origin/main`) et l'authentification SSH plutôt que par mot de passe.
- Maîtriser le trio `fetch` / `pull` / `push` : observer avec `git fetch` avant d'intégrer, préférer `git pull --ff-only` ou `--rebase` pour éviter les fusions surprises, comprendre pourquoi un `push` est rejeté.
- Mener un cycle complet de Pull Request / Merge Request : branche dédiée, description claire, revue ligne par ligne, ajustements, fusion (merge commit vs squash).
- Choisir une stratégie de branches adaptée à la taille du projet (branches courtes sur `main`, `main` + `dev` + `feat/*`, contribution par fork avec `upstream`).
- Travailler avec plusieurs dépôts distants (par exemple privé et public) sans jamais pousser une branche au mauvais endroit ni exposer son adresse personnelle (`noreply`).

**Pièges à surveiller :** lancer `git pull` sur un répertoire sale, pousser machinalement sur `main` sans vérifier `git status` et `git remote -v`, oublier de faire `git fetch` avant de comparer sa branche au distant.

**Mini-projet — Simulation complète entre deux dépôts locaux :** créer un dépôt nu (`git init --bare`) servant de serveur distant et deux clones (`dev-a` et `dev-b`), simuler des commits concurrents, un `push` rejeté, un `fetch`, une résolution de conflit et une synchronisation propre.

**Validation :** décrire la différence entre `main` et `origin/main`, débloquer seul un `push` rejeté et choisir une stratégie de branches justifiée pour un scénario donné.

---

# PARTIE B — MAÎTRISE AVANCÉE, SAUVETAGE ET SÉCURITÉ

## Module 4 — Réécrire l'historique, annuler et sauver un dépôt

**Question centrale :** comment corriger presque n'importe quelle erreur Git et nettoyer son historique local sans jamais perdre son travail ?

**Compétences :**

- Choisir sans hésiter entre `git restore` (fichiers), `git reset` (`--soft`, `--mixed`, `--hard` sur branche locale) et `git revert` (commit inverse sûr sur une branche déjà partagée).
- Rebaser une branche locale (`git rebase main`) pour garder un historique linéaire, et gérer un conflit en cours de rebase (`--continue`, `--abort`).
- Nettoyer ses commits locaux avant publication avec `git rebase -i` (`reword`, `squash`, `fixup`, `drop`, réordonner).
- Utiliser `git reflog` et comprendre `HEAD` détaché pour récupérer un commit ou une branche après un `reset --hard` ou un rebase raté.
- Mesurer les risques de `git push --force` et utiliser `git push --force-with-lease` uniquement sur sa propre branche de travail, jamais sur une branche partagée.

**Pièges à surveiller :** rebaser des commits déjà poussés sur une branche commune ; confondre `reset --soft` et `reset --hard` ; paniquer en `detached HEAD` au lieu de créer une branche au point courant.

**Mini-projet — Sauvetage d'un dépôt accidenté :** dans un dépôt préparé, annuler proprement un commit déjà « publié » avec `revert`, nettoyer trois commits brouillons locaux avec `rebase -i`, puis récupérer un commit « perdu » après un `reset --hard` grâce au `reflog`.

**Validation :** devant quatre erreurs différentes (modification locale non commitée, commit local, commit déjà partagé, `reset --hard` accidentel), choisir seul la bonne commande et réussir le sauvetage.

---

## Module 5 — Enquêter dans l'historique et outils avancés

**Question centrale :** comment exploiter l'historique Git pour retrouver l'origine exacte d'un bug et travailler en parallèle sans friction ?

**Compétences :**

- Fouiller l'historique avec précision : `git log -S` et `-G` (chercher quand une chaîne ou un motif est apparu/disparu), `--grep`, `--stat`, `-p <fichier>` et `--follow`.
- Identifier le contexte d'une ligne avec `git blame -L` et trouver automatiquement le commit coupable d'une régression par dichotomie avec `git bisect` (`start`, `bad`, `good`, `reset`, `bisect run`).
- Utiliser `git worktree` (`add`, `list`, `remove`) pour ouvrir deux branches simultanément dans deux dossiers distincts sans jongler avec `stash` ni casser ses tests en cours.
- Personnaliser efficacement Git (`~/.gitconfig`, alias utiles, `pull.ff only`, `rerere` en aperçu), comprendre les hooks locaux (`pre-commit`) et situer les sous-modules (usages et limites).

**Pièges à surveiller :** accuser un auteur sur `git blame` sans lire le commit complet (`git show`), oublier `git bisect reset` en fin d'enquête, éditer la même branche dans deux worktrees (interdit par Git).

**Mini-projet — Enquête sur une régression cachée :** dans un dépôt d'une quinzaine de commits, retrouver en moins de cinq étapes le commit exact qui a introduit un bug avec `git bisect`, puis utiliser `git log -S` pour tracer une fonction supprimée.

**Validation :** retrouver seul un commit fautif sur un dépôt neuf avec `git bisect` et créer puis nettoyer un `worktree` sur une seconde branche.

---

## Module 6 — Hygiène, sécurité et gestion des secrets dans Git

**Question centrale :** comment garantir qu'un dépôt reste propre, vérifiable et exempt de toute fuite de secret, aujourd'hui comme dans son historique ?

**Compétences :**

- Empêcher toute fuite avant qu'elle arrive : repérer les fichiers à risque (`.env`, clés privées, jetons, bases de données, sauvegardes), tenir un `.gitignore` rigoureux et contrôler systématiquement `git status` et `git diff --staged`.
- Savoir réagir correctement après une fuite de secret dans un commit : comprendre pourquoi un simple `git rm` laisse le secret dans l'historique, appliquer la règle absolue (**révoquer et régénérer le secret d'abord**), puis connaître le principe du nettoyage d'historique (`git filter-repo`).
- Garder un dépôt sain sur la durée : éviter les gros fichiers binaires (principe de Git LFS), comprendre la signature de commits (clé SSH/GPG) et les règles de protection de branche sur un hébergeur.

**Pièges à surveiller :** croire que passer un dépôt en « privé » ou supprimer un fichier dans le commit suivant efface un secret déjà poussé ; commiter des archives ou médias lourds qui gonflent le dépôt à vie.

**Mini-projet — Audit avant publication open source :** inspecter un dépôt prêt à être publié contenant volontairement un fichier `.env` oublié dans l'historique, une adresse e-mail personnelle, un fichier temporaire suivi et une configuration ambiguë ; produire le plan d'action exact et corriger le dépôt.

**Validation :** repérer seul trois risques de fuite dans un dépôt inconnu et énoncer sans erreur l'ordre des actions en cas de clé poussée par erreur.

---

# PARTIE C — GIT À L'ÈRE DE L'IA ET PROJET FINAL

## Module 7 — Git à l'ère de l'IA : superpouvoir de contrôle et délégation raisonnée

**Question centrale :** comment faire de Git son meilleur garde-fou quand on travaille avec des assistants ou agents de code IA, et que déléguer sans perdre le contrôle ?

**Compétences :**

- **Tracer la frontière de délégation :**
  - *Ce qui se délègue bien (avec relecture)* : proposer un brouillon de message de commit à partir d'un diff déjà validé, résumer une Pull Request, expliquer un message d'erreur Git ou aider à formuler une requête `git log` complexe.
  - *Ce qui reste à la main* : décider quoi inclure dans un commit, relire les diffs avant de valider, résoudre un conflit sur la logique métier, réécrire l'historique (`rebase`, `reset`), pousser vers un dépôt distant et contrôler l'absence de secrets.
- **Utiliser Git comme filet de sécurité avant de lancer un agent :** toujours partir d'un dépôt propre (ou faire un commit de sauvegarde), isoler l'agent dans une branche dédiée ou un `git worktree`, et savoir revenir à l'état exact d'avant en une commande.
- **Relire et trier le code produit par une IA :** utiliser `git status`, `git diff --stat`, `git diff` et `git add -p` pour détecter les modifications hors sujet, les suppressions silencieuses, les fichiers parasites ou les secrets, et ne commiter que ce qu'on comprend.
- **Déjouer les pièges des agents avec Git :** repérer les commandes à risque qu'un agent peut proposer (`git reset --hard`, `git clean -fdx`, `git push --force`, `git add -A`, résolution hâtive de conflits) et savoir dire non ou imposer une alternative sûre.

**Projet final — Piloter un dépôt multi-branches avec audit et revue de changements tiers :** recevoir un dépôt comportant une branche de travail, une série de modifications « produites par un agent » mêlant bonnes corrections, changements hors périmètre et un fichier sensible, plus une erreur d'historique. Isoler, trier avec `git add -p`, rejeter le superflu, résoudre un conflit, vérifier l'hygiène et livrer un historique propre prêt à fusionner.

**Validation :** relire seul un ensemble de changements tiers dans un dépôt neuf, en extraire uniquement les commits propres et justifier quelles opérations Git on délègue ou refuse de déléguer à une IA.

---

## 3. Évaluation du parcours

Le parcours Git est réussi lorsque l'apprenant, seul sur un dépôt réel qu'il ne connaît pas, sait :

- lire l'état et l'historique, découper ses changements en commits atomiques et travailler proprement avec des branches et des remotes ;
- résoudre un conflit, retrouver un bug par dichotomie (`bisect`) et réparer une erreur d'historique sans perte de travail (`revert`, `rebase`, `reflog`) ;
- protéger son dépôt contre les fuites de secrets et utiliser Git pour auditer et sécuriser le travail d'un agent IA.

*Cours rédigé pour Kenobi — licence MIT.*
