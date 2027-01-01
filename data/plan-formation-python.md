# Parcours de formation Python — apprendre à programmer pour créer

**Parler Python, écrire des programmes utiles, créer des applications.** Trois étapes, dix modules, un concept par leçon, un projet à la fin de chaque module. Tout le contenu des programmes Python 1 et 2 de l'IFAGE y est.

**Version de référence :** Python 3.13 ou plus récent.  
**Durées indicatives :** une leçon dure 15 à 35 minutes, cours compris ; un projet, 45 à 90 minutes, en une ou plusieurs séances. On avance par maîtrise, pas par heures.

---

## 1. Comment marche ce parcours

1. **Un concept par leçon.** Un cours court, un exemple avec ce qu'il affiche, puis un exercice qui s'en sert.
2. **Rien d'inconnu au passage.** Un signe ou une fonction jamais vus s'expliquent là où ils apparaissent.
3. **Une petite marche à la fois.** Chaque leçon réutilise la précédente et finit par quelque chose qui marche.
4. **Chaque exercice sert à quelque chose.** Les leçons d'un module fabriquent les pièces de son projet ; le projet les réunit.
5. **Coder soi-même.** Le tuteur donne des indices graduels. La solution vient sur demande, puis une variante se refait seul.
6. **Avancer librement.** Une leçon peut se passer. Ce qui reste fragile revient dans le récapitulatif du module.

**Comment lire les tableaux :** l'exemple sert au cours. L'exercice type est gardé pour la pratique : il donne le niveau attendu, et le cours n'en montre pas la solution. Avant le projet, un récapitulatif reprend tout le module en questions courtes ; il n'est pas numéroté.

---

## 2. Vue d'ensemble

| # | Module | À la fin, je sais | Projet |
|---|---|---|---|
| 0 | **Les bases de Python** | écrire seul un petit programme | Le nombre mystère |
| 1 | **Ranger et exploiter des données** | tenir des données et en tirer des totaux | Qui doit combien à qui ? |
| 2 | **Écrire du code solide** | découper, vérifier et déboguer un programme | Un quiz qui retient tes erreurs |
| 3 | **Fichiers, formats et textes** | lire, enregistrer et nettoyer des données | Une fiche d'exercices et son corrigé |
| 4 | **Les objets** | réunir des données et leurs actions | Un jeu d'aventure |
| 5 | **Du Python élégant** | écrire court et clair | Une machine à énigmes |
| 6 | **Analyser et montrer des données** | répondre à une question par un graphique | Ce que disent les chiffres |
| 7 | **Internet et réseau** | faire parler des programmes entre eux | Le tableau de bord du matin |
| 8 | **Une application web et sa base** | créer un site qui garde ses données | Qui a emprunté quoi ? |
| 9 | **Un programme pour les autres** | reprendre, documenter et livrer un programme | Ton application de A à Z |

**Étape 1, parler Python :** modules 0 à 2. **Étape 2, écrire des programmes utiles :** modules 3 à 5. **Étape 3, créer des applications :** modules 6 à 9. Chaque étape se suffit : on peut s'arrêter au bout de l'une et savoir déjà faire quelque chose d'entier.

---

## Module 0 — Les bases de Python

**But :** écrire seul un petit programme qui pose une question, décide et répond.

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Premiers pas : afficher, variables, lancer un script | `print()` affiche, une variable retient | un prénom rangé, puis affiché | deux variables, prénom et ville, affichées sur deux lignes |
| 2 | Types et comparaisons | un texte n'est pas un nombre, `int()` convertit | `"3" + "4"` donne `34`, `3 + 4` donne `7` | additionner les textes `"12"` et `"30"` : 42, puis dire si c'est plus que 40 |
| 3 | Conditions : if, elif, else | une seule branche s'exécute | le prix d'un billet selon l'âge | gratuit avant 6 ans, 5 € jusqu'à 15 ans, 10 € ensuite ; essayer 4, 12 et 30 |
| 4 | Boucles for et range | répéter un nombre de fois connu | compter de 1 à 5 | additionner les nombres de 1 à 10 : 55 |
| 5 | Listes | plusieurs valeurs, retrouvées par leur place | trois courses : la première, la dernière | remplacer le deuxième article, puis afficher la liste |
| 6 | Demander une valeur : input() et while | répéter tant que la réponse ne va pas | un mot de passe redemandé | redemander un âge tant qu'il n'est pas entre 0 et 120 |
| 7 | Opérations sur les chaînes | composer, découper et nettoyer un texte | `f"Bonjour {prenom}"` | passer de « martin;léa » à « LÉA MARTIN » |
| 8 | Fonctions : def, paramètres et return | nommer un calcul pour s'en resservir | `aire(longueur, largeur)` | `prix_final(80, 25)` renvoie 60.0, pour 25 % de remise |
| 9 | Modules et bibliothèque standard | se servir de ce que Python fournit déjà | un dé avec `random.randint(1, 6)` | lancer deux dés et afficher leur somme |
| 10 | Erreurs et exceptions | lire un message d'erreur, puis le prévoir | `int("abc")` et son `ValueError` | redemander un nombre tant que la saisie n'en est pas un |
| 11 | Mini-projet : le nombre mystère | tout le module | | |

