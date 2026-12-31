# Parcours C++ — de la première compilation à un logiciel testé

Tu pars de zéro. Tu vas programmer un jeu de piste, analyser des relevés, trouver une sortie de labyrinthe et livrer un outil de prédiction. À chaque étape, tu devras expliquer pourquoi le programme marche et trouver un cas où il pourrait se tromper.

**Niveau :** Débutant → autonome
**Langage et outils :** C++20, éditeur et terminal, g++ ou clang++, puis CMake et CTest.

## Objectifs du cours

- Transformer un problème en exemples, puis en fonctions testables et en types qui expriment les contraintes.
- Prédire les sorties et expliquer les copies, les emprunts, les déplacements et la durée de vie des objets.
- Choisir des conteneurs et des algorithmes en fonction des opérations à effectuer et de leur coût mesuré.
- Compiler, déboguer et tester une application C++20 en plusieurs fichiers sur une machine neuve.
- Comparer une prédiction à une référence simple et expliquer les limites du modèle.
- Accepter ou refuser une contribution d’IA en s’appuyant sur le contrat, la documentation, les tests et les mesures.

## Mode d’emploi

**Aucun prérequis en programmation.** Un compilateur C++20 est nécessaire sur la machine où tu exécutes le code. Vérifie `g++ --version` ou `clang++ --version`. Pour les projets en plusieurs fichiers, vérifie aussi `cmake --version` (3.20 ou plus). Un dossier par leçon : pour repartir d’une réalisation précédente, copie tes sources dans le nouveau dossier.

**Une séance type.** Le cours vient d’abord : à quoi sert la notion, un exemple expliqué et un piège. Avant de lancer l’exemple, écris sa sortie probable. Lance-le, suis les valeurs à la main, modifie une seule chose, puis refais le geste sur un autre problème. Garde ta première hypothèse : l’écart avec le résultat est souvent le point à apprendre.

**Si tu bloques**, note l’entrée, le résultat attendu, le résultat obtenu et le premier endroit où ils divergent. Demande un indice, puis un exemple analogue si nécessaire. Après correction, change les données et refais l’exercice sans modèle. Un programme qui compile peut encore avoir tort.

**Rythme.** 20 à 35 min par leçon, 20 à 30 min de récapitulatif, 45 à 90 min pour chaque projet, fractionnables. Le récapitulatif commence par une fiche courte. Ferme-la et réponds à une question par leçon du module : QCM à justifier, trace à prédire, erreur à réparer ou petit programme à écrire. Pour revenir sur les points fragiles plus tard, utilise les révisions à la demande.

**Passage au module suivant.** Le projet fonctionne sur un cas ordinaire, une limite et un cas inédit. Tu peux expliquer une décision, reproduire le test qui aurait attrapé ta dernière erreur et modifier la règle sans recopier la solution. Sinon, retravaille ce geste précis avant de poursuivre.

## Sommaire

| Étape | Modules | Ce que tu pourras faire seul |
|---|---|---|
| Premiers programmes | 0 à 3 | Passer d’une règle écrite à une fonction dont tu vérifies les résultats. |
| Données | 4 à 7 | Lire, filtrer et classer des données en signalant les lignes fausses. |
| Modèle mémoire | 8 à 10 | Concevoir un type et dire qui possède chaque ressource. |
| Atelier logiciel | 11 à 13 | Construire, tester, diagnostiquer et choisir un algorithme. |
| C++ avancé | 14 à 17 | Généraliser une solution, la mesurer et répartir du travail sans course de données. |
| C++ à l’ère de l’IA | 18 à 20 | Faire une inférence, auditer une proposition et livrer un outil reproductible. |

## Module 0 — Du fichier source au premier programme

Un fichier texte décrit le programme. Le compilateur traduit le code, l’éditeur de liens assemble les morceaux et le système lance l’exécutable. Changer le texte ne change pas le binaire déjà construit.

### Leçon 1 — Faire parler le terminal

- Objectif : repérer l’entrée `main`, les instructions et la sortie `std::cout`.
- Objectif : prédire les lignes affichées, puis déplacer un saut de ligne.

```cpp
#include <iostream>

int main() {
    std::cout << "Quai " << 3 << '\n';
    std::cout << "Depart\n";
}
```

`<iostream>` fournit les flux. `<<` envoie chaque valeur à la suite ; `'\n'` passe à la ligne. Les guillemets délimitent le texte, ils ne s’affichent pas.

### Leçon 2 — Compiler, puis exécuter

- Objectif : enregistrer `exercice.cpp` et reconnaître la commande de « Run local ».
- Objectif : distinguer le fichier source de l’exécutable en modifiant « Quai » sans recompiler.

Dans le dossier de la leçon : `g++ -std=c++20 -Wall -Wextra -Wpedantic exercice.cpp -o quai`, puis `./quai` si la compilation réussit (`.\quai.exe` sous Windows). `clang++` peut remplacer `g++`. Les options `-W…` activent des avertissements.

### Leçon 3 — Lire un diagnostic

- Objectif : retrouver fichier, ligne et colonne dans la première erreur utile.
- Objectif : retirer un point-virgule, corriger la cause et vérifier que les erreurs suivantes disparaissent.

La flèche indique où la lecture bloque. Regarde aussi la ligne précédente. Un programme compilé qui écrit le mauvais quai a une erreur de logique.

### Récapitulatif : le trajet du code

- Objectif : remettre dans l’ordre édition, compilation, édition de liens et exécution.
- Objectif : expliquer une ancienne sortie après une compilation ratée.

### Mini-projet : le panneau de départ

- Objectif : afficher sur trois lignes une destination, un quai et une heure avec un seul `main`.
- Objectif : comparer caractère par caractère à une maquette, puis déplacer le quai sans changer l’heure.

Maquette : `Geneve`, `Quai 4`, `08:05`. Défi : obtenir exactement la même sortie avec une seule instruction d’affichage.

## Module 1 — Valeurs, types et calculs

Une variable a un type et une valeur. Le type détermine les opérations possibles et la façon de les calculer. La variable qui reçoit le résultat intervient parfois trop tard.

### Leçon 1 — Donner un nom à une valeur

- Objectif : initialiser un `int`, un `double`, un `bool` et un `char` avec des accolades.
- Objectif : distinguer initialisation, réaffectation et constante en faisant évoluer un compteur de places.

Avec `int seats{8}; const int sold{3}; seats -= sold;`, que vaut `seats` ? Pourquoi refuser `int n{2.5};` plutôt que perdre la fraction en silence ?

### Leçon 2 — Partager sans perdre le reste

- Objectif : prévoir le type déduit par `auto` et le résultat de `/` et `%` sur des entiers positifs.
- Objectif : convertir un opérande avant la division pour obtenir une moyenne décimale.

```cpp
#include <iostream>
int main() {
    const int n{17};
    std::cout << n / 5 << ' ' << n % 5 << ' ' << n / 5.0 << '\n';
}
```

`double x = 17 / 5;` stocke 3. La partie décimale a déjà disparu. Essaie `static_cast<double>(n) / 5`.

### Leçon 3 — Lire une valeur au clavier

- Objectif : extraire deux entiers avec `std::cin` et vérifier la réussite de la lecture.
- Objectif : prédire le comportement sur `12 4`, `12 chat` et une entrée interrompue.

