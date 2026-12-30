# Parcours de formation Python — apprendre à programmer pour créer

**Programme de tutorat progressif, fondé sur des projets**  
**Référentiel :** les programmes *Apprenez à programmer en Python — niveaux 1 et 2* de l'IFAGE, couverts rubrique par rubrique (partie 6), avec ce que les meilleurs cursus font de mieux (partie 7).  
**Organisation :** par modules et compétences acquises, **sans calendrier ni date limite**.  
**Durées indicatives :** une leçon dure 15 à 35 minutes, cours compris ; un mini-projet 45 à 90 minutes, en une ou plusieurs séances. Ce sont des repères : on avance par maîtrise, pas par heures.  
**Version de référence :** Python 3.13 ou plus récent.  
**Langage enseigné : Python uniquement.** JavaScript et C++ restent des apprentissages autonomes, séparés de nos séances.

> **Notre ambition** : ne pas simplement « connaître la syntaxe Python », mais savoir analyser un problème, concevoir une solution, programmer, comprendre du code existant, déboguer, tester et livrer de petites applications utiles. Les compétences acquises doivent être aussi transférables que possible à d'autres langages.

---

## 1. Philosophie et fonctionnement de la formation

### Répartition des rôles

| Support | Son rôle | Ce qu'il ne remplace pas |
|---|---|---|
| **Notre tutorat IA** | Faire le cours de chaque leçon, faire pratiquer avec une aide progressive, vérifier la compréhension et valider sur des problèmes nouveaux. | Le travail actif de l'apprenant : écrire, tester, se tromper, expliquer. |
| **Éditeur + terminal + Git** | Travailler dans un environnement de développement réel, conserver et faire évoluer le code. | La réflexion préalable à l'écriture du code. |
| **Projets personnels** | Combiner les notions, faire des choix, produire des preuves de compétence. | Les exercices ciblés nécessaires pour consolider certaines bases. |

### Les règles de notre tutorat

1. **Le cours d'abord.** Chaque leçon s'ouvre par un cours condensé — la notion, à quoi elle sert, des exemples avec leur sortie, ce qu'il faut retenir, l'objectif du jour —, même si je connais déjà la notion. Ce que je sais déjà raccourcit le cours (version express) et la pratique, sans les supprimer.
2. **Rien ne se répète sans apporter du neuf.** Une notion déjà validée se rappelle en deux lignes. La leçon qui la reprend commence par ce qu'elle ajoute, sur un problème plus riche.
3. **Comprendre avant d'automatiser.** Je dois pouvoir expliquer le principe avec mes mots, pas seulement recopier une solution.
4. **Coder moi-même.** Le tuteur présente le problème, donne des indices graduels et ne livre une solution complète qu'après une vraie tentative ou sur demande explicite.
5. **Progression de l'aide :** question → indice conceptuel → sous-problème → pseudo-code → extrait ciblé → correction commentée.
6. **Alterner les activités :** lire du code, prévoir son résultat, écrire, déboguer, améliorer et tester.
7. **Vérifier toujours.** `assert` dès le module 1, pytest dès le module 3 : un programme n'est pas fini parce qu'il a marché une fois.
8. **Réviser en contexte.** Les notions précédentes réapparaissent dans les projets suivants, sans recommencer un cours entier.
9. **Ne pas confondre assistance IA et compétence.** Certaines validations ont lieu sans génération de code par l'IA ; la documentation officielle reste autorisée.
10. **Avancer par maîtrise, pas par heures.** Un module peut être raccourci si la compétence est démontrée, ou approfondi si nécessaire.
11. **Comparer occasionnellement les concepts entre langages**, mais tous nos exercices, corrections et projets restent en Python.
12. **Cliquer plutôt qu'écrire.** Tout ce qui se choisit se clique : QCM quand une seule réponse est juste, boutons pour oui ou non et pour la suite. J'écris dans la discussion pour expliquer avec mes mots ou poser une question ; le code s'écrit dans l'éditeur.

### Critères pour valider un module

Un module est considéré comme acquis lorsque je peux, sur **un exercice nouveau** :

- [ ] expliquer les principaux concepts sans réciter une définition ;
- [ ] choisir une approche et justifier les structures utilisées ;
- [ ] écrire le cœur du programme sans solution générée ;
- [ ] comprendre les messages d'erreur et corriger des bugs courants ;
- [ ] tester le comportement normal et au moins un cas limite ;
- [ ] relire mon code, repérer une amélioration et l'expliquer.

Un échec n'est pas un retour à zéro : le tuteur identifie précisément la notion fragile et propose un exercice adapté.

---

## 2. Vue d'ensemble du parcours

| Étape | Module | Compétence centrale | Réalisation principale |
|---|---|---|---|
| 0 | **Les bases de Python** | Lire, écrire et lancer ses premiers programmes | Le nombre mystère |
| 1 | **Penser comme un programmeur** | Passer d'un problème nouveau à un programme vérifié | Simulateur de duel, équilibré par 1 000 parties |
| 2 | **Algorithmes et collections** | Choisir la structure et connaître son coût | Jeu d'exploration textuel |
| 3 | **Fonctions et conception** | Concevoir et tester des fonctions réutilisables | Moteur de quiz pédagogique |
| 4 | **Fichiers, erreurs et formats** | Exploiter des données imparfaites sans rien perdre | Fabrique de fiches et de corrigés |
| 5 | **Modules, tests et qualité** | Maintenir un projet, y compris celui d'un autre | Sauvetage d'un projet mal organisé |
| 6 | **Programmation orientée objet** | Modéliser avec des objets, et savoir s'en passer | Mini-RPG pédagogique |
| 7 | **Python expressif et avancé** | Lire et écrire du Python idiomatique et clair | Générateur de défis logiques |
| 8 | **API, Web et bases de données** | Échanger avec d'autres systèmes et stocker | Bibliothèque d'activités |
| 9 | **Analyse et visualisation** | Nettoyer, résumer et montrer des données | Observatoire des apprentissages |
| 10 | **Interfaces et architecture** | Donner une interface sans toucher à la logique | Atelier pédagogique, fenêtre ou web |
| 11 | **Réseau et concurrence** | Faire dialoguer des programmes, mener plusieurs tâches | Devinettes en réseau local |
| 12 | **Finalisation et distribution** | Livrer un logiciel installable et documenté | Version distribuable d'un projet |
| 13 | **Projet final de portfolio** | Mener une application de l'idée à la soutenance | Application originale au choix |

**Organisation générale :** le module 0 fait un premier tour complet de la syntaxe ; les modules 1 à 6 construisent l'autonomie ; les modules 7 à 12 élargissent les capacités ; le module 13 réunit le tout.

**Comment lire les tableaux :** chaque module liste ses leçons, ce qu'elles apportent de nouveau, un exemple pour le cours et un exercice type. L'exercice est gardé pour la pratique : il donne le niveau attendu, et le cours n'en montre pas la solution. « 4.6 » veut dire module 4, leçon 6. Avant le projet de chaque module, un récapitulatif reprend tout le module ; il n'est pas numéroté.

---

# PARTIE A — CONSTRUIRE DES FONDATIONS SOLIDES

## Module 0 — Les bases de Python

**Question centrale :** comment lire, écrire et lancer ses premiers programmes Python ?