**Pièges à surveiller :** `print` ou `return`, la fin de `range` qui n'est pas comprise, un texte pris pour un nombre, l'indentation, une boucle qui ne finit jamais.

**Mini-projet — Le nombre mystère :** le programme tire un nombre de 1 à 100 ; le joueur propose, le programme répond « plus grand » ou « plus petit » et compte les essais. Une saisie invalide ne fait pas planter le jeu, et l'on peut rejouer. Extensions : niveaux de difficulté, meilleur score.

**Validation :** réussir seul le mini-projet et expliquer à quoi sert chacune de ses fonctions.

---

## Module 1 — Ranger et exploiter des données

**But :** tenir une liste de dépenses, en tirer des totaux et les montrer clairement.

**Point de départ :** le module 0. Les exercices partagent les mêmes données et construisent le projet pièce par pièce : pendant un week-end, Léa a payé les courses (42.50 €) et la pizza (17.50 €), Sam l'essence (30 €), Noé rien.

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Opérations sur les listes | ajouter, retirer, chercher, trier | une liste de courses qui change | ajouter deux articles, en retirer un, afficher la liste triée et le nombre d'articles |
| 2 | Dictionnaires : retrouver une valeur par son nom | une clé mène à une valeur | le prix de trois produits | afficher le prix du produit demandé, ou « inconnu » |
| 3 | Une liste de fiches | un dictionnaire par élément, tous dans une liste | trois livres prêtés, et à qui | ranger les trois dépenses (qui, quoi, montant), puis en afficher une par ligne |
| 4 | Compter, additionner, trouver le plus grand | une variable mise à jour à chaque tour | la température la plus haute d'une semaine | le total, 90.0 ; le nombre de dépenses de plus de 20 €, 2 ; la plus grosse, les courses |
| 5 | Tuples : des valeurs qui vont ensemble | un petit groupe fixe, que l'on déballe | un point `(3, 5)` lu en `x, y` | `plus_grosse(depenses)` renvoie qui et combien, `("Léa", 42.5)`, lu dans deux variables |
| 6 | Une boucle dans une boucle | pour chaque élément, parcourir toute une autre liste | 2 jours et 3 repas : 6 lignes | pour chaque personne, additionner ses dépenses : Léa 60.0, Sam 30, Noé 0 |
| 7 | Ensembles : sans doublon | ce qui est commun, ce qui manque | les inscrits et les présents | qui a payé au moins une fois, et qui dans le groupe n'a rien payé : Noé |
| 8 | Un affichage soigné | décimales et colonnes dans une f-string | `f"{7.5:.2f}"` donne `7.50` | les dépenses en colonnes, montants alignés à droite, total en bas : 90.00 |
| 9 | Un menu qui relie tout | une boucle attend un choix et appelle une fonction | un menu « saluer » ou « quitter » | ajouter une dépense, voir la liste, voir le total, quitter |
| 10 | Mini-projet : qui doit combien à qui ? | tout le module | | |

**Pièges à surveiller :** remettre le total à zéro au mauvais endroit, une clé absente, `input()` qui rend du texte, arrondir le calcul au lieu de l'affichage, comparer un montant calculé avec `==` (moins d'un centime d'écart, c'est zéro).