Patron à lire : `int a{}, b{}; if (!(std::cin >> a >> b)) return 1;`. Un code de retour non nul signale ici un échec. Les conditions seront détaillées ensuite.

### Leçon 4 — Choisir une unité

- Objectif : représenter un montant en centimes et justifier le choix face aux arrondis binaires.
- Objectif : borner un calcul avant de multiplier pour éviter un dépassement d’entier signé.

Exercice : pour 1 à 100 articles à 125 centimes, écris les bornes du total avant le calcul.

### Récapitulatif : où passe la fraction ?

- Objectif : expliquer `7 / 2`, `7 % 2` et `7 / 2.0` sans exécuter.
- Objectif : distinguer un refus de compilation d’un calcul faux mais accepté.

### Mini-projet : le partage de caisse

- Objectif : répartir 0 à 30 000 centimes entre trois personnes en conservant chaque centime.
- Objectif : vérifier que trois parts identiques plus le reste redonnent le total.

Pour 1 001 : trois parts de 333 et 2 à attribuer. Essaie aussi 0, 2 et 999.

## Module 2 — Décisions, boucles et fin de saisie

Une condition choisit un chemin. Une boucle répète une action tant qu’une condition reste vraie. Pour raisonner sur sa fin, cherche ce qui change à chaque tour.

### Leçon 1 — Écrire des frontières sans trou

- Objectif : traduire une règle en `if`, `else if`, `else` avec `==`, `<` et `>=`.
- Objectif : tester juste avant, sur et après un seuil en classant les âges 5, 6, 15 et 16.

Gratuit avant 6 ans, réduit de 6 à 15 inclus, plein tarif ensuite. Que ferait une seconde condition indépendante au lieu de `else if` ?

### Leçon 2 — Combiner des conditions

- Objectif : décrire `!`, `&&`, `||` et l’arrêt dès que le résultat est connu.
- Objectif : protéger une division par un test du diviseur placé en premier.

Sur des entiers positifs ou nuls, compare `d != 0 && n % d == 0` à la même expression inversée. Explique le danger sans exécuter la version incorrecte.

### Leçon 3 — Répéter un nombre connu de fois

- Objectif : tracer initialisation, condition et incrément d’une boucle `for`.
- Objectif : corriger une itération de trop en imprimant exactement les tickets 1 à 5.

Essaie aussi zéro ticket. Dessine deux colonnes : valeur testée et valeur imprimée.

### Leçon 4 — Attendre une réponse

- Objectif : faire dépendre un `while` de la lecture réussie et d’une valeur d’arrêt.
- Objectif : conserver un compteur et une somme sans compter la sentinelle.

```cpp
#include <iostream>
int main() {
    int n{}, count{};
    while (std::cin >> n && n != -1) {
        ++count;
    }
    std::cout << count << '\n';
}
```

Compare `4 0 -1`, `-1` et `4 x`. Dans quel cas le flux est-il en échec ?

### Récapitulatif : prévoir la dernière itération

- Objectif : décrire la dernière condition vraie et la première fausse.
- Objectif : réparer une moyenne sur zéro mesure sans perdre la partie décimale.

### Mini-projet : la chasse à la balise

- Objectif : faire deviner une position fixe de 1 à 100 en sept essais au plus avec les indices « plus haut » et « plus bas ».
- Objectif : arrêter dès la réussite ou l’échec de lecture et distinguer victoire et épuisement des essais.

Position 73. Vérifie une victoire au premier puis au septième essai, sept échecs et une lettre. Bonus : trouver une stratégie qui garantit la victoire.

## Module 3 — Fonctions, contrats et premiers tests

Une fonction donne un nom à une transformation. Son contrat dit quelles entrées elle accepte et ce qu’elle garantit. Séparer le calcul du dialogue permet de tester sans retaper de données.

### Leçon 1 — Suivre un appel

- Objectif : repérer type de retour, nom, paramètres et arguments.
- Objectif : tracer les valeurs locales de deux appels et retrouver où reprend l’exécution après `return`.

```cpp
#include <cassert>
int price(int minutes) {
    return (minutes + 14) / 15;
}
int main() {
    assert(price(0) == 0);
    assert(price(15) == 1);
    assert(price(16) == 2);
}
```

Une unité par quart d’heure commencé, durée entre 0 et 1 440. Pourquoi ajouter 14 et non 15 ? Un test réussi ici ne produit aucun texte.

### Leçon 2 — Une responsabilité par fonction

- Objectif : isoler une fonction de calcul sans lecture ni affichage.
- Objectif : choisir entre une valeur de retour et `void` en séparant tarif et impression d’un reçu.

Un paramètre entier passé par valeur est une copie. Modifie-le dans la fonction : la durée chez l’appelant change-t-elle ?

### Leçon 3 — Portée et déclarations

- Objectif : délimiter la portée d’un nom et repérer une variable locale qui en masque une autre.
- Objectif : annoncer une fonction avant `main`, la définir après et reconnaître une définition manquante à l’édition de liens.

### Leçon 4 — Faire échouer un test utile

- Objectif : déduire des cas de test à partir du contrat, indépendamment de la formule.
- Objectif : remplacer 14 par 15, nommer le premier cas cassé et revenir au calcul correct.

`assert` peut être désactivé par `NDEBUG`. Garde les actions et la validation des entrées hors de l’assertion.

### Récapitulatif : raisonner sans clavier

- Objectif : dessiner les variables de l’appelant et de la fonction appelée.
- Objectif : trouver le plus petit test qui distingue deux formules de division entière.

### Mini-projet : le parking de nuit

- Objectif : facturer chaque quart d’heure commencé à 50 centimes, avec un plafond de 800 par séjour.
- Objectif : rejeter hors de la fonction les durées hors de 0 à 1 440 et tester le calcul seul.

Cas à expliquer : 0 → 0, 1 → 50, 15 → 50, 16 → 100, 226 → 800, 241 → 800. Change le plafond et prévois quels tests doivent évoluer.

## Module 4 — Du texte aux collections

Une chaîne contient une suite de caractères ; un vecteur, une suite de valeurs d’un même type. La taille compte les éléments, l’indice les désigne à partir de zéro.

### Leçon 1 — Lire une phrase entière

- Objectif : construire et comparer des `std::string` avec `<string>`.
- Objectif : distinguer `>>` de `std::getline` sur « Mont Blanc » et une ligne vide.

Après une lecture numérique, le saut de ligne peut rester à lire. Privilégie ici une ligne entière dès le départ. En UTF-8, `size()` compte des octets, pas forcément les lettres perçues.

### Leçon 2 — Choisir une taille fixe ou variable

- Objectif : utiliser `std::array<int, 7>` pour une semaine et `std::vector<int>` pour un relevé ouvert.
- Objectif : prédire `size()` et `empty()` après plusieurs `push_back`.

`std::vector<int> a(3)` contient trois zéros, `std::vector<int> b{3}` un seul entier. Dessine les cases.

### Leçon 3 — Parcourir sans déborder

- Objectif : choisir une boucle par plage pour les valeurs et un indice pour les positions.
- Objectif : justifier la borne stricte `i < v.size()` et utiliser `at` sur une position vérifiée.