**Principe :** un premier tour complet de la syntaxe, une notion par leçon de 15 à 25 minutes, le cours d'abord, puis la pratique dans l'éditeur. Les modules suivants approfondissent chaque notion dans des problèmes plus riches.

| # | Leçon | Ce qu'elle apprend |
|---|---|---|
| 1 | Premiers pas | `print()`, variables et réaffectation, lancer un script avec `python3` |
| 2 | Types et comparaisons | `int`, `float`, `str`, `bool`, opérateurs, comparaisons, conversions |
| 3 | Conditions | `if` / `elif` / `else`, `and` / `or` / `not`, indentation des blocs |
| 4 | Boucles `for` et `range` | répéter, bornes et pas de `range`, accumulateur |
| 5 | Listes | indices, y compris négatifs ; modification ; `IndexError` |
| 6 | Opérations sur les listes | `append`, `insert`, `remove`, `pop`, `in`, `len`, tranches, tri |
| 7 | `input()` et `while` | saisie et conversion, boucle conditionnelle, redemander une saisie invalide |
| 8 | Opérations sur les chaînes | f-strings, méthodes courantes, tranches, chaîne non modifiable |
| 9 | Fonctions | `def`, paramètres, `return`, différence avec `print` |
| 10 | Tuples, dictionnaires et ensembles | déballage, clés et valeurs, `items()`, doublons |
| 11 | Compréhensions de listes | transformer, filtrer, rester lisible |
| 12 | Classes et objets | `class`, `__init__`, attributs, méthodes, `self` |
| 13 | Héritage | classe enfant, redéfinition, `super()` |
| 14 | Modules | `import`, `from … import`, bibliothèque standard, son propre module |
| 15 | Erreurs et exceptions | lire un message d'erreur, `try` / `except`, `ValueError` |
| 16 | Mini-projet : le nombre mystère | un jeu complet qui réunit le module |

**Pièges à surveiller dès ce module :** `print` ou `return`, indices et bornes, chaîne ou nombre, indentation, mutation d'une liste, boucle infinie.

**Mini-projet — Le nombre mystère :** le programme tire un nombre au hasard ; le joueur propose, le programme répond « plus grand » ou « plus petit » et compte les essais. Une saisie invalide ne fait pas planter le jeu, et l'on peut rejouer. Extensions : niveaux de difficulté, meilleur score.

**Validation :** lire, prédire et modifier un petit script en expliquant son fonctionnement, puis réussir seul le mini-projet. Les notions encore fragiles sont reprises au début du module qui les approfondit.

---

## Module 1 — Penser comme un programmeur

**Question centrale :** comment passer d'un problème jamais vu à un programme fiable ?

**Point de départ :** le module 0 est acquis, le nombre mystère marche. Aucune leçon ne refait la syntaxe : chacune part d'un vrai petit problème et apporte une méthode nouvelle.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Du problème au programme : exemples, étapes, pseudo-code | entrées, sorties, cas limite, étapes ; `//` et `%` au travail | 135 minutes en heures et minutes | rendre la monnaie avec le moins de pièces possible |
| 2 | Nombres à virgule et arrondis : les pièges du calcul | flottants, `round`, `math.isclose`, centimes, `Decimal` | additionner dix fois 0,1 | partager une addition à trois sans perdre un centime |
| 3 | Des boucles maîtrisées : `break`, `continue`, `else`, boucles imbriquées | sortie anticipée, `for … else`, double boucle | chercher un prénom dans une liste | nombres premiers jusqu'à 100 ; menu qui tourne jusqu'à « q » |
| 4 | Les motifs qui reviennent : compter, cumuler, chercher, garder le meilleur | quatre motifs, puis `sum`, `max`, `any`, `all` | la meilleure note et sa place | plus longue série de jours au-dessus de 20 °C |
| 5 | Vérifier son code : `assert` et cas limites | attendu et obtenu, test écrit avant le code | une année bissextile | trouver les trois bugs d'une fonction par ses tests |
| 6 | Déboguer avec méthode, et avec un débogueur | reproduire, réduire, supposer, corriger ; point d'arrêt (VS Code ou `breakpoint()`) | une moyenne fausse : `a + b / 2` | un nombre mystère où « rejouer » ne s'arrête plus |
| 7 | Chercher vite : force brute et dichotomie | tout essayer, couper en deux, compter les étapes | un mot dans un dictionnaire papier | l'ordinateur devine ton nombre de 1 à 100 en 7 essais au plus |
| 8 | Mini-projet : simulateur de duel | tout le module | | |

**Pièges à surveiller :** coder avant d'avoir un exemple écrit, comparer deux flottants avec `==`, boucle décalée d'un tour, corriger au hasard un bug jamais reproduit.

**Mini-projet — Simulateur de duel :** deux combattants ont des points de vie ; à chaque tour, attaquer, se défendre ou tenter un coup risqué. Les règles d'abord, vérifiées par des `assert` ; puis une version jouable ; puis 1 000 duels joués par l'ordinateur pour mesurer qui gagne et équilibrer.

**Validation :** transformer des règles inédites en algorithme, écrire une version jouable et vérifiée, puis trouver avec méthode un bug introduit par le tuteur.

---

## Module 2 — Algorithmes et collections

**Question centrale :** comment représenter un problème, et quelle structure rend la solution simple et rapide ?

**Point de départ :** listes, dictionnaires et ensembles sont connus un par un. On apprend à les combiner et à choisir ; chaque leçon fabrique une pièce du jeu d'exploration.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Grilles et listes imbriquées | `grille[ligne][colonne]`, voisines, bords | un plan de classe de 3 rangs | afficher la carte du jeu ; gagnant d'un morpion |
| 2 | Références, copies et alias | deux noms, une liste ; `is`, `copy`, `deepcopy` | une liste de courses à deux noms | réparer une carte dont toutes les lignes changent ensemble |
| 3 | Déballer et parcourir : `*`, `enumerate`, `zip` | `premier, *reste`, échange, résultat multiple | échanger deux joueurs | numéroter un classement, associer noms et scores |
| 4 | Compter, regrouper, indexer avec un dictionnaire | `get`, `setdefault`, `Counter`, `defaultdict` | compter les lettres d'un mot | mots les plus fréquents ; fiches des objets du jeu |
| 5 | Ensembles et choix d'une structure | union, intersection, différence ; valeur hachable | inscrits et présents | objets qui manquent pour ouvrir une porte |
| 6 | Trier selon ses règles, et comprendre un tri | `key`, plusieurs critères, stabilité, tri à la main | des mots par longueur | tableau des scores |
| 7 | Le coût d'un algorithme, estimé puis mesuré | O(1), O(log n), O(n), O(n²) ; `perf_counter` | un nom dans un annuaire | liste contre ensemble sur 100 000 recherches |
| 8 | Piles et files : `list` et `deque` | dernier entré ou premier entré | pile d'assiettes, file d'attente | annuler un déplacement ; parenthèses équilibrées |
| 9 | Interpréter une commande avec `match` et `case` | motifs, capture, cas par défaut `_` | « oui », « o », « non », « n » | « aller nord », « prendre lampe », commande inconnue |
| 10 | Mini-projet : jeu d'exploration textuel | tout le module | | |

**Pièges à surveiller :** `[[0] * 3] * 3`, modifier une liste pendant qu'on la parcourt, `sort()` pris pour `sorted()`, clé absente.