**Mini-projet — Qui doit combien à qui ? :** Léa a payé 60 €, Sam 30 €, Noé rien. Le total est de 90 €, la part de chacun de 30 € : Noé donne 30 € à Léa. Étapes : saisir les dépenses par un menu ; calculer le total et la part ; trouver le solde de chacun, ce qu'il a payé moins sa part ; afficher les remboursements, celui qui doit le plus payant d'abord celui qui attend le plus. Extensions : une dépense pour une partie du groupe, un résumé à copier dans un message.

**Validation :** refaire le partage pour un autre groupe de quatre personnes et expliquer comment les soldes sont trouvés.

---

## Module 2 — Écrire du code solide

**But :** écrire un programme que l'on comprend encore dans six mois et auquel on peut faire confiance.

**Point de départ :** le partage de frais marche. On l'améliore leçon après leçon, puis on construit un quiz.

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Des commentaires utiles : dire pourquoi, pas répéter le code | le code dit quoi, le commentaire dit pourquoi | un prix avec remise, commenté ligne par ligne, puis nettoyé | un programme fourni, trop commenté : garder, corriger ou supprimer chaque commentaire |
| 2 | Des fonctions réglables : valeurs par défaut et arguments nommés | un paramètre facultatif | `saluer("Léa")`, puis `saluer("Léa", poli=True)` | `montant_texte(90)` renvoie « 90.00 € » ; avec `devise="CHF"`, « 90.00 CHF » |
| 3 | Les variables d'une fonction | ce qui naît dans une fonction y reste | un compteur qui refuse d'augmenter | `ajouter_point(score)` : 3 devient 4, sans variable globale |
| 4 | Découper un programme en fonctions | une fonction, un travail | un script de caisse coupé en trois | découper le partage de frais : lire, calculer, afficher |
| 5 | Vérifier son code : assert et cas limites | écrire le résultat attendu avant le code | `assert aire(3, 2) == 6` | vérifier `part(total, personnes)` : 90 et 3, 0 et 3, puis décider quoi faire sans personne |
| 6 | Déboguer avec méthode | reproduire, réduire, supposer, vérifier | une moyenne fausse : `a + b / 2` | trouver pourquoi un total oublie la dernière dépense |
| 7 | Une fonction qui s'appelle elle-même | un cas d'arrêt, puis un problème plus petit | un compte à rebours | `somme([4, 6, 10])` renvoie 20, sans boucle |
| 8 | Un programme en plusieurs fichiers | `import` va chercher les fonctions d'un autre fichier | deux fonctions sorties dans `outils.py` | séparer le partage de frais : `calculs.py` et `main.py` |
| 9 | Mini-projet : un quiz qui retient tes erreurs | tout le module | | |

**Pour la leçon 1 :** le tuteur fournit le programme à nettoyer, court et qui marche déjà, avec un commentaire qui répète le code, un commentaire faux et une valeur inexpliquée. Il affiche la même chose avant et après : seuls les commentaires et les noms changent.

**Pièges à surveiller :** commenter ce que le code dit déjà, une fonction qui fait trois choses, `print` au lieu de `return`, une liste comme valeur par défaut, une récursion sans cas d'arrêt, un fichier nommé comme un module de Python.

**Mini-projet — Un quiz qui retient tes erreurs :** des questions rangées dans une liste de fiches et tirées au hasard, une correction qui accepte majuscules et espaces, un score, puis une seconde manche avec les seules questions ratées. Les règles dans un fichier, l'affichage dans un autre ; chaque règle a ses `assert`. Extensions : des thèmes, un temps limité.

**Validation :** ajouter une règle, comme deux essais par question, en ne touchant qu'un endroit du code ; les `assert` passent avant et après.

---

## Module 3 — Fichiers, formats et textes

**But :** lire, nettoyer et enregistrer des données sans rien perdre.