`at` signale un dépassement par une exception. En C++20, sortir des limites avec `[]` n’a pas de résultat garanti. Sur une collection vide, aucun premier élément n’existe.

### Leçon 4 — Garder une information en parcourant

- Objectif : calculer à la main l’état après chaque valeur d’un relevé.
- Objectif : distinguer longueur de la série en cours et meilleur score.

```cpp
#include <iostream>
#include <vector>
int main() {
    int streak{}, best{};
    for (int x : std::vector<int>{1, 1, 0, 1}) {
        if (x == 1) ++streak;
        else streak = 0;
        if (streak > best) best = streak;
    }
    std::cout << best << '\n';
}
```

### Récapitulatif : cases et positions

- Objectif : expliquer pourquoi le dernier indice valide n’est pas la taille.
- Objectif : retrouver le test oublié quand la meilleure série finit avec le dernier élément.

### Mini-projet : le carnet de randonnée

- Objectif : compter les jours avec au moins 5 km et la plus longue série de ces jours.
- Objectif : donner le premier jour de la meilleure série en cas d’égalité ou indiquer « aucune ».

Distances `5 7 0 8 5` : quatre jours, série de deux à partir du jour 1. Vérifie aussi le carnet vide.

## Module 5 — Regrouper des données et les passer aux fonctions

Un relevé associe un lieu, une valeur et un état. Un seul objet voyage entre les fonctions : on ne risque plus de désaligner trois listes.

### Leçon 1 — Décrire un relevé avec struct

- Objectif : définir un `struct Reading` avec un nom et un entier, puis initialiser ses membres.
- Objectif : parcourir un `std::vector<Reading>` et accéder à un champ avec `.`.

Deux relevés peuvent avoir le même nom. Dessine leurs champs avant et après la copie de l’un d’eux.

### Leçon 2 — Nommer les états possibles

- Objectif : remplacer des codes numériques par un `enum class` à trois états.
- Objectif : traiter chaque état dans un `switch` sans tomber involontairement dans le cas suivant.

Capteur actif, en panne ou en maintenance : seul le premier contribue au bilan.

### Leçon 3 — Valeur, référence ou référence constante

- Objectif : prédire ce que voit l’appelant après un passage par valeur ou par `T&`.
- Objectif : passer une grande collection en lecture seule par `const T&` et modifier une série avec `auto&`.

```cpp
#include <cassert>
#include <vector>
void calibrate(std::vector<int>& values) {
    for (auto& x : values) x += 2;
}
int main() {
    std::vector<int> v{1, 4};
    calibrate(v);
    assert(v.at(1) == 6);
}
```

Remplace `auto&` par `auto`. Quelle copie reçoit le décalage ?

### Leçon 4 — Exprimer une absence

- Objectif : distinguer une mesure de zéro d’un résultat absent avec `std::optional<int>`.
- Objectif : renvoyer `std::nullopt` si aucun capteur n’est actif et vérifier la présence avant `*result`.

### Récapitulatif : qui change quoi ?

- Objectif : choisir la signature d’une fonction qui consulte, transforme ou corrige un relevé.
- Objectif : tracer une boucle sur une collection vide puis sur un unique zéro.

### Mini-projet : le refuge le plus froid

- Objectif : renvoyer par valeur le premier relevé actif de température minimale, sans modifier la liste.
- Objectif : tester une égalité, des températures négatives et l’absence de candidat.

`A:0 actif, B:-8 panne, C:-2 actif, D:-2 actif` donne C. Inverse C et D et justifie le nouveau résultat.

## Module 6 — Fichiers, flux et erreurs utiles

Une ligne mal formée ne doit pas devenir une fausse mesure. Sépare l’accès au fichier, la compréhension d’une ligne et le calcul : chaque étape peut échouer pour une raison différente.

### Leçon 1 — Ouvrir un fichier et lire jusqu’à la fin

- Objectif : contrôler l’ouverture d’un `std::ifstream` et lire avec `while (std::getline(in, line))`.
- Objectif : distinguer un fichier absent, un fichier vide et une dernière ligne sans saut final.

Prépare `trips.txt` avec `A 8` puis `B 0`. Pourquoi tester `eof()` avant la lecture peut-il conduire à un tour inutile ?

### Leçon 2 — Valider toute la ligne

- Objectif : analyser une ligne en mémoire avec `std::istringstream` et rejeter un champ inattendu.
- Objectif : tester le format, puis le domaine de la valeur, sans toucher au fichier.

```cpp
#include <sstream>
#include <string>
#include <cassert>
bool valid(const std::string& line) {
    std::istringstream in{line};
    std::string name, extra;
    int minutes{};
    return (in >> name >> minutes) && !(in >> extra)
        && minutes >= 0 && minutes <= 1440;
}
int main() {
    assert(valid("A 0  "));
    assert(!valid("A 12x"));
}
```

### Leçon 3 — Préserver le résultat et le diagnostic

- Objectif : écrire un bilan dans un nouveau fichier avec `std::ofstream` et contrôler le flux après fermeture.
- Objectif : séparer les données du diagnostic avec `std::cout` et `std::cerr`, numéro de ligne compris.

### Leçon 4 — Choisir une politique d’erreur

- Objectif : distinguer absence normale, ligne invalide récupérable et échec qui interdit de continuer.
- Objectif : suivre une exception `std::runtime_error` jusqu’au `catch` par référence constante à la frontière du programme.

### Récapitulatif : une erreur, une cause

- Objectif : donner le résultat attendu pour `A 0`, `A -1`, `A 2 3` et une ligne blanche.
- Objectif : expliquer pourquoi retourner zéro pour chaque échec fausse une moyenne.

### Mini-projet : la douane des relevés

- Objectif : lire des paires nom-durée, exporter les lignes valides et signaler les rejets sans écraser l’original.
- Objectif : vérifier le bilan et renvoyer un code non nul en cas d’erreur de fichier.

`A 9`, `B ?`, `C 0`, `D 8min` : deux reçues, deux refusées (2 et 4), neuf minutes au total.

## Module 7 — Rechercher, filtrer et classer avec la bibliothèque standard

Avant d’écrire une boucle, nomme l’opération. Un algorithme décrit le travail ; le conteneur organise les données. Un classement reproductible exige une règle pour les ex æquo.

### Leçon 1 — Compter par clé

- Objectif : distinguer un `std::set` de noms uniques d’une `std::map` de compteurs ordonnés.
- Objectif : expliquer pourquoi `counts[key]` peut insérer une entrée et utiliser `contains` pour consulter.

Sur `bus tram bus`, compte les trajets. Vérifie que demander si « vélo » existe ne change pas la taille.

### Leçon 2 — Chercher avec des itérateurs

- Objectif : dessiner l’intervalle `[begin, end)` et reconnaître l’itérateur de fin.
- Objectif : vérifier le retour de `std::ranges::find` avant de lire l’élément trouvé.

Cherche un élément au début, à la fin, puis absent. Que valent `begin()` et `end()` à vide ?

### Leçon 3 — Passer un critère en paramètre

- Objectif : écrire un prédicat lambda et capturer un seuil par valeur.
- Objectif : remplacer une boucle de comptage par `std::ranges::count_if` et comparer les résultats.