**Mini-projet — Jeu d'exploration textuel :** une carte en grille, des objets en dictionnaires, un inventaire, des commandes interprétées et une énigme pour gagner. Extension : un indice qui donne le chemin le plus court (parcours en largeur, avec une file).

**Validation :** devant un problème nouveau, choisir seul la structure, justifier ce choix par l'usage et le coût, puis programmer la solution.

---

## Module 3 — Fonctions et conception

**Question centrale :** comment écrire du code que l'on peut comprendre, tester et faire évoluer ?

**Point de départ :** `def` et `return` sont acquis. Ici, on conçoit : signature, responsabilité, preuve. À partir de la leçon 6, tout code important a ses tests.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Des paramètres souples : défauts, arguments nommés, `*args`, `**kwargs` | paramètres seulement nommés, défaut modifiable | une fonction `afficher_titre` | une question de quiz réglable sans la réécrire |
| 2 | Portée des variables et effets de bord | locale, englobante, globale, intégrée ; fonction pure | un compteur qui refuse d'augmenter | retirer les variables globales d'un score |
| 3 | Annoter et documenter : types et docstrings | `list[str]`, `dict[str, int]`, valeur ou `None` | `moyenne(notes: list[float])` | annoter un module et corriger ce que l'éditeur signale |
| 4 | Décomposer un programme en fonctions | une responsabilité, un nom, `main()` | un script de caisse trop long | découper le duel du module 1 |
| 5 | Installer une bibliothèque : environnement virtuel et `pip` | `venv`, activation, refus de `pip` hors environnement | installer `rich`, colorer un texte | créer l'environnement du cours, y mettre pytest |
| 6 | Tester ses fonctions avec pytest | `raises`, `parametrize`, lecture d'un échec | tester une conversion de durée | tester une correction qui tolère casse et accents |
| 7 | Des fonctions comme valeurs : table d'aiguillage et `lambda` | fonction en argument, dictionnaire de fonctions | trier des mots avec `key=len` | menu du quiz sans cascade de `if` |
| 8 | Penser récursif | cas de base, pile d'appels, structure emboîtée | compte à rebours, factorielle | compter les fichiers d'un dossier et de ses sous-dossiers |
| 9 | Mini-projet : moteur de quiz pédagogique | tout le module | | |

**En pratique :** un seul environnement pour tout le cours, `~/Kenobi/python/.venv` ; une fois activé dans le terminal intégré, Run l'utilise.

**Pièges à surveiller :** `def f(x, liste=[])`, `print` au lieu de `return`, fonction qui fait trois choses, récursion sans cas de base.

**Mini-projet — Moteur de quiz :** questions écrites dans le code, tirage, correction tolérante, score, retour utile ; puis des modes (révision, chrono, erreurs à revoir) sans recopier le même traitement. Au moins six tests.

**Validation :** ajouter un mode au quiz en ne touchant qu'un endroit du code, tests verts avant et après.

---

## Module 4 — Fichiers, erreurs et formats

**Question centrale :** comment un programme exploite-t-il, sans les abîmer, des données qui existent avant lui et lui survivent ?

**Point de départ :** `try` / `except` est connu sur une saisie. Ici, les données viennent du disque et sont souvent imparfaites.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Chemins et fichiers texte avec `pathlib` | `with`, modes, UTF-8, `glob` | lire une liste de courses | journal de bord ; compter les lignes d'un dossier |
| 2 | Des programmes qui encaissent : les exceptions | hiérarchie, `else`, `finally`, `raise`, exception à soi | une division saisie au clavier | charger un fichier absent, vide ou abîmé |
| 3 | CSV et JSON : échanger des données | `DictReader`, `DictWriter`, `json`, conversion | des contacts fictifs | banque de questions, avec rapport des lignes refusées |
| 4 | XML avec ElementTree | éléments, attributs, écriture | un menu de restaurant | lire un flux RSS enregistré, exporter un quiz |
| 5 | Dates, heures et durées | `strptime`, `strftime`, `timedelta`, `zoneinfo` | jours avant un anniversaire | planning de révisions |
| 6 | Expressions régulières : chercher et extraire | classes, quantificateurs, ancres, groupes nommés | des numéros de téléphone | dates et montants cachés dans un texte |
| 7 | Expressions régulières : valider et nettoyer | `fullmatch`, `sub`, `split`, `VERBOSE` | un code postal suisse | valider des heures, nettoyer une liste d'adresses fictives |
| 8 | Automatiser : ranger un dossier sans rien perdre | `shutil`, mode simulation, compte rendu | renommer trois photos | trier un dossier de téléchargements d'essai |
| 9 | Mini-projet : fabrique de questions et fiches | tout le module | | |

**Pièges à surveiller :** ouvrir en `w` un fichier à garder, `except:` sans type, oublier `encoding="utf-8"`, prendre pour un nombre ce qui est encore du texte, regex là où `split` suffit, agir sur de vrais fichiers sans simulation.

**Mini-projet — Fabrique de fiches :** à partir d'un dossier de questions en CSV et JSON, vérifier les contenus, choisir par thème et difficulté, générer une fiche et son corrigé en texte et en HTML, avec un rapport des lignes mal formées.

**Validation :** traiter un fichier inconnu mais conforme à une description, signaler proprement les données invalides et produire un résultat utilisable.

---

## Module 5 — Modules, tests et qualité

**Question centrale :** comment passer d'un script qui marche à un projet que l'on peut maintenir ?

**Point de départ :** pytest et l'environnement virtuel servent depuis le module 3. On passe d'un fichier à un vrai projet, et du sien à celui d'un autre.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Organiser son code en modules et paquets | `__init__.py`, `__name__`, `sys.path`, import circulaire | sortir deux fonctions dans `outils.py` | découper le quiz en trois modules |
| 2 | Les dépendances d'un projet : `pyproject.toml` et uv | PyPI, versions, fichier de verrouillage | un projet qui n'utilise que `requests` | recréer le projet à l'identique dans un autre dossier |
| 3 | Une vraie commande avec `argparse` | options, aide, `stderr`, code de sortie | `saluer Camille --fois 3` | `quiz --theme histoire --nombre 5` |
| 4 | Journaliser et configurer | `logging`, niveaux, variables d'environnement, `.env` | un calcul qui raconte ses étapes | suivre une panne sans ajouter un seul `print` |
| 5 | Tester fichiers, saisies et hasard | `tmp_path`, `monkeypatch`, graine, couverture | tester un lancer de dé | tester la fabrique de fiches sans toucher aux vrais fichiers |
| 6 | Git pour un projet Python | commits, `.gitignore`, branche d'essai | trois commits sur un petit script | versionner le quiz (le cours Git de Kenobi va plus loin) |
| 7 | Reprendre et améliorer du code existant | carte du projet, tests de protection, Ruff | une fonction de 40 lignes en trois | simplifier un module trop long |
| 8 | Mini-projet : sauver un projet mal organisé | tout le module | | |

**Pièges à surveiller :** fichier nommé comme un module standard (`random.py`), installer hors de l'environnement, commiter `.venv` ou un secret, refactoriser et corriger dans le même geste, viser 100 % de couverture au lieu de tests utiles.

**Mini-projet — Sauver le projet d'un développeur fictif :** une application de quiz mal rangée et en partie boguée. La lancer, dessiner sa carte, écrire les tests qui protègent ce qui marche, corriger, extraire des modules, documenter ; seulement ensuite, ajouter la fonction demandée.