**Point de départ :** jusqu'ici, tout s'efface quand le programme s'arrête. Les essais se font sur des fichiers créés pour l'occasion, jamais sur de vrais documents.

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Lire et écrire un fichier texte | ouvrir avec `with`, lire, écrire, ajouter | une liste de courses dans `courses.txt` | un journal : chaque lancement ajoute une ligne, puis affiche le nombre de lignes |
| 2 | Un fichier absent ou abîmé | prévoir l'erreur précise et dire quoi faire | `FileNotFoundError` et un message clair | au premier lancement, le journal n'existe pas : le programme le dit et continue |
| 3 | Signaler une erreur soi-même | `raise` arrête tout avec un message utile | un âge négatif refusé | `lire_montant("-5")` lève une `ValueError` qui dit pourquoi |
| 4 | Sauvegarder et recharger avec JSON | des listes et dictionnaires deviennent un fichier | trois contacts fictifs | les dépenses du partage de frais, retrouvées au lancement suivant |
| 5 | Lire un tableau CSV | chaque ligne devient un dictionnaire | trois villes et leur altitude | compter les lignes valables et signaler celle dont le nombre est illisible |
| 6 | Lire un fichier XML | des balises rangées les unes dans les autres | le menu d'un restaurant | les titres et les dates d'un flux d'actualités enregistré |
| 7 | Dates, heures et durées | calculer avec des dates | les jours avant un anniversaire | trier trois échéances et dire combien de jours il reste |
| 8 | Chercher un motif dans un texte | une expression régulière décrit ce que l'on cherche | les nombres d'une phrase | toutes les dates de la forme 31.12.2026 dans un message |
| 9 | Vérifier et nettoyer un texte | le motif doit couvrir tout le texte | un code postal suisse, quatre chiffres | garder les heures valables, 08:30 mais pas 25:99, et retirer les espaces en trop |
| 10 | Ranger un dossier sans rien perdre | montrer avant d'agir | trois photos à renommer, d'abord à blanc | trier un dossier d'essai par type de fichier : simulation, puis pour de vrai |
| 11 | Mini-projet : une fiche d'exercices et son corrigé | tout le module | | |

**Pièges à surveiller :** ouvrir en `w` un fichier à garder, oublier `encoding="utf-8"`, un `except` sans type, prendre pour un nombre ce qui est encore du texte, une expression régulière là où `split` suffit, écraser un fichier du même nom.

**Mini-projet — Une fiche d'exercices et son corrigé :** à partir d'un fichier CSV de questions, choisir un thème et un nombre d'exercices, les tirer au hasard, puis écrire deux fichiers datés, la fiche et son corrigé, dans le même ordre. Une ligne mal remplie est signalée, jamais ignorée en silence. Extensions : une version HTML à imprimer, des questions venues d'un fichier XML.

**Validation :** traiter un fichier CSV jamais vu, qui contient deux lignes fausses, et produire une fiche utilisable.

---

## Module 4 — Les objets

**But :** réunir des données et les actions qui vont avec, quand cela rend le programme plus simple.

**Point de départ :** les fonctions, les dictionnaires et les fichiers. Chaque leçon fabrique une pièce du jeu d'aventure.

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Classes et objets | un modèle, et autant d'objets que l'on veut | un compteur de points | un `Heros` avec un nom et 10 points de vie ; après `subir(3)`, il en reste 7 |
| 2 | Un objet qui sait s'afficher | `__str__` décide de ce que montre `print` | un livre affiché « Dune (412 pages) » | `print(heros)` affiche « Mia : 7 points de vie » |
| 3 | Un objet toujours valide : les propriétés | `@property` contrôle ce que l'on lit et ce que l'on écrit | une température jamais sous −273.15 °C | les points de vie restent entre 0 et 10, même après `heros.vie = 50` |
| 4 | Des objets qui travaillent ensemble | un objet qui en contient d'autres | une playlist et ses chansons | un `Sac` de trois places, qui refuse le quatrième objet |
| 5 | Héritage : réutiliser une classe | une classe qui part d'une autre | un vélo électrique, d'abord un vélo | un `Dragon` qui part de `Monstre` et crache du feu |
| 6 | Un même appel, plusieurs réponses | le polymorphisme : chaque classe répond à sa façon | un chat et un chien, un même `parler()` | trois monstres, un même `attaquer()`, appelé dans une seule boucle |
| 7 | Deux classes parentes | l'héritage multiple, et l'ordre de recherche | un hydravion, avion et bateau | une `EpeeLumineuse`, à la fois `Arme` et `Lampe` |
| 8 | Redéfinir les opérateurs | `__add__`, `__eq__` et `__lt__` donnent un sens à `+`, `==` et `<` | additionner deux durées | deux bourses de pièces d'or : les additionner et les comparer |
| 9 | Mini-projet : un jeu d'aventure | tout le module | | |

**Pièges à surveiller :** oublier `self`, une liste partagée par tous les objets, une classe pour trois lignes de code, hériter quand il suffit de contenir, afficher dans une méthode qui devrait renvoyer.