### Leçon 4 — Ordonner et filtrer

- Objectif : fournir à `std::ranges::sort` un ordre strict, y compris sur deux valeurs égales.
- Objectif : distinguer le tri qui modifie la collection d’une vue `std::views::filter` évaluée au parcours.

```cpp
#include <algorithm>
#include <iostream>
#include <ranges>
#include <vector>
int main() {
    std::vector<int> v{4, 1, 4, 2};
    std::ranges::sort(v);
    for (int n : v | std::views::filter([](int x) { return x > 1; }))
        std::cout << n << '\n';
}
```

### Récapitulatif : comparer deux solutions

- Objectif : expliquer pourquoi `a <= b` ne définit pas l’ordre strict attendu par le tri.
- Objectif : retrouver les conditions de lecture d’un résultat absent ou d’un itérateur de fin.

### Mini-projet : le podium des lignes de bus

- Objectif : compter les passages par ligne et classer par effectif décroissant puis nom croissant.
- Objectif : afficher au plus trois lignes, avec un résultat déterministe même en cas d’égalité.

`B A B C A D` donne `A 2`, `B 2`, `C 1`. Vérifie la liste vide, une seule ligne et l’ordre d’entrée inversé.

## Module 8 — Classes : maintenir une règle vraie

Un compte de trajets ne doit jamais passer sous zéro. Si n’importe quel appelant peut écrire dans le solde, chacun doit se rappeler la règle. Un type peut la garantir pour tous.

### Leçon 1 — Définir un invariant

- Objectif : formuler une règle vraie à la construction et après chaque opération publique.
- Objectif : choisir entre un agrégat de données et une classe à état privé.

Quelle différence entre une position sur un plan et une réservation dont la quantité ne doit pas dépasser la capacité ? En C++, `struct` et `class` diffèrent notamment par l’accès par défaut.

### Leçon 2 — Construire un objet valide

- Objectif : initialiser les membres dans un constructeur et expliquer leur ordre d’initialisation.
- Objectif : refuser un état initial invalide et justifier l’usage de `explicit`.

```cpp
#include <cassert>
#include <stdexcept>
class Pass {
    int balance;
public:
    explicit Pass(int n) : balance{n} {
        if (n < 0) throw std::invalid_argument{"negative balance"};
    }
    int left() const { return balance; }
    bool ride() {
        if (balance == 0) return false;
        --balance;
        return true;
    }
};
int main() {
    Pass p{1};
    const bool a = p.ride(), b = p.ride();
    assert(a && !b && p.left() == 0);
}
```

### Leçon 3 — Interroger ou agir

- Objectif : reconnaître les méthodes appelables sur un objet `const`.
- Objectif : vérifier qu’une opération refusée laisse l’état intact.

### Leçon 4 — Composer des objets

- Objectif : représenter un groupe qui contient plusieurs cartes sans exposer son stockage.
- Objectif : montrer que copier un groupe de valeurs permet deux simulations indépendantes.

### Récapitulatif : qui défend la règle ?

- Objectif : trouver un enchaînement d’appels qui mettrait en défaut une classe mal protégée.
- Objectif : expliquer le rôle différent de `const` sur une méthode et sur un paramètre.

### Mini-projet : la billetterie du théâtre

- Objectif : fournir réservation et annulation par quantités strictement positives dans une salle de capacité fixe.
- Objectif : prouver par des tests que le nombre de places libres reste entre zéro et la capacité.

Sur 8 places : réserver 6, refuser 3, annuler 2, refuser 9 annulations. Il reste 4 places.

## Module 9 — Adresses, emprunts et durée de vie

Un objet existe pendant une durée précise. Une référence, un pointeur ou une vue peuvent donner accès à cet objet sans le maintenir en vie. Dessine une flèche vers le propriétaire et barre-la dès que l’accès cesse d’être valide.

### Leçon 1 — Adresse et indirection

- Objectif : expliquer `&x`, `*p` et `nullptr` sur un entier local vivant.
- Objectif : choisir une référence pour un emprunt obligatoire et un pointeur pour un emprunt éventuellement absent.

Dans `int x{4}; int* p{&x}; *p = 9;`, quel objet change ? Compare `const int*` et `int* const`. Ne déréférence jamais un pointeur nul.

### Leçon 2 — Repérer une référence pendante

- Objectif : dessiner les durées de vie automatique, statique et dynamique sur trois exemples.
- Objectif : remplacer le retour d’une référence vers une variable locale par un retour par valeur.

`const std::string& bad() { std::string s{"hi"}; return s; }` : le problème existe même si un essai semble fonctionner. Analyse cet extrait sur papier.

### Leçon 3 — Emprunter une séquence

- Objectif : donner une tranche de tableau ou de vecteur à `std::span<const int>`.
- Objectif : comparer une copie de chaîne à un `std::string_view` sur des caractères encore vivants.

```cpp
#include <cassert>
#include <span>
int sum(std::span<const int> v) {
    int total{};
    for (int x : v) total += x;
    return total;
}
int main() {
    int data[]{3, 5, 7};
    assert(sum(std::span{data}.first(2)) == 8);
}
```

### Leçon 4 — Quand un vecteur déménage

- Objectif : distinguer taille et capacité et expliquer l’invalidation des emprunts après réallocation.
- Objectif : retrouver un élément par indice après un ajout plutôt que réutiliser une ancienne adresse.

### Récapitulatif : à qui appartient la donnée ?

- Objectif : repérer une vue sur un temporaire et proposer une valeur propriétaire.
- Objectif : expliquer pourquoi `reserve(10)` ne donne pas dix éléments accessibles.

### Mini-projet : la loupe sur les mesures

- Objectif : sommer une fenêtre validée sans copier le relevé et sans conserver de vue.
- Objectif : contrôler le début avant de comparer la longueur à la taille restante.

Sur `3 5 7`, début 1, longueur 2 → 12 ; 3 et 0 → 0 ; 2 et 2 → refus.

## Module 10 — Ressources, copies et déplacements

RAII associe une ressource à la durée de vie d’un objet. Quand le propriétaire est détruit, il libère la ressource, y compris lors d’un retour anticipé ou de la remontée d’une exception.

### Leçon 1 — Suivre la destruction

- Objectif : dessiner l’ordre inverse de destruction de deux objets locaux construits dans le même bloc.
- Objectif : expliquer pourquoi un flux de fichier local n’a pas besoin d’un nettoyage manuel sur chaque chemin.

Comparer à une paire `new` et `delete` séparée par un retour anticipé. Lequel des deux modèles résiste à l’ajout d’une exception ?

### Leçon 2 — Laisser les membres gérer leurs ressources

- Objectif : appliquer la règle de zéro à une classe qui contient une chaîne et un vecteur.
- Objectif : distinguer les effets d’une copie indépendante et d’un transfert de propriété.

Pas de destructeur ou d’opérateur de copie écrit à la main sans besoin précis. Pour un type qui gère directement une ressource, examine ensemble destruction, copie et déplacement, en construction comme en affectation.

### Leçon 3 — Transférer un propriétaire unique

- Objectif : utiliser `std::make_unique` seulement quand la possession dynamique est utile.
- Objectif : expliquer pourquoi `std::move` autorise un déplacement sans le réaliser à lui seul.