**Validation :** réussir une modification demandée dans un projet inconnu sans casser l'existant, et expliquer chaque commit.

---

## Module 6 — Programmation orientée objet

**Question centrale :** quand une classe aide-t-elle vraiment, et comment la garder simple ?

**Point de départ :** `class`, `self` et `super()` sont connus ; on apprend à concevoir.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Concevoir une classe utile | état valide, attribut de classe, quand s'en passer | un minuteur | inventaire limité en poids |
| 2 | Encapsulation : propriétés, getters et setters | `_nom`, `__nom`, `@property` | une température au-dessus de −273,15 °C | points de vie toujours entre 0 et le maximum |
| 3 | Méthodes de classe et méthodes statiques | `@classmethod`, `@staticmethod` | une date lue dans un texte | créer un personnage depuis du JSON |
| 4 | Modèles légers : dataclass et Enum | `@dataclass`, `frozen`, `Enum` | une carte à jouer | objets du jeu et raretés |
| 5 | Méthodes spéciales : afficher, comparer, parcourir | `__repr__`, `__eq__`, `__lt__`, `__len__`, `__contains__` | un livre, une bibliothèque | trier des personnages, `lampe in sac` |
| 6 | Redéfinir les opérateurs | `__add__`, `__sub__`, `__mul__`, `__truediv__` | additionner deux durées | additionner et partager de l'argent |
| 7 | Héritage, polymorphisme et classes abstraites | redéfinition, `isinstance`, `abc` | des formes et leur aire | des adversaires, un même `agir()` |
| 8 | Composition, héritage multiple et mixins | « est un », « a un », MRO | une voiture a un moteur | un objet à la fois arme et lumière |
| 9 | Mini-projet : mini-RPG pédagogique | tout le module | | |

**Pièges à surveiller :** liste partagée en attribut de classe, getter et setter sans raison, héritage pour réutiliser trois lignes, `__eq__` sans penser au hachage.

**Mini-projet — Mini-RPG pédagogique :** personnages, objets, quêtes et énigmes de logique ; une énigme réussie ouvre une salle. Partie sauvegardée en JSON, règles testées, dans le terminal.

**Validation :** ajouter un type d'objet sans modifier les classes existantes, et expliquer pourquoi la composition est parfois préférable à l'héritage.

### Jalon A — Autonomie sur les fondamentaux

Après les modules 1 à 6, je sais, sans réponse générée :

- [ ] créer une application en ligne de commande depuis un dossier vide ;
- [ ] choisir fonctions, collections, fichiers ou classes, et dire pourquoi ;
- [ ] lire et modifier un projet de plusieurs modules, tests à l'appui ;
- [ ] documenter son installation et son utilisation.

**Pour le portfolio :** une version soignée du quiz ou du mini-RPG, avec README, tests et historique Git.

---

# PARTIE B — ÉLARGIR LES OUTILS DU DÉVELOPPEUR PYTHON

## Module 7 — Python expressif et avancé

**Question centrale :** comment profiter des outils expressifs de Python sans rendre le code obscur ?

**Point de départ :** compréhensions simples et fonctions comme valeurs sont acquises. À chaque outil, la même question : est-ce plus clair qu'une boucle ?

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Compréhensions avancées et expressions génératrices | dictionnaires, ensembles, imbriquées ; `sum(… for …)` | une table de multiplication | index des mots par initiale |
| 2 | Lambda, map, filter et reduce | `map`, `filter`, `functools.reduce` | des prix, hors taxe puis TTC | un même traitement écrit de trois façons, puis choisi |
| 3 | Fonctions imbriquées et closures | fonction renvoyée, `nonlocal` | un multiplicateur réglable | fabriquer des générateurs de calculs à difficulté réglable |
| 4 | Décorateurs | `functools.wraps`, décorateur à argument | annoncer l'appel d'une fonction | chronométrer, journaliser, réessayer |
| 5 | Itérateurs et générateurs | `iter`, `next`, `yield`, traitement en chaîne | compter sans fin | filtrer un gros journal ligne par ligne |
| 6 | La boîte à outils : `itertools` et `functools` | `product`, `permutations`, `combinations`, `cache` | les menus possibles d'un restaurant | ouvrir un cadenas ; accélérer Fibonacci |
| 7 | Écrire son propre `with` | `@contextmanager`, `__enter__`, `__exit__` | un fichier refermé malgré une erreur | chronomètre, dossier de travail provisoire |
| 8 | Mini-projet : générateur de défis logiques | tout le module | | |

**Pièges à surveiller :** générateur déjà épuisé, résultat de `map` jamais parcouru, variable de boucle capturée par une closure, décorateur sans `wraps`, ligne compacte que l'on ne sait plus relire.

**Mini-projet — Générateur de défis logiques :** produire à la demande des énigmes variées (suites, calculs, combinaisons, règles), ne garder que celles qui respectent des critères réglables et qui ont une seule solution, puis les distribuer en série.

**Validation :** expliquer une expression compacte inconnue, la réécrire de façon lisible et choisir la forme qui convient à une situation nouvelle.

---

## Module 8 — API, Web et bases de données

**Question centrale :** comment une application échange-t-elle des informations avec d'autres systèmes, et les garde-t-elle ?

**Point de départ :** JSON, exceptions, secrets hors du code et tests sont acquis : ils servent à chaque leçon.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | HTTP : ce qui circule entre client et serveur | URL, GET, POST, en-têtes, codes | ouvrir une page, vue du serveur | lire une vraie réponse avec `curl -i` |
| 2 | Consommer une API JSON | `requests`, `timeout`, `raise_for_status` | un service de test qui répète ce qu'il reçoit | jours fériés ou météo d'une API publique |
| 3 | Extraire des données d'une page HTML | Beautiful Soup, sélecteurs, règles du site | les titres d'une page enregistrée | un tableau HTML enregistré vers CSV |
| 4 | SQL : créer, lire, modifier, supprimer | clé primaire, contraintes, `WHERE`, `ORDER BY` | une table de livres | catalogue d'activités |
| 5 | SQL : relier des tables et résumer | clé étrangère, `JOIN`, `GROUP BY` | livres et auteurs | activités par matière et par niveau |
| 6 | SQLite depuis Python | `sqlite3`, paramètres `?`, transaction | ajouter un livre au titre piégé | module d'accès aux données, testé |
| 7 | De SQLite à MySQL ou PostgreSQL | serveur, compte, port, pilote (DB-API) | la même table sur deux moteurs | porter le catalogue sur un serveur |
| 8 | Mini-projet : bibliothèque d'activités | tout le module | | |

**En pratique :** pour la leçon 7, un serveur d'essai local (dans un conteneur, par exemple) ; sans lui, on adapte le code et on lit les erreurs types.

**Pièges à surveiller :** requête SQL construite avec une f-string, appel sans `timeout`, `UPDATE` sans `WHERE`, oublier `commit`, clé d'API dans Git, extraire d'un site ce qu'il interdit.

**Mini-projet — Bibliothèque d'activités :** cataloguer exercices, matières, niveaux et mots-clés dans SQLite ; chercher, filtrer, marquer des favoris ; importer et exporter du JSON ; enrichir une partie des fiches avec une source externe.

**Validation :** concevoir un petit schéma, écrire les requêtes essentielles et intégrer une source externe en gérant ses pannes.

---

## Module 9 — Analyse et visualisation

