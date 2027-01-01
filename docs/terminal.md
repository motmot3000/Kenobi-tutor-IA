# The terminal

Kenobi's terminal is **your computer's real terminal**, shown in the page. Python and other programming courses
can use an editor and Run. In Linux and Git, the terminal takes the full width: type your commands directly.
Kenobi never types anything itself.

A web page cannot open a terminal on its own: a small program, the **terminal bridge**, does it on your computer.

## Connect this computer's shell to the integrated terminal

1. Open the « Terminal » bar at the bottom of a lesson (or press Ctrl+J), then **« Brancher ce terminal »**.
2. **Download** `kenobi-terminal.py`. The file carries the address of the Kenobi page you downloaded it from, so the
   bridge knows which page it may trust.
3. **Run it** with Python 3.8 or later. The panel gives the exact command for your system; it looks in the folder the
   system names for downloads (Téléchargements…), then in `Downloads`, and picks the latest copy:
   - Linux: `python3 "$(sh -c 'ls -t "$(xdg-user-dir DOWNLOAD)"/kenobi-terminal*.py ~/Downloads/kenobi-terminal*.py' 2>/dev/null | head -n 1)"`
   - macOS: `python3 "$(ls -t ~/Downloads/kenobi-terminal*.py | head -n 1)"`
   - Windows (PowerShell): `py "$((ls "$((New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path)\kenobi-terminal*.py","$HOME\Downloads\kenobi-terminal*.py" -ea 0 | sort LastWriteTime | select -Last 1).FullName)"`,
     or a double-click. On first launch it offers to install `pywinpty` (needed for a real Windows console): a pinned
     version, made for a 64-bit Python 3.8 to 3.15, that pip checks against the SHA-256 written in the bridge.
4. On its first launch it **opens Kenobi already paired**: the link carries an *opening code* that is good for one
   connection and for two minutes (the bridge then hands the page its real code). Otherwise, paste in the panel the
   code printed under « Code à coller dans Kenobi » (`8194-…`).

Keep the bridge's window open while you code; close it (or Ctrl+C) to unplug the terminal.

If the bridge you run is older than the page (bridge before 1.4.0, protocol 3), the page sends it nothing and says
« Télécharge la nouvelle version du pont »: download it again from the panel, close the old window, run the new file.
On the server's computer, update Kenobi and restart `kenobi-terminal.service`.

## What you get

- The default shell of your computer: zsh or bash on Linux and macOS, PowerShell 7 or Windows PowerShell on Windows
  (cmd as a last resort, without command tracking).
- Files in `~/Kenobi/<course>/<lesson>/` (`~/Kenobi/python/<lesson>/` for the Python course). The editor and Run stay
  there: a course or lesson folder that is a link to somewhere else is refused, use its files in the terminal. The work
  folder itself may be a link, to another disk for example (restart the bridge after making it one).
- **Run local** (Ctrl+Enter) saves the editor's file and types the real command: `python3 exercice.py`, `node exercice.js`,
  `bash exercice.sh`, `ruby`, `php`, `go run`, `java`. A second Run is ignored until the shell says the command
  started, and a shell that has exited must be restarted first.
- Run is refused while something else holds the terminal: a program that has not ended, or a question asked by the
  start-up files of the shell. Two cases stay out of sight, where you have to wait for the prompt: anything that runs
  in cmd, which has no command tracking, and the `read` of a plain `sh`.
- Saving keeps the file's permissions (an executable script stays executable); a new file is yours only (0600). The
  file is replaced whole: a crash, a full disk or a power cut leaves the version before. Each save carries the
  modification date of the version the editor holds: if the file changed on disk since (another editor, a command of
  the terminal), the bridge refuses (`conflict`) and the editor offers « Garder ma version » or « Recharger le
  fichier » instead of overwriting; Run waits for that choice.
- What the bridge does not have yet (it is unplugged, the file changed on disk, a save failed) is kept by the browser,
  file by file: changing lesson, reloading or closing the page loses nothing, and the text goes to its own file when the
  terminal is back. The browser forgets it once it is saved.
- The editor and terminal each have copy, paste and clear controls. Clearing the terminal clears the display;
  clearing the editor changes the file (Ctrl+Z to undo).
- Trials stay local, even when they fail. **Montrer à Kenobi** sends the last run's file and output together.
  If you change the code, run it again before sharing. On shells without output tracking, the page warns you
  that only the file can be shared. Ordinary chat messages never include terminal activity automatically.

### C++

Use terminal bridge 1.5.0 or later and a C++20 compiler on the computer running the bridge. If an older bridge
refuses `.cpp`, download the bridge again and restart it. Check `g++ --version` or `clang++ --version` there.
**Run local** builds the current `.cpp` file with `g++` (or `clang++` if `g++` is absent), `-std=c++20 -Wall -Wextra
-Wpedantic` and `-pthread` on POSIX. It runs the resulting `.kenobi-run` (`.kenobi-run.exe` on Windows) in the lesson
folder only after a successful build. The file and the compiler diagnostics or program output can then be shared.

For multiple source files, command-line arguments, sanitizers or a CMake build, use the terminal directly.
Module 11 introduces CMake 3.20+ and CTest. Each lesson has its own folder: copy the source files you want to reuse.

### Linux and Git