```cpp
#include <cassert>
#include <memory>
#include <utility>
int main() {
    auto a = std::make_unique<int>(7);
    auto b = std::move(a);
    assert(!a && b && *b == 7);
}
```

Ici `a` est nul après le transfert. Ne généralise pas : une chaîne déplacée reste valide mais sa valeur n’est pas spécifiée.

### Leçon 4 — Quand partager la possession ?

- Objectif : différencier un simple observateur d’un copropriétaire `std::shared_ptr`.
- Objectif : dessiner un cycle de propriétaires et remplacer un retour par `std::weak_ptr` avec contrôle de `lock()`.

### Récapitulatif : la fin du propriétaire

- Objectif : expliquer une copie interdite et deux solutions de conception.
- Objectif : retrouver une vue pendante malgré la présence d’un pointeur intelligent.

### Mini-projet : la consigne à bagages

- Objectif : transférer un bagage unique entre deux consignes sans duplication.
- Objectif : préserver le propriétaire initial si la destination est occupée.

Vérifie transfert réussi, source vide, destination pleine et tentative vers soi-même. Justifie aussi une version par valeur.

## Module 11 — Plusieurs fichiers, CMake et tests reproductibles

Chaque `.cpp` est traduit séparément. L’en-tête annonce ce qui est utilisable ailleurs ; l’éditeur de liens rassemble les définitions. Dès ce module, « Run local » sert aux essais sur un fichier et le terminal aux constructions complètes.

### Leçon 1 — Séparer interface et implémentation

- Objectif : déclarer `int price(int);` dans `fare.h` protégé contre les inclusions multiples.
- Objectif : inclure cet en-tête dans `fare.cpp` et `main.cpp` et définir la fonction dans `fare.cpp` seulement.

Reprends le parking du module 3, tarif plafonné en centimes. Compile avec `g++ -std=c++20 main.cpp fare.cpp -o fare_app`. Retire `fare.cpp` de la commande : quel outil se plaint ? Place ensuite la fonction dans un `namespace` commun.

### Leçon 2 — Décrire des cibles

- Objectif : distinguer configuration et construction dans un dossier séparé des sources.
- Objectif : exprimer la dépendance de l’application envers la bibliothèque et son exigence C++20.

Dans `CMakeLists.txt` :

```cmake
cmake_minimum_required(VERSION 3.20)
project(Fares LANGUAGES CXX)
add_library(fare fare.cpp)
target_compile_features(fare PUBLIC cxx_std_20)
add_executable(fare_app main.cpp)
target_link_libraries(fare_app PRIVATE fare)
enable_testing()
add_executable(check_fare tests.cpp)
target_link_libraries(check_fare PRIVATE fare)
add_test(NAME boundaries COMMAND check_fare)
```

### Leçon 3 — Rendre un échec visible

- Objectif : écrire dans `tests.cpp` un `main` distinct qui renvoie un code non nul si le contrat est violé.
- Objectif : introduire une faute de seuil, observer un échec, corriger puis reconstruire.

Depuis les sources : `cmake -S . -B build`, `cmake --build build`, puis `ctest --test-dir build --output-on-failure`. Une configuration multiple demande le même choix, par exemple `--config Debug` à la construction et `-C Debug` au test.

### Récapitulatif : du texte à la cible

- Objectif : distinguer déclaration absente, définition manquante et test rouge.
- Objectif : expliquer pourquoi ajouter un second `main` à la même cible échoue.

### Mini-projet : la borne de paiement

- Objectif : livrer le tarif, une interface et des tests partageant la même bibliothèque.
- Objectif : reconstruire dans un dossier neuf puis suivre le mode d’emploi sans l’éditeur.

Vérifie 0, 15, 16 et le plafond. Livre les sources et les commandes, sans le dossier de construction.

## Module 12 — Enquêter sur un programme qui se trompe

Un échec reproductible est une expérience. Réduis l’entrée, écris le résultat attendu et cherche la première divergence. Un comportement indéfini ne promet ni erreur visible ni résultat stable.

### Leçon 1 — Réduire le cas

- Objectif : isoler dans une fonction le défaut d’un calcul de maximum.
- Objectif : produire le plus petit test qui échoue et expliquer pourquoi les essais précédents passaient.

Un maximum initialisé à zéro passe sur `2 8 1`. Essaie `-4 -2`, puis un seul élément. Que signifie le maximum du vide dans ton contrat ?

### Leçon 2 — S’arrêter avant la faute

- Objectif : compiler avec `-g -O0`, poser un point d’arrêt et examiner une variable dans un débogueur.
- Objectif : remonter la pile d’appels et distinguer valeur erronée et origine de l’erreur.

Sur le maximum, suis `best` avant puis après chaque comparaison. Note la première étape où il ne représente plus un élément déjà vu.

### Leçon 3 — Lire les outils de diagnostic

- Objectif : distinguer un accès mémoire invalide signalé par AddressSanitizer d’un dépassement signé repéré par UBSan.
- Objectif : relier un rapport à la première ligne de son propre code et réexécuter après correction.

Avec un compilateur compatible : `g++ -std=c++20 -g -O1 -fsanitize=address,undefined -fno-omit-frame-pointer exercice.cpp -o check`. Analyse sur papier « heap-use-after-free » après une réallocation. Aucune alerte ne prouve à elle seule que le code est juste.

### Leçon 4 — Tester une propriété

- Objectif : comparer une fonction à une version de référence sur de petites entrées énumérées.
- Objectif : vérifier que permuter les valeurs ne change pas le maximum et conserver le cas qui a révélé le défaut.

### Récapitulatif : choisir le bon outil

- Objectif : choisir entre avertissement, débogueur, test et diagnostic mémoire pour quatre symptômes.
- Objectif : distinguer accès invalide et calcul défini mais faux.

### Mini-projet : le bulletin météo impossible

- Objectif : réparer un maximum initialisé à zéro et une moyenne qui divise deux entiers.
- Objectif : fournir deux tests qui échouent séparément avant correction et passent ensuite.

`-5 -2` → maximum −2, moyenne −3,5. Traite aussi le vide et une mesure unique. Livre le diagnostic, la correction minimale et les résultats avant/après.

## Module 13 — Algorithmes, coût et chemins dans un graphe

Une carte se représente par des sommets et des liaisons. Avec un coût identique par étape, explorer d’abord les voisins les plus proches permet de trouver un trajet avec un minimum d’étapes.

### Leçon 1 — Compter les opérations

- Objectif : distinguer croissance constante, logarithmique, linéaire et quadratique sur des tailles doublées.
- Objectif : comparer recherche séquentielle et dichotomie en tenant compte du tri préalable.

Combien d’éléments faut-il examiner au pire pour une recherche infructueuse dans une liste de 1 024 noms ? Compare une seule requête et mille sur les mêmes données.

### Leçon 2 — Décomposer par récursion

- Objectif : écrire un cas de base et montrer que chaque appel s’en rapproche.
- Objectif : tracer les appels et les retours d’une somme récursive sur une tranche de trois valeurs.

Enlève la première valeur à chaque appel. Compare la profondeur de pile avec une boucle. Une chaîne très longue rend la récursion coûteuse.

### Leçon 3 — Explorer sans tourner en rond