**Question centrale :** comment transformer des données brutes en information juste et lisible ?

**Point de départ :** CSV, SQL et compréhensions sont acquis. Les données d'exercice sont toujours fictives ou publiques.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | NumPy : calculer sans boucle | tableau, forme, masque, `axis` | une liste de prix à convertir | moyennes de 30 élèves fictifs sur 8 épreuves |
| 2 | pandas : charger et nettoyer des données | `read_csv`, `read_excel`, types, valeurs manquantes | dix lignes de températures | remettre d'aplomb un fichier Excel abîmé |
| 3 | pandas : regrouper, croiser, joindre | `groupby`, `agg`, `pivot_table`, `merge` | les ventes par magasin | réussite par notion et par semaine |
| 4 | Statistiques descriptives utiles | médiane, écart-type, quartiles, valeur aberrante | les salaires d'un village, puis un milliardaire | deux classes de même moyenne, très différentes |
| 5 | SciPy : ajuster et comparer | `linregress`, `ttest_ind`, valeur p | taille et pointure | temps de révision et score : une droite convient-elle ? |
| 6 | Visualiser avec Matplotlib | courbe, barres, histogramme, nuage, sous-figures | une courbe de températures | un graphique par question posée |
| 7 | Mini-projet : observatoire des apprentissages | tout le module | | |

**En pratique :** installer `numpy`, `pandas`, `openpyxl` (pour Excel), `scipy` et `matplotlib` dans l'environnement du cours.

**Pièges à surveiller :** moyenne qui cache deux groupes, jointure qui multiplie les lignes, axe qui ne part pas de zéro sans le dire, valeur manquante comptée comme un zéro, corrélation prise pour une cause.

**Mini-projet — Observatoire des apprentissages (données fictives) :** importer des résultats de quiz venus d'un CSV et d'un fichier Excel, les nettoyer, les croiser, montrer les réussites et les difficultés par notion et leur évolution, puis écrire une page de conclusions et de limites.

**Validation :** recevoir un jeu de données nouveau, trouver ses défauts, mener deux analyses justifiées et produire un graphique compréhensible.

---

## Module 10 — Interfaces et architecture

**Question centrale :** comment donner un écran à un programme sans réécrire ce qu'il sait faire ?

**Point de départ :** le quiz et la fabrique de fiches ont une logique testée. On ne change que la couche du dessus.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Séparer logique, données et interface | règles, stockage, affichage ; dépendances à sens unique | une calculatrice, deux affichages | le quiz en version texte et en version JSON, même logique |
| 2 | Première fenêtre avec Tkinter | fenêtre, `Entry`, `Button`, `Label`, `grid` | un bouton qui compte les clics | convertisseur avec un champ et un bouton |
| 3 | Événements et état de l'interface | boucle d'événements, `StringVar`, `after` | un feu tricolore | quiz avec chrono et bouton grisé |
| 4 | Python côté serveur : pages et formulaires | requête, modèle HTML, formulaire, validation | une page qui dit bonjour | formulaire qui génère une fiche |
| 5 | Exposer une API web avec FastAPI | route, modèle de données, `/docs`, `TestClient` | une route qui lance un dé | interroger la banque de questions |
| 6 | Mini-projet : atelier pédagogique utilisable | tout le module | | |

**À savoir :** le CGI des programmes classiques lançait un script à chaque requête ; son module `cgi` a quitté Python 3.13. La leçon 4 en explique l'idée, puis fait la même chose avec un serveur actuel.

**En pratique :** sous Debian et Ubuntu, Tkinter s'installe avec le paquet `python3-tk`.

**Pièges à surveiller :** règle du jeu écrite dans un bouton, `sleep` qui fige la fenêtre, faire confiance à ce qu'envoie un formulaire, serveur d'essai ouvert à tout le réseau.

**Mini-projet — Atelier pédagogique utilisable :** donner une interface à la fabrique de fiches ou au quiz : choisir un thème, générer une série, voir les résultats, exporter. Une voie principale au choix, Tkinter ou web.

**Validation :** ajouter une seconde interface à une fonction existante sans mélanger règles, affichage et sauvegarde.

---

## Module 11 — Réseau et concurrence

**Question centrale :** comment des programmes communiquent-ils, et comment avancer sur plusieurs tâches sans se bloquer ?

**Point de départ :** HTTP est connu côté client et côté serveur. On regarde dessous, puis on fait plusieurs choses à la fois.

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Sockets TCP : un serveur et un client | adresse, port, octets, fin de message | un serveur qui donne l'heure | serveur d'écho, puis messages délimités |
| 2 | Envoyer un e-mail depuis Python | `EmailMessage`, `smtplib`, pièce jointe | un message d'une ligne | envoyer une fiche à un serveur d'essai local |
| 3 | Threads : plusieurs tâches et un verrou | `Thread`, `join`, `Lock`, accès concurrent | deux minuteurs en même temps | compteur faux, puis juste ; plusieurs clients |
| 4 | Threads ou processus : `concurrent.futures` | attente ou calcul, GIL, mesure | cinq pauses d'une seconde en une seconde | vingt téléchargements, puis un gros calcul |
| 5 | Asynchronisme avec asyncio | `async`, `await`, `TaskGroup`, délai | café et tartines en même temps | interroger plusieurs services à la fois |
| 6 | Mini-projet : jeu de devinettes en réseau local | tout le module | | |

**En pratique :** pour l'e-mail, installer `aiosmtpd` ; `python -m aiosmtpd -n` affiche les messages reçus sans rien envoyer. Pour voir le compteur se tromper, lire, faire une courte pause, puis écrire : un simple `+= 1` tombe souvent juste.

**Pièges à surveiller :** croire qu'un `recv` rend un message entier, attendre sans délai maximal, partager une variable sans verrou, croire que des threads accélèrent un calcul, mot de passe d'envoi dans le code, serveur d'essai exposé à Internet.

**Mini-projet — Devinettes en réseau local :** le serveur garde le nombre mystère, plusieurs clients jouent en même temps selon un protocole écrit d'avance ; déconnexions, messages invalides et délais dépassés ne font rien tomber.

**Validation :** expliquer le trajet d'un message, faire marcher un échange malgré les pannes courantes, et donner un cas où la concurrence aide et un où elle ne sert à rien.

---

## Module 12 — Finalisation et distribution

**Question centrale :** comment remettre un logiciel à quelqu'un qui ne connaît ni Python ni le projet ?

| # | Leçon | Notions nouvelles | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Empaqueter et installer son application | paquet, commande installée, version | une commande `bonjour` | `quiz` lancé depuis n'importe quel dossier |
| 2 | Créer un exécutable et son programme d'installation | PyInstaller, fichiers joints, désinstallation | un script d'une seule fenêtre | installer le quiz sur un compte neuf |
| 3 | Documenter un projet | README, docstrings, `pydoc`, exemple | le README d'une calculatrice | une page de documentation qui se génère seule |
| 4 | Relier Python à C, Java et aux autres programmes | `subprocess`, `ctypes`, échange JSON | lire la sortie de `git --version` | appeler une fonction C, puis un programme Java |
| 5 | Programmer avec une IA sans perdre la main | demande précise, relecture, tests, limites | une demande vague, puis précise | trouver l'erreur d'un code généré convaincant |
| 6 | Mini-projet : version distribuable | tout le module | | |

**À savoir :** PyInstaller produit un exécutable pour le système où il tourne ; un programme Windows se construit sous Windows.