**Mini-projet — Un jeu d'aventure :** un héros passe de salle en salle, ramasse des objets, affronte des monstres et cherche la sortie. Le joueur choisit dans un menu ; la partie s'enregistre en JSON et se reprend plus tard. Les règles d'abord, sans affichage, vérifiées par des `assert`. Extensions : une énigme qui ouvre une porte, un marchand.

**Validation :** ajouter un nouveau monstre sans modifier les classes existantes, et dire où un simple dictionnaire aurait suffi.

---

## Module 5 — Du Python élégant

**But :** écrire court quand c'est plus clair, et lire sans peur le code des autres.

**Point de départ :** les listes, les fonctions et les objets. À chaque outil, la même question : est-ce plus clair qu'une boucle ?

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Compréhensions de listes | transformer ou filtrer en une ligne | des prénoms mis en majuscules | les montants de plus de 20 € parmi 42.5, 30 et 17.5 : `[42.5, 30]` |
| 2 | Lambda : une petite fonction sans nom | une fonction donnée à une autre fonction | trier des mots par longueur | trier les dépenses du week-end, de la plus grosse à la plus petite |
| 3 | map, filter et reduce | transformer, garder, réduire à une seule valeur | des prix en euros passés en francs | le total des dépenses écrit de trois façons, puis choisir la plus claire |
| 4 | Une fonction dans une fonction | une fonction qui en fabrique une autre | `triple = multiplier_par(3)` | fabriquer des calculs faciles ou difficiles avec une seule fonction |
| 5 | Décorateurs | ajouter un comportement sans toucher à la fonction | annoncer chaque appel d'une fonction | mesurer la durée de n'importe quelle fonction avec `@chrono` |
| 6 | Générateurs | produire les valeurs une par une, à la demande | compter sans fin avec `yield` | une suite sans fin de multiplications, dont on ne prend que cinq |
| 7 | Mini-projet : une machine à énigmes | tout le module | | |

**Pièges à surveiller :** une ligne compacte que l'on ne sait plus relire, une lambda là où un nom aiderait, un générateur déjà épuisé, un décorateur qui oublie de renvoyer le résultat.

**Mini-projet — Une machine à énigmes :** un générateur produit des énigmes à la demande : suites à compléter, calculs à trou, nombres à deviner d'après trois indices. On règle la difficulté, on écarte les énigmes qui ont plusieurs réponses, puis on joue une série de dix avec un score. Extensions : un temps par énigme, une série à imprimer.

**Validation :** expliquer une ligne compacte jamais vue, la réécrire avec une boucle et dire laquelle est la plus claire.

---

## Module 6 — Analyser et montrer des données

**But :** partir d'un tableau imparfait et répondre à une question par un graphique.

**En pratique :** un seul environnement pour tout le cours, `~/Kenobi/python/.venv` ; une fois activé dans le terminal intégré, Run l'utilise. Il reçoit `numpy`, `pandas`, `openpyxl` (pour Excel), `matplotlib` et `scipy`. Les données sont toujours fictives ou publiques.

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Installer une bibliothèque : environnement virtuel et pip | une boîte à outils par projet | installer `rich` et colorer un texte | créer l'environnement du cours et y installer `numpy` |
| 2 | NumPy : calculer sans boucle | un calcul sur tout un tableau à la fois | une liste de prix convertie d'un coup | quatre élèves fictifs, trois épreuves : la moyenne de chacun, puis celle de chaque épreuve |
| 3 | pandas : charger un CSV ou un fichier Excel | un tableau que l'on interroge | dix jours de températures | charger le fichier Excel, puis ne garder que les jours au-dessus de 20 °C |
| 4 | Nettoyer des données | valeurs manquantes, doublons, mauvais types | une température absente | remettre d'aplomb un tableau abîmé et dire ce qui a été corrigé |
| 5 | Regrouper et résumer | un résultat par groupe | les ventes par magasin | la réussite moyenne par matière, de la plus basse à la plus haute |
| 6 | Matplotlib : un graphique par question | la forme dépend de la question | la courbe des températures | des barres pour comparer, une courbe pour une évolution, avec titre et axes |
| 7 | SciPy : deux mesures sont-elles liées ? | une droite, et ce qu'elle ne prouve pas | la taille et la pointure | temps de révision et score : tracer la droite et dire si elle convient |
| 8 | Mini-projet : ce que disent les chiffres | tout le module | | |

