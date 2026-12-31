# Kenobi's design

The interface speaks French: labels quoted below (« … ») are the words on screen.

## Reference

The visual language: midnight blue, cream, orange and blue; Sora and Inter typefaces, JetBrains Mono for code.

## Palette

| Role | Value | Use |
|---|---|---|
| Midnight blue | `#171c2e` | Terminal, main text, code editor |
| Slate | `#242c46` | Navigation rail: one step lighter than the terminal, so the two do not merge |
| Cream | `#fff7f0` | Page background |
| Orange | `#ffa959` | Landmarks, progress, brand |
| Blue | `#376ab7` | Main actions, selection, links |
| Light blue | `#dfeafe` | Selected states |
| Secondary text | `#333a4c` | Body content |
| Muted text | `#545b6c` | Metadata, help (6.4:1 on the cream background) |

Green `#3f8a52` is kept for success (a white check on it reaches 4.2:1); its light tint `#78ba87` marks success on the
dark terminal. Surfaces use thin outlines, with no glass, glow or decorative texture. Three
tints give the verdict of a run: pale green (« Bravo, c'est réussi ! »), pale orange (« La sortie est juste, mais ce
n'est pas encore la consigne »), pale red (« Pas encore réussi »).

## Typography

- Sora, served locally from `assets/fonts/`, for headings, the brand and actions.
- Inter, local, for content and controls.
- JetBrains Mono, local (OFL), for code, the editor, the terminal and file paths: the same digits and symbols on
  every computer.
- A scale of nine sizes (`--text-2xs` 12 px … `--text-3xl` 28 px). Nothing under 12 px. Interface text 15 px,
  conversation messages 16 px, code 13.5 px.

## Layout

Room goes to the work: the conversation, the input and the terminal take the centre; both side panels stay but fold.

- Slate rail on the left (226 px): « Accueil » and « Révisions » (with the number of reviews ready), a rule, the
  course (plan, sessions, memory), the list of courses with their progress, « Ajouter un cours », then the plugged
  model and the settings. It folds into a 60 px column of icons (course monograms), set apart from the terminal by its
  tint and a dark rule.
- Top bar, 50 px: course › view or session, save state, plugged model (green dot, monospaced name; orange
  « Brancher un modèle » when there is none), « Théorie » in a lesson whose opening course was given, call, lesson
  panel toggle.
- Centre: the home page when the app opens (and behind the brand), the plan of a course, the conversation in its
  place during a session. The home page and « Révisions » cover every course: no lesson panel, no terminal drawer, the
  breadcrumb reads « Kenobi › Accueil ». The conversation takes the full
  height, with no repeated title: the session is named in the bar. Column of 940 px at most (1,040 px when the lesson
  panel is hidden).
- One-line input: tools as icons on the left, text, « Envoyer »; it grows with the text.
- Right panel (284 px, can be hidden): « Leçon en cours » with module, title and approximate duration, then
  « Où tu en es » with three landmarks: « Avant », « Maintenant », « Ensuite ». A completed module replaces the
  previous lesson at a module boundary. The plan and conversation use the same panel.
- « Terminal » drawer at the bottom of the work area: a 38 px midnight-blue bar forming an L with the rail; open, it
  shares the space with the conversation (resizable, can be enlarged). A conversation read to the bottom stays there
  when the drawer opens or grows. A course without a terminal has no drawer.
- The folded rail and the hidden panel are remembered per browser (`kenobi.layout.v1`).
- Under 960 px, the context becomes a sliding panel.
- Under 760 px, the rail slides too and the terminal disappears.
- Under 560 px, « Envoyer » and « Document » shrink to their icon, the input holds on one line and the call opens at
  the bottom of the screen.

## Components

- Buttons with an 8 px radius, blue main action, light outlined secondary action.
- Home page, one 1,040 px column: the mascot and « Bonjour, <prénom> » (« Bonsoir » from 18 h; without a first name,
  « Bonjour, voici où tu en es ») with one sentence on where the learning stands (the lesson to take up, its rank in its
  course, the last session); the lesson to take up in a
  white card (course emblem, module, « En cours » or « À commencer », title, objectives, duration, next lesson, blue
  « Reprendre la leçon » and « Plan du cours ») beside the « Révisions » card (a third of the row; pale orange with a
  count when a review is ready and, for a single one, its notions; white otherwise; midnight-blue « Voir les révisions »
  button); then « Mes cours », two
  cards per row: the emblem, name, level and tools, percentage, the module track, the module in progress, « En cours »
  or « À suivre » and « Ensuite », then « Reprendre » / « Continuer » / « Commencer » and « Plan du cours »; last, a
  dashed « Ajouter un cours » card. Under 980 px the two top cards stack.
- Course emblem: a 44 px midnight-blue square with the prompt of the course's language in orange monospace (`>>>`
  Python, `JS`, `$_` command line), a branch for Git, a book for a course without terminal, otherwise the monogram.