- Objectif : représenter des voisins par une liste d’adjacence et comparer une pile à une file `std::queue`.
- Objectif : marquer une case dès son entrée dans la file pour éviter les doublons.

Arêtes non orientées `A-B, A-C, B-D, C-D, D-E`. Écris le contenu de la file après chaque retrait depuis A, en visitant les voisins par ordre alphabétique.

### Leçon 4 — Retrouver le chemin

- Objectif : mémoriser le prédécesseur à la première découverte et reconstruire le trajet à rebours.
- Objectif : justifier le coût en sommets et en arêtes et la limite du parcours en largeur sur un graphe pondéré.

### Récapitulatif : quelle structure choisir ?

- Objectif : distinguer trouver une sortie et trouver la plus proche.
- Objectif : expliquer pourquoi le compteur de pas n’est pas le nombre de cases visitées.

### Mini-projet : sortir du labyrinthe

- Objectif : trouver un chemin minimal sur une grille rectangulaire à quatre directions sans traverser `#`.
- Objectif : refuser les grilles incohérentes et distinguer arrivée inaccessible et distance nulle.

Grille `S..` / `##.` / `..E` : quatre pas. Remplace la ligne centrale par `###` puis teste une grille libre avec plusieurs solutions aussi courtes.

## Module 14 — Programmer pour plusieurs types

Deux fonctions se ressemblent. Leur point commun est-il un type, une opération ou seulement leur apparence ? Généralise une fois le contrat connu et garde une erreur de compilation lisible.

### Leçon 1 — De la surcharge au modèle de fonction

- Objectif : distinguer deux surcharges concrètes d’un `template` qui décrit une famille de fonctions.
- Objectif : déduire le type choisi pour deux entiers puis expliquer un conflit entre `int` et `double`.

### Leçon 2 — Exprimer les opérations nécessaires

- Objectif : limiter une fonction aux types qui possèdent les opérations attendues avec un concept C++20.
- Objectif : lire, dans un diagnostic de contrainte, le type reçu et la condition non satisfaite.

```cpp
#include <concepts>
#include <string>
template<std::totally_ordered T>
constexpr T lower(T a, T b) {
    return b < a ? b : a;
}
static_assert(lower(7, 3) == 3);
int main() {
    return lower(std::string{"a"}, std::string{"b"}) == "a" ? 0 : 1;
}
```

Cette version renvoie une valeur. Pourquoi une référence vers l’un des paramètres ne conviendrait-elle pas ? La syntaxe d’un concept ne prouve pas à elle seule les lois mathématiques.

### Leçon 3 — Vérifier dès la compilation

- Objectif : distinguer une expression constante d’un calcul effectué avec une entrée lue à l’exécution.
- Objectif : écrire un `static_assert` pour une borne et un test ordinaire pour une autre.

### Leçon 4 — Paramétrer un comportement

- Objectif : confier le choix du meilleur élément à un comparateur fourni par l’appelant.
- Objectif : définir le modèle dans un en-tête visible lors de l’instanciation et le réutiliser sur deux types.

### Récapitulatif : quelles garanties ?

- Objectif : prévoir ce qui se passe à la compilation, à l’édition de liens et à l’exécution.
- Objectif : reconnaître une abstraction qui imposerait un ordre à un type qui n’en a pas besoin.

### Mini-projet : un arbitre réutilisable

- Objectif : retourner l’indice du premier meilleur candidat ou une absence pour une liste vide.
- Objectif : sélectionner le plus petit temps puis le meilleur score avec la même fonction et deux critères.

Pour `8 5 5`, minimum à l’indice 1. Recommence avec des équipes nommées : les deux à égalité changent d’ordre d’entrée. La première doit gagner.

## Module 15 — Composition et polymorphisme

Un trajet peut coûter un forfait ou dépendre de la distance. Le calcul général reste stable ; la politique de prix varie. Le choix d’une représentation dépend du moment où l’on connaît les variantes.

### Leçon 1 — Commencer par la composition

- Objectif : séparer les données d’un trajet de la politique qui lui donne un prix.
- Objectif : passer une fonction ou une lambda à un calcul de total sans introduire de hiérarchie.

Tarif 1 : toujours 200 centimes. Tarif 2 : 100 plus 20 par kilomètre entier. Pour quelle distance sont-ils égaux ?

### Leçon 2 — Appeler une méthode virtuelle

- Objectif : déclarer une interface abstraite et redéfinir une méthode avec `override`.
- Objectif : prédire quelle implémentation est appelée via une référence à la base.

```cpp
#include <cassert>
struct Fare {
    virtual int price(int km) const = 0;
    virtual ~Fare() = default;
};
struct Metered : Fare {
    int price(int km) const override { return 100 + 20 * km; }
};
int bill(const Fare& fare) { return fare.price(8); }
int main() {
    Metered m;
    assert(bill(m) == 260);
}
```

### Leçon 3 — Conserver le type réel

- Objectif : expliquer la perte de la partie dérivée lors d’une copie vers une base concrète par valeur.
- Objectif : stocker des politiques hétérogènes par `std::unique_ptr<Fare>` et justifier le destructeur virtuel.

### Leçon 4 — Fermer la liste des variantes

- Objectif : modéliser deux tarifs connus avec `std::variant` et `std::visit`.
- Objectif : comparer le coût de modification pour ajouter un tarif ou une opération à chaque représentation.

### Récapitulatif : choisir le mécanisme le plus simple

- Objectif : relier valeur, référence et possession à trois signatures de facturation.
- Objectif : choisir entre paramètre générique, variante et interface selon le contrat.

### Mini-projet : le comparateur de mobilité

- Objectif : calculer les deux prix sur une distance entière de 0 à 100 km et présenter la meilleure offre ou l’égalité.
- Objectif : introduire un tarif plafonné sans dupliquer la lecture ni la comparaison.

Teste 0, 5 et 8 km, puis un tarif au kilomètre plafonné à 180. Explique si le polymorphisme dynamique vaut son coût dans cette version.

## Module 16 — Mesurer avant d’optimiser

Coût théorique et temps observé répondent à deux questions différentes. Supprimer une copie peut aider ; changer d’algorithme peut faire bien plus. Une comparaison n’a de sens que si les versions rendent le même service.

### Leçon 1 — Définir l’expérience

- Objectif : formuler une hypothèse réfutable et fixer les tailles, la distribution et le résultat attendu.
- Objectif : choisir une recherche linéaire ou un index en incluant son coût de construction.

Un catalogue sert une ou dix mille recherches. Compare un vecteur parcouru et un `std::unordered_map` : accès moyen rapide ne signifie pas coût constant garanti. Inclure aussi les clés absentes.

### Leçon 2 — Estimer le travail caché

- Objectif : compter les copies d’une collection passée par valeur au lieu d’une référence constante.
- Objectif : comparer les changements de capacité d’un vecteur avec et sans réservation préalable.

```cpp
#include <iostream>
#include <vector>
int main() {
    std::vector<int> data;
    int changes{};
    for (int i = 0; i < 1000; ++i) {
        const auto before = data.capacity();
        data.push_back(i);
        if (data.capacity() != before) ++changes;
    }
    std::cout << data.size() << ' ' << changes << '\n';
}
```