**Pièges à surveiller :** chemin qui n'existe que chez soi, dépendance oubliée, README jamais essayé, `shell=True` avec un texte saisi, code généré accepté sans test, donnée privée collée dans une IA.

**Mini-projet — Livraison :** un projet précédent, installable, essayé sur un second environnement, puis par une personne qui ne suit que le README.

**Validation :** un tiers comprend le but, installe, lance et exécute les tests sans aide.

### Jalon B — Développer une application complète

- [ ] organiser un projet modulaire, testé et documenté ;
- [ ] choisir entre fichiers et SQL, et utiliser une bibliothèque nouvelle d'après sa documentation ;
- [ ] importer, transformer et montrer des données ;
- [ ] proposer une interface adaptée ;
- [ ] expliquer un échange réseau et une exécution concurrente ;
- [ ] livrer une version installable.

---

# PARTIE C — PROJET FINAL DE PORTFOLIO

## Module 13 — Projet final de portfolio

**Question centrale :** suis-je capable de mener une application de l'idée à la livraison ?

**Principe :** un projet personnel, utile ou amusant, de taille maîtrisable. Il ne cherche pas à tout utiliser. Trois idées détaillées et la grille complète : partie 3 du document.

| # | Leçon | Ce qu'on y fait | Ce qu'on en garde |
|---|---|---|---|
| 1 | Examen blanc : QCM et petits programmes | vingt QCM sur tous les modules, trois programmes, sans aide ni indice ; correction à la fin | la liste des notions à reprendre |
| 2 | Cadrer le projet : problème, utilisateurs, cahier des charges | utilisateur, scénario de démonstration, indispensable, optionnel, hors sujet | une page de cahier des charges, relue et validée |
| 3 | Concevoir l'architecture et les données | découpage, stockage, interface, plan de tests | un schéma et la liste des modules |
| 4 | Réaliser un prototype minimal | le scénario central, de bout en bout, sans option | une première version qui marche |
| 5 | Itérer : fonctionnalités, tests et relecture | petites étapes testées, commits clairs, revue de code | l'indispensable terminé |
| 6 | Finaliser, documenter et soutenir | installation, documentation, démonstration, modification en direct | une version livrée |

**Règles du projet :** le prototype avant les options ; des tests sur la logique importante ; aucune donnée réelle d'élève, aucun secret ; toute contribution d'une IA est signalée, relue et comprise.

**Grille :** le scénario central marche ; je sais expliquer et modifier le code ; le découpage est cohérent ; noms, erreurs et tests sont soignés ; le stockage convient ; une autre personne installe et utilise ; je connais les limites et la suite.

**Pièges à surveiller :** voir trop grand, commencer par l'interface, repousser les tests et la documentation à la fin, garder du code que l'on ne sait pas expliquer.

**Validation :** soutenir le projet : présenter l'architecture, expliquer une fonction prise au hasard, réaliser une petite modification en direct.

---

## 3. Les projets : fil conducteur et projet final

### Deux fils qui grandissent

Les projets ne sont pas treize démonstrations séparées. Deux d'entre eux grandissent de module en module, et chaque leçon en fabrique une pièce :

| Fil | Étapes |
|---|---|
| **Le jeu** | nombre mystère (0) → duel (1) → exploration (2) → mini-RPG (6) → défis logiques (7) → devinettes en réseau (11) |
| **L'outil pédagogique** | quiz (3) → fabrique de fiches (4) → projet repris et testé (5) → bibliothèque d'activités (8) → observatoire (9) → interface (10) → version installable (12) |

Un projet n'est pas obligé d'intégrer chaque nouvelle notion. Nous apprendrons aussi à reconnaître quand une abstraction, une classe ou une bibliothèque **n'apporte rien**.

### Mini-projets optionnels pour varier les plaisirs

| Envie du moment | Projet court | Notions mobilisées | Dès le module |
|---|---|---|---|
| Logique | Mastermind, puis un programme qui trouve ton code | Boucles, motifs, force brute | 1 |
| Jeu vidéo | Générateur de donjon en grille | Grilles, hasard, parcours | 2 |
| Création | Motifs géométriques ou art génératif | Boucles, fonctions, `turtle` | 3 |
| Bricolage utile | Organisateur de photos avec mode simulation | `pathlib`, exceptions, dates | 4 |
| Travail quotidien | Convertisseur CSV ↔ JSON en ligne de commande | Formats, `argparse`, tests | 5 |
| Pédagogie | Cartes de révision espacée | Dates, classes, JSON | 6 |
| Expérimentation | Probabilités aux dés, prévues puis simulées | `random`, statistiques, Matplotlib | 9 |

Chaque projet doit répondre à une question : **qu'ai-je réellement appris à faire seul ?**

### Trois idées pour le projet final

| Idée | Version essentielle | Version avancée | Ce qu'elle montre |
|---|---|---|---|
| **A — ClassQuest Mini**, jeu d'aventure à énigmes | carte et quêtes en données, inventaire, sauvegarde JSON, tests | quêtes configurables, historique des tentatives, interface | algorithmes, objets, réflexion pédagogique |
| **B — Atelier de création d'exercices** | import CSV et JSON, filtres par matière, niveau et notion, fiche HTML imprimable et corrigé, tests | base SQLite, modèles d'activités, interface, export | outil utile, données, automatisation |
| **C — Tuteur à règles explicites** | exercices gradués, niveaux d'indices, historique local, règles de choix documentées | API, statistiques ; un modèle de langage plus tard, jamais nécessaire pour valider Python | pédagogie, conception, données |

> **Recommandation :** commencer par A ou B. Le tuteur est un excellent second grand projet. L'usage d'une IA générative ne doit jamais masquer une logique Python que je ne comprends pas.

### Grille d'évaluation du projet final

| Critère | Attendu |
|---|---|
| Utilité et fonctionnement | Le scénario central fonctionne réellement. |
| Autonomie | Je sais expliquer et modifier le code essentiel. |
| Architecture | Le programme est découpé de façon cohérente. |
| Qualité | Noms explicites, gestion des erreurs, tests pertinents. |
| Données | Formats et stockage adaptés ; respect des données personnelles. |
| Documentation | Une autre personne peut installer et utiliser le projet. |
| Réflexion | Je sais identifier limites, compromis et prochaines améliorations. |

**Livrable portfolio :** un dépôt Git public ou partageable, avec README soigné, tests, démonstration et bilan personnel précisant ce qui a été conçu et codé par moi, et comment l'IA a été utilisée.

---

## 4. Le protocole de nos séances de tutorat

### Déroulement d'une leçon (15 à 35 minutes, cours compris)

1. **Le cours :** ce qu'on va faire, à quoi ça sert, un exemple concret et sa sortie, ce qu'il faut retenir, l'objectif du jour. Une notion déjà connue a son cours express.
2. **Questions :** je pose les miennes, puis « C'est parti ! ».
3. **Pratique guidée :** des consignes dans l'éditeur, un retour à chaque envoi ; des QCM pour vérifier la compréhension. Le premier exercice demande déjà ce que la leçon apporte de nouveau.
4. **Pratique seule :** le même type de tâche, sans appui.
5. **Transfert :** une tâche nouvelle qui mobilise la notion autrement.
6. **Bilan :** ce que je sais faire seul, ce qui reste fragile ; je valide la leçon, et Kenobi met à jour ce qu'il sait de moi.