- Module track: one segment per module, as wide as its lessons, filled in blue with what is validated; the module of the
  next lesson in pale orange, filled in orange.
- « Révisions » page, the same 1,040 px column and grid as « Mes cours »: each review in a white card (emblem,
  « Révision 1 », course, notions, minutes, last try; « En cours » or « À retenter »), the modules it comes from, its
  notions with an orange dot, « Commencer », « Reprendre » or « Réessayer »; an empty state with the mascot; a note on
  the notions waiting for the next review. A review in progress has its own start card (its notions, « Commencer la
  révision ») and its panel « Révision en cours ». Its end takes the shape of a verdict: « Révision réussie » (green)
  or « À refaire un autre jour » (orange, a ⟳ mark), notion by notion, with « Révisions » and « Accueil »; the notice
  above the input and the toast take the same tone.
- Plan modules are native disclosures, lessons are round checkboxes. A module's recap (« Récapitulatif : … ») carries a small
  pale orange round chip with the flag icon after its title.
- Kenobi's messages span the full width with an avatar; the learner's messages are cream insets aligned right, to see
  at a glance who speaks.
- Midnight-blue code blocks with language, highlighting and an explicit copy button; console output on cream,
  labelled « Sortie », with no copy button.
- Lesson cards: goal (very pale blue background, light blue outline) and review (green outline and dot when the skill
  is acquired, orange dot otherwise), with the validation button inside the card. No thick side stripe.
- Task and verdict: a white « Consigne » card with what is expected and the number of submissions, green once done; Kenobi's
  answer to a run opens with a card in the verdict's tint (round mark, Sora title: « Bravo, c'est réussi ! », « La
  sortie est juste, mais ce n'est pas encore la consigne », « Pas encore réussi ») holding his explanation; after a
  success, only the first paragraph stays in the card and the next step follows below. The terminal bar repeats it
  in a chip of the same tone. A short sound goes with it (two rising notes when the output is right, two low falling
  notes otherwise), also on a QCM click; « Sons » in Réglages › Profil turns them off. A task the model repeats does
  not produce a second card.
- Quick help as chips above the input; a single scrolling line on mobile. They step aside while « C'est parti ! »
  waits under the opening lesson.