Ajoute `data.reserve(1000);` avant la boucle. La stratégie de croissance exacte dépend de l’implémentation.

### Leçon 3 — Chronométrer ce qui compte

- Objectif : encadrer le seul travail mesuré avec `std::chrono::steady_clock` et exploiter son résultat après la mesure.
- Objectif : comparer plusieurs répétitions en mode optimisé `-O2` et indiquer la médiane, l’unité et la dispersion.

Écarte la lecture disque et l’affichage des deux versions. Trop court pour l’horloge ? Mesure un lot de requêtes variées.

### Récapitulatif : une accélération crédible ?

- Objectif : critiquer une comparaison où une seule version lit un fichier ou construit son index.
- Objectif : relier réallocation, invalidation et capacité réservée.

### Mini-projet : le guichet des objets trouvés

- Objectif : chercher des identifiants uniques dans 100 puis 10 000 fiches, avec et sans index.
- Objectif : vérifier l’égalité des réponses et recommander une version pour une puis mille recherches.

Livre le tableau des temps, le coût initial et une limite de la mesure. Une absence de gain est un résultat recevable.

## Module 17 — Concurrence et partage des données

Deux tâches concurrentes ne finissent pas forcément dans l’ordre prévu. Si elles accèdent au même objet sans synchronisation et qu’au moins une écrit, des accès non atomiques en conflit peuvent entraîner un comportement indéfini.

### Leçon 1 — Découper avant de paralléliser

- Objectif : définir une version séquentielle de référence et deux sous-problèmes indépendants.
- Objectif : tracer les intervalles disjoints `[0, mid)` et `[mid, n)` pour zéro, un et cinq éléments.

### Leçon 2 — Attendre la fin d’un travail

- Objectif : lancer un `std::jthread` et expliquer quand il demande l’arrêt puis attend la fin du fil.
- Objectif : garantir la durée de vie des objets capturés et lire un résultat après la jonction.

```cpp
#include <cassert>
#include <thread>
int main() {
    int left{}, right{};
    {
        std::jthread a{[&left] { left = 2 + 3; }};
        std::jthread b{[&right] { right = 5 + 7; }};
    }
    assert(left + right == 17);
}
```

Sur un système POSIX, compile avec `-pthread`. Les deux fils écrivent à des endroits distincts. Pourquoi placer l’assertion dans le bloc serait-il dangereux ?

### Leçon 3 — Éviter une course de données

- Objectif : décomposer un incrément partagé en lecture, calcul et écriture et montrer une mise à jour perdue sur papier.
- Objectif : préférer deux compteurs locaux puis une réduction, ou protéger une opération composée par `std::scoped_lock` et un mutex.

### Leçon 4 — Choisir les limites

- Objectif : expliquer quand un compteur atomique suffit et pourquoi il ne protège pas une règle reliant deux objets.
- Objectif : repérer deux verrous pris dans des ordres opposés et proposer un ordre commun.

### Récapitulatif : qu’est-ce qui garantit le résultat ?

- Objectif : distinguer accès simultané en lecture et conflit d’écriture.
- Objectif : expliquer pourquoi cent essais identiques ne prouvent pas la sûreté.

### Mini-projet : deux postes de comptage

- Objectif : compter les valeurs au-dessus d’un seuil avec deux tranches en lecture seule et deux résultats indépendants.
- Objectif : confronter le résultat à la référence et mesurer le coût de lancement.

`4 7 7 1 8`, seuil strict 6 → 3. Vérifie vide, taille impaire, égalité au seuil et seuil dépassé partout.

## Module 18 — C++ et IA : faire tourner un modèle prédictif

Comment estimer la durée d’un trajet en vélo ? Une régression linéaire associe une distance à une durée. Ajuster ses paramètres sur des exemples, c’est l’apprentissage. Les appliquer à un nouveau trajet, c’est l’inférence.

### Leçon 1 — Séparer les données avant de commencer

- Objectif : nommer la caractéristique `km`, la cible `minutes` et leurs unités.
- Objectif : réserver des exemples pour l’évaluation et calculer la prédiction constante égale à la moyenne d’apprentissage.

Apprentissage : `(1,5) (2,8) (3,11)`. Évaluation : `(4,14) (5,18)`. La référence prédit 8, même pour 5 km. Les observations d’évaluation ne servent pas à choisir les paramètres.

### Leçon 2 — Reconstituer la règle

- Objectif : calculer sur papier la pente et l’ordonnée à l’origine de la droite qui passe par les trois observations alignées.
- Objectif : distinguer les paramètres enregistrés de l’entrée fournie à chaque appel.

```cpp
#include <cassert>
struct Model {
    double slope, offset;
    double predict(double km) const { return slope * km + offset; }
};
int main() {
    const Model m{3.0, 2.0};
    assert(m.predict(4.0) == 14.0);
}
```

### Leçon 3 — Ajuster une droite sur des observations bruitées

- Objectif : calculer les moyennes puis la pente par moindres carrés et en déduire la constante.
- Objectif : signaler un ensemble vide ou des distances toutes égales.

Pour chaque paire, `dx = x − moyenne(x)` et `dy = y − moyenne(y)`. Pente = somme des `dx × dy` divisée par la somme des `dx²`. Constante = moyenne(y) − pente × moyenne(x). Utilise des `double`.

### Leçon 4 — Quantifier les erreurs

- Objectif : calculer la moyenne des valeurs absolues des erreurs (MAE) et la comparer à celle de la référence.
- Objectif : expliquer pourquoi un petit jeu d’essai et l’extrapolation limitent la conclusion.

### Récapitulatif : quelle preuve manque ?

- Objectif : repérer une fuite de données entre ajustement et évaluation.
- Objectif : retrouver l’effet d’une conversion mètres-kilomètres oubliée.

### Mini-projet : le chronomètre du cycliste

- Objectif : ajuster sur trois trajets puis prédire sur les deux réservés.
- Objectif : retrouver les prédictions 14 et 17 et les MAE de 0,5 et 8 minutes.

Ajoute un trajet bruité à l’apprentissage. Vérifie le calcul à la main avant de relancer.

## Module 19 — C++ à l’ère de l’IA : diriger et vérifier un assistant

Une réponse plausible est une hypothèse. Écris d’abord ce que tu attends et un test qui pourrait donner tort à la réponse. Le module se fait aussi sans assistant externe : les propositions ci-dessous constituent les pièces à examiner.

### Leçon 1 — Obtenir un indice sans déléguer la réflexion

- Objectif : écrire un contrat avec standard, tailles, unités, propriété des données et cas d’erreur.
- Objectif : demander un contre-exemple sans solution, puis prédire le résultat à la main.

Exemple : « C++20, durées entières, moyenne décimale, vide interdit. Donne une entrée qui révèle un arrondi prématuré, sans écrire le code. » Ne partage que l’extrait minimal et des données fictives.

### Leçon 2 — Vérifier une API annoncée

- Objectif : retrouver sur cppreference l’en-tête, la signature et le standard minimal d’une fonction.
- Objectif : confronter la proposition au compilateur en C++20 et trouver un remplacement portable.

Proposition : « `text.contains("km")` marche en C++20 sur `std::string`. » Compare avec `text.find("km") != std::string::npos`. Pourquoi `map.contains` peut-il pourtant compiler ?

