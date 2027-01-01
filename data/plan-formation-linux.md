# Parcours de formation Linux — maîtriser le système, les serveurs et la sécurité

**Programme de tutorat progressif, pratique et fondé sur des mises en situation réelles**  
**Organisation :** par modules et compétences acquises, **sans calendrier ni date limite**.  
**Durées indicatives :** une leçon dure 15 à 35 minutes, cours compris ; un mini-projet 45 à 75 minutes, en une ou plusieurs séances. Ce sont des repères : on avance par maîtrise, pas par heures.  
**Langage et outils :** ligne de commande Linux (Bash ou Zsh) dans le terminal intégré de Kenobi.

> **Notre ambition** : ne pas réciter des commandes isolées, mais comprendre comment fonctionne un système Linux — fichiers, droits, processus, réseau, services, sécurité — afin d'agir avec aisance sur son poste comme sur un serveur, d'automatiser proprement et de garder la main face aux outils d'IA.

---

## 1. Philosophie et fonctionnement de la formation

### Principes pédagogiques

1. **Le cours d'abord.** Chaque leçon s'ouvre par un cours condensé (la notion, à quoi elle sert, des exemples avec leur sortie, les pièges et l'objectif du jour), puis passe à la pratique active dans le terminal.
2. **Apprendre manuellement pour rester indépendant.** Même ce qui peut plus tard être délégué à une IA (expressions régulières complexes, filtres `awk`, unités `systemd`, fichiers Compose) est appris et pratiqué à la main pour savoir le lire, le vérifier et le réparer seul.
3. **Sécurité de pratique systématique.** Tous les exercices destructeurs (`rm`, `chmod`, `chown`, édition de configuration) se font dans un dossier d'exercice isolé ou en mode simulation (`--dry-run`, `ls` avant `rm`). On ne touche jamais à la configuration réelle de la machine hôte sans précaution explicite.
4. **Lire avant d'agir.** Lire une sortie, un code de retour, un message d'erreur ou un journal (`journalctl`, `ss`, `df`) est une compétence centrale, au même titre que taper des commandes.
5. **Progression graduée et récapitulatif de chaque module.** Chaque module retire progressivement les aides et réactive les notions précédentes. Un récapitulatif reprend tout le module avant son projet ; les pièges classiques y reviennent.

### Pièges récurrents à réviser dans le parcours

- Espaces dans les noms de fichiers sans guillemets (`rm $f` au lieu de `rm "$f"`).
- Confusion entre droits sur un fichier et droit `x` sur un dossier (traversée).
- Chemin relatif vs absolu, et effet de `rm -rf` ou `chmod -R` au mauvais endroit.
- Différence entre `>` (écrase) et `>>` (ajoute), et entre sortie standard (`1`) et sortie d'erreur (`2`).
- Différence entre `'...'` (littéral) et `"..."` (expansion de variables).
- Écoute sur `127.0.0.1` (local) vs `0.0.0.0` (exposé au réseau).
- Modification de `sshd_config` ou du pare-feu sans garder une deuxième session SSH ouverte pour tester.
- Croire qu'un conteneur Docker suffit à isoler un processus lancé en `root` ou avec `--privileged`.

### Critères pour valider un module

Un module est acquis lorsque l'apprenant peut, sur **une situation nouvelle et sans aide** :

- [ ] choisir la commande ou l'outil adapté et justifier ce choix ;
- [ ] exécuter la manipulation proprement dans un dossier ou un scénario neuf ;
- [ ] prédire l'effet d'une commande avant de la lancer et repérer un risque ;
- [ ] lire une erreur ou un journal et corriger la cause plutôt que le symptôme.

---

## 2. Vue d'ensemble du parcours

| Étape | Module | Compétence centrale | Réalisation principale |
|---|---|---|---|
| 0 | **Les bases du terminal Linux** | Naviguer, manipuler des fichiers, rediriger et chercher | Tri et audit d'un dossier |
| 1 | **Architecture Linux, droits et utilisateurs** | Comprendre FHS, `sudo`, permissions et paquets | Espace multi-dossiers sécurisé |
| 2 | **Maîtriser le shell et traiter du texte** | Variables, guillemets, pipes, regex, `sed`, `awk`, `jq` | Rapport automatique de logs |
| 3 | **Processus, disques, archives et tâches planifiées** | Surveiller ressources, sauvegarder et planifier | Diagnostic d'une machine saturée |
| 4 | **Scripting Bash propre et fiable** | Automatiser avec rigueur et gestion d'erreurs | Script de sauvegarde avec `--dry-run` |
| 5 | **Administration serveur, services systemd et réseau** | Gérer services, journaux, réseau et ports | Service local supervisé sous systemd |
| 6 | **SSH, sécurité Linux et durcissement** | Accès par clés, pare-feu, surface d'attaque et sauvegardes | Audit d'une configuration serveur |
| 7 | **Conteneurs Docker et environnement de production** | Utiliser Docker à bon escient et sans mythe de sécurité | Correction d'un `docker-compose.yml` |
| 8 | **Linux à l'ère de l'IA** | Déléguer avec discernement, auditer et encadrer les agents | Audit et remise en état complète |

---

# PARTIE A — FONDATIONS DU TERMINAL ET DU SYSTÈME

## Module 0 — Les bases du terminal Linux

**Question centrale :** comment se repérer, manipuler des fichiers et enchaîner ses premières commandes sans interface graphique ?

**Principe :** un premier tour complet des gestes quotidiens, une notion par leçon de 20 à 25 minutes, toujours dans un dossier d'exercice sûr.

| # | Leçon | Ce qu'elle apprend |
|---|---|---|
| 1 | Se repérer dans l'arborescence | `pwd`, `ls -la`, `/`, `~`, `.`, `..`, fichiers cachés |
| 2 | Naviguer et lire le manuel | `cd`, chemins absolus/relatifs, `Tab`, `man`, `--help` |
| 3 | Créer, copier, déplacer et supprimer | `mkdir -p`, `touch`, `cp -r`, `mv`, `rm`, prudence `rm -i`/`-r` |
| 4 | Lire et inspecter des fichiers | `cat`, `less`, `head`, `tail`, `wc`, `file`, `nano` |
| 5 | Redirections et tubes | `>`, `>>`, `2>`, `\|`, `&&`, `\|\|`, code de retour `$?` |
| 6 | Rechercher des fichiers et du texte | `grep`, `find`, jokers `*` et `?` |
| 7 | Mini-projet : trier et auditer un dossier | combiner navigation, recherche et redirections |

**Pièges à surveiller :** confondre `>` et `>>`, oublier les guillemets autour d'un nom contenant un espace, lancer `rm -r` sans vérifier avec `ls` avant.

**Mini-projet — Trier et auditer un dossier en désordre :** classer des fichiers par type dans une arborescence propre, repérer les fichiers vides ou contenant un mot-clé précis et produire un rapport texte vérifiable.

**Validation :** s'orienter seul dans une arborescence inconnue, exécuter un enchaînement de trois commandes et expliquer le résultat de chaque étape.

---

## Module 1 — Architecture Linux, droits et utilisateurs

**Question centrale :** comment Linux organise-t-il ses fichiers, ses utilisateurs, ses permissions et ses logiciels ?

**Compétences :**

- Situer les rôles des grands dossiers du standard FHS (`/etc`, `/var`, `/home`, `/usr`, `/tmp`, `/proc`) et créer un lien symbolique (`ln -s`).
- Identifier son compte, ses groupes (`whoami`, `id`, `groups`) et utiliser `sudo` avec discernement plutôt que de travailler en `root`.
- Lire et calculer les droits `rwx` en notation symbolique (`u+x`, `go-rwx`) et octale (`600`, `644`, `700`, `755`) avec `chmod` et `chown`.
- Distinguer l'effet de `r`, `w`, `x` sur un fichier et sur un dossier ; comprendre `umask` et pourquoi `chmod 777` est un réflexe dangereux.
- Installer, mettre à jour et nettoyer des paquets proprement (`apt update`, `upgrade`, `install`, `autoremove`) et situer dépôts officiels vs binaires tiers.

**Pièges à surveiller :** confondre propriétaire et groupe, oublier le bit `x` pour entrer dans un dossier, appliquer `chmod -R` sans distinguer dossiers et fichiers.

**Mini-projet — Espace multi-dossiers avec permissions propres :** créer une arborescence simulant un projet (scripts exécutables, fichier secret `600`, dossier privé `700`, documentation partagée `644`, lien symbolique) puis vérifier chaque droit avec `ls -la` et `stat`.

**Validation :** expliquer les permissions d'un dossier inconnu, corriger un refus `Permission denied` sans jamais recourir à `777`, et justifier chaque valeur choisie.

---

## Module 2 — Maîtriser le shell et traiter du texte

**Question centrale :** comment transformer rapidement des fichiers texte, des sorties de commandes et des données JSON depuis le terminal ?

**Compétences :**

- Comprendre les variables d'environnement (`env`, `export`, `$PATH`, `which`) et personnaliser son shell (`~/.bashrc`, `~/.zshrc`, alias).
- Maîtriser la différence entre `'...'`, `"..."`, l'expansion de commande `$(...)` et les jokers pour éviter les bugs liés aux espaces.
- Construire des pipelines de traitement avec `sort`, `uniq -c`, `cut`, `tr`, `tee` et `xargs`.
- Utiliser des expressions régulières pragmatiques avec `grep -E` (`^`, `$`, classes, quantificateurs, `-n`, `-v`, `-r`) sans rendre la commande illisible.
- Effectuer des remplacements simples avec `sed`, extraire des colonnes avec `awk` et interroger un fichier JSON avec `jq`.

**Pièges à surveiller :** croire que `uniq` dédoublonne sans `sort` préalable, confondre globbing shell et regex, modifier un fichier en place (`sed -i`) sans essai à sec.

**Mini-projet — Analyseur de logs en ligne de commande :** à partir d'un journal d'accès fictif, compter les erreurs par code et par adresse, isoler les motifs critiques et exporter un résumé propre en texte ou JSON.

**Validation :** prédire la sortie d'un pipeline de quatre commandes, écrire seul un filtre sur un jeu de données neuf et expliquer le rôle de chaque guillemet.

---

## Module 3 — Processus, disques, archives et tâches planifiées

**Question centrale :** comment observer ce qui tourne sur une machine, libérer de l'espace, sauvegarder proprement et planifier une tâche ?

**Compétences :**

- Lister et filtrer les processus (`ps aux`, `top`/`htop`), comprendre PID, PPID et le contrôle de jobs (`&`, `Ctrl+C`, `Ctrl+Z`, `fg`, `bg`).
- Envoyer les bons signaux (`SIGTERM` avant `SIGKILL` avec `kill` et `pkill`) et lire la charge système (`uptime`, `free -h`).
- Diagnostiquer l'espace disque (`df -h`, `df -i`, `du -sh *`, `lsblk`) pour repérer rapidement ce qui sature un système.
- Créer et vérifier des archives (`tar -czf`, `tar -tzf`, `tar -xzf`) et synchroniser des dossiers en sécurité avec `rsync -av --dry-run`.
- Planifier une exécution récurrente (`crontab -e`, syntaxe cron) et situer l'avantage des timers `systemd` (journaux, dépendances).

**Pièges à surveiller :** utiliser `kill -9` par réflexe avant `SIGTERM`, oublier le `/` final sur la source dans `rsync`, ne pas vérifier le contenu d'une archive avant de l'extraire.

**Mini-projet — Diagnostic d'une machine saturée :** dans un environnement simulé, repérer un processus gourmand, identifier un gros dossier de logs, archiver les anciens fichiers et préparer une commande `rsync --dry-run` vérifiée.

**Validation :** interpréter seul une sortie de `df`, `free` et `ps`, choisir le bon signal d'arrêt et simuler une synchronisation `rsync` sans erreur de chemin.

---

# PARTIE B — SCRIPTING, SERVEURS ET SÉCURITÉ

## Module 4 — Scripting Bash propre et fiable

**Question centrale :** comment transformer une suite de commandes manuelles en un script réutilisable, sûr et compréhensible six mois plus tard ?

**Compétences :**

- Structurer un script exécutable (`#!/usr/bin/env bash`, `chmod +x`, `set -euo pipefail`) et lire les arguments (`$1`, `$@`, `$#`).
- Écrire des tests fiables avec `[[ ... ]]` (`-f`, `-d`, `-z`, comparaisons) et des branchements `if`/`elif`/`else` et `case`.
- Écrire des boucles sûres (`for`, `while IFS= read -r`) et des fonctions avec variables `local` sans casser sur les espaces.
- Déboguer et durcir un script (`bash -n`, `bash -x`, `trap` de nettoyage, `mktemp`, principes de `shellcheck`).
- Reconnaître la limite du Bash : quand un script doit passer en Python (structures complexes, JSON riche, gestion d'API, tests).

**Pièges à surveiller :** variables non quotées (`$file`), parser la sortie de `ls` dans une boucle, oublier de gérer l'absence d'argument ou un chemin inexistant.

**Mini-projet — Script de sauvegarde avec mode simulation :** écrire un script qui vérifie ses arguments, prend en charge `--dry-run`, crée une archive datée dans un dossier temporaire ou cible, journalise ce qu'il fait et sort proprement en cas d'erreur.

**Validation :** relire un script Bash bogué, corriger trois défauts de sûreté (guillemets, code de retour, cas limite) et justifier un choix Bash vs Python.

---

## Module 5 — Administration serveur, services systemd et réseau

**Question centrale :** comment faire tourner un service de façon fiable sous Linux et diagnostiquer une panne système ou réseau ?

**Compétences :**

- Piloter des services avec `systemctl` (`status`, `start`, `stop`, `restart`, `enable`, `disable`) et distinguer services système et services utilisateur (`--user`).
- Lire et écrire un fichier d'unité `systemd` minimal (`[Unit]`, `[Service]`, `[Install]`, `ExecStart`, `User`, `Restart`, `daemon-reload`) ainsi qu'un timer associé.
- Enquêter efficacement dans les journaux (`journalctl -u`, `-f`, `-p err`, `--since`, `/var/log/`).
- Diagnostiquer la connectivité et la résolution de noms (`ip a`, `ip r`, `ping`, `dig`/`nslookup`, `/etc/hosts`).
- Identifier qui écoute sur quel port (`ss -tulpn`), distinguer `127.0.0.1` et `0.0.0.0`, tester un service HTTP avec `curl -I` / `curl -sS` et comprendre le rôle d'un reverse proxy.

**Pièges à surveiller :** oublier `systemctl daemon-reload` après modification d'une unité, exposer un service de test sur `0.0.0.0` sans pare-feu, confondre un problème DNS avec une panne du service lui-même.

**Mini-projet — Déployer et dépanner un service local :** écrire une unité `--user` pour un petit script serveur, l'activer, provoquer une panne volontaire, lire le diagnostic dans `journalctl` et `ss -tulpn`, puis rétablir le service.

**Validation :** devant un service qui ne répond pas, dérouler seul la chaîne de diagnostic (processus/unité → journaux → port d'écoute → test HTTP local) et expliquer la cause exacte.

---

## Module 6 — SSH, sécurité Linux et durcissement

**Question centrale :** comment administrer une machine à distance de façon sûre et réduire concrètement sa surface d'attaque ?

**Compétences :**

- Générer et utiliser des clés SSH modernes (`ssh-keygen -t ed25519`, passphrase, `ssh-agent`, `ssh-copy-id`), régler les permissions strictes (`700`/`600`) et simplifier ses connexions avec `~/.ssh/config`.
- Transférer des fichiers (`scp`, `rsync -e ssh`) et ouvrir un tunnel local (`ssh -L`) pour accéder à un service sans l'exposer publiquement.
- Durcir un serveur : configuration `sshd_config` (`PermitRootLogin no`, `PasswordAuthentication no`), pare-feu `ufw` (refus entrant par défaut) et protection anti-bruteforce (`fail2ban`).
- Réduire la surface d'attaque : mises à jour régulières, services minimaux, contrôle périodique des ports ouverts (`ss -tulpn`) et principe du moindre privilège.
- Protéger les secrets (fichiers `0600`, séparation code/secrets) et concevoir une stratégie de sauvegardes fiable (règle 3-2-1, chiffrement, test réel de restauration).

**Pièges à surveiller :** redémarrer SSH ou activer le pare-feu sans autoriser le port SSH et sans tester sur une deuxième session ouverte ; stocker une clé privée sans passphrase ou avec des droits trop larges ; croire qu'une sauvegarde non testée est valide.

**Mini-projet — Audit d'une configuration serveur fictive :** examiner un dossier contenant un `sshd_config`, des règles pare-feu, une liste de ports ouverts et des permissions de fichiers ; lister les failles par gravité et proposer les correctifs exacts.

**Validation :** repérer seul cinq erreurs critiques dans une configuration serveur inconnue et expliquer l'ordre sûr pour appliquer une modification SSH/pare-feu.

---

## Module 7 — Conteneurs Docker et environnement de production

**Question centrale :** quand Docker apporte-t-il vraiment de la valeur, comment l'opérer proprement et quelles sont ses limites de sécurité ?

**Compétences :**

- Distinguer image, conteneur, volume et réseau ; décider rationnellement quand Dockeriser un service applicatif et quand installer nativement un outil qui contrôle l'hôte.
- Utiliser les commandes essentielles au quotidien (`docker ps`, `logs`, `exec`, `run`, `inspect`) et comprendre un fichier `docker-compose.yml` (ports, volumes, variables d'environnement, politique de redémarrage).
- Éviter les faux sentiments de sécurité : pourquoi un conteneur en `root`, `--privileged`, monté sur `/` ou sur `/var/run/docker.sock` compromet l'hôte ; bonnes pratiques (utilisateur non-root, ports liés à `127.0.0.1`, images officielles épinglées).

**Pièges à surveiller :** oublier qu'un port publié (`ports: "8080:80"`) contourne souvent les règles UFW par défaut ; perdre des données faute de volume persistant ; monter `docker.sock` sans nécessité.

**Mini-projet — Durcir un `docker-compose.yml` :** lire une pile applicative volontairement mal configurée (secrets en clair, port ouvert sur `0.0.0.0`, conteneur root, tag `latest`, absence de volume nommé), identifier chaque risque et écrire la version propre.

**Validation :** expliquer dans un cas concret pourquoi un outil donné doit être natif ou conteneurisé, et corriger seul un `docker-compose.yml` présentant quatre défauts.

---

# PARTIE C — LINUX À L'ÈRE DE L'IA ET PROJET FINAL

## Module 8 — Linux à l'ère de l'IA : déléguer avec discernement et garder la main

**Question centrale :** comment tirer parti des assistants et agents IA sous Linux sans jamais perdre sa compréhension, son autonomie ni la sécurité de ses machines ?

**Compétences :**

- **Tracer la frontière de délégation :**
  - *Ce qui se délègue bien (avec relecture)* : rédiger un brouillon de script Bash, traduire une expression régulière ou une requête `awk`/`jq`, générer un squelette d'unité `systemd` ou de `docker-compose.yml`, résumer un long journal d'erreurs, expliquer une option de `man`.
  - *Ce qui reste à la main ou sous validation humaine stricte* : toute commande destructive (`rm -rf`, `dd`, `mkfs`, `chmod -R`), tout changement SSH/pare-feu/`sudo`, l'exposition de ports réseau, la manipulation de secrets et les décisions d'architecture.
- **Auditer toute commande proposée par une IA avant Entrée :** décomposer chaque drapeau et redirection, repérer les pièges classiques (variables non quotées, `curl | bash`, `chmod 777`, `0.0.0.0`, options hallucinées), tester avec `echo` ou `--dry-run`.
- **Utiliser l'IA comme copilote de diagnostic :** collecter soi-même les faits utiles (`systemctl status`, `journalctl`, `ss`, `df`), nettoyer tout secret avant envoi, formuler sa propre hypothèse puis vérifier la piste proposée sur le terrain.
- **Encadrer un agent IA sur sa machine :** travailler avec des permissions minimales, isoler les essais, sauvegarder avant une opération sensible et vérifier l'état réel après exécution (fichiers, services, ports ouverts).

**Projet final — Audit, automatisation et remise en état d'un environnement Linux :** partir d'un environnement de démonstration complet (fichiers en désordre, permissions incohérentes, logs d'erreurs, script Bash fragile, configuration serveur et `docker-compose.yml` à durcir, plus deux commandes « générées par IA » piégées). Diagnostiquer, corriger, automatiser la vérification et justifier chaque décision sans aide.

**Validation :** auditer seul trois commandes proposées par une IA (en détectant les dangers cachés) et mener le projet final de bout en bout en expliquant ce qu'on choisirait de déléguer ou non en situation réelle.

---

## 3. Évaluation du parcours

Le parcours Linux est réussi lorsque l'apprenant, seul devant un environnement qu'il ne connaît pas, sait :

- s'orienter, inspecter fichiers, droits, processus, disques et journaux sans tâtonner ;
- écrire un petit script Bash fiable et savoir quand préférer Python ;
- diagnostiquer un service qui ne répond pas et auditer les bases de sécurité d'un serveur (SSH, pare-feu, ports, sauvegardes) ;
- relire et corriger une commande ou une configuration produite par une IA avant de l'appliquer.

*Cours rédigé pour Kenobi — licence MIT.*