Un mini-projet prend 45 à 90 minutes, en une ou plusieurs séances. Ces durées sont des repères pour doser la pratique, pas des limites.

**Le récapitulatif du module :** avant le projet de chaque module, un récapitulatif reprend tout le module : une fiche condensée, puis des questions vives (QCM, questions courtes, petits programmes), à commencer par ce qui reste fragile. Il n'apprend rien de nouveau, et rien n'interrompt une leçon pour réviser.

**Répondre en un clic :** tout ce qui se choisit se clique — un QCM quand une seule réponse est juste, des boutons pour oui ou non et pour la suite. J'écris dans la discussion pour expliquer avec mes mots ou poser une question ; le code s'écrit dans l'éditeur.

### Mes niveaux d'aide

| Niveau | Ce que fait le tuteur |
|---|---|
| 0 — Autonomie | Pose le problème et me laisse chercher. |
| 1 — Question | M'aide à clarifier mon raisonnement. |
| 2 — Indice | Rappelle le concept pertinent, sans écrire la réponse. |
| 3 — Guidage | Découpe le problème et propose du pseudo-code. |
| 4 — Exemple ciblé | Montre un petit exemple analogue, pas la solution complète. |
| 5 — Correction explicite | Explique la solution complète **si nécessaire ou demandée**, puis me fait refaire une variante seul. |

**Règle de qualité :** le tuteur ne transforme pas chaque question en interrogation interminable. Une explication claire et directe est appropriée lorsque je demande un rappel, une définition ou une démonstration. Les indices progressifs servent surtout quand je suis en train de résoudre un exercice.

### Suivi des acquis

Kenobi tient la mémoire du cours : notions, niveau de chacune, ce qui l'a montré, leçons faites. Rien à remplir à la main. À la fin d'un module, trois questions suffisent : que sais-je faire seul ? qu'est-ce qui reste fragile ? où vais-je m'en resservir ?

### Utilisation de l'IA pour les projets

- **Pendant l'apprentissage :** l'IA est prioritairement un tuteur, pas un générateur de solution.
- **Pendant le débogage :** décrire d'abord mon hypothèse et les tests effectués ; demander un indice ou une revue ciblée.
- **Pendant un projet personnel :** l'IA peut proposer des idées, critiquer l'architecture et expliquer la documentation ; toute contribution générée doit être relue, testée et comprise. La méthode s'apprend en 12.5.
- **Pendant les évaluations :** pas de génération du code demandé. Documentation Python et messages d'erreur autorisés.

---

## 5. Une progression qui reste transférable, sans mélanger les apprentissages

Nos séances **ne comprendront pas d'exercices JavaScript ou C++**. Je les travaille séparément, à mon rythme. Les correspondances servent uniquement à construire une culture générale de programmation.

Nous ferons une courte mise en perspective lorsque cela éclaire réellement la notion :

| Idée générale | Exemple de lien utile | Vigilance |
|---|---|---|
| Conditions, boucles et fonctions | Le raisonnement algorithmique est réutilisable. | La syntaxe n'est pas interchangeable. |
| Listes, tableaux, dictionnaires, objets | Tous les langages doivent organiser les données. | Types, mutabilité, performances et usages diffèrent. |
| Modules et bibliothèques | Un projet doit maîtriser les dépendances et les responsabilités. | Les systèmes de modules et de compilation diffèrent. |
| Classes et objets | On retrouve encapsulation, composition et polymorphisme. | Les modèles objet de Python, JS et C++ ne sont pas identiques. |
| Exceptions et erreurs | Une application doit anticiper les échecs. | Les mécanismes précis de gestion d'erreurs diffèrent. |
| JSON, HTTP, SQL et API | Ce sont des interfaces partagées entre technologies. | Ne pas confondre protocole ou format et langage. |
| Concurrence | Les programmes attendent, échangent et coordonnent des tâches. | Threads, processus et boucles d'événements ont des comportements distincts. |
| Tests, Git et documentation | Ce sont des habitudes professionnelles transversales. | Les outils concrets changent selon l'écosystème. |

**Principe de transfert :** à la fin d'un module, une question facultative pourra être : « Quelle idée générale pourrais-tu reconnaître dans un autre langage ? » La réponse restera conceptuelle, sans devoir apprendre une deuxième syntaxe.

---

## 6. Correspondance avec les programmes IFAGE Python 1 et 2

Ce parcours couvre **toutes les rubriques** des deux descriptifs officiels, relus le 30 décembre 2026. Il **ne délivre pas leur certificat** et ne reproduit pas leurs supports ; il réordonne les sujets pour qu'ils servent un projet.

### Niveau 1

| Programme officiel | Où nous le travaillons |
|---|---|
| Types de variables et opérateurs de base | 0.1, 0.2, 1.2 |
| Comparaisons et boucles | 0.2 à 0.4, 0.7, 1.3, 1.4 |
| Chaînes, listes, tuples, dictionnaires | 0.5, 0.6, 0.8, 0.10, 2.1 à 2.5 |
| Fonctions de date et d'heure | 4.5 |
| Bibliothèques et création de fonctions | 0.9, 0.14, 3.1 à 3.8 |
| Création de modules | 0.14, 5.1 |
| Fichiers et exceptions | 0.15, 4.1 à 4.3 |
| Classes et objets | 0.12, 0.13, 6.1 à 6.4 |
| Expressions régulières | 4.6, 4.7 |
| Programmation CGI (Python sur un serveur web) | 10.4, 10.5 |
| Accès à une base de données (exemple avec MySQL) | 8.4 à 8.7 |
| Programmation réseau (sockets serveur et client) | 11.1 |
| Envoi des messages | 11.2 |
| Programmation concurrente (multithreading) | 11.3 à 11.5 |
| Traitement XML | 4.4 |
| Interface graphique avec Tkinter | 10.2, 10.3 |
| Maintenir et faire évoluer du code existant | 5.7, 5.8 |
| Intégrer des modules écrits en Java, C ou C++ | 12.4 |

### Niveau 2

| Programme officiel | Où nous le travaillons |
|---|---|
| Organisation modulaire des fichiers d'un programme | 5.1, 5.2, 10.1 |
| Fonctions : paramètres, retour, récursivité | 3.1 à 3.4, 3.8 |
| Listes, ensembles, dictionnaires, tuples | 2.1 à 2.6 |
| Classes, attributs, propriétés, encapsulation, getters et setters | 6.1 à 6.4 |
| Héritage simple et multiple, polymorphisme | 6.7, 6.8 |
| Redéfinition des opérations (+, -, /, *, >, <…) et des fonctions | 6.5, 6.6 |
| Expressions lambda ; `map`, `reduce`, `filter` | 3.7, 7.2 |
| Gestion des exceptions | 4.2 |
| Sources de données : fichiers, CSV, Excel, base de données, internet (JSON, XML, HTML) | 4.1, 4.3, 4.4, 8.2, 8.3, 8.6, 9.2 |
| Expressions régulières | 4.6, 4.7 |
| Matplotlib, SciPy, NumPy | 9.1, 9.5, 9.6 |
| Transformation et visualisation des données | 9.2, 9.3, 9.6, 9.7 |
| Fonctions imbriquées, décorateurs, générateurs | 7.3 à 7.5 |
| Programmes d'installation | 12.1, 12.2 |
| Gérer une application de A à Z : spécifications, analyse, développement, distribution | 12.1 à 12.6, 13.2 à 13.6 |