### Leçon 3 — Refuser une optimisation dangereuse

- Objectif : repérer une vue pendante dans le code proposé et nommer le propriétaire détruit.
- Objectif : proposer une correction par valeur et défendre ce choix face à une promesse de rapidité non mesurée.

À lire sans lancer : `std::string_view label(int n) { return std::to_string(n); }`. Explique pourquoi un test qui passe ne suffit pas. Puis critique « réserve dix éléments avec `reserve(10)` et écris dans `v[9]` » sur un vecteur vide.

### Leçon 4 — Relire une modification

- Objectif : séparer changement de comportement et changement de style dans un diff.
- Objectif : écrire indépendamment un test de régression puis accepter, corriger ou rejeter chaque changement.

### Récapitulatif : refaire sans l’assistant

- Objectif : expliquer sans notes l’erreur de durée de vie et le diagnostic de version.
- Objectif : refaire un calcul inédit à la main avant de consulter la sortie.

### Mini-projet : la contre-expertise

- Objectif : auditer « retourne `total / count` dans un `double` » pour deux entiers et une série vide.
- Objectif : livrer un cas rouge, un correctif minimal, une preuve et un verdict motivé.

Teste `2 3`, `0` et le vide. Défends ta solution sans rouvrir la conversation.

## Module 20 — Projet final : un prévisionniste de trajets en C++

Livre un programme local qu’une autre personne peut construire et contredire. Réutilise le modèle du module 18 et le protocole de revue du module 19. Le logiciel lit des données fictives et ne dépend d’aucun service en ligne.

### Leçon 1 — Écrire le contrat avant le code

- Objectif : définir la commande, les fichiers, les unités, les sorties et les erreurs avec des exemples d’acceptation.
- Objectif : distinguer une entrée mal formée d’une prédiction simplement imprécise.

`trips train.txt test.txt` reçoit deux chemins dans `int main(int argc, char* argv[])` : vérifie `argc == 3` avant de lire `argv[1]` et `argv[2]`. Par ligne : deux nombres finis séparés par des espaces, km et minutes entre 0 et 10 000. Refuse les champs manquants, supplémentaires ou hors limites : fichier et ligne sur `stderr`, code non nul.

### Leçon 2 — Découper en composants

- Objectif : séparer lecture validée, ajustement, prédiction et évaluation de l’affichage.
- Objectif : justifier le propriétaire des trajets et la durée de chaque emprunt dans les signatures.

Fais d’abord fonctionner un trajet complet, puis ajoute les échecs. Garde un calcul séquentiel tant qu’aucune mesure ne justifie davantage.

### Leçon 3 — Organiser les preuves

- Objectif : automatiser avec CTest les cas nominal, vide, abscisses identiques, ligne invalide et erreur de fichier.
- Objectif : comparer les résultats décimaux avec une tolérance justifiée et vérifier que le jeu d’essai n’influence pas la droite.

### Leçon 4 — Répondre à une demande de changement

- Objectif : ajouter l’erreur absolue maximale en conservant les résultats existants.
- Objectif : comparer ton propre calcul à une suggestion d’IA ou à cette proposition : « prendre la plus grande erreur signée ».

Construis un exemple avec des erreurs signées −6 et +2. Quel résultat attend l’utilisateur ?

### Récapitulatif : revue de livraison

- Objectif : suivre une ligne du disque jusqu’au rapport et citer les tests de chaque étape.
- Objectif : reproduire de mémoire un défaut, sa correction et la raison de ton verdict.

### Projet final : remettre les clés

- Objectif : livrer sources, deux petits jeux de données, commandes de construction, tests et exemple de rapport.
- Objectif : reconstruire à neuf puis défendre le modèle et ses limites sur un trajet inconnu.

Reprends les données du module 18 : MAE du modèle 0,5, erreur maximale 1 et MAE de référence 8. Change seulement la dernière durée à 20 : MAE 1,5, maximum 3, pente inchangée.

## Évaluation finale

La validation se fait sur un autre jeu de trajets et une petite modification faite seul. Pour chaque critère, indique une preuve et ce qui reste à reprendre.

| Critère | Preuve attendue |
|---|---|
| Reproductibilité | Une autre personne construit et teste depuis les sources, sans binaire fourni. |
| Exactitude | Calcul indépendant sur papier, tests de limites et échec explicite sur données invalides. |
| Conception | Tu expliques une signature, le choix d’une structure et la durée de vie des objets qu’elle expose. |
| Diagnostic | Tu sais faire échouer un test pour la bonne raison et remonter à la cause. |
| Esprit critique | Tu distingues qualité du code, qualité de la prédiction et fiabilité du conseil de l’IA. |
| Transfert | Sans aide, tu remplaces une règle, adaptes les tests et expliques l’effet sur le rapport. |

**Pour aller plus loin.** Selon ton objectif : interface graphique, programmation système, calcul scientifique ou inférence avec un modèle existant. Avant d’adopter une fonctionnalité C++23 ou ultérieure, vérifie le standard requis, le compilateur **et** la bibliothèque standard disponibles.

## Sources et références

Le parcours et les exercices sont originaux. Ces références servent à comparer les progressions, à vérifier un point de langage ou à prolonger une expérience.

- [Bjarne Stroustrup, Programming: Principles and Practice Using C++, 3e éd.](https://www.stroustrup.com/PPP3.html) et [sommaire](https://www.stroustrup.com/PPP3_TOC.pdf) : partir des valeurs et des problèmes avant les mécanismes de bas niveau.
- [LearnCpp](https://www.learncpp.com/) : environnement, premiers programmes, erreurs et exercices de rappel. [Stanford CS106L](https://web.stanford.edu/class/archive/cs/cs106l/cs106l.1262/) : prolongement après les bases, conteneurs, modèles et gestion des ressources.
- [C++ Core Guidelines](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines) : F.43 (durées de vie), C.20 (règle de zéro), R.1 et R.20 (ressources), Per.6 (mesures), CP.2 (courses de données).
- [cppreference](https://en.cppreference.com/w/cpp/) : en-têtes, versions, complexité et [invalidation dans un vecteur](https://en.cppreference.com/w/cpp/container/vector.html). [ISO C++](https://isocpp.org/std/status) et [modes de GCC](https://gcc.gnu.org/projects/cxx-status.html) : distinguer le standard du support réel.
- [Tutoriel CMake](https://cmake.org/cmake/help/latest/guide/tutorial/index.html), [AddressSanitizer](https://clang.llvm.org/docs/AddressSanitizer.html) et [UndefinedBehaviorSanitizer](https://clang.llvm.org/docs/UndefinedBehaviorSanitizer.html) : construire, tester et interpréter un diagnostic.
- [PRIMM, Raspberry Pi Foundation](https://www.raspberrypi.org/blog/primm-talk-in-programming-lessons/) : prédire, exécuter, examiner, modifier, créer.
- [Machine Learning Crash Course, Google](https://developers.google.com/machine-learning/crash-course/linear-regression) : régression et erreur. [Étude sur l’assistance IA et l’apprentissage, Anthropic, 2026](https://www.anthropic.com/research/AI-assistance-coding-skills) : intérêt des questions de compréhension. L’étude porte sur une tâche particulière, pas sur ce cursus.