**Pièges à surveiller :** installer hors de l'environnement, une valeur manquante comptée comme un zéro, une moyenne qui cache deux groupes, un axe qui ne part pas de zéro sans le dire, deux mesures liées prises pour une cause.

**Mini-projet — Ce que disent les chiffres :** des résultats de quiz fictifs, moitié dans un CSV, moitié dans un fichier Excel. Les charger, les nettoyer, puis répondre à trois questions par trois graphiques : qu'est-ce qui progresse, qu'est-ce qui bloque, le temps de révision compte-t-il ? Une page finale dit ce que les chiffres montrent et ce qu'ils ne montrent pas.

**Validation :** recevoir un tableau jamais vu, trouver ses défauts et en tirer un graphique que quelqu'un d'autre comprend seul.

---

## Module 7 — Internet et réseau

**But :** aller chercher des informations et faire parler des programmes entre eux.

**En pratique :** `requests`, `beautifulsoup4` et `aiosmtpd` s'installent dans l'environnement du cours. Services d'essai gratuits et sans clé : Open-Meteo pour la météo, OpenHolidays pour les congés. Pour l'e-mail, `python -m aiosmtpd -n` affiche les messages reçus sans rien envoyer.

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Interroger une API | demander des données à un service web | une réponse JSON lue clé par clé | la température actuelle à Genève, en une ligne |
| 2 | Quand le service ne répond pas | un délai maximal et un code de réponse | une adresse fausse et son code 404 | le programme de la météo explique la panne au lieu de planter |
| 3 | Lire une page HTML | retrouver une information par sa balise | les titres d'une page enregistrée | un tableau HTML enregistré, transformé en liste de fiches |
| 4 | Envoyer un e-mail | composer un message et le confier à un serveur | un message d'une ligne | envoyer la fiche d'exercices en pièce jointe au serveur d'essai |
| 5 | Un serveur et son client | deux programmes se parlent par une socket | un serveur qui donne l'heure | un serveur qui renvoie en majuscules ce que le client écrit |
| 6 | Plusieurs choses à la fois : les threads | des tâches qui avancent ensemble, un verrou pour ce qu'elles partagent | deux minuteurs en même temps | la météo de trois villes demandée en même temps, et le temps gagné |
| 7 | Mini-projet : le tableau de bord du matin | tout le module | | |

**Pièges à surveiller :** un appel sans délai maximal, un mot de passe ou une clé dans le code, croire qu'un `recv` rend toujours un message entier, deux threads qui modifient la même variable sans verrou, prendre sur un site ce qu'il interdit.

**Mini-projet — Le tableau de bord du matin :** un seul programme réunit la météo du jour, le prochain congé et les échéances de la semaine, lues dans un fichier CSV. Les services sont interrogés en même temps ; si l'un est en panne, le reste s'affiche quand même. Le résumé part ensuite par e-mail vers le serveur d'essai. Extensions : un petit serveur qui le donne aux autres ordinateurs de la maison, un conseil selon la météo.

**Validation :** ajouter une information venue d'un service jamais utilisé, d'après sa documentation.

---

## Module 8 — Une application web et sa base

**But :** créer un petit site qui garde ses données.

**Point de départ :** les exercices construisent la même bibliothèque, d'abord la base, puis les pages. `sqlite3` est déjà installé ; `flask` s'ajoute à l'environnement du cours. Le HTML utile s'explique au passage.

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Une table et ses lignes | des colonnes choisies une fois, une ligne par élément | une table de films | une table `livres` (titre, auteur) et trois livres |
| 2 | Chercher et trier | `SELECT`, `WHERE`, `ORDER BY` | les films sortis après 2000 | les livres d'un auteur, par ordre alphabétique |
| 3 | Une valeur tapée par quelqu'un | `?` garde la valeur hors de la requête | un titre qui contient une apostrophe | chercher le titre saisi, « L'Étranger » compris |
| 4 | Modifier et supprimer | `UPDATE` et `DELETE`, toujours avec `WHERE` | corriger l'année d'un film | corriger un auteur, supprimer un livre : il en reste deux |
| 5 | Relier deux tables | un numéro mène à une ligne d'une autre table, avec `JOIN` | les films et leur réalisateur | les prêts : le titre du livre et le prénom, puis le nombre de prêts par personne |
| 6 | De SQLite à MySQL | le même SQL, sur un serveur avec un compte | la même table sur les deux | adapter la connexion de la bibliothèque, et ses `?` en `%s` |
| 7 | Python sur un serveur web | une adresse appelle une fonction | une page qui dit bonjour | deux adresses : l'accueil et le nombre de livres |
| 8 | Un modèle de page | le HTML d'un côté, les données de l'autre | une liste de courses dans une page | les livres de la base, une ligne par livre |
| 9 | Un formulaire vérifié | recevoir ce qu'une personne envoie, sans lui faire confiance | un champ « prénom » laissé vide | ajouter un livre depuis la page ; un titre vide est refusé |
| 10 | Mini-projet : qui a emprunté quoi ? | tout le module | | |