The tab keeps up to 12 completed commands from the last 30 minutes of the open lesson session.
**Montrer à Kenobi** sends selected text, or the commands since the previous submission if nothing is selected.
Kenobi receives commands in order with their starting directories, outputs and exit codes,
including successful commands that print nothing. Long outputs are shortened. No reply is triggered by typing.

Closing the terminal, restarting the shell or changing sessions clears the sequence.
A shell without command tracking uses the visible screen for an explicit check instead. Keep secrets out of the
terminal output you share; automatic masking only catches known patterns.

## Options

```text
python3 kenobi-terminal.py [--port N] [--shell SHELL] [--dossier DIR] [--kenobi ADDRESS]
                           [--sans-navigateur] [--brancher] [--nouveau-jeton]
```

- `--kenobi ADDRESS`: allow another Kenobi page, e.g. `https://example.org/Kenobi-tutor-IA/`.
- `--nouveau-jeton`: new pairing code; every browser has to paste it again.
- The bridge takes port 8194, or the next free one up to 8199.

Environment variables, for a service above all (the example in `deploy/` sets the port):

| Variable | Default | Meaning |
|---|---|---|
| `KENOBI_TERMINAL_PORT` | `8194` | port of the bridge; once it is set, no other port is tried |
| `KENOBI_TERMINAL_SHELL` | your usual shell | shell to plug in, like `--shell`: a name of the `PATH` (`fish`) or a full path |
| `KENOBI_WORKSPACE` | `~/Kenobi/python` | folder of the Python course, like `--dossier`; the other courses go next to it, or inside it if its name is not `python` |
| `KENOBI_TERMINAL_ORIGINS` | unset | addresses of Kenobi on the Internet that may use the bridge, separated by commas (`https://example.org`) |
| `KENOBI_TERMINAL_HOME` | `~/.config/kenobi-terminal` (Linux), `~/Library/Application Support/kenobi-terminal` (macOS), `%APPDATA%\kenobi-terminal` (Windows) | folder of the bridge: pairing code, remembered addresses, shell integration |
| `KENOBI_TERMINAL_TOKEN_FILE` | `token` in that folder | file of the pairing code (0600) |

`server.py` reads the port, the folder and the file of the code too, to plug in the page of its own computer: give it the
same values as the bridge.

In the shell, `KENOBI_TERMINAL=1` tells your start-up files where they run. Test it before they start `tmux` or another
shell: only the commands of the shell the bridge started are followed, and Run is refused while another program holds the
terminal.

## Security

The bridge listens on `127.0.0.1` only, refuses foreign `Host` headers (on `/health` as well as on the terminal), and
requires the pairing code. The code is never sent: page and bridge prove to each other that they know it (HMAC over
two fresh numbers and the bridge's port), the bridge first, so another program on the port learns nothing. It is not in
the address or in the browser's command line either, only the one-time opening code is. The page keeps it in memory,
in the encrypted vault (web version, emptied by « Oublier toutes les clés ») or in the tab's session storage, never in
`localStorage`; forgetting it closes the terminal at once, in every tab. Pages from your computer, your local network
or your tailnet are accepted with the code; a page from the Internet only if it is the page you downloaded the bridge
from, or one you allowed with `--kenobi`. Refusals are
explained in the page and in the bridge's window. See [SECURITY.md](../SECURITY.md).

Only the commands you type are followed: the shell integration signs each of its marks with a key that only the
bridge's shell knows, so text printed by a program or a file cannot pass for a command. Sharing shell activity
includes commands and their output, not the contents of the scripts you invoked.

## Protocol

The bridge speaks protocol 3 since 1.4.0 (`PROTOCOL` in `terminal_bridge.py`, `BRIDGE_PROTOCOL_MIN` in `core.js`): the
page opens the WebSocket with the sub-protocol `kenobi-terminal.v1`, sends `{t: "hello", nonce}`, receives `{t: "challenge",
nonce, proofs, protocol, version}`, checks a proof, answers `{t: "auth", proof}`, and gets `ready` (and `paired` with
the real code first, when it came in with the opening code). `/health` tells the protocol, which lets the page warn
about an old bridge before it connects. The pages from before protocol 3 sent the code itself: they are refused.
The bridge answers an `input`, `resize`, `interrupt` or `restart` it cannot do with `{t: "error", message, for}` (and
the `id` of the request, if any).

`open` and `saved` give the date of the file (`mtime`), and `save` sends back the date of the version the page holds, 0
when it saw no file. A `save` that gives another date, or none, does not replace a file that exists: `{t: "conflict",
mtime}`. `run` launches the file as it is on disk; if it brings a `code`, that text is saved first, under the same rule.

While the page is late in reading, the bridge stops reading the shell, which waits. A page that reads nothing for 30
seconds is disconnected, so that the program goes on: it plugs itself in again and gets the end of the output.
The page sends a `ping` now and then, to notice a bridge that hangs. The bridge sends none: on the same computer, the
system ends the connection of a browser that is gone at once, and the next page to come takes the place of a silent one.

## Browsers

Firefox and Chrome both work from the web version (HTTPS). Chrome asks once for permission to reach apps on your
device (Local Network Access): accept it. From a page served over plain HTTP on your network (self-hosted version
opened from another computer), recent Chrome and Edge block the connection to `127.0.0.1`: use Firefox, or serve
Kenobi over HTTPS.

## Self-hosted version

On the computer that runs `server.py`, start the bridge as a service: `python3 terminal_bridge.py --service`
(a systemd unit example is in `deploy/`). The page then gets the token from the server and plugs itself in.
