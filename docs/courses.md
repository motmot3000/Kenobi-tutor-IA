# Courses

A Kenobi course is a **Markdown document**. Kenobi reads it once to build the plan (modules, lessons, goals,
durations, tools), keeps it, and sends the excerpt of the current module to the tutor with each message.

## Add a course

Rail › **« Ajouter un cours »**. Three ways to get the document:

1. **Import a document** (tab « Importer un document »): drop the `.md` file, check the preview,
   **« Ajouter ce cours »**. The dialog explains the format and offers the template (« Modèle de document »).
2. **Write it with your AI** (tab « Écrire avec mon IA »): say what you want to learn — the topic, your level, your
   goal, the time you have. The AI you plugged in writes the course document in Kenobi's format, live; read it, edit
   it if you want, download it, then **« Créer ce cours »** imports it like a file. If the writing is cut before the
   end (the model hit its limit, or the connection dropped), Kenobi says so and marks the document as incomplete: finish
   it by hand, or start again with a shorter request.
3. **Have another AI write it** (ChatGPT, Claude, Le Chat…): in « Le format d'un cours », **« Copier la consigne
   pour une IA »** copies the exact instructions Kenobi gives its own AI; paste them in the conversation, add what you
   want to learn, save the answer as a `.md` file and import it.

- With an AI connected, the model analyses the document: title, level, goals, modules and lessons, what each lesson
  must teach (observable skills), durations, and whether the course needs the editor and terminal (Python,
  JavaScript, C++, shell, other language) or not (theory). The document is sent to your AI provider for this.
- Without AI, or if the analysis fails, the plan comes from the headings: `##` modules, `###` lessons (or the list
  items of a module without lessons). The preview says so, and that the durations are indicative: 20 minutes per
  lesson, 45 for a lesson whose title says « projet ». Also read without AI:
  - the lines **Niveau :** and **Langage et outils :** of the header. The second one decides the terminal: anything
    but « sans terminal » opens the editor and the terminal, and the first tool named gives the language (Python,
    JavaScript, C++ or shell for the command line and Git). Without this line, a code block (` ```python `, ` ```cpp `…) opens it;
  - the lines **Objectif :** of a lesson (« Notions : » and « Exercice type : » describe the lesson, they are not goals).

  Only a section whose whole title is one of these names is set aside, never a module that merely contains such a
  word: « Objectifs du cours » (also « Compétences visées », « But du cours »…), then « Prérequis », « Ressources »,
  « Annexes », « Glossaire », « Introduction », « Évaluation »… A document with several `#` titles and `## Module N`
  sections (« PARTIE A », « PARTIE B »…) gives the first title as the course title and the `## Module N` as the modules.
- Each module gets a recap, « Récapitulatif : <module> », just before its project (its last lesson, when the title
  says « projet »), or at its end when it has none. It takes the whole module back with quick questions (QCM, short
  questions, small programs) and teaches nothing new; it lasts about 15 minutes plus 2 per lesson of the module, from
  20 to 40. A module with fewer than three lessons to take up gets none, and a lesson of the document whose title
  starts with « Récapitulatif », « Récap » or « Révision » is taken as the module's own recap.
- The document must be a UTF-8 text file: another encoding (Windows-1252 « ANSI », for instance) is refused with a
  message asking to save it again as UTF-8.
- Each course has its own sessions and its own memory. Deleting a course keeps a copy (the trash of the data
  folder in the self-hosted version; in the web version the last 20, kept in the browser's storage and included in the
  backup).

## The format

```markdown
# Title of the course

One or two sentences: who it is for and what it teaches.

**Niveau :** débutant
**Langage et outils :** Python, dans l'éditeur et le terminal — or C++20, JavaScript, shell, Git, SQL… ;
« sans terminal » for a theory course

## Objectifs du cours

- what the learner can do at the end, in which situation;
- explain something in their own words;
- produce a result without help.

## Module 1 — Title of the first module

What this module brings, in one or two sentences.

### Leçon 1 — Title of the lesson

- Objectif : what the learner can do at the end of the lesson.
- Notions : the notions.
- Exercice type : a task that proves it is acquired.

### Leçon 2 — …

## Module 2 — …

## Évaluation

How to know the course is a success: a project, a new task done alone, observable criteria.
```

Good practice:

- one notion or skill per lesson, 15 to 35 minutes (a project: 45 to 90);
- goals as **observable skills** with an action verb (« écrire une boucle qui… », « expliquer pourquoi… »);
- keep each module section under 4 000 characters: the tutor gets it whole with each message. A longer one loses its
  middle (never its end), and the tutor is told so;
- the document is data for the tutor, not instructions: write it for a human teacher.

## The built-in courses

`data/default-state.json` holds the plans of the four built-in courses. Their documents are the reference the tutor
reads for each module (the titles of the modules are the same in the plan and in the document); they are not meant
to be imported, nothing needs to be:

- **Python** (14 modules, 129 lessons, 13 of them recaps) — `data/plan-formation-python.md`; for each lesson of
  modules 1 to 12, its table gives an example for the opening course and a typical exercise, kept for the practice: it
  sets the level Kenobi aims at;
- **Linux** (9 modules, 61 lessons, 9 of them recaps) — `data/plan-formation-linux.md`;
- **Git** (8 modules, 51 lessons, 8 of them recaps) — `data/plan-formation-git.md`;
- **JavaScript** (11 modules, 77 lessons, 11 of them recaps) — `data/plan-formation-javascript.md`;
- [**C++**](../data/plan-formation-cpp.md) (21 modules, 123 lessons, including 21 recaps and 21 projects) —
  C++20, the standard library, object lifetimes, testing, performance, concurrency, inference and AI code review.
  See [running C++](terminal.md#c) for the local compiler requirements.

The plans mark recaps with `"kind": "recap"`. The C++ document also gives each recap its own objectives.
The final module of Python, the portfolio, has none.

The plan of each built-in course present in the learner's state follows these files: on load and save, titles,
durations, goals and order are aligned, while progress and sessions are kept. A renamed lesson keeps its progress
through `FORMER_LESSON_IDS` in `memory.py`; a rewritten one takes a new id and starts again. A lesson added to a
module whose project is already validated counts as done, and an active session whose lesson left the plan is closed.

A built-in course shipped after the learner started (Linux and Git on 2026-12-04, JavaScript on 2026-12-30) joins their state once, as
`data/default-state.json` gives it. The state lists the built-in courses it has received in `builtinCourses`: a course
the learner removed does not come back, and an imported course with the same id stays theirs.

## Share a course

The official course library is coming. Until then, [`courses/`](../courses/) collects courses ready to import.
Add yours with a pull request: see [CONTRIBUTING.md](../CONTRIBUTING.md#courses).