**L'évaluation du niveau 2** repose sur des QCM en cours de formation et sur un projet final de type prototype, avec sa documentation électronique. Le récapitulatif de chaque module et l'examen blanc (13.1) préparent aux QCM ; 12.3 et 13.2 à 13.6 préparent au projet.

### Actualisation volontaire

- **CGI :** le module `cgi` a été retiré de Python 3.13. Nous en expliquons l'idée, puis nous faisons la même chose — produire une page, recevoir un formulaire — avec un serveur actuel.
- **SQLite d'abord, MySQL ensuite :** on apprend SQL sans serveur à installer, puis on porte le même projet sur un serveur.
- **E-mail :** le module `smtpd` a été retiré de Python 3.12 ; les essais se font avec `aiosmtpd`, sans rien envoyer.
- **Ce que nous ajoutons :** algorithmique, débogage, tests, Git, environnements virtuels, types, API modernes, asyncio et travail avec une IA. Les deux descriptifs n'en parlent pas ; un projet que l'on maintient en a besoin.
- **Mathématiques pour l'IA :** les statistiques du module 9 servent de passerelle. L'algèbre linéaire et les probabilités feront l'objet d'un **parcours complémentaire**.

---

## 7. Ce que nous reprenons des meilleurs cursus

| Cursus | Ce qu'il fait particulièrement bien | Où cela se retrouve ici |
|---|---|---|
| **CS50P** (Harvard) | Exceptions, bibliothèques et tests unitaires avant les fichiers ; des problèmes concrets chaque semaine | 1.5, 3.6 ; un exercice type concret par leçon |
| **Python Programming MOOC** (Université d'Helsinki) | Beaucoup de pratique ; débogueur tôt, grilles, références, puis une application plus grande | 1.6, 2.1, 2.2, 10.1 |
| **6.100L** (MIT) | Le raisonnement algorithmique : force brute, flottants, dichotomie, récursivité, coût, tris | 1.2, 1.7, 2.6, 2.7, 3.8 |
| **CS 61A** (Berkeley) | Les fonctions comme valeurs et l'abstraction ; depuis l'automne 2026, des agents de code au projet final, après les fondations | 3.7, 7.3, 12.5 |
| **Python : des fondamentaux aux concepts avancés** (FUN, Université Côte d'Azur et Inria) | Références partagées, portée, itération, espaces de noms | 2.2, 3.2, 5.1, 7.5 |
| **Python Crash Course** et **Automate the Boring Stuff** | Des projets que l'on montre, de vraies tâches automatisées | un projet par module, 4.8, 9.2, 11.2 |
| **PCAP-31-04** (Python Institute, novembre 2026) | `match`, `pathlib`, tests, débogage, travail à plusieurs, usage responsable de l'IA | 1.6, 2.9, 4.1, 5.5, 5.6, 12.5 |

---

## 8. Réussir son portfolio sans multiplier les projets inachevés

Mieux vaut **deux ou trois projets bien finis** que dix démonstrations incomplètes.

### Pour chaque projet retenu

- [ ] Une description du problème et des personnes auxquelles l'outil s'adresse.
- [ ] Des instructions pour lancer le programme.
- [ ] Une démonstration concrète (capture, courte vidéo ou exemple reproductible).
- [ ] Des tests exécutables et des données d'exemple **fictives** si nécessaire.
- [ ] Un historique de développement compréhensible.
- [ ] Une section « Choix techniques et difficultés rencontrées ».
- [ ] Une indication transparente des usages de l'IA pendant la conception.
- [ ] Aucune donnée réelle d'élèves, aucun mot de passe ni clé secrète dans le dépôt.

**Portfolio cible :**

1. **Un jeu pédagogique jouable** : preuve de logique, algorithmes et conception.
2. **Un outil pédagogique ou d'automatisation utile** : preuve de manipulation de fichiers/données et d'architecture.
3. **Une application plus avancée** avec stockage, API, visualisations ou interface : preuve d'intégration et de capacité à livrer.

Ces projets peuvent évoluer depuis les modules précédents : il n'est pas nécessaire d'en créer trois nouveaux en fin de formation.

---

## 9. Après le module 0

Le mini-projet du nombre mystère sert de bilan du module 0. Ce qu'il montre oriente la suite :

- le module 1 repart de là : il ne réexplique ni les variables, ni les conditions, ni les boucles simples, il s'en sert ;
- une notion fragile, notée dans la mémoire du cours, revient dans le récapitulatif du module et au début de la leçon qui l'approfondit ;
- aucun module n'est sauté d'office : on avance par maîtrise, démontrée sur des problèmes nouveaux.

---

## 10. Sources et références

**Programmes de référence** (consultés le 30 décembre 2026) :

- IFAGE, *Apprenez à programmer en Python — niveau 1* : https://www.ifage.ch/formation/tic/formations-programmation/apprenez-a-programmer-en-python/
- IFAGE, *Apprenez à programmer en Python — niveau 2* : https://www.ifage.ch/formation/tic/formations-programmation/programmeur-python-niveau-2/

**Cursus comparés** (consultés le 30 décembre 2026) :

- Harvard, *CS50's Introduction to Programming with Python* : https://cs50.harvard.edu/python/
- Université d'Helsinki, *Python Programming MOOC 2026* : https://programming-26.mooc.fi/
- MIT OpenCourseWare, *6.100L Introduction to CS and Programming using Python* : https://ocw.mit.edu/courses/6-100l-introduction-to-cs-and-programming-using-python-fall-2022/
- UC Berkeley, *CS 61A*, automne 2026 : https://cs61a.org/fa26/syllabus/
- FUN MOOC, *Python : des fondamentaux aux concepts avancés du langage* : https://www.fun-mooc.fr/fr/cours/python-3-des-fondamentaux-aux-concepts-avances-du-langage/
- Eric Matthes, *Python Crash Course*, 3e édition : https://nostarch.com/python-crash-course-3rd-edition
- Al Sweigart, *Automate the Boring Stuff with Python*, 3e édition : https://automatetheboringstuff.com/
- Python Institute, programme de l'examen PCAP-31-04 : https://pythoninstitute.org/pcap-exam-syllabus/

**Documentation technique de référence :**

- Python Software Foundation, *Le tutoriel Python* : https://docs.python.org/fr/3/tutorial/
- Python Software Foundation, *Bibliothèque standard Python* : https://docs.python.org/fr/3/library/
- Python Software Foundation, *What's New in Python 3.13 — Removed Modules and APIs* : https://docs.python.org/3/whatsnew/3.13.html#removed-modules-and-apis
- pytest : https://docs.pytest.org/ · uv : https://docs.astral.sh/uv/ · Ruff : https://docs.astral.sh/ruff/
- NumPy : https://numpy.org/doc/ · pandas : https://pandas.pydata.org/docs/ · SciPy : https://docs.scipy.org/doc/scipy/ · Matplotlib : https://matplotlib.org/stable/
- FastAPI : https://fastapi.tiangolo.com/ · PyInstaller : https://pyinstaller.org/

**Nature de ce document :** parcours pédagogique original proposé pour un apprentissage accompagné. Les modules, les projets, les critères de validation et leur ordre sont des **choix de conception pédagogique**, et non une reproduction officielle des programmes cités ou une promesse de niveau certifié.