**À savoir :** le CGI d'hier lançait un script à chaque visite ; son module `cgi` a quitté Python 3.13. La leçon 7 en explique l'idée, puis fait la même chose avec Flask. La leçon 6 demande un serveur MySQL d'essai ; sans lui, on adapte le code et on lit les erreurs types.

**Pièges à surveiller :** une requête construite avec une f-string, `UPDATE` ou `DELETE` sans `WHERE`, oublier `commit`, recréer la table à chaque lancement, un serveur d'essai ouvert à tout le réseau.

**Mini-projet — Qui a emprunté quoi ? :** le site d'une petite bibliothèque : ajouter un livre, le prêter, le rendre, chercher un titre, voir les prêts de plus de trois semaines. Trois tables : livres, personnes, prêts. Des prénoms inventés, jamais de vraies données d'élèves. Extensions : importer les livres d'un CSV, les cinq livres les plus empruntés.

**Validation :** ajouter une information à la base, comme l'état d'un livre, et l'afficher dans la page sans rien casser.

---

## Module 9 — Un programme pour les autres

**But :** reprendre, documenter et livrer un programme que quelqu'un d'autre utilise.

**En pratique :** sous Debian et Ubuntu, Tkinter s'installe avec le paquet `python3-tk`. PyInstaller produit un programme pour le système où il tourne.

| # | Leçon | Le concept | Exemple du cours | Exercice type |
|---|---|---|---|---|
| 1 | Une première fenêtre | des éléments posés dans une grille, avec Tkinter | une fenêtre, un texte, un bouton | un convertisseur : un champ, un bouton, le résultat |
| 2 | Une fenêtre qui réagit | un événement appelle une fonction | un bouton qui compte les clics | une question du quiz en fenêtre : quatre boutons et un score à jour |
| 3 | Reprendre le code d'un autre | comprendre et protéger avant de modifier | un script de 40 lignes sans fonctions | corriger un bug et ajouter une option sans casser le reste |
| 4 | Relier Python à C et à Java | lancer un autre programme, appeler un autre langage | lire la réponse de `git --version` | appeler une fonction C, puis lire le résultat d'un programme Java |
| 5 | Documenter son programme | dire à quoi il sert et comment le lancer | le mode d'emploi d'une calculatrice | le mode d'emploi du partage de frais, suivi par une autre personne |
| 6 | Créer un programme d'installation | un programme qui emporte Python avec lui | un script d'une seule fenêtre | installer le quiz là où Python n'est pas installé |
| 7 | Programmer avec une IA sans perdre la main | demander précisément, relire, tester | une demande vague, puis précise | trouver l'erreur d'un code généré convaincant |
| 8 | Projet final : ton application de A à Z | tout le parcours | | |

**Pièges à surveiller :** modifier un code que l'on n'a pas compris, une fenêtre figée par un long calcul, un chemin de fichier qui n'existe que chez soi, un mode d'emploi jamais essayé, accepter un code généré sans le tester.

**Projet final — Ton application de A à Z :** vingt QCM sur tout le parcours montrent d'abord ce qu'il reste à revoir. Puis la démarche d'un vrai projet. Spécifier : pour qui, pour quoi, ce qu'elle ne fera pas. Analyser : les données, les écrans, les fichiers du programme. Développer : une version minimale qui marche du début à la fin, puis une amélioration à la fois, vérifiée. Distribuer : un programme d'installation et son mode d'emploi. Trois idées : le partage de frais dans une page web ou une fenêtre ; une banque d'exercices avec recherche et fiches à imprimer ; un suivi de lectures, de plantes ou d'entraînements. Aucune donnée réelle d'élève, aucun secret dans le code.