- Opening lesson: a message from Kenobi in five parts with bold subheadings (what we will do, what it is for, an
  example, what to remember, today's goal), code and output apart, then the « Objectif de la leçon » card and two
  buttons: « C'est parti ! » (blue main action, arrow) and « J'ai une question » (secondary, question mark icon,
  opens the input).
- One-click answers: very pale blue chips (`#f3f7fe`, outline `#c9d9f4`, dark blue text) under Kenobi's last message
  only; they disappear as soon as one answers, and the answer becomes a learner message. The same chips carry « Oui »
  and « Non » under a closed question without buttons, « On continue » under an answer that asks nothing.
- The conversation reads from the bottom: it stays there at each answer, at each click in the input or on a message,
  when the terminal opens; if one scrolls up to read, it no longer moves until the next message is sent.
- Multiple-choice question: very pale blue card (`#f8faff`, outline `#c9d9f4`), header « QCM · une seule bonne
  réponse » with the question mark, three stacked full-width choices (46 px at least, round check, monospaced code).
  On click, without waiting for Kenobi: the right choice turns solid green and checked, a wrong one pale red with a red
  cross, the right answer is circled in green, the others fade; then a green « Bonne réponse. » banner or a pale
  orange « La bonne réponse : … » one, with the explanation. The choice is sent as a learner message.
- Theory: « Théorie » (pale blue outline, book icon) opens a 760 px sheet over a darkened page with the lesson's opening
  course (code without copy buttons) and its goal card; « J'ai relu » closes it. It grows out of the button and
  shrinks back into it (reduced motion: no movement).
- Call: a non-modal 324 px panel under the top bar, which leaves the conversation and the terminal usable. Under its
  title, a pale pill says where the learner is (« Compréhensions de listes · Python », « Plan du cours · Python »); the
  conversation of the call shows in a white thread under the head (« Toi », « Kenobi », code in midnight blue, not
  read aloud); before it, a caption of the sentence being said. Kenobi's head in a white disc, state rings, the state
  in one word (« Écoute », « Réfléchit », « Parle »), « Couper le micro », « Interrompre », « Raccrocher ». It folds
  without hanging up and stays open across views: the call button, blue during the call, shows the state and the
  duration.
- Settings, course import, confirmation: 640 px dialogs, title, tabs underlined in blue (« Modèle d'IA », « Voix »,
  « Profil », and in the web version « Données », the backup), 40 px fields, help under the field, main action at the
  bottom right, test status on the left. Voice engines as single-choice cards.
- « Ajouter un cours »: two tabs. « Importer un document »: a dashed drop zone for the course document, a fold-out
  « Le format d'un cours » with a sample of the format and « Copier la consigne pour une IA », then a preview of the
  analysed course (plan, tools, level, goals, modules) before adding it. « Écrire avec mon IA »: what the learner
  wants to learn, then the document as the model writes it, live, in a monospaced field the learner can edit,
  with « Recommencer », « Télécharger le .md » and « Créer ce cours ».
- Welcome screen (first visit): a 780 px dialog with the mascot, « Kenobi t'apprend à coder », a picture of a lesson,
  four points in two columns (a real course, practice, voice, your AI and your data), the three steps to start, and
  « Plus tard » / « C'est parti » (blue, arrow), which starts the guided tour. Closed in any way, Escape included, it
  has been seen and does not come back by itself; « Comment ça marche » in the rail reopens it.
- Guided tour (TourGuide JS): white 380 px dialogs with a highlighted target, step dots and « Suivant » / « Retour »;
  its last step points at the model button and ends on « Brancher mon IA » when no model is plugged. The card stays in
  the window, whatever its size.
- « Bien démarrer » card, under the title of the plan and of the home page: pale orange background, numbered steps (plug
  your AI, start the first lesson, then optional: add a course, talk aloud), each with its action on the right; a done
  step turns into a green check. It goes away once a model is plugged and a first lesson is open, or with « Masquer »;
  without a model, a thin « Brancher un modèle » strip then stays.
- « Supprimer ce cours », quiet, after the last module of the plan.
- Terminal: midnight-blue surfaces (`#171c2e`, pane headers `#20283f`), JetBrains Mono (DejaVu Sans Mono as
  fallback). Editor on the left (line numbers, active line in orange, highlighting from `core.js`), terminal on the
  right (Kenobi palette or Konsole's Breeze). Run in blue, « Arrêter » in brick red while a program runs, with an
  orange line running along the terminal pane's header. Status chip of the last run in the bar: green done, red
  error, with what Kenobi received; once it has answered, an orange « Kenobi a répondu » chip scrolls the
  conversation to its answer, highlighted for a moment.
- Connect the local shell: an orange « Brancher ce terminal » button in the bar while the page has no terminal. In the
  drawer, a midnight-blue panel in three steps numbered in orange (download, run, paste the code), Windows · macOS ·
  Linux tabs pre-selected from the browser, a command to copy on a darker background, a green padlock before the
  security note. « Pont pas lancé » and « Code à renouveler » keep only the useful steps.
- Error on its line: after a failed Run, a pale red band on the line, a red dot in the margin and the message in
  italics at the end of the line, cleared at the next keystroke.
- « Run » card in the conversation: midnight-blue header with the command and a status chip, error message in red,
  « Ce que Kenobi a reçu » can be unfolded. For an error in the open lesson, the chip links to the line in the
  editor.
- « ⋯ » menu of the terminal: keyboard shortcuts (drawn keys), unplug the computer. The drawer's menus open towards
  the side that has room.
- « Run local » executes without sending anything. « Montrer à Kenobi » shares the latest matching run. Both panes
  have their own copy, paste and clear controls. Command-line courses have just the terminal, with one share button
  for the selection or recent command activity.
- Attached files: a « Fichier » tool (paper clip) in the input; while dragging, the input turns dashed blue with
  « Dépose tes fichiers : ils partent avec ton prochain message »; chips « name · N lines »; in the conversation, a
  white card listing the files (blue icon, monospaced name, number of lines) with « Ce que Kenobi a reçu ».
- Mascot: a small tutor robot, dark screen and amber smile, a mentor's cream cape, a book on its chest, a `>>>`
  laptop. The head is the rail's logo (36 px), the favicon and Kenobi's avatar (32 px); while it thinks, it sways
  next to a white bubble with three orange dots. The full body opens an empty session. In the call, the animated head
  replaces the microphone: blinks, head tilted while listening, eyes up while thinking, mouth driven by the voice
  level (`--voice`; reduced motion: `call.js` keeps it at 0, the head stays still and the state still shows). Vector SVG
  drawn from an illustration made for the project.
- Attachments above the input: cream chips with « Envoyer seule » and a cross to remove them.

## Interaction and accessibility

Going from the plan to the conversation uses View Transitions when available. Reduced motion is respected. Controls
have labels, a visible focus and suitable touch targets. Content stays visible without animation.

- What one taps is 44 px under a finger, that is on a touch screen or in a window under 760 px (`--tap`): the control
  grows or, where room is short, answers around its drawn size. Under a mouse it keeps its size, 24 px at least; the edge
  that resizes the terminal is thinner, and the arrow keys move it too.
- Tab starts with « Aller au contenu » and, in a conversation, which opens at its bottom, « Aller à la zone de message ».
  A change of view gives the focus to its title.
- The guided tour is a modal dialog: the focus goes in, Tab goes round its buttons, the arrows change step, Escape closes
  it, the page behind is out of reach meanwhile, and the focus returns to the button that opened it.

- A sliding panel (the context under 960 px, the rail under 760 px) is hidden for good once closed, so Tab and screen
  readers skip it; opening it moves the focus in and makes what lies under the veil inert, closing it gives the focus
  back to its button, and growing the window past its breakpoint closes it.
- Drawing the page again keeps the focus: on the same button, otherwise on the message box or the page.
- Every view opens on one `h1`; the conversation's is the session's title, for screen readers only.
- The top bar never overflows: its buttons keep their size and the breadcrumb gives way (ellipsis). The plugged model
  shrinks to its dot under 1180 px, « Théorie » to its icon under 960 px and « Appeler le tuteur » under 760 px; their
  labels stay their names for screen readers. The state of the session goes under 960 px and, in a conversation under
  480 px, the course: the title keeps the room.
- Toasts sit under the top bar, at the right, and never take a click. A failed save shows as a red mark in the bar
  under 1180 px.
- Focus outlines are 2 px blue (accent on the dark surfaces) and reach 3:1, right against a text field, at a distance
  from the rest; text reaches 4.5:1, placeholders included. The line that draws a field or a box to tick reaches 3:1 too
  (`--control-line`, `--term-control-line`); the lighter lines only separate.
- The tabs of a dialog lose their icons and may wrap under 480 px, and scroll sideways if they still do not fit.
- « Mon compte » tabs follow the tabs pattern: arrow keys, Home and End move between them.

## Visual evidence

The design tool's working folder (`.impeccable/`: review captures, mockups, decision records) stays on the development
computer: it is neither versioned nor published. Public screenshots: `docs/images/`.
