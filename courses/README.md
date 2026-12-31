# Course library

Courses ready to import into Kenobi: download the `.md` file, then in Kenobi › « Ajouter un cours », drop it. The AI
you connected reads it and builds the plan; without AI, the plan comes from the headings.

The official course library, with one-click import, is coming. Until then, this folder is the place to share
courses: **add yours with a pull request** (see [CONTRIBUTING.md](../CONTRIBUTING.md#courses) and
[docs/courses.md](../docs/courses.md)).

| Course | Level | Tools | Language |
|---|---|---|---|
| [La ligne de commande et Git : premiers pas](ligne-de-commande-et-git.md) | beginner, 3 modules, 11 lessons | shell and Git, terminal | French |

## Built into Kenobi

These courses are already in the app: there is nothing to import. Their plan (modules, lessons, goals, durations) lives
in `data/default-state.json`; the document linked below is the **reference document** the tutor reads for each module,
not a course to drop into « Ajouter un cours » (its structure is not the import format, so it would not give the
same plan).

| Course | Level | Tools | Language |
|---|---|---|---|
| Parcours Python : apprendre à programmer pour créer ([reference document](../data/plan-formation-python.md)) | beginner → intermediate, 14 modules, 129 lessons | Python, editor and terminal | French |
| Parcours Linux : maîtriser le système, les serveurs et la sécurité ([reference document](../data/plan-formation-linux.md)) | beginner → autonomous, 9 modules, 61 lessons | Linux shell, terminal | French |
| Parcours Git : versionner, collaborer et garder la main ([reference document](../data/plan-formation-git.md)) | beginner → autonomous, 8 modules, 51 lessons | Git, terminal | French |
| Parcours JavaScript : maîtriser le langage, le web moderne et l'IA ([reference document](../data/plan-formation-javascript.md)) | beginner → autonomous, 11 modules, 77 lessons | JavaScript (Node.js), editor and terminal | French |
| Parcours C++ : de la première compilation à un logiciel testé ([reference document](../data/plan-formation-cpp.md)) | beginner → autonomous, 21 modules, 123 lessons | C++20, editor, terminal, CMake | French |

## Rules for a library course

- Computer science or programming; one document, Markdown, following the format of [docs/courses.md](../docs/courses.md).
- Your own work, or under a free license that allows sharing and adaptation (say which at the end of the document).
- Lessons of 15 to 35 minutes, one notion each, with observable goals.
- No recap to write: Kenobi adds one to each module when it imports the document.
- Tested in Kenobi: it imports, and the first lessons work with the tutor.