| Critère | Attendu |
|---|---|
| Utile | Le scénario principal marche du début à la fin. |
| Compris | J'explique une fonction prise au hasard et je la modifie en direct. |
| Solide | Une saisie fausse ou un fichier absent ne fait rien planter. |
| Partageable | Une autre personne l'installe et le lance en suivant le mode d'emploi. |

---

## 3. Où se trouve chaque point des programmes IFAGE

Ce parcours reprend **toutes les rubriques** des deux descriptifs officiels, relus le 1er janvier 2027. Il ne délivre pas leur certificat et ne reproduit pas leurs supports.

| Niveau 1 | Leçons |
|---|---|
| Types de variables et opérateurs de base | 0.1, 0.2 |
| Comparaisons et boucles | 0.2, 0.3, 0.4, 0.6, 1.6 |
| Chaînes de caractères, listes, tuples, dictionnaires | 0.5, 0.7, 1.1, 1.2, 1.5 |
| Fonctions de date et d'heure | 3.7 |
| Utilisation des librairies et création de fonctions | 0.8, 0.9, 2.2, 6.1 |
| Création de modules | 2.8 |
| Gestion des fichiers et des exceptions | 0.10, 3.1, 3.2, 3.3, 3.10 |
| Création de classes et gestion des objets | 4.1, 4.2, 4.3, 4.4 |
| Expressions régulières | 3.8, 3.9 |
| Programmation CGI : Python sur un serveur web | 8.7, 8.8, 8.9 |
| Accès à une base de données, exemple avec MySQL | 8.1 à 8.6 |
| Programmation réseau : serveur et client par sockets | 7.5 |
| Envoi de messages | 7.4 |
| Programmation concurrente | 7.6 |
| Traitement XML | 3.6 |
| Interface graphique avec Tkinter | 9.1, 9.2 |
| Maintenir et faire évoluer du code existant | 2.4, 2.6, 9.3 |
| Intégrer des modules écrits en Java, C ou C++ | 9.4 |

| Niveau 2 | Leçons |
|---|---|
| Organisation modulaire des fichiers d'un programme | 2.4, 2.8 |
| Fonctions : paramètres, retour, fonctions récursives | 0.8, 2.2, 2.3, 2.7 |
| Listes, ensembles, dictionnaires, tuples | 1.1, 1.2, 1.3, 1.5, 1.7, 5.1 |
| Classes, instances, attributs, propriétés, encapsulation | 4.1, 4.3, 4.4 |
| Héritage simple et multiple, polymorphisme | 4.5, 4.6, 4.7 |
| Redéfinition des opérations et des fonctions | 4.2, 4.8 |
| Expressions lambda ; map, reduce, filter | 5.2, 5.3 |
| Gestion des exceptions | 3.2, 3.3 |
| Sources de données : fichiers, CSV, Excel, base de données, internet (JSON, XML, HTML) | 3.1, 3.4, 3.5, 3.6, 6.3, 7.1, 7.3, 8.2 |
| Expressions régulières | 3.8, 3.9 |
| Librairies matplotlib, scipy et numpy | 6.2, 6.6, 6.7 |
| Transformation et visualisation des données | 6.4, 6.5, 6.6 |
| Fonctions imbriquées, décorateurs, générateurs | 5.4, 5.5, 5.6 |
| Création de programmes d'installation | 9.6 |
| Gérer une application de A à Z | 9.3 à 9.8 |
| QCM, projet de type prototype et sa documentation | 9.5, 9.8 |

## 4. Références

- IFAGE, niveau 1 : https://www.ifage.ch/formation/tic/formations-programmation/apprenez-a-programmer-en-python/
- IFAGE, niveau 2 : https://www.ifage.ch/formation/tic/formations-programmation/programmeur-python-niveau-2/
- Le tutoriel Python : https://docs.python.org/fr/3/tutorial/ · la bibliothèque standard : https://docs.python.org/fr/3/library/
- NumPy : https://numpy.org/doc/ · pandas : https://pandas.pydata.org/docs/ · Matplotlib : https://matplotlib.org/stable/ · SciPy : https://docs.scipy.org/doc/scipy/
- Requests : https://requests.readthedocs.io/ · Flask : https://flask.palletsprojects.com/ · SQLite : https://www.sqlite.org/lang.html · PyInstaller : https://pyinstaller.org/
