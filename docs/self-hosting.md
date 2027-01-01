# Self-hosting

Two ways to run your own Kenobi:

- **The web version, from your own static hosting** — the same files as the
  [version without an account](https://lecagibi.ch/Kenobi-tutor-IA/). Everything runs in each visitor's browser; you
  host nothing else. Any static server works:

  ```bash
  python3 -m http.server 8000            # http://localhost:8000
  ```

  To publish it, build the site and copy the result (or take the GitHub Pages artifact, see
  `.github/workflows/pages.yml`) to your web server:

  ```bash
  python3 scripts/build_site.py --out /path/to/site
  ```

  The script copies only what the site needs: no server code, no tests, nothing from `data/runtime/`. It replaces
  `--out` only if the folder is empty or was built by the script (`--force` replaces any other folder), and it never
  erases the repository or the data folder. Serve the result over **HTTPS**: browsers only open the microphone on
  secure pages (`localhost` excepted).

  **Forbid the frames of other sites.** Shown in the frame of another site, a page can be laid under a decoy and clicked
  without knowing it. `config.js` refuses to open Kenobi there, but only a header forbids the frame itself (browsers
  ignore `frame-ancestors` in the `<meta>` policy of the page), and it is your server that sends it:

  ```text
  # Caddy, in the block of the site
  header {
      Content-Security-Policy "frame-ancestors 'self'"
      X-Frame-Options SAMEORIGIN
  }

  # nginx
  add_header Content-Security-Policy "frame-ancestors 'self'" always;
  add_header X-Frame-Options SAMEORIGIN always;

  # Cloudflare Pages, Netlify: a file named _headers at the root of the site, added after each build
  /*
    Content-Security-Policy: frame-ancestors 'self'
    X-Frame-Options: SAMEORIGIN
  ```

  The policy of the page still applies: a browser obeys both. GitHub Pages sends no header of yours: there, only
  `config.js` watches. `server.py` refuses every frame by itself.

  > **Do not publish a copy of the working folder.** Where `server.py` has run, `data/runtime/` holds your progress
  > (sessions, messages, the memory of each course). `.gitignore` keeps it out of Git, not out of a copied folder, and
  > `python3 -m http.server` started in that folder would serve it. Use the output of `build_site.py`.

- **The self-hosted server** — `server.py` serves the interface **and** answers the API. Keys and progress live on
  that computer; several devices of your network can use the same courses.

  ```bash
  python3 server.py                      # http://127.0.0.1:8192
  ```

The rest of this page is about `server.py`.

## Requirements

Python 3.8 or later, standard library only. The local voice installs its own packages in a separate environment
(`python3 scripts/installer_voix.py`, about 1.1 GB) and needs Python 3.10 to 3.14 for that installation.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `KENOBI_HOST` | `127.0.0.1` | interface to listen on (`0.0.0.0` for your network) |
| `KENOBI_PORT` | `8192` | port |
| `KENOBI_DATA_DIR` | `data` | data folder: `default-state.json`, and `runtime/` (progress, course documents, trash) |
| `KENOBI_CONFIG_DIR` | `~/.config/kenobi` (Linux), `~/Library/Application Support/kenobi` (macOS), `%APPDATA%\kenobi` (Windows) | settings and keys (`settings.json`, 0600) |
| `KENOBI_VOICE_DIR` | `~/.local/share/kenobi/voice` (Linux) | local voice (venv, Piper voice, Whisper model) |
| `KENOBI_ALLOWED_HOSTS` | unset | comma-separated names (no port) that may appear in the `Host` header besides the usual ones, e.g. `kenobi.home.example` behind a reverse proxy. See [Use it from other devices](#use-it-from-other-devices). |
| `KENOBI_REMOTE_SETTINGS` | unset | `1` lets pages opened from other computers change the settings (keys!). Only on a trusted network. |
| `KENOBI_GATEWAY_TOKEN_FILE` | `<config>/gateway.token` | token of the voice gateway |
| `MISTRAL_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `ELEVENLABS_API_KEY` | unset | used when no key is saved for that provider |

## Connect a model

Open `http://127.0.0.1:8192` **on the computer that runs the server** (settings are read-only elsewhere), then
Réglages › Modèle d'IA: provider, key, « Charger la liste », model, « Enregistrer et tester ». A key stays tied to
the address it was given for: changing the provider or the address forgets it. The page never receives a key back.

An address is `http(s)://host[:port]/path`, without parameters. Plain `http://` reaches this computer and your own
network only, so that a key never crosses the Internet in the clear: a private address (`10.x`, `172.16` to `172.31`,
`192.168.x`), a tailnet (`100.64.0.0/10`, `*.ts.net`), a name without a dot (`http://ollama:11434/v1`) or a name in
`.local`, `.lan`, `.home.arpa` or `.internal`. Between the two machines the key is not encrypted: do it on a network
you trust, or use `https://` (a reverse proxy). A service on the Internet always needs `https://`. The web version
only accepts `localhost` and `127.0.0.1`: a page cannot reach another machine over plain HTTP.

A model of this computer or of this network has three minutes to load before its first word; a service on the Internet
that stays silent for 30 seconds is said to be unreachable.

Behind an outgoing proxy, start the server with `https_proxy` (and `no_proxy`) in its environment: `https://`
addresses go through it. An `http://` address is always reached directly, whatever `http_proxy` says, since the proxy
would read the key.

If `settings.json` exists but Kenobi does not read it (other accounts can read it, it belongs to another account, it
is a link, the JSON is broken, or a later version of Kenobi wrote it), Kenobi ignores it, says that the saved keys
cannot be read, and refuses to save anything over it: fix the file (`chmod 600`, repair or rename it, or update
Kenobi) and reload the page.

## Run it as a service (Linux, systemd user units)

`deploy/` holds two examples. Adapt the paths, then:

```bash
mkdir -p ~/.config/systemd/user
cp deploy/kenobi-interface.service deploy/kenobi-terminal.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now kenobi-interface.service kenobi-terminal.service
journalctl --user -u kenobi-interface.service -n 50
```

`kenobi-terminal.service` runs `terminal_bridge.py --service`: the page opened on that computer plugs into it
without a code.

## Use it from other devices

With `KENOBI_HOST=0.0.0.0`, other devices of your network open `http://<server>:8192`. Everything works except two
things that browsers reserve for secure pages: the **microphone** (voice call) and, in recent Chrome and Edge, the
connection to a terminal bridge from a plain-HTTP page. Solutions:

- serve Kenobi over HTTPS with a reverse proxy (Caddy, nginx) or `tailscale serve` on a tailnet;
- or use the version without an account on those devices.

Other computers plug their own terminal with the downloaded bridge ([terminal.md](terminal.md)).

**Whoever reaches the port is trusted.** There is no account and no password: every device of the network reads and
saves the same progress, and can talk to Kenobi or call him, on your keys and at your expense. Only the settings and the
server's terminal stay with the server's computer. In the same way the server cannot tell the accounts of that computer
apart: each of them can change the settings and open a terminal with the rights of the account that runs the services.
Do not open Kenobi to a network, nor run it on a computer, that you share with people you do not trust.

**Which addresses are accepted.** Every route answers **403** when the `Host` header of the request does not name the
server, so that a web page cannot reach your progress and your key through a domain name that it points to your
computer (DNS rebinding). Accepted: an IP address, `localhost`, the name of the machine, any `*.local` (mDNS) or
`*.ts.net` (tailnet) name, a name without a dot, the name in `KENOBI_HOST` when it is one, and the names listed in
`KENOBI_ALLOWED_HOSTS`. A real domain name (for example behind a reverse proxy) must be listed there:

```bash
KENOBI_ALLOWED_HOSTS=kenobi.home.example,kenobi.example.org python3 server.py
```

A connection that stays silent, or a body that stops coming, is closed after 30 seconds.

## Voice gateway

`gateway.py` lets an outside voice-call application running on the same computer (a phone line, for example) talk
to Kenobi like to an agent, through an OpenAI-compatible endpoint. Kenobi answers in the latest session of the
active course with phone rules (the caller has no screen: no blocks, no multiple-choice cards, no code read aloud)
and the turns join the session's discussion, which open pages merge.

```bash
python3 gateway.py --creer-jeton     # creates <config>/gateway.token (0600) and prints its path, never the token
python3 gateway.py --etat            # open or closed
```

The call application then uses:

- `GET http://127.0.0.1:8192/health` → `{"status": "ok", "app": "kenobi", "gateway": true}`;
- `POST http://127.0.0.1:8192/v1/chat/completions` with `Authorization: Bearer <token>`, `"model": "kenobi"`,
  `"stream": true` and the caller's sentence as the last user message (body ≤ 512 KiB, else 413). Only loopback
  requests are served. Leading bracketed instruction lines that a call application may add (`[Mode appel vocal …]`)
  are dropped: Kenobi has its own phone rules. With nothing left in that message, the one before it is used if it has
  had no reply yet; otherwise the request gets a 400, a sentence is never asked twice.

One reply at a time: a sentence that arrives during a reply (the caller cut Kenobi off, for example) waits for its
end, 30 seconds at most; after that it is refused (a 409, or an error in the stream) and leaves no trace. The
discussion keeps the order in which things were said. Closing the connection stops Kenobi: the reply stays in the
discussion, marked as stopped, once a first sentence of it was sent; otherwise the question goes too, and the call
application sends these words again with the next ones.

A session takes 300 messages of calls, about an hour. The call then goes on in a new session of the same lesson, which
starts with the same contract (`continues` holds the id of the full one); nothing is removed, and Kenobi keeps the
thread.

A failure once the stream has started comes as `data: {"error": {"message", "type"}}`; `data: [DONE]` ends the stream
either way.

Delete the token file to close the gateway.

## Backups

Progress lives in `data/runtime/` (`state.json`, one folder per course with `MEMORY.md` and the imported
`COURSE.md`). Back it up like any folder. `~/.config/kenobi/settings.json` holds keys: never put it in a shared
backup.

`state.json` holds everything; a `MEMORY.md` is a readable summary of a course (its 20 latest sessions), written again
when it changes. The page saves up to 64 MiB, hundreds of long sessions; past that it says so, and deleting a course
makes room.

**The trash.** A course you delete is kept in `data/runtime/corbeille/<course>-<date>-<time>/`: `course.json` (its plan,
sessions and memory), `MEMORY.md` and `COURSE.md`. Kenobi never empties this folder: delete the copies you do not want
any more whenever you like. To bring a course back, stop the server, add the content of its `course.json` to the
`courses` list of `state.json`, and move its `COURSE.md` to `data/runtime/<course>/`. A folder of `data/runtime/` that
only holds a `COURSE.md` comes from an import that was given up: it can go too.

## Tests

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
node --test tests/*.test.js
```

To try changes without touching your progress, run a second instance with its own folders. The data folder must
hold the shipped plans first:

```bash
mkdir -p /tmp/kenobi/data
cp data/default-state.json data/plan-formation-*.md /tmp/kenobi/data/
KENOBI_PORT=8293 KENOBI_DATA_DIR=/tmp/kenobi/data KENOBI_CONFIG_DIR=/tmp/kenobi/config python3 server.py
```

Without `default-state.json` in `KENOBI_DATA_DIR`, the server answers `500` to `api/state`.
