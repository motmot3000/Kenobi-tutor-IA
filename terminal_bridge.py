"""Pont du terminal de Kenobi : branche le terminal habituel de l'ordinateur sur l'interface.

Le pont lance le shell par défaut de l'ordinateur (zsh ou bash sous Linux et macOS, PowerShell sous Windows) dans
un pseudo-terminal et le relie au panneau « Terminal » de Kenobi par WebSocket.

- Sur l'ordinateur qui fait tourner server.py, il peut tourner en service (`kenobi-terminal.service`, option
  --service) : l'interface lit son jeton toute seule.
- Sur un autre ordinateur, on le télécharge depuis Kenobi (Terminal › Brancher) puis on le lance :
  `python3 kenobi-terminal.py` (Linux, macOS) ou `py kenobi-terminal.py` / double-clic (Windows). Au premier
  lancement, il ouvre Kenobi déjà branché ; sinon il affiche un code à coller dans Kenobi (Terminal › Brancher).

Sécurité : il n'écoute que la boucle locale, refuse tout hôte autre qu'elle (rebond DNS) et toute connexion sans le
jeton. Le jeton est la preuve du jumelage, et il ne circule pas : la page et le pont se prouvent l'un à l'autre qu'ils
le connaissent. Une page de cet ordinateur, du réseau local ou du tailnet qui le prouve est acceptée, quelle que soit
l'adresse par laquelle Kenobi a été ouvert ; une page d'Internet ne l'est que si elle a téléchargé ce pont ou si on
l'a donnée avec --kenobi. Le lien qui ouvre Kenobi ne porte qu'un code d'ouverture à usage unique. L'intégration du
shell, incluse dans ce fichier, marque chaque commande (séquences OSC 633, signées d'une clé que seul le shell du
pont connaît) : le pont en tire la commande, sa sortie et son code de retour. Kenobi ne tape jamais rien.

Un seul fichier, bibliothèque standard, Python 3.8 ou plus. Windows : module `pywinpty` en plus (proposé au premier
lancement).
"""
import argparse
import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import os
import platform
import queue
import re
import secrets
import shlex
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.request
import webbrowser
from pathlib import Path
from urllib.parse import urlsplit

WINDOWS = os.name == "nt"
if not WINDOWS:
    import fcntl
    import pty
    import pwd
    import termios

VERSION = "1.5.1"
# 2 : un refus est expliqué dans la WebSocket (code faux, adresse refusée) ; toute page locale entre avec le jeton.
# 3 : le jeton ne circule plus. Page et pont se prouvent l'un à l'autre qu'ils le connaissent (message `hello`, puis
#     `challenge`, puis `auth`) ; le lien qui ouvre Kenobi porte un code d'ouverture à usage unique, que le pont
#     échange contre le jeton (message `paired`). Les pages d'avant, qui envoyaient le jeton, n'entrent plus.
PROTOCOL = 3
# Remplie par Kenobi au téléchargement (Terminal › Brancher) : l'adresse de la page qui l'a téléchargé.
EMBEDDED_KENOBI_URL = ""
HOST = "127.0.0.1"
DEFAULT_PORT = 8194
SPARE_PORTS = range(8195, 8200)
DEFAULT_ORIGINS = ("http://127.0.0.1:8192", "http://localhost:8192")
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
SUBPROTOCOL = "kenobi-terminal.v1"
TOKEN_RE = re.compile(r"[0-9a-f]{48}")
ORIGIN_RE = re.compile(r"https?://(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d{1,5})?", re.IGNORECASE)
# Adresses qui ne sont pas sur Internet : réseau local, tailnet (100.64.0.0/10, *.ts.net), noms sans domaine.
CGNAT = ipaddress.ip_network("100.64.0.0/10")
LOCAL_SUFFIXES = (".localhost", ".local", ".lan", ".home", ".home.arpa", ".internal", ".ts.net")
CLOSE_BAD_CODE = 4401
AUTH_TIMEOUT = 10
OPEN_CODE_TTL = 120
PROOF_LABEL = "kenobi-terminal.v3"
NONCE_RE = re.compile(r"[0-9a-f]{16,64}")
MAX_FRAME = 2 * 1024 * 1024
MAX_FILE = 512 * 1024
MAX_SCRIPT = 200 * 1024
MAX_PENDING_WRITE = 1024 * 1024
REPLAY_LIMIT = 256 * 1024
CAPTURE_HEAD = 64 * 1024
CAPTURE_TAIL = 64 * 1024
HIGH_WATER = 1024 * 1024
MAX_UNTERMINATED_MARK = 16 * 1024
DRAIN_TIMEOUT = 30
FIRST_MARK_DELAY = 20
LEFTOVER_AGE = 60
# Seconds between two looks at a running shell, and those left to a shell whose terminal is closed.
END_CHECK = 1.0
KILL_DELAY = 5
LESSON_RE = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
FILE_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}")
TEXT_SUFFIXES = {
    ".py", ".txt", ".csv", ".json", ".md", ".toml", ".cfg", ".ini", ".xml",
    ".html", ".css", ".js", ".sql", ".yaml", ".yml",
    ".sh", ".mjs", ".ts", ".c", ".h", ".hpp", ".cpp", ".java", ".rs", ".go", ".rb", ".php",
}
# Ce que Run sait lancer d'un clic : un interpréteur par extension. Le reste se tape dans le terminal.
RUNNERS = {".js": "node", ".mjs": "node", ".sh": "bash", ".rb": "ruby", ".php": "php", ".go": "go run", ".java": "java"}
SCRIPT_PROGRAM_RE = re.compile(r"(?:node|nodejs|bash|sh|zsh|ruby|php|java)(?:\.exe)?$", re.IGNORECASE)
PYTHON_PROGRAM_RE = re.compile(r"(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$", re.IGNORECASE)
CPP_PROGRAM_RE = re.compile(r"(?:g\+\+|clang\+\+|c\+\+)(?:\.exe)?$", re.IGNORECASE)
POWERSHELL_KINDS = {"pwsh", "powershell"}
# Shells that edit the line being typed themselves: at their prompt, the terminal neither echoes nor waits for Enter.
LINE_EDITORS = {"bash", "zsh", "fish"} | POWERSHELL_KINDS
RUN_REFUSED = {
    "busy": "Un programme tourne encore dans le terminal : arrête-le (Ctrl+C), puis relance.",
    "starting": "Le terminal n’attend pas encore de commande : réponds à sa question s’il en pose une, ou patiente un "
                "instant, puis relance.",
}
SHELL_LABELS = {
    "zsh": "zsh", "bash": "bash", "fish": "fish", "sh": "sh", "dash": "sh",
    "pwsh": "PowerShell 7", "powershell": "Windows PowerShell", "cmd": "Invite de commandes",
}
OS_LABELS = {"Darwin": "macOS", "Windows": "Windows", "Linux": "Linux"}
# pywinpty, for a real Windows console: the last version with a ready-made file for each Python, from the newest, and the
# SHA-256 PyPI gives for these files (Intel and ARM). pip refuses any other file, and compiles nothing.
WINPTY = (
    ((3, 10), "3.1.2", (
        "197cb43a5a1c6ed5836907fdcb3f008883386bcdaa05ae0cfdf4848b3624e237",
        "6b351d5853e0899179f1e82a53c5ebd0d6ea8dca023f1b7f7082f2837002018a",
        "a58997fa8519694725dca4a297aa7bebada3675263742cfb12fbc5eb09d466e7",
        "0cd10bc1a08dbb92c8d951f042c93510394862e08a7d1e5d5a3514f798cfdb0e",
        "220e30a8cccd7f0be3356d4e3e56fdcda2ae45edc1de526b440c4031fe9308da",
        "50e6504a1d616542036221e3ae38363600b6839f958142c1950a661c938b3a1e",
        "d968dc4300b497f048318387781ed9931dc0038815f25b4f642a1749448769cb",
        "804e90d912ba17a246972209c6ae0358ef7c9fe958c2e5388183521113e9131e",
        "fe0abcffd095642c78ba7c6abf4cc8129dce9568e97a1c9194eea23383d0de29",
        "30235f396856fbc03c9bb181b4e27bf50f7b355e432e5731729063d920a09867",
        "980af688956fe78c87882682732e6eea45aa0b8d10a9628812e95878264d5204",
        "81d83678211cc6f8cd2954e98a8a18d8e5de1e0666900a1df8da70f33572d34d",
        "ed5c5ca288001590fbf1d5a52c6389f0f6ae7e4751bdc8b2f8f9c7249f266f9b",
        "0a40537712279ed74d5884b1af9037add1ed4b2e2339e9152268b582abad3a57",
        "b8c47556fbf19595898dd75f45763072ff1160b080eefabeae8cc43c5acbd720",
        "7af19f25e769f0c70f5920ce0964c508abdfe01e676cf05d5ed935848d8c782e",
    )),
    ((3, 9), "3.0.3", ("0f10e81d52d7f2c4d927f645f247028e64eaf205a3ed9e64dbd998122108a218",)),
    ((3, 8), "2.0.13", ("61d420c2116c0212808d31625611b51caf621fe67f8a6377e2e8b617ea1c1f7d",)),
)

_ANSI_RE = re.compile(
    r"\x1b\[[0-?]*[ -/]*[@-~]"          # CSI : couleurs, curseur
    r"|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)"  # OSC : titre de fenêtre…
    r"|\x1b[PX^_][^\x1b]*\x1b\\"        # DCS, SOS, PM, APC
    r"|\x1b[ -/]+[0-~]"                  # jeux de caractères (ESC ( B)
    r"|\x1b[0-~]"                        # séquences courtes (ESC =, ESC 7, ESC c…)
    r"|\x1b"
)
_CONTROL_RE = re.compile(r"[\x00-\x07\x0b\x0c\x0e-\x1f\x7f]")
# Ce que clean_output lit dans la sortie : l'effacement de ligne (ESC [ K) compte, les autres séquences sont ignorées ;
# le reste est du texte, ou l'un des trois caractères qui bougent le curseur.
_OUTPUT_RE = re.compile(r"\x1b\[([012]?)K|" + _ANSI_RE.pattern + r"|([^\x1b\n\r\x08]+)|([\n\r\x08])")


class BridgeError(Exception):
    """Demande refusée : le message est montré tel quel dans l'interface."""


class FileConflict(BridgeError):
    """The page wants to replace a version of the file that is no longer the one on disk."""

    def __init__(self, mtime):
        super().__init__("Le fichier a changé sur le disque depuis que tu l’as ouvert : ta version n’est pas enregistrée.")
        self.mtime = mtime


class ProtocolError(Exception):
    """Trame WebSocket non conforme : la connexion est fermée."""


# ── Intégration des shells (marques OSC 633) ────────────────────────────────

ZSH_ENV = r"""# Kenobi : ce dossier sert de ZDOTDIR au démarrage du terminal intégré.
# On charge le .zshenv habituel, puis zsh lit le .zshrc voisin.
__kenobi_zdotdir="$ZDOTDIR"
ZDOTDIR="${KENOBI_USER_ZDOTDIR:-$HOME}"
if [[ -f "$ZDOTDIR/.zshenv" ]]; then
  source "$ZDOTDIR/.zshenv"
fi
KENOBI_USER_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="$__kenobi_zdotdir"
unset __kenobi_zdotdir
"""

ZSH_RC = r"""# Kenobi : configuration habituelle de zsh, puis repérage des commandes (marques OSC 633).
# La clé de ce terminal signe chaque marque : seul le shell du pont la connaît. Elle reste dans une variable du shell
# (pas dans l'environnement) pour que les programmes lancés d'ici ne puissent pas en forger.
__kenobi_tail="${KENOBI_MARK_KEY:+;$KENOBI_MARK_KEY}"
unset KENOBI_MARK_KEY
ZDOTDIR="${KENOBI_USER_ZDOTDIR:-$HOME}"
unset KENOBI_USER_ZDOTDIR
if [[ -f "$ZDOTDIR/.zshrc" ]]; then
  source "$ZDOTDIR/.zshrc"
fi

__kenobi_escape() {
  __kenobi_reply="${1//\\/\\\\}"
  __kenobi_reply="${__kenobi_reply//$'\n'/\\n}"
  __kenobi_reply="${__kenobi_reply//$'\a'/}"
  __kenobi_reply="${__kenobi_reply//$'\e'/}"
}

__kenobi_precmd() {
  local kenobi_status=$?
  if [[ -n "${__kenobi_running-}" ]]; then
    builtin printf '\e]633;D;%s%s\a' "$kenobi_status" "$__kenobi_tail"
    __kenobi_running=
  fi
  __kenobi_escape "$PWD"
  builtin printf '\e]633;P;Cwd=%s%s\a' "$__kenobi_reply" "$__kenobi_tail"
  builtin printf '\e]633;A%s\a' "$__kenobi_tail"
}

__kenobi_preexec() {
  __kenobi_running=1
  __kenobi_escape "$1"
  builtin printf '\e]633;E;%s%s\a' "$__kenobi_reply" "$__kenobi_tail"
  builtin printf '\e]633;C%s\a' "$__kenobi_tail"
}

autoload -Uz add-zsh-hook
precmd_functions=(__kenobi_precmd ${precmd_functions[@]})
add-zsh-hook preexec __kenobi_preexec
"""

BASH_RC = r"""# Kenobi : configuration habituelle de bash, puis repérage des commandes (marques OSC 633).
# La clé de ce terminal signe chaque marque (voir ZSH_RC) : elle reste dans une variable du shell, pas dans l'environnement.
__kenobi_tail="${KENOBI_MARK_KEY:+;$KENOBI_MARK_KEY}"
unset KENOBI_MARK_KEY
if [ -f "$HOME/.bashrc" ]; then
  . "$HOME/.bashrc"
fi

__kenobi_escape() {
  __kenobi_reply="${1//\\/\\\\}"
  __kenobi_reply="${__kenobi_reply//$'\n'/\\n}"
  __kenobi_reply="${__kenobi_reply//$'\a'/}"
  __kenobi_reply="${__kenobi_reply//$'\e'/}"
}

__kenobi_running=""
__kenobi_ready=""
__kenobi_last=0

__kenobi_status() {
  __kenobi_last=$?
}

__kenobi_precmd() {
  if [ -n "$__kenobi_running" ]; then
    printf '\e]633;D;%s%s\a' "$__kenobi_last" "$__kenobi_tail"
    __kenobi_running=""
  fi
  __kenobi_escape "$PWD"
  printf '\e]633;P;Cwd=%s%s\a' "$__kenobi_reply" "$__kenobi_tail"
  printf '\e]633;A%s\a' "$__kenobi_tail"
  __kenobi_ready=1
}

__kenobi_preexec() {
  [ -n "$__kenobi_ready" ] || return
  [ -n "${COMP_LINE-}" ] && return
  __kenobi_ready=""
  local line
  line=$(HISTTIMEFORMAT= builtin history 1)
  if [[ $line =~ ^[[:space:]]*[0-9]+[*]?[[:space:]]+(.*)$ ]]; then
    line="${BASH_REMATCH[1]}"
  else
    line="$BASH_COMMAND"
  fi
  __kenobi_escape "$line"
  printf '\e]633;E;%s%s\a' "$__kenobi_reply" "$__kenobi_tail"
  printf '\e]633;C%s\a' "$__kenobi_tail"
  __kenobi_running=1
}

trap '__kenobi_preexec' DEBUG
PROMPT_COMMAND="__kenobi_status${PROMPT_COMMAND:+; $PROMPT_COMMAND}; __kenobi_precmd"
"""

# PowerShell 5.1 et 7 : le prompt habituel (profil compris) est gardé, on l'entoure des marques.
POWERSHELL_INTEGRATION = r"""
if (-not $Global:__KenobiTerminal) {
  $Global:__KenobiTerminal = $true
  $Global:__KenobiRunning = $false
  $Global:__KenobiPrompt = $function:prompt
  # La clé de ce terminal signe chaque marque (voir ZSH_RC) : gardée dans la session, retirée de l'environnement.
  $Global:__KenobiTail = if ($env:KENOBI_MARK_KEY) { ";$($env:KENOBI_MARK_KEY)" } else { '' }
  Remove-Item Env:KENOBI_MARK_KEY -ErrorAction SilentlyContinue

  function Global:__KenobiEscape([string] $value) {
    if ($null -eq $value) { return '' }
    $value = $value.Replace('\', '\\').Replace("`n", '\n').Replace("`r", '')
    return $value.Replace([string][char]7, '').Replace([string][char]27, '')
  }

  function Global:prompt {
    $kenobiOk = $global:?
    $kenobiCode = $global:LASTEXITCODE
    $e = [char]27
    $b = [char]7
    $marks = ''
    if ($Global:__KenobiRunning) {
      $Global:__KenobiRunning = $false
      if ($kenobiOk) { $code = 0 }
      elseif ($kenobiCode -is [int] -and $kenobiCode -ne 0) { $code = $kenobiCode }
      else { $code = 1 }
      $marks += "$e]633;D;$code$($Global:__KenobiTail)$b"
    }
    $marks += "$e]633;P;Cwd=$(__KenobiEscape $PWD.ProviderPath)$($Global:__KenobiTail)$b$e]633;A$($Global:__KenobiTail)$b"
    if ($Global:__KenobiPrompt) { $text = & $Global:__KenobiPrompt } else { $text = "PS $($PWD.ProviderPath)> " }
    $global:LASTEXITCODE = $kenobiCode
    return $marks + $text
  }

  if (Get-Command PSConsoleHostReadLine -ErrorAction SilentlyContinue) {
    $Global:__KenobiReadLine = $function:PSConsoleHostReadLine
    function Global:PSConsoleHostReadLine {
      $line = & $Global:__KenobiReadLine
      if ($line -and $line.Trim()) {
        $Global:__KenobiRunning = $true
        [Console]::Write("$([char]27)]633;E;$(__KenobiEscape $line)$($Global:__KenobiTail)$([char]7)$([char]27)]633;C$($Global:__KenobiTail)$([char]7)")
      }
      return $line
    }
    # Outside Windows, Run empties the line being typed with Ctrl+E, Ctrl+U (clearing_keys): this mode has no Ctrl+U.
    if ($PSVersionTable['Platform'] -eq 'Unix' -and (Get-PSReadLineOption).EditMode -eq 'Windows') {
      Set-PSReadLineKeyHandler -Chord 'Ctrl+u' -Function RevertLine
    }
  }
}
"""


# ── Emplacements et configuration (partagés avec server.py) ─────────────────


def configured_port():
    try:
        return int(os.environ.get("KENOBI_TERMINAL_PORT", DEFAULT_PORT))
    except ValueError:
        return DEFAULT_PORT


def config_dir():
    explicit = os.environ.get("KENOBI_TERMINAL_HOME")
    if explicit:
        return Path(os.path.expanduser(explicit))
    if WINDOWS:
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "kenobi-terminal"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "kenobi-terminal"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "kenobi-terminal"


def token_path():
    explicit = os.environ.get("KENOBI_TERMINAL_TOKEN_FILE")
    return Path(os.path.expanduser(explicit)) if explicit else config_dir() / "token"


def _private_file(path):
    try:
        info = os.lstat(path)
    except OSError:
        return False
    if not path.is_file() or path.is_symlink():
        return False
    return WINDOWS or (info.st_uid == os.getuid() and not info.st_mode & 0o077)


def read_token(path=None):
    """Jeton du pont, ou None si le fichier manque ou n'est pas privé (0600, même propriétaire)."""
    path = Path(path or token_path())
    if not _private_file(path):
        return None
    try:
        value = path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        return None
    return value if TOKEN_RE.fullmatch(value) else None


def write_private(path, text):
    """Writes a file only its owner can read (0600). A folder that was already there keeps its rights."""
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Always a new file: a link that someone left there is never followed.
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            output.write(text)
        os.replace(temporary, path)
    except BaseException:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise


def write_token(path, token):
    write_private(path, token)


def fsync_folder(descriptor):
    """Makes the new name of a file survive a power cut. Windows has no such call (None), some file systems refuse it."""
    if descriptor is None:
        return
    try:
        os.fsync(descriptor)
    except OSError:
        pass


def load_settings():
    """Addresses of Kenobi the bridge remembers. Only what has the right shape is kept of a file edited by hand or
    damaged: it must not keep the bridge from starting."""
    try:
        value = json.loads((config_dir() / "settings.json").read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        value = None
    settings = value if isinstance(value, dict) else {}
    origins, pages = settings.get("origins"), settings.get("pages")
    origins = origins if isinstance(origins, list) else []
    pages = pages if isinstance(pages, dict) else {}
    settings["origins"] = [item for item in origins if isinstance(item, str) and normalize_origin(item)]
    settings["pages"] = {origin: page for origin, page in pages.items()
                         if isinstance(page, str) and kenobi_page(page)[0] == origin}
    return settings


def save_settings(settings):
    write_private(config_dir() / "settings.json", json.dumps(settings, ensure_ascii=False, indent=2))


def normalize_origin(value):
    text = str(value or "").strip().rstrip("/")
    return text.lower() if ORIGIN_RE.fullmatch(text) else None


def kenobi_page(value):
    """Adresse de Kenobi → (origine, page). La version web peut vivre dans un sous-dossier
    (https://exemple.github.io/Kenobi-tutor-IA/) : l'origine sert aux contrôles, la page au lien qui l'ouvre."""
    text = str(value or "").strip()
    origin = normalize_origin(text)
    if origin:
        return origin, origin + "/"
    try:
        parts = urlsplit(text)
    except ValueError:  # crochet IPv6 non fermé…
        return None, None
    if parts.query or parts.fragment or parts.username or parts.password:
        return None, None
    origin = normalize_origin(f"{parts.scheme}://{parts.netloc}") if parts.scheme and parts.netloc else None
    if not origin or not re.fullmatch(r"/[A-Za-z0-9._~%/-]*", parts.path or "/"):
        return None, None
    path = parts.path or "/"
    if not path.endswith("/"):
        # Seul un nom de page (index.html) se retire : un nom de dépôt peut contenir un point (kenobi.v2).
        last = path.rsplit("/", 1)[-1]
        path = path[:-len(last)] if last.lower().endswith((".html", ".htm")) else path + "/"
    return origin, origin + path


def local_origin(value):
    """Vrai pour une page servie par cet ordinateur, le réseau local ou le tailnet : jamais par Internet."""
    origin = normalize_origin(value)
    if not origin:
        return False
    host = urlsplit(origin).hostname or ""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return "." not in host or host.endswith(LOCAL_SUFFIXES)
    if getattr(address, "ipv4_mapped", None):
        address = address.ipv4_mapped
    return address.is_loopback or address.is_private or address.is_link_local or address in CGNAT


def auth_proof(role, secret, port, page_nonce, bridge_nonce):
    """Preuve (HMAC-SHA256) qu'on connaît `secret`, sans le dire. Elle porte le rôle (« bridge » ou « page »), le port
    du pont et les deux nonces : une preuve ne sert qu'une fois, pour ce pont, et un processus qui ferait relais entre
    la page et un autre pont ne peut pas la réutiliser."""
    message = f"{PROOF_LABEL}|{role}|{port}|{page_nonce}|{bridge_nonce}"
    return hmac.new(secret.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).hexdigest()


def exit_code(status):
    """Code de retour d'un processus attendu par waitpid (os.waitstatus_to_exitcode n'existe qu'à partir de 3.9)."""
    if hasattr(os, "waitstatus_to_exitcode"):
        return os.waitstatus_to_exitcode(status)
    return os.WEXITSTATUS(status) if os.WIFEXITED(status) else -os.WTERMSIG(status)


# ── Utilitaires ─────────────────────────────────────────────────────────────


def pretty_path(path, home=None):
    text = str(path)
    home = home or str(Path.home())
    if text == home:
        return "~"
    if text.startswith(home + os.sep):
        return "~" + os.sep + text[len(home) + 1:]
    return text


def shell_path(path, home=None):
    """Chemin à taper dans un shell POSIX : ~/… sans guillemets quand c'est possible."""
    home = home or str(Path.home())
    text = str(path)
    if text.startswith(home + os.sep):
        return "~/" + shlex.quote(text[len(home) + 1:])
    return shlex.quote(text)


def powershell_path(path, home=None):
    home = home or str(Path.home())
    text = str(path)
    if text.startswith(home + os.sep) and re.fullmatch(r"[A-Za-z0-9_.\\/-]+", text[len(home) + 1:]):
        return "~" + os.sep + text[len(home) + 1:]
    # PowerShell prend aussi ‘ ’ ‚ ‛ pour des guillemets simples : on double chacun, comme l'apostrophe.
    return "'" + re.sub("['\u2018\u2019\u201a\u201b]", lambda match: match.group(0) * 2, text) + "'"


def descriptor_path(descriptor):
    """Real place of an open file, links resolved, or None where the system does not say (Linux does, in /proc)."""
    try:
        return os.readlink(f"/proc/self/fd/{descriptor}")
    except OSError:
        return None


def shell_kind(path):
    name = Path(str(path)).name.lower()
    return name[:-4] if name.endswith(".exe") else name


def clearing_keys(kind):
    """Keys that empty the line being typed at the prompt, or Run would add its command to it."""
    if kind == "cmd" or (WINDOWS and kind in POWERSHELL_KINDS):
        # Ctrl+End, Ctrl+Home. Escape would do too, but the console reads it as Alt when a letter follows at once.
        return b"\x1b[1;5F\x1b[1;5H"
    return b"\x05\x15"  # Ctrl+E, Ctrl+U


def find_executable(name, folders=None):
    """Chemin absolu d'un programme des dossiers du PATH, jamais celui du dossier courant : sous Windows,
    shutil.which le cherche d'abord là (un pwsh.exe posé dans Téléchargements serait lancé), et un élément vide ou
    relatif du PATH y mène aussi."""
    if folders is None:
        folders = os.environ.get("PATH", "").split(os.pathsep)
    names = [name]
    if WINDOWS:
        extensions = [item for item in os.environ.get("PATHEXT", ".COM;.EXE;.BAT;.CMD").split(";") if item]
        if not name.lower().endswith(tuple(item.lower() for item in extensions)):
            names = [name + item for item in extensions]
    for folder in folders:
        folder = folder.strip('"')
        if not folder or not os.path.isabs(folder):
            continue
        for candidate in names:
            path = os.path.join(folder, candidate)
            if os.path.isfile(path) and os.access(path, os.X_OK):
                return path
    return None


def detect_shell():
    explicit = os.environ.get("KENOBI_TERMINAL_SHELL")
    if explicit and not os.path.isabs(explicit):
        explicit = find_executable(explicit)
    if WINDOWS:
        root = os.environ.get("SystemRoot", r"C:\Windows")
        candidates = [
            explicit,
            find_executable("pwsh"),
            find_executable("powershell") or os.path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
            os.environ.get("ComSpec") or os.path.join(root, "System32", "cmd.exe"),
        ]
        for candidate in candidates:
            if candidate and os.path.isfile(candidate):
                return candidate
        return "cmd.exe"
    candidates = [explicit, os.environ.get("SHELL")]
    try:
        candidates.append(pwd.getpwuid(os.getuid()).pw_shell)
    except KeyError:
        pass
    candidates += ["/bin/zsh", "/bin/bash", "/bin/sh"]
    for candidate in candidates:
        if candidate and os.path.isabs(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return "/bin/sh"


def detect_python():
    """Commande à taper pour lancer Python dans le terminal, et sa version."""
    if WINDOWS:
        python = find_executable("python")
        names = ["python"] if python and "windowsapps" not in python.lower() else []
        names += ["py"] if find_executable("py") else []
    else:
        names = [name for name in ("python3", "python") if find_executable(name)]
    for name in names:
        try:
            result = subprocess.run([find_executable(name), "--version"], capture_output=True, text=True, timeout=5)
            version = (result.stdout or result.stderr).strip()
        except (OSError, subprocess.SubprocessError):
            continue
        if version.lower().startswith("python 3"):
            return name, version
    return None, ""


def unescape_mark(value):
    return re.sub(r"\\(\\|n)", lambda match: "\\" if match.group(1) == "\\" else "\n", value)


def _command_segments(command):
    """Mots d'une ligne de commande, coupés aux séparateurs (&&, ||, ;, |, &, redirections…). ValueError si les
    guillemets sont mal fermés."""
    lexer = shlex.shlex(command, posix=not WINDOWS, punctuation_chars=True)
    lexer.whitespace_split = True
    segments, words = [], []
    for token in lexer:
        if set(token) <= set("();<>|&"):
            if words:
                segments.append(words)
            words = []
        else:
            words.append(token)
    if words:
        segments.append(words)
    return segments


def clean_output(raw, home=None):
    """Texte lisible d'une sortie de terminal : sans couleurs, retours chariot et effacements de ligne appliqués,
    ~ pour le dossier personnel.

    Un seul passage, linéaire : chaque ligne est un tableau de caractères avec un curseur. Un retour arrière en bout
    de ligne retire le dernier caractère (les shells effacent avec « \\b \\b »), ailleurs il recule seulement le curseur,
    pour que le texte suivant écrase l'ancien."""
    text = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)
    lines = []
    line = []
    column = 0
    for match in _OUTPUT_RE.finditer(text):
        erase, run, control = match.groups()
        if run:
            run = _CONTROL_RE.sub("", run)
            if column > len(line):
                line.extend(" " * (column - len(line)))
            line[column:column + len(run)] = run
            column += len(run)
        elif control == "\n":
            lines.append("".join(line).rstrip())
            line, column = [], 0
        elif control == "\r":
            column = 0
        elif control == "\x08":
            if column and column == len(line):
                line.pop()
            column = max(column - 1, 0)
        elif erase in ("", "0"):
            del line[column:]
        elif erase == "1":
            covered = min(column + 1, len(line))
            line[:covered] = " " * covered
        elif erase == "2":
            line.clear()
    lines.append("".join(line).rstrip())
    while lines and not lines[-1]:
        lines.pop()
    while lines and not lines[0]:
        lines.pop(0)
    text = "\n".join(lines)
    home = home or str(Path.home())
    return text.replace(home + "/", "~/").replace(home + "\\", "~\\")


def _partial_suffix(data, marker):
    """Longueur de la fin de `data` qui commence `marker` (marque coupée entre deux lectures)."""
    for size in range(min(len(marker) - 1, len(data)), 0, -1):
        if marker.startswith(data[-size:]):
            return size
    return 0


def websocket_accept(key):
    digest = hashlib.sha1((key + WS_GUID).encode("ascii")).digest()
    return base64.b64encode(digest).decode("ascii")


def unmask(payload, mask):
    if not payload:
        return payload
    size = len(payload)
    key = (mask * (size // 4 + 1))[:size]
    return (int.from_bytes(payload, "little") ^ int.from_bytes(key, "little")).to_bytes(size, "little")


def encode_frame(opcode, payload=b"", mask=None):
    """Trame WebSocket ; `mask` (4 octets) seulement côté client, utile aux tests."""
    header = bytearray([0x80 | opcode])
    size = len(payload)
    flag = 0x80 if mask else 0
    if size < 126:
        header.append(flag | size)
    elif size < 65536:
        header.append(flag | 126)
        header += struct.pack("!H", size)
    else:
        header.append(flag | 127)
        header += struct.pack("!Q", size)
    if mask:
        header += mask
        payload = unmask(payload, mask)
    return bytes(header) + payload


# ── Repérage des commandes ──────────────────────────────────────────────────


class CommandTracker:
    """Lit les marques OSC 633 de l'intégration du shell et capture chaque commande avec sa sortie.

    A : invite affichée (le shell attend) · P;Cwd=… : dossier courant · E;… : ligne de commande ·
    C : début de l'exécution · D;n : fin, code de retour n.

    Avec une `key`, chaque marque se termine par « ;<key> » : le shell du pont la connaît, pas les programmes qu'il
    lance. Une marque qui ne la porte pas (texte forgé dans une sortie, fichier affiché) est retirée de l'affichage
    et ignorée. Sans `key`, toutes les marques sont crues (tests).
    """

    MARK = b"\x1b]633;"

    def __init__(self, home=None, key=None):
        self.home = home or str(Path.home())
        self.key = key
        self.pending = b""
        self.seen = False
        self.idle = False
        self.cwd = None
        self.command = None
        self.capturing = False
        self.started = 0.0
        self._head = bytearray()
        self._tail = bytearray()
        self._truncated = False

    def feed(self, data):
        """Renvoie (octets à afficher, évènements) ; les marques sont retirées du flux affiché."""
        data = self.pending + data
        self.pending = b""
        out = bytearray()
        events = []
        position = 0
        while True:
            start = data.find(self.MARK, position)
            if start == -1:
                rest = data[position:]
                keep = _partial_suffix(rest, self.MARK)
                self._visible(rest[: len(rest) - keep], out)
                self.pending = rest[len(rest) - keep:] if keep else b""
                break
            self._visible(data[position:start], out)
            ends = [index for index in (data.find(b"\x07", start), data.find(b"\x1b\\", start)) if index != -1]
            if not ends:
                if len(data) - start > MAX_UNTERMINATED_MARK:
                    self._visible(data[start:], out)
                else:
                    self.pending = data[start:]
                break
            end = min(ends)
            payload = data[start + len(self.MARK):end].decode("utf-8", "replace")
            event = self._mark(payload)
            if event:
                events.append(event)
            position = end + (1 if data[end:end + 1] == b"\x07" else 2)
        return bytes(out), events

    def _visible(self, chunk, out):
        if not chunk:
            return
        out += chunk
        if not self.capturing:
            return
        room = CAPTURE_HEAD - len(self._head)
        if room > 0:
            self._head += chunk[:room]
            chunk = chunk[room:]
        if chunk:
            self._tail += chunk
            if len(self._tail) > CAPTURE_TAIL:
                del self._tail[: len(self._tail) - CAPTURE_TAIL]
                self._truncated = True

    def _mark(self, payload):
        if self.key:
            suffix = ";" + self.key
            if not payload.endswith(suffix):
                return None
            payload = payload[:-len(suffix)]
        kind, _, value = payload.partition(";")
        self.seen = True
        if kind == "A":
            was_idle = self.idle
            self.idle = True
            return None if was_idle else {"t": "state", "busy": False, "integration": True}
        if kind == "P" and value.startswith("Cwd="):
            self.cwd = unescape_mark(value[4:])
            return {"t": "cwd", "cwd": pretty_path(self.cwd, self.home)}
        if kind == "E":
            self.command = unescape_mark(value)
            return None
        if kind == "C":
            self.idle = False
            self.capturing = True
            self.started = time.monotonic()
            self._head = bytearray()
            self._tail = bytearray()
            self._truncated = False
            return {"t": "command-start", "cmd": self.command or ""}
        if kind == "D":
            if not self.capturing:
                return None
            self.capturing = False
            try:
                code = int(value.split(";", 1)[0]) if value else None
            except ValueError:
                code = None
            raw = bytes(self._head) + (b"\n[...]\n" if self._truncated else b"") + bytes(self._tail)
            event = {
                "t": "command-done",
                "cmd": self.command or "",
                "exit": code,
                "output": clean_output(raw, self.home),
                "truncated": self._truncated,
                "durationMs": int((time.monotonic() - self.started) * 1000),
                "cwd": pretty_path(self.cwd, self.home) if self.cwd else None,
                "cwdPath": self.cwd,
            }
            self.command = None
            return event
        return None


# ── WebSocket ───────────────────────────────────────────────────────────────


class WebSocket:
    def __init__(self, reader, writer):
        self.reader = reader
        self.writer = writer
        self.closed = False

    async def receive(self):
        """Message complet (opcode, données) ; répond aux pings, renvoie (8, b"") à la fermeture."""
        fragments = []
        first = None
        total = 0
        while True:
            header = await self.reader.readexactly(2)
            fin = header[0] & 0x80
            opcode = header[0] & 0x0F
            if header[0] & 0x70:
                raise ProtocolError("bits réservés")
            if not header[1] & 0x80:
                raise ProtocolError("trame client non masquée")
            size = header[1] & 0x7F
            if size == 126:
                size = struct.unpack("!H", await self.reader.readexactly(2))[0]
            elif size == 127:
                size = struct.unpack("!Q", await self.reader.readexactly(8))[0]
            if size > MAX_FRAME or total + size > MAX_FRAME:
                raise ProtocolError("message trop long")
            mask = await self.reader.readexactly(4)
            payload = unmask(await self.reader.readexactly(size), mask)
            if opcode >= 0x8:
                if not fin or size > 125:
                    raise ProtocolError("trame de contrôle invalide")
                if opcode == 0x8:
                    return 0x8, payload
                if opcode == 0x9:
                    self.send_frame(0xA, payload)
                continue
            if opcode == 0x0:
                if first is None:
                    raise ProtocolError("continuation sans début")
            elif opcode in (0x1, 0x2):
                if first is not None:
                    raise ProtocolError("message entrelacé")
                first = opcode
            else:
                raise ProtocolError("opcode inconnu")
            fragments.append(payload)
            total += size
            if fin:
                return first, b"".join(fragments)

    def send_frame(self, opcode, payload=b""):
        if self.closed or self.writer.is_closing():
            return
        self.writer.write(encode_frame(opcode, payload))

    def send_json(self, value):
        self.send_frame(0x1, json.dumps(value, ensure_ascii=False).encode("utf-8", "replace"))

    def send_binary(self, data):
        if data:
            self.send_frame(0x2, data)

    def buffered(self):
        transport = self.writer.transport
        return transport.get_write_buffer_size() if transport else 0

    def close(self, code=1000, reason=""):
        if self.closed:
            return
        try:
            # 123 bytes at most, and whole characters: a browser takes anything else for a broken connection.
            text = reason.encode("utf-8")[:123].decode("utf-8", "ignore")
            self.send_frame(0x8, struct.pack("!H", code) + text.encode("utf-8"))
        except Exception:
            pass
        self.closed = True
        try:
            self.writer.close()
        except Exception:
            pass
        if self.buffered():
            # Le navigateur ne lit plus : close() attendrait pour toujours que son tampon se vide.
            self.abort()

    def abort(self):
        """Coupe la connexion tout de suite, sans attendre que le navigateur lise ce qui reste à lui envoyer."""
        self.closed = True
        transport = self.writer.transport
        if transport is not None:
            transport.abort()


# ── Pseudo-terminaux ────────────────────────────────────────────────────────


def check_room(waiting, size):
    """Refuses a keyboard input that would make what the terminal has not read yet grow without end."""
    if size > MAX_PENDING_WRITE:
        raise BridgeError("Saisie trop longue pour le terminal : envoie-la en plusieurs fois.")
    if waiting + size > MAX_PENDING_WRITE:
        raise BridgeError("Le terminal ne lit plus son entrée : arrête le programme (Ctrl+C).")


class PosixPty:
    """Linux et macOS : pty.fork, lecture sans blocage dans la boucle asyncio."""

    def __init__(self, loop, on_data, on_exit):
        self.loop, self.on_data, self.on_exit = loop, on_data, on_exit
        self.pid = None  # until the shell has been waited for: its number may then be another program's
        self.fd = None
        self.closed_at = None
        self.reading = False
        self.write_buffer = bytearray()
        self.timer = None

    def spawn(self, argv, env, cwd, cols, rows):
        pid, fd = pty.fork()
        if pid == 0:  # pragma: no cover - processus enfant
            try:
                # Python ignore SIGPIPE et SIGXFSZ, et l'enfant en hérite : le shell et ses programmes les retrouvent
                # comme dans un terminal ordinaire (sinon « commande | head » affiche des erreurs d'écriture).
                for name in ("SIGPIPE", "SIGXFSZ"):
                    if hasattr(signal, name):
                        signal.signal(getattr(signal, name), signal.SIG_DFL)
                os.chdir(cwd)
                os.execvpe(argv[0], argv, env)
            finally:
                os._exit(127)
        self.pid, self.fd = pid, fd
        os.set_blocking(fd, False)
        self.resize(cols, rows)
        self.resume()
        self.timer = self.loop.call_later(END_CHECK, self._check_end)

    def resume(self):
        if self.fd is not None and not self.reading:
            self.loop.add_reader(self.fd, self._readable)
            self.reading = True

    def pause(self):
        if self.fd is not None and self.reading:
            self.loop.remove_reader(self.fd)
            self.reading = False

    def _readable(self):
        try:
            data = os.read(self.fd, 65536)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        if data:
            self.on_data(data)
            return
        self._close_fd()
        self._check_end()

    def _check_end(self):
        """Tells the end of the shell with its exit code, once there is one to read. The terminal does not say it: it
        closes a little before, and a program left in the background may hold it open long after."""
        self.timer.cancel()
        if self.pid is None:
            return
        try:
            pid, status = os.waitpid(self.pid, os.WNOHANG)
        except ChildProcessError:  # waited for by someone else
            pid, status = self.pid, None
        if pid:
            self.pid = None
            self._read_last_words()
            self._close_fd()
            self.on_exit(None if status is None else exit_code(status))
            return
        delay = END_CHECK
        if self.fd is None:
            closed = self.loop.time() - self.closed_at
            if closed > KILL_DELAY:
                try:
                    os.killpg(self.pid, signal.SIGKILL)
                except OSError:
                    pass
            elif closed < END_CHECK:
                delay = 0.02
        self.timer = self.loop.call_later(delay, self._check_end)

    def _read_last_words(self):
        for _ in range(16):  # a program left in the background may write for ever
            try:
                data = os.read(self.fd, 65536) if self.fd is not None else b""
            except OSError:
                return
            if not data:
                return
            self.on_data(data)

    def write(self, data):
        if self.fd is None or not data:
            return
        check_room(len(self.write_buffer), len(data))
        self.write_buffer += data
        self._flush()

    def interrupt(self):
        """Ctrl+C. Derrière une saisie que le programme ne lit pas, le caractère n'arriverait jamais : comme le
        terminal, on jette cette saisie et on signale directement le groupe de premier plan."""
        if self.fd is None:
            return
        if not self.write_buffer:
            self.write(b"\x03")
            return
        self.write_buffer.clear()
        self.loop.remove_writer(self.fd)
        try:
            group = os.tcgetpgrp(self.fd)
        except OSError:
            group = 0
        try:
            os.killpg(group or self.pid, signal.SIGINT)  # 0, no group in front: killpg would take the bridge's own
        except OSError:
            pass

    def _flush(self):
        while self.write_buffer and self.fd is not None:
            try:
                written = os.write(self.fd, self.write_buffer)
            except BlockingIOError:
                self.loop.add_writer(self.fd, self._flush)
                return
            except OSError:
                self.write_buffer.clear()
                break
            del self.write_buffer[:written]
        if self.fd is not None:
            self.loop.remove_writer(self.fd)

    def unready(self, kind):
        """Without the marks of the shell, what the terminal itself says: "busy" when a program holds it (its group is in
        the foreground), "starting" when a shell that edits its lines is not doing it (a start-up file asks or runs
        something: bash keeps such a program in its own group), None otherwise."""
        if self.fd is None:
            return "starting"
        try:
            if os.tcgetpgrp(self.fd) != self.pid:
                return "busy"
            line_mode = termios.tcgetattr(self.fd)[3] & (termios.ICANON | termios.ECHO)
        except (OSError, termios.error):
            return None
        return "starting" if line_mode and kind in LINE_EDITORS else None

    def resize(self, cols, rows):
        if self.fd is not None:
            try:
                fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
            except OSError:
                pass

    def _close_fd(self):
        if self.fd is None:
            return
        self.pause()
        self.loop.remove_writer(self.fd)
        try:
            os.close(self.fd)
        except OSError:
            pass
        self.fd = None
        self.closed_at = self.loop.time()

    def terminate(self):
        self._close_fd()
        if self.pid:
            try:
                os.killpg(self.pid, signal.SIGHUP)
            except OSError:
                pass
            self._check_end()


class WindowsPty:
    """Windows : ConPTY par pywinpty, dont la lecture et l'écriture attendent. Chacune a son fil d'exécution, qui rend
    compte à la boucle asyncio : elle n'attend jamais la console."""

    def __init__(self, loop, on_data, on_exit):
        self.loop, self.on_data, self.on_exit = loop, on_data, on_exit
        self.process = None
        self.started = 0.0
        self.stopped = False
        self.reading = threading.Event()  # cleared while the browser is late
        self.reading.set()
        self.typed = queue.Queue()
        self.waiting = 0  # bytes typed that the console has not taken yet

    def spawn(self, argv, env, cwd, cols, rows):
        from winpty import PtyProcess  # noqa: PLC0415 - module propre à Windows

        self.process = PtyProcess.spawn(argv, cwd=cwd, env=env, dimensions=(rows, cols))
        self.started = time.monotonic()
        threading.Thread(target=self._read, name="kenobi-pty", daemon=True).start()
        threading.Thread(target=self._type, name="kenobi-keys", daemon=True).start()

    def _tell(self, callback, value):
        try:
            self.loop.call_soon_threadsafe(callback, value)
        except RuntimeError:  # the bridge has stopped
            self.stopped = True

    def _read(self):
        while not self.stopped:
            self.reading.wait()
            try:
                data = self.process.read(65536)
            except Exception:  # EOFError when it closes; whatever else it says, there is nothing more to read
                break
            if data:
                self._tell(self.on_data, data.encode("utf-8", "replace"))
        code = None
        for _ in range(100):  # the console may close a little before the process ends
            try:
                if not self.process.isalive():
                    code = self.process.exitstatus
                    break
            except Exception:
                break
            time.sleep(0.02)
        if not self.stopped:
            self._tell(self.on_exit, code)

    def _type(self):
        while True:
            data = self.typed.get()
            if self.stopped:
                return
            try:
                self.process.write(data.decode("utf-8", "replace"))
            except Exception:  # closed: the reading thread tells the end
                pass
            self._tell(self._taken, len(data))

    def _taken(self, size):
        self.waiting -= size

    def _send(self, data):
        self.waiting += len(data)
        self.typed.put(data)

    def write(self, data):
        if self.process is not None and data:
            check_room(self.waiting, len(data))
            self._send(data)

    def interrupt(self):
        """Ctrl+C. What the console has not taken yet is dropped, as a terminal does, and holds it back no more."""
        try:
            while True:
                self.waiting -= len(self.typed.get_nowait())
        except queue.Empty:
            self._send(b"\x03")

    def unready(self, kind):
        """Windows does not say who reads the console. PowerShell sends its first mark with its first prompt, but an old
        Windows may not pass it on: Run waits for it a while only. cmd sends none."""
        recent = time.monotonic() - self.started < FIRST_MARK_DELAY
        return "starting" if recent and kind in POWERSHELL_KINDS else None

    def resize(self, cols, rows):
        if self.process is not None:
            try:
                self.process.setwinsize(rows, cols)
            except Exception:
                pass

    def pause(self):
        self.reading.clear()

    def resume(self):
        self.reading.set()

    def terminate(self):
        self.stopped = True
        self.reading.set()
        self.typed.put(b"")
        if self.process is not None:
            try:
                self.process.terminate(force=True)
            except Exception:
                pass


class ShellSession:
    def __init__(self, bridge):
        self.bridge = bridge
        self.cols = 100
        self.rows = 30
        self.mark_key = secrets.token_hex(8)
        self.tracker = CommandTracker(bridge.home, self.mark_key)
        self.replay = bytearray()
        self.alive = False
        backend = WindowsPty if WINDOWS else PosixPty
        self.pty = backend(bridge.loop, self._on_data, self._on_exit)

    def spawn(self):
        workspace = self.bridge.workspace
        try:
            # Le dossier peut avoir été supprimé depuis le démarrage du pont.
            workspace.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            _log(f"Dossier de travail inutilisable ({workspace}) : {error}")
            raise BridgeError("Impossible de lancer le terminal : le dossier de travail est introuvable ou "
                              "inaccessible.") from error
        try:
            argv, env = self.bridge.shell_command(self.mark_key)
            self.pty.spawn(argv, env, str(workspace), self.cols, self.rows)
        except Exception as error:
            _log(f"Terminal non lancé ({self.bridge.shell}) : {error}")
            raise BridgeError("Impossible de lancer le terminal : le shell ne démarre pas. Le détail est dans le "
                              "journal du pont.") from error
        self.alive = True

    def _on_data(self, data):
        if not self.alive:
            return
        visible, events = self.tracker.feed(data)
        if visible:
            self.replay += visible
            if len(self.replay) > REPLAY_LIMIT:
                cut = self.replay.find(b"\n", len(self.replay) - REPLAY_LIMIT)
                del self.replay[: cut + 1 if cut != -1 else len(self.replay) - REPLAY_LIMIT]
        self.bridge.on_shell_output(self, visible, events)

    def _on_exit(self, code):
        if not self.alive:
            return
        self.alive = False
        self.bridge.on_shell_exit(self, code)

    def write(self, data):
        if self.alive:
            self.pty.write(data)

    def unready(self):
        """Why a command typed now would not reach the prompt ("busy", "starting"), or None. The marks of the shell say
        it; before the first one, or without them, the terminal does."""
        if self.tracker.seen:
            return "busy" if self.tracker.capturing else None  # between the end of a command and the prompt, it may come
        return self.pty.unready(self.bridge.shell_kind)

    def interrupt(self):
        if self.alive:
            self.pty.interrupt()

    def resize(self, cols, rows):
        self.cols = max(10, min(500, int(cols)))
        self.rows = max(3, min(200, int(rows)))
        self.pty.resize(self.cols, self.rows)

    def pause_reading(self):
        self.pty.pause()

    def resume_reading(self):
        self.pty.resume()

    def terminate(self):
        """Ferme le terminal et tout ce qui y tourne."""
        self.alive = False
        self.pty.terminate()


# ── Pont ────────────────────────────────────────────────────────────────────


class TerminalBridge:
    def __init__(self, *, port=None, workspace=None, origins=None, token_file=None, shell=None, host=HOST,
                 spare_ports=False, service=False, announce=False):
        self.host = host
        self.requested_port = configured_port() if port is None else port
        self.spare_ports = spare_ports
        self.service = service
        # Fenêtre ouverte à la main : chaque branchement, débranchement ou refus y est écrit.
        self.announce = announce
        self.port = None
        self.home = str(Path.home())
        workspace = workspace or os.environ.get("KENOBI_WORKSPACE") or os.path.join("~", "Kenobi", "python")
        self.workspace = Path(os.path.expanduser(str(workspace))).resolve()
        # Le parcours Python d'origine garde son dossier ; chaque autre cours a le sien, à côté (~/Kenobi/<cours>).
        self.root = self.workspace.parent if self.workspace.name == "python" else self.workspace
        if origins is None:
            origins = list(DEFAULT_ORIGINS) + os.environ.get("KENOBI_TERMINAL_ORIGINS", "").split(",")
        elif isinstance(origins, str):
            origins = origins.split(",")
        self.origins = {origin for origin in (normalize_origin(item) for item in origins) if origin}
        self.token_file = Path(token_file) if token_file else token_path()
        self.shell = shell or detect_shell()
        self.shell_kind = shell_kind(self.shell)
        self.python_cmd, self.python_version = detect_python()
        self.hostname = socket.gethostname()
        self.token = None
        self.token_created = False
        self._token_stamp = None
        self._refusals = {}
        self.busy_ports = []
        self.loop = None
        self.server = None
        self.session = None
        self.client = None
        self.pending_run = None
        self._open_code = None  # (code d'ouverture, échéance) du lien qui ouvre Kenobi
        self._paused = None  # (navigateur, shell) dont la lecture est suspendue tant que le navigateur ne lit pas

    # Démarrage et arrêt

    def load_or_create_token(self, renew=False):
        token = None if renew else read_token(self.token_file)
        if not token:
            token = secrets.token_hex(24)
            write_token(self.token_file, token)
            self.token_created = True
        self.token = token
        self._token_stamp = self._stamp()
        return token

    def _stamp(self):
        try:
            return self.token_file.stat().st_mtime_ns
        except OSError:
            return None

    def current_token(self):
        """Jeton en vigueur, relu s'il a changé : un autre pont de cet ordinateur partage ce fichier et peut le renouveler."""
        stamp = self._stamp()
        if stamp is not None and stamp != self._token_stamp:
            self._token_stamp = stamp
            value = read_token(self.token_file)
            if value:
                self.token = value
        return self.token

    def issue_open_code(self):
        """Code d'ouverture pour le lien qui ouvre Kenobi : il vaut une seule connexion et expire vite. Le jeton, lui,
        ne sort jamais du fichier privé ni de la fenêtre du pont : un lien ou une ligne de commande se lisent."""
        code = secrets.token_hex(24)
        self._open_code = (code, time.monotonic() + OPEN_CODE_TTL)
        return code

    def _live_open_code(self):
        if self._open_code and self._open_code[1] > time.monotonic():
            return self._open_code[0]
        self._open_code = None
        return None

    def origin_allowed(self, origin):
        return bool(origin) and (origin in self.origins or local_origin(origin))

    async def start(self):
        self.loop = asyncio.get_running_loop()
        self.workspace.mkdir(parents=True, exist_ok=True)
        if not self.token:
            self.load_or_create_token()
        ports = [self.requested_port] + (list(SPARE_PORTS) if self.spare_ports and self.requested_port else [])
        listener = None
        for port in ports:
            candidate = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            if WINDOWS:
                candidate.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            else:
                candidate.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                candidate.bind((self.host, port))
            except OSError as error:
                candidate.close()
                if port == ports[-1]:
                    if len(ports) > 1:
                        raise OSError(error.errno, f"ports {ports[0]} à {ports[-1]} tous occupés") from error
                    raise
                self.busy_ports.append(port)
                continue
            listener = candidate
            break
        listener.listen(16)
        listener.setblocking(False)
        self.port = listener.getsockname()[1]
        self.server = await asyncio.start_server(self._handle, sock=listener)

    async def close(self):
        if self.client:
            self.client.close(1001, "Pont arrêté")
        if self.session:
            self.session.terminate()
            self.session = None
        if self.server:
            self.server.close()
            try:
                # Depuis Python 3.12, wait_closed() attend aussi les connexions ouvertes : un navigateur qui ne lit
                # plus empêcherait le pont de s'arrêter.
                await asyncio.wait_for(self.server.wait_closed(), timeout=2)
            except asyncio.TimeoutError:
                pass

    @property
    def pairing_code(self):
        return f"{self.port}-{self.current_token()}"

    def integration_dir(self):
        folder = config_dir() / "shell"
        for relative, content in ((("zsh", ".zshenv"), ZSH_ENV), (("zsh", ".zshrc"), ZSH_RC), (("bash", "bashrc"), BASH_RC)):
            path = folder.joinpath(*relative)
            try:
                if not path.is_file() or path.read_text(encoding="utf-8") != content:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text(content, encoding="utf-8")
            except OSError:
                pass
        return folder

    def shell_command(self, mark_key=None):
        """Commande et environnement du shell. `mark_key` signe les marques de l'intégration (voir CommandTracker) :
        elle ne passe que par l'environnement du shell, qui la retire dès son démarrage."""
        env = dict(os.environ)
        for name in ("INVOCATION_ID", "JOURNAL_STREAM", "NOTIFY_SOCKET", "MANAGERPID", "SYSTEMD_EXEC_PID",
                     "KENOBI_MARK_KEY"):
            env.pop(name, None)
        env.update(COLORTERM="truecolor", TERM_PROGRAM="kenobi", KENOBI_TERMINAL="1")
        if not WINDOWS:
            env["TERM"] = "xterm-256color"
        kind = self.shell_kind
        if kind in POWERSHELL_KINDS:
            if mark_key:
                env["KENOBI_MARK_KEY"] = mark_key
            encoded = base64.b64encode(POWERSHELL_INTEGRATION.encode("utf-16-le")).decode("ascii")
            return [self.shell, "-NoLogo", "-NoExit", "-EncodedCommand", encoded], env
        if WINDOWS:
            return [self.shell], env
        if kind == "zsh":
            folder = self.integration_dir()
            env["KENOBI_USER_ZDOTDIR"] = env.get("ZDOTDIR") or env.get("HOME") or self.home
            env["ZDOTDIR"] = str(folder / "zsh")
            if mark_key:
                env["KENOBI_MARK_KEY"] = mark_key
            return [self.shell, "-i"], env
        if kind == "bash":
            if mark_key:
                env["KENOBI_MARK_KEY"] = mark_key
            return [self.shell, "--rcfile", str(self.integration_dir() / "bash" / "bashrc"), "-i"], env
        return [self.shell, "-i"], env

    def ensure_session(self):
        if self.session is None or not self.session.alive:
            self.session = ShellSession(self)
            self.session.spawn()
        return self.session

    def restart(self):
        if self.session:
            self.session.terminate()
        self.session = None
        self.pending_run = None
        self._paused = None
        return self.ensure_session()

    # Évènements du shell

    def on_shell_output(self, session, visible, events):
        if session is not self.session:
            return
        client = self.client
        if client and visible:
            client.send_binary(visible)
            if client.buffered() > HIGH_WATER and self._paused is None:
                session.pause_reading()
                self._paused = (client, session)
                self.loop.create_task(self._drain(client, session))
        for event in events:
            if event["t"] == "command-done":
                event = self._describe_command(event)
            if client:
                client.send_json(event)

    async def _drain(self, client, session):
        """Holds the shell until the browser has read. One that reads nothing at all (a page stuck or stopped) is let go
        after a while: the program goes on, and the page finds the end of its output when it comes back."""
        try:
            before = client.buffered()
            while True:
                try:
                    await asyncio.wait_for(client.writer.drain(), timeout=DRAIN_TIMEOUT)
                    break
                except asyncio.TimeoutError:
                    left = client.buffered()
                    if left >= before:
                        self._say("Kenobi ne lit plus le terminal : sa connexion est coupée, la page se rebranchera seule.")
                        client.abort()
                        break
                    before = left
        except Exception:
            pass
        finally:
            # La pause appartient à ce navigateur : remplacé ou parti, il ne retient plus personne.
            if self._paused == (client, session):
                self._paused = None
                if session is self.session and session.alive:
                    session.resume_reading()

    def on_shell_exit(self, session, code):
        if session is not self.session:
            return
        self.pending_run = None
        if self.client:
            self.client.send_json({"t": "exit", "code": code})

    def _describe_command(self, event):
        cwd = event.pop("cwdPath", None)
        run = self.pending_run
        if run and event["cmd"].strip() == run["command"]:
            self.pending_run = None
            event.update(source="run", runId=run["runId"], file=run["file"], lesson=run["lesson"],
                         course=run.get("course", ""), code=run["code"])
            return event
        event["source"] = "shell"
        script = self._script_of(event["cmd"], cwd)
        if script:
            event.update(file=script[0], code=script[1])
        return event

    def _script_of(self, command, cwd):
        """Fichier lancé par une commande tapée à la main (python, node, bash…), s'il est lisible et court.

        La ligne est coupée sur `&&`, `||`, `;`, `|` : `cd lecon && python3 exercice.py` désigne exercice.py, lu dans
        lecon. Le premier interpréteur qui reçoit un fichier gagne."""
        try:
            segments = _command_segments(command)
        except ValueError:
            return None
        here = cwd or str(self.workspace)
        for words in segments:
            while words and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=.*", words[0]):
                words = words[1:]
            program = os.path.basename(words[0].strip("\"'")) if words else ""
            if program.lower() in ("cd", "chdir", "pushd", "set-location", "sl"):
                here = self._moved_to(words[1:], here)
                if here is None:
                    return None
                continue
            if PYTHON_PROGRAM_RE.fullmatch(program):
                suffixes = (".py",)
            elif CPP_PROGRAM_RE.fullmatch(program):
                suffixes = (".cpp",)
            elif SCRIPT_PROGRAM_RE.fullmatch(program):
                suffixes = tuple(RUNNERS)
            else:
                continue
            script = next((word.strip("\"'") for word in words[1:] if word.strip("\"'").lower().endswith(suffixes)
                           and not word.startswith("-")), None)
            if script:
                return self._read_script(script, here)
        return None

    def _moved_to(self, words, here):
        """Dossier où mène `cd …` depuis `here`, ou None quand on ne peut pas le savoir (`cd -`, variable…)."""
        folders = [word.strip("\"'") for word in words if not (word.startswith("-") and len(word) > 1)
                   and not (WINDOWS and word.lower() == "/d")]
        if not folders:
            return self.home
        target = folders[0]
        if target == "-" or "$" in target or "`" in target:
            return None
        path = Path(os.path.expanduser(target))
        return str(path if path.is_absolute() else Path(here) / path)

    def _inside_root(self, path):
        """Vrai si le fichier, une fois les liens et les `..` résolus, est dans les dossiers de cours."""
        try:
            resolved = os.path.normcase(os.path.realpath(path))
            root = os.path.normcase(str(self.root))
            return os.path.commonpath([resolved, root]) == root
        except (OSError, ValueError):
            return False

    def _check_place(self, path, descriptor=None):
        """Refuses a folder or a file that a link takes out of the work folders. With its `descriptor`, an open file is
        judged on where it is, not on what its path has become since."""
        real = descriptor_path(descriptor) if descriptor is not None else None
        if not self._inside_root(real or path):
            raise BridgeError("Le dossier de cette leçon est un lien qui sort de ton dossier de travail : "
                              "utilise ses fichiers dans le terminal.")

    def _read_text(self, path, limit):
        """Text and date of a file of the work folders, both taken from the file once open: a version put in its place
        meanwhile never lends its date to the text of the one before."""
        self._check_place(path)
        # O_NONBLOCK: a named pipe is refused below, not waited for.
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        try:
            self._check_place(path, descriptor)
            info = os.fstat(descriptor)
            if not stat.S_ISREG(info.st_mode):
                raise BridgeError("Ce nom ne désigne pas un fichier ordinaire.")
            if info.st_size > limit:
                raise BridgeError(f"Fichier trop grand pour l’éditeur ({limit // 1024} Kio au plus).")
            with open(descriptor, encoding="utf-8", closefd=False) as stream:
                return stream.read(), info.st_mtime
        finally:
            os.close(descriptor)

    def _read_script(self, script, cwd):
        path = Path(os.path.expanduser(script))
        if not path.is_absolute():
            path = Path(cwd) / path
        try:
            return path.name, self._read_text(path, MAX_SCRIPT)[0]
        except (BridgeError, OSError, ValueError):
            return None

    # Fichiers de la leçon

    def course_dir(self, course=None):
        if course in (None, "", "python"):
            return self.workspace
        if not isinstance(course, str) or not LESSON_RE.fullmatch(course):
            raise BridgeError("Cours inconnu pour le dossier de travail.")
        return self.root / course

    def lesson_dir(self, lesson, course=None):
        if not isinstance(lesson, str) or not LESSON_RE.fullmatch(lesson):
            raise BridgeError("Leçon inconnue pour le dossier de travail.")
        folder = self.course_dir(course) / lesson
        self._check_place(folder)
        return folder

    def file_path(self, lesson, name, course=None):
        if not isinstance(name, str) or not FILE_RE.fullmatch(name):
            raise BridgeError("Nom de fichier refusé : lettres sans accent, chiffres, point, tiret ou souligné.")
        if Path(name).suffix.lower() not in TEXT_SUFFIXES:
            raise BridgeError("L'éditeur ouvre les fichiers texte : .py, .js, .cpp, .h, .sh, .txt, .csv, .json, .md…")
        path = self.lesson_dir(lesson, course) / name
        if path.is_symlink():
            raise BridgeError("Ce fichier est un lien : ouvre-le dans le terminal.")
        return path

    def open_file(self, lesson, name, course=None):
        path = self.file_path(lesson, name, course)
        if path.is_dir():
            raise BridgeError("Ce nom désigne un dossier, pas un fichier.")
        try:
            code, mtime = self._read_text(path, MAX_FILE)
        except (FileNotFoundError, NotADirectoryError):
            return {"exists": False, "code": "", "path": pretty_path(path, self.home)}
        except UnicodeDecodeError:
            raise BridgeError("Ce fichier n’est pas du texte UTF-8.") from None
        return {"exists": True, "code": code, "path": pretty_path(path, self.home), "mtime": mtime}

    def _hold_folder(self, folder):
        """The folder of a save, open: whatever takes its name meanwhile, each step stays in the one that was checked.
        Windows cannot work from an open folder: None, and the steps go by path."""
        if WINDOWS:
            return None
        descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
        try:
            self._check_place(folder, descriptor)
        except BaseException:
            os.close(descriptor)
            raise
        return descriptor

    def save_file(self, lesson, name, code, course=None, mtime=None):
        """Write the file, whole or not at all; `mtime` is the date of the version the page holds (0: it saw no file).

        A version the page does not say it holds is never replaced: FileConflict tells the page, which asks the learner.
        """
        if not isinstance(code, str):
            raise BridgeError("Contenu de fichier invalide.")
        data = code.encode("utf-8")
        if len(data) > MAX_FILE:
            raise BridgeError(f"Fichier trop grand pour l’éditeur ({MAX_FILE // 1024} Kio au plus).")
        path = self.file_path(lesson, name, course)
        path.parent.mkdir(parents=True, exist_ok=True)
        folder = self._hold_folder(path.parent)
        try:
            saved = self._replace_file(path.parent if folder is None else Path(), name, data, mtime, folder)
            fsync_folder(folder)
        finally:
            if folder is not None:
                os.close(folder)
        return {"path": pretty_path(path, self.home), "mtime": saved}

    def _replace_file(self, place, name, data, mtime, folder):
        """Puts `data` under `name` and returns its date. With a `folder` held open, `place` is empty and the names are
        looked up in that folder only; without one (Windows), `place` is its path."""
        prefix = f".{name}.kenobi-"
        for leftover in os.listdir(place if folder is None else folder):
            if not leftover.startswith(prefix):
                continue
            try:  # the copy of a bridge that was killed in the middle of a save, not of one that is saving now
                date = os.stat(place / leftover, dir_fd=folder, follow_symlinks=False).st_mtime
                if time.time() - date > LEFTOVER_AGE:
                    os.unlink(place / leftover, dir_fd=folder)
            except OSError:
                pass
        # Private from the start: the mode of the file it replaces is given back at the end, a new file stays 0600.
        target, temporary = place / name, place / f"{prefix}{secrets.token_hex(8)}"
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
        descriptor = os.open(temporary, flags, 0o600, dir_fd=folder)
        try:
            with open(descriptor, "wb") as stream:
                if folder is None:
                    self._check_place(target)
                stream.write(data)
                stream.flush()
                os.fsync(descriptor)
            # Looked at last: a version written while this one was prepared counts too.
            try:
                existing = os.stat(target, dir_fd=folder, follow_symlinks=False)
            except FileNotFoundError:
                existing = None  # deleted since: written again, nothing of anyone's is lost
            if existing is not None:
                if not mtime or mtime != existing.st_mtime:
                    raise FileConflict(existing.st_mtime)
                if not WINDOWS:
                    os.chmod(temporary, stat.S_IMODE(existing.st_mode), dir_fd=folder)
            saved = os.stat(temporary, dir_fd=folder).st_mtime  # of this very text, whoever writes the file next
            os.replace(temporary, target, src_dir_fd=folder, dst_dir_fd=folder)
        except BaseException:
            try:
                os.unlink(temporary, dir_fd=folder)
            except OSError:
                pass
            raise
        return saved

    def list_files(self, lesson, course=None):
        folder = self.lesson_dir(lesson, course)
        files = []
        if folder.is_dir():
            for entry in sorted(folder.iterdir(), key=lambda item: item.name.lower()):
                if entry.is_symlink() or not entry.is_file() or not FILE_RE.fullmatch(entry.name):
                    continue
                if entry.suffix.lower() not in TEXT_SUFFIXES:
                    continue
                stat_result = entry.stat()
                files.append({"name": entry.name, "size": stat_result.st_size, "mtime": stat_result.st_mtime})
                if len(files) >= 100:
                    break
        return {"files": files, "path": pretty_path(folder, self.home)}

    def _cpp_command(self, target, name):
        compiler = next((tool for tool in ("g++", "clang++") if find_executable(tool)), None)
        if not compiler:
            raise BridgeError("Compilateur C++20 introuvable : installe g++ ou clang++, puis relance le pont du terminal.")
        binary = ".kenobi-run.exe" if WINDOWS else ".kenobi-run"
        output = target / binary
        if output.is_symlink() or (output.exists() and (not output.is_file() or output.stat().st_nlink > 1)):
            raise BridgeError(f"Compilation refusée : {binary} est un lien ou un fichier spécial.")
        threads = "" if WINDOWS else " -pthread"
        build = f"{compiler} -std=c++20 -Wall -Wextra -Wpedantic{threads} {name} -o {binary}"
        # Never launch the previous binary after a compiler error. Windows PowerShell 5 has no &&.
        if self.shell_kind in POWERSHELL_KINDS:
            return f"{build}; if ($?) {{ ./{binary} }}"
        run = f".\\{binary}" if self.shell_kind == "cmd" else f"./{binary}"
        return f"{build} && {run}"

    def run_command(self, lesson, name, course=None):
        """La vraie commande à taper : se placer dans le dossier de la leçon si besoin, puis lancer le fichier."""
        target = self.lesson_dir(lesson, course).resolve()
        kind = self.shell_kind
        suffix = self.file_path(lesson, name, course).suffix.lower()
        if suffix == ".cpp":
            command = self._cpp_command(target, name)
        elif suffix == ".py":
            runner = self.python_cmd or ("python" if WINDOWS else "python3")
            command = f"{runner} {name}"
        elif suffix in RUNNERS:
            command = f"{RUNNERS[suffix]} {name}"
        else:
            raise BridgeError("Run lance les fichiers .py, .js, .cpp, .sh, .rb, .php, .go et .java : pour les autres, "
                              "tape la commande dans le terminal.")
        cwd = self.session.tracker.cwd if self.session else None
        try:
            here = Path(cwd).resolve() if cwd else None
        except OSError:
            here = None
        if here == target:
            return command
        if kind in POWERSHELL_KINDS:
            if suffix == ".cpp":
                return f"cd {powershell_path(target, self.home)}; if ($?) {{ {command} }}"
            return f"cd {powershell_path(target, self.home)}; {command}"
        if kind == "cmd":
            return f'cd /d "{target}" && {command}'
        return f"cd {shell_path(target, self.home)} && {command}"

    def start_run(self, lesson, name, code, course=None, mtime=None):
        self.run_command(lesson, name, course)  # what Run cannot launch is refused before anything is written
        if code is not None:
            self.save_file(lesson, name, code, course, mtime)
        elif not self.file_path(lesson, name, course).is_file():
            raise BridgeError("Ce fichier n’existe pas encore : écris ton code, puis Run.")
        session = self.ensure_session()
        reason = session.unready()
        if reason:
            return {"t": "run-refused", "reason": reason, "message": RUN_REFUSED[reason]}
        command = self.run_command(lesson, name, course)
        run_id = secrets.token_hex(6)
        self.pending_run = {"runId": run_id, "command": command, "lesson": lesson, "file": name, "course": course or "",
                            "code": code if code is not None else self.open_file(lesson, name, course)["code"]}
        session.write(clearing_keys(self.shell_kind) + command.encode("utf-8") + b"\r")
        return {"t": "run-started", "runId": run_id, "command": command, "captured": session.tracker.seen}

    # Connexions

    def ready_payload(self):
        tracker = self.session.tracker if self.session else None
        system = platform.system()
        return {
            "t": "ready",
            "version": VERSION,
            "protocol": PROTOCOL,
            "shell": self.shell_kind,
            "shellLabel": SHELL_LABELS.get(self.shell_kind, self.shell_kind),
            "host": self.hostname,
            "os": system,
            "osLabel": OS_LABELS.get(system, system),
            "sep": os.sep,
            "python": self.python_version,
            "pythonCmd": self.python_cmd,
            "workspace": pretty_path(self.workspace, self.home),
            "root": pretty_path(self.root, self.home),
            "courses": True,
            "cwd": pretty_path(tracker.cwd, self.home) if tracker and tracker.cwd else None,
            "integration": bool(tracker and tracker.seen),
            "busy": bool(tracker and tracker.seen and not tracker.idle),
        }

    def _allowed_host(self, host):
        return (host or "").lower() in {f"127.0.0.1:{self.port}", f"localhost:{self.port}", f"[::1]:{self.port}"}

    def health_payload(self):
        return {"ok": True, "app": "kenobi-terminal", "version": VERSION, "protocol": PROTOCOL,
                "shell": self.shell_kind, "host": self.hostname, "service": self.service,
                "attached": self.client is not None}

    async def _handle(self, reader, writer):
        try:
            try:
                head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=10)
            except (asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError):
                return
            method, path, headers = _parse_request(head)
            origin = normalize_origin(headers.get("origin")) or ""
            if path == "/health" and method in ("GET", "OPTIONS"):
                # Comme /terminal : un autre nom d'hôte (rebond DNS) ne lit rien, même sans CORS.
                if not self._allowed_host(headers.get("host")):
                    self._refusal("request", f"Connexion refusée : hôte inattendu ({headers.get('host') or 'absent'}).",
                                  always=True)
                    _respond(writer, 403, "Forbidden", b'{"error":"Connexion refusee."}')
                    return
                # Seule une page qui a le droit d'entrer lit la réponse (CORS) ; un autre site n'y voit rien.
                extra = {"Vary": "Origin"}
                if self.origin_allowed(origin):
                    extra.update({"Access-Control-Allow-Origin": origin, "Access-Control-Allow-Private-Network": "true"})
                if method == "OPTIONS":
                    extra.update({"Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "600"})
                    _respond(writer, 204, "No Content", extra=extra)
                else:
                    _respond(writer, 200, "OK", json.dumps(self.health_payload()).encode("utf-8"), extra=extra)
                return
            if path != "/terminal" or method != "GET":
                _respond(writer, 404, "Not Found", b'{"error":"Route inconnue."}')
                return
            refusal = self._check_request(headers)
            if refusal:
                self._refusal("request", f"Connexion refusée : {refusal}.", always=True)
                _respond(writer, 403, "Forbidden", b'{"error":"Connexion refusee."}')
                return
            if not self.origin_allowed(origin):
                # A page of the Internet gets no explanation. Kenobi's own page knows: it could not read /health.
                self._refusal("page", f"Connexion refusée : page {origin or 'sans origine'}, hors de ce réseau. "
                              "Une adresse d'Internet s'autorise avec --kenobi.", always=True)
                _respond(writer, 403, "Forbidden", b'{"error":"Connexion refusee."}')
                return
            writer.write((
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {websocket_accept(headers['sec-websocket-key'])}\r\n"
                f"Sec-WebSocket-Protocol: {SUBPROTOCOL}\r\n\r\n"
            ).encode("ascii"))
            socket_ = WebSocket(reader, writer)
            granted = await self._authenticate(socket_)
            if not granted:
                await self._deny(socket_)
                self._refusal("token", "Refusé : ce navigateur a un ancien code. Colle dans Kenobi le code ci-dessous :",
                              f"  {self.pairing_code}")
                return
            await self._serve(socket_, origin, paired=granted == "code")
        finally:
            if not writer.is_closing():
                writer.close()

    def _check_request(self, headers):
        """Refus sans explication : pas une WebSocket de Kenobi, ou un hôte qui n'est pas cet ordinateur."""
        if headers.get("upgrade", "").lower() != "websocket" or "upgrade" not in headers.get("connection", "").lower():
            return "pas une demande WebSocket"
        if headers.get("sec-websocket-version") != "13" or not headers.get("sec-websocket-key"):
            return "version WebSocket non prise en charge"
        if not self._allowed_host(headers.get("host")):
            return f"hôte inattendu ({headers.get('host') or 'absent'})"
        if SUBPROTOCOL not in [item.strip() for item in headers.get("sec-websocket-protocol", "").split(",")]:
            return "client qui n'est pas Kenobi"
        return None

    async def _authenticate(self, socket_):
        """Preuve mutuelle, sans que le jeton circule : la page envoie un nonce (`hello`), le pont répond par le sien et
        par sa preuve (`challenge`) ; la page la vérifie avec son code avant d'envoyer la sienne (`auth`). Un processus
        qui occupe le port sans connaître le code ne reçoit donc rien. Le code peut être le jeton ou le code d'ouverture
        du lien (un seul est en cours : le pont donne une preuve pour chacun). Renvoie « token », « code » ou None."""
        try:
            opcode, payload = await asyncio.wait_for(socket_.receive(), timeout=AUTH_TIMEOUT)
            hello = json.loads(payload.decode("utf-8")) if opcode == 0x1 else None
            page_nonce = hello.get("nonce") if isinstance(hello, dict) and hello.get("t") == "hello" else None
            if not isinstance(page_nonce, str) or not NONCE_RE.fullmatch(page_nonce):
                return None
            known = [("token", self.current_token() or "")]
            open_code = self._live_open_code()
            if open_code:
                known.append(("code", open_code))
            bridge_nonce = secrets.token_hex(16)
            socket_.send_json({
                "t": "challenge", "nonce": bridge_nonce, "version": VERSION, "protocol": PROTOCOL,
                "proofs": [auth_proof("bridge", secret, self.port, page_nonce, bridge_nonce) for _, secret in known if secret],
            })
            opcode, payload = await asyncio.wait_for(socket_.receive(), timeout=AUTH_TIMEOUT)
            answer = json.loads(payload.decode("utf-8")) if opcode == 0x1 else None
            proof = answer.get("proof") if isinstance(answer, dict) and answer.get("t") == "auth" else None
        except (asyncio.TimeoutError, asyncio.IncompleteReadError, ConnectionError, ProtocolError, ValueError,
                RecursionError):
            return None
        if not isinstance(proof, str):
            return None
        for kind, secret in known:
            expected = auth_proof("page", secret, self.port, page_nonce, bridge_nonce)
            if secret and hmac.compare_digest(proof.encode("utf-8", "replace"), expected.encode("utf-8")):
                if kind == "code":
                    if self._live_open_code() != secret:  # another page used it, or its time ran out, since the challenge
                        return None
                    self._open_code = None  # à usage unique
                return kind
        return None

    async def _deny(self, socket_):
        """Refus expliqué à la page : elle sait alors qu'il lui faut le nouveau code."""
        socket_.send_json({"t": "denied", "reason": "token", "version": VERSION, "protocol": PROTOCOL,
                           "message": "Ce code n’est pas celui du pont : colle celui qu’affiche sa fenêtre."})
        socket_.send_frame(0x8, struct.pack("!H", CLOSE_BAD_CODE) + b"Code faux")

        async def closing_reply():
            while (await socket_.receive())[0] != 0x8:
                pass

        try:
            # Le navigateur ne donne le code de fermeture à la page qu'après avoir répondu à la fermeture.
            await asyncio.wait_for(closing_reply(), timeout=2)
        except Exception:
            pass
        socket_.closed = True
        socket_.writer.close()

    def _say(self, message, always=False):
        """Écrit dans la fenêtre du pont (ou le journal du service, pour les refus seulement)."""
        if self.announce:
            print(message, flush=True)
        elif always:
            _log(message)

    def _refusal(self, reason, *lines, always=False):
        """Un refus est écrit au plus une fois toutes les 20 s par motif : un onglet resté sur une ancienne version de
        Kenobi, ou un site qui insiste, réessaie en boucle."""
        now = time.monotonic()
        if now - self._refusals.get(reason, -60.0) < 20:
            return
        self._refusals[reason] = now
        for line in lines:
            self._say(line, always=always)

    async def _serve(self, socket_, origin="", paired=False):
        previous = self.client
        self.client = socket_
        if previous:
            previous.close(4000, "Terminal ouvert ailleurs")
        try:
            session = self.ensure_session()
        except Exception as error:
            # Un message français fixe pour la page ; le détail (chemin, code système) reste dans le journal.
            if isinstance(error, BridgeError):
                message = str(error)
            else:
                _log(f"Terminal non lancé : {error!r}")
                message = "Impossible de lancer le terminal. Le détail est dans le journal du pont."
            socket_.send_json({"t": "fatal", "message": message})
            socket_.close(1011, "Terminal indisponible")
            self.client = None
            return
        if previous:
            # Le navigateur qui arrive lit le shell depuis le début : la pause posée pour l'ancien ne le concerne pas.
            self._paused = None
            session.resume_reading()
        if paired:
            # Entré avec le code d'ouverture : la page garde le jeton pour ses connexions suivantes.
            socket_.send_json({"t": "paired", "token": self.current_token()})
        socket_.send_json(self.ready_payload())
        if session.replay:
            socket_.send_binary(bytes(session.replay))
        self._say(f"Kenobi est branché ({origin or 'navigateur'}).")
        try:
            while True:
                opcode, payload = await socket_.receive()
                if opcode == 0x8 or self.client is not socket_:  # what a replaced page had already sent is not done
                    break
                if opcode == 0x2:
                    try:
                        if self.session and self.session.alive:
                            self.session.write(payload)
                    except BridgeError as error:
                        socket_.send_json({"t": "error", "message": str(error), "for": "input"})
                    continue
                try:
                    message = json.loads(payload.decode("utf-8"))
                except (ValueError, RecursionError):
                    continue
                if isinstance(message, dict):
                    self._dispatch(message, socket_)
        except (asyncio.IncompleteReadError, ConnectionError, ProtocolError):
            pass
        finally:
            if self.client is socket_:
                self.client = None
                self._say("Kenobi s'est débranché. Le shell attend la prochaine ouverture.")
            socket_.close()

    def _dispatch(self, message, socket_):
        kind = message.get("t")
        request_id = message.get("id")

        def reply(value):
            if request_id is not None:
                value["id"] = request_id
            socket_.send_json(value)

        try:
            if kind == "input":
                typed = message.get("d")
                if not isinstance(typed, str):
                    raise BridgeError("Saisie refusée : le terminal n’attend que du texte.")
                session = self.session
                if session and session.alive:
                    session.write(typed.encode("utf-8"))
            elif kind == "resize":
                session = self.session
                if session:
                    session.resize(message.get("cols", 100), message.get("rows", 30))
            elif kind == "interrupt":
                if self.session and self.session.alive:
                    self.session.interrupt()
            elif kind == "restart":
                try:
                    session = self.restart()
                except BridgeError:
                    socket_.send_json({"t": "exit", "code": None})  # l'ancien shell est arrêté, pas de nouveau
                    raise
                reply({"t": "restarted"})
                socket_.send_json(self.ready_payload())
                if session.replay:
                    socket_.send_binary(bytes(session.replay))
            elif kind == "open":
                reply({"t": "file", "lesson": message.get("lesson"), "file": message.get("file"),
                       **self.open_file(message.get("lesson"), message.get("file"), message.get("course"))})
            elif kind == "save":
                reply({"t": "saved", "file": message.get("file"),
                       **self.save_file(message.get("lesson"), message.get("file"), message.get("code"),
                                        message.get("course"), message.get("mtime"))})
            elif kind == "list":
                reply({"t": "files", **self.list_files(message.get("lesson"), message.get("course"))})
            elif kind == "run":
                code = message.get("code")
                reply(self.start_run(message.get("lesson"), message.get("file"), code if isinstance(code, str) else None,
                                     message.get("course"), message.get("mtime")))
            elif kind == "ping":
                reply({"t": "pong"})
        except FileConflict as conflict:
            reply({"t": "conflict", "file": message.get("file"), "message": str(conflict), "mtime": conflict.mtime})
        except BridgeError as error:
            reply({"t": "error", "message": str(error), "for": kind})
        except (OSError, ValueError, TypeError, OverflowError):  # OverflowError: a size of 1e309 is infinite
            reply({"t": "error", "message": "Le pont du terminal n’a pas pu traiter la demande.", "for": kind})


def _parse_request(head):
    lines = head.decode("latin-1").split("\r\n")
    parts = lines[0].split(" ")
    method = parts[0] if parts else ""
    target = parts[1] if len(parts) > 1 else ""
    path = target.split("?", 1)[0]
    headers = {}
    for line in lines[1:]:
        if not line:
            continue
        name, _, value = line.partition(":")
        key = name.strip().lower()
        value = value.strip()
        headers[key] = f"{headers[key]}, {value}" if key in headers else value
    return method, path, headers


def _respond(writer, status, reason, body=b"", extra=None):
    lines = [
        f"HTTP/1.1 {status} {reason}",
        "Content-Type: application/json; charset=utf-8",
        f"Content-Length: {len(body)}",
        "Cache-Control: no-store",
        "X-Content-Type-Options: nosniff",
        "Connection: close",
    ]
    lines += [f"{name}: {value}" for name, value in (extra or {}).items()]
    writer.write(("\r\n".join(lines) + "\r\n\r\n").encode("latin-1") + body)


def _log(message):
    print(message, file=sys.stderr, flush=True)


# ── Lancement ───────────────────────────────────────────────────────────────


def winpty_requirement(python=sys.version_info):
    """(pinned version of pywinpty for this Python, the hashes pip has to find)."""
    version, hashes = next(item[1:] for item in WINPTY if tuple(python[:2]) >= item[0])
    return f"pywinpty=={version}", "".join(f" --hash=sha256:{item}" for item in hashes)


def _ensure_windows_pty():
    """Sous Windows, le vrai terminal passe par pywinpty : on propose de l'installer s'il manque."""
    try:
        import winpty  # noqa: F401, PLC0415

        return True
    except ImportError:
        pass
    requirement, hashes = winpty_requirement()
    print("Pour brancher un vrai terminal sous Windows, le pont a besoin du module pywinpty")
    print("(PyPI, licence MIT, environ 2 Mo).")
    if not sys.stdin or not sys.stdin.isatty():
        print(f"Installe-le avec : {sys.executable} -m pip install --user {requirement}")
        return False
    answer = input("L'installer maintenant pour ton compte ? [O/n] ").strip().lower()
    if answer not in ("", "o", "oui", "y", "yes"):
        return False
    with tempfile.TemporaryDirectory() as folder:
        # pip reads hashes in a file only.
        requirements = Path(folder) / "requirements.txt"
        requirements.write_text(f"{requirement}{hashes}\n", encoding="ascii")
        result = subprocess.run([sys.executable, "-m", "pip", "install", "--user", "--only-binary=:all:",
                                 "--require-hashes", "-r", str(requirements)])
    if result.returncode != 0:
        print("L'installation a échoué. Vérifie ta connexion, puis relance le pont.")
        print("Il faut un Python 64 bits, de la version 3.8 à la version 3.15.")
        return False
    import importlib  # noqa: PLC0415
    import site  # noqa: PLC0415

    user_site = site.getusersitepackages()
    if user_site not in sys.path:
        sys.path.append(user_site)
    importlib.invalidate_caches()
    try:
        import winpty  # noqa: F401, PLC0415

        return True
    except ImportError:
        print("pywinpty est installé : relance le pont pour l'utiliser.")
        return False


def _parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="kenobi-terminal",
        description="Branche le terminal de cet ordinateur sur Kenobi.",
    )
    parser.add_argument("--kenobi", metavar="ADRESSE", help="adresse de Kenobi, par exemple http://192.168.1.20:8192 "
                        "ou https://exemple.github.io/Kenobi-tutor-IA/")
    parser.add_argument("--port", type=int, help=f"port local du pont ({DEFAULT_PORT} par défaut)")
    parser.add_argument("--shell", help="terminal à brancher (sinon celui de l'ordinateur)")
    parser.add_argument("--dossier", help="dossier des fichiers du parcours Python (~/Kenobi/python par défaut ; les autres cours vont à côté)")
    parser.add_argument("--sans-navigateur", action="store_true", help="ne pas ouvrir Kenobi")
    parser.add_argument("--brancher", action="store_true", help="ouvrir Kenobi pour brancher ce navigateur")
    parser.add_argument("--nouveau-jeton", action="store_true", help="oublier les navigateurs déjà branchés")
    parser.add_argument("--service", action="store_true", help="mode service (ordinateur qui fait tourner server.py) : sans message ni navigateur")
    return parser.parse_args(argv)


def _replace_unprintable():
    """Une console qui ne sait pas écrire un caractère le remplace au lieu d'arrêter le pont."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass


def _pause_on_windows():
    """Lancé d'un double-clic, Windows fermerait la fenêtre avant qu'on ait pu lire le message."""
    if WINDOWS and sys.stdin and sys.stdin.isatty():
        try:
            input("Appuie sur Entrée pour fermer…")
        except (EOFError, KeyboardInterrupt):
            pass


def _can_open_browser():
    # Sans écran (connexion SSH), Python ouvrirait un navigateur en mode texte dans cette fenêtre.
    return WINDOWS or sys.platform == "darwin" or bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def _firefox_command():
    """Commande qui ouvre Firefox, s'il est installé (sinon None)."""
    if WINDOWS:
        for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"), os.environ.get("LOCALAPPDATA")):
            path = Path(base) / "Mozilla Firefox" / "firefox.exe" if base else None
            if path and path.is_file():
                return [str(path)]
        return None
    if sys.platform == "darwin":
        apps = (Path("/Applications/Firefox.app"), Path.home() / "Applications" / "Firefox.app")
        return ["open", "-a", "Firefox"] if any(app.is_dir() for app in apps) else None
    path = shutil.which("firefox") or shutil.which("firefox-esr")
    return [path] if path else None


def _open_browser(url):
    """Ouvre Kenobi dans Firefox s'il est là (Chrome et Edge refusent qu'une page du réseau joigne le pont), sinon
    dans le navigateur par défaut. Renvoie le nom de ce qui a été ouvert, ou une chaîne vide."""
    command = _firefox_command()
    if command:
        try:
            options = {"creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)} if WINDOWS else {"start_new_session": True}
            subprocess.Popen(command + [url], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             **options)
            return "Firefox"
        except OSError:
            pass
    try:
        return "ton navigateur" if webbrowser.open(url) else ""
    except Exception:
        return ""


def _newer_copy():
    """Copie plus récente du pont téléchargée à côté de celle-ci (« kenobi-terminal(1).py »…), ou None."""
    try:
        here = Path(__file__).resolve()
        if not here.name.startswith("kenobi-terminal"):
            return None
        mine = here.stat().st_mtime
        copies = [(path.stat().st_mtime, path) for path in here.parent.glob("kenobi-terminal*.py")
                  if path != here and path.is_file()]
    except (NameError, OSError):
        return None
    newer = [item for item in copies if item[0] > mine + 1]
    return max(newer)[1] if newer else None


def _bridge_on(port):
    """Ce que répond le pont Kenobi qui occupe déjà ce port de cet ordinateur, ou None."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"http://127.0.0.1:{port}/health", timeout=1) as response:
            data = json.loads(response.read(4096).decode("utf-8"))
    except Exception:
        return None
    return data if isinstance(data, dict) and data.get("ok") and "shell" in data else None


def main(argv=None):
    args = _parse_args(sys.argv[1:] if argv is None else argv)
    _replace_unprintable()
    if args.shell:
        os.environ["KENOBI_TERMINAL_SHELL"] = args.shell
    if WINDOWS and not _ensure_windows_pty():
        _pause_on_windows()
        return 1

    settings = {} if args.service else load_settings()
    origins = list(DEFAULT_ORIGINS) + os.environ.get("KENOBI_TERMINAL_ORIGINS", "").split(",")
    remembered = settings.get("origins", [])
    kenobi, page = kenobi_page(args.kenobi) if args.kenobi else kenobi_page(EMBEDDED_KENOBI_URL)
    if args.kenobi and not kenobi:
        print(f"Adresse de Kenobi illisible : {args.kenobi}")
        return 2
    new_origin = bool(kenobi and kenobi not in remembered)
    if new_origin:
        remembered.append(kenobi)
        settings["origins"] = remembered
        if not args.service:  # Le service ne lit pas les réglages : il ne doit pas les écraser.
            try:
                save_settings(settings)
            except OSError as error:
                print(f"Adresse de Kenobi non retenue ({error}) : le pont marche quand même.")
    if kenobi and page != kenobi + "/" and not args.service:
        settings.setdefault("pages", {})[kenobi] = page
        try:
            save_settings(settings)
        except OSError:
            pass
    kenobi = kenobi or (remembered[-1] if remembered else None)
    page = page or (settings.get("pages", {}).get(kenobi) if kenobi else None) or (kenobi + "/" if kenobi else None)

    port = args.port if args.port is not None else configured_port()
    bridge = TerminalBridge(
        port=port,
        workspace=args.dossier,
        origins=origins + remembered,
        spare_ports=not args.service and args.port is None and "KENOBI_TERMINAL_PORT" not in os.environ,
        service=args.service,
        announce=not args.service,
    )
    try:
        bridge.load_or_create_token(renew=args.nouveau_jeton)
    except OSError as error:
        print(f"Le pont n'a pas pu enregistrer son code dans {pretty_path(bridge.token_file)} : {error}")
        _pause_on_windows()
        return 1

    async def run():
        await bridge.start()
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for signum in (signal.SIGTERM, signal.SIGINT):
            try:
                loop.add_signal_handler(signum, stop.set)
            except (NotImplementedError, RuntimeError):
                pass
        if args.service:
            print(f"Pont du terminal Kenobi {VERSION} prêt sur {bridge.host}:{bridge.port} · shell {bridge.shell} · "
                  f"dossier {pretty_path(bridge.workspace, bridge.home)}", flush=True)
        else:
            _announce(bridge, kenobi, args, open_browser=bridge.token_created or new_origin or args.brancher, page=page)
        try:
            await stop.wait()
        finally:
            await bridge.close()

    try:
        asyncio.run(run())
    except KeyboardInterrupt:
        pass
    except OSError as error:
        print(f"Le pont n'a pas pu démarrer : {error}")
        if bridge.busy_ports:
            print("Un pont tourne sans doute déjà dans une autre fenêtre : utilise-la, ou ferme-la puis relance celui-ci.")
        _pause_on_windows()
        return 1
    if not args.service:
        print("Pont arrêté : le terminal est débranché.")
    return 0


def _announce(bridge, kenobi, args, open_browser, page=None):
    system = platform.system()
    python = bridge.python_version or "Python introuvable dans le terminal"
    print(f"Kenobi · pont du terminal {VERSION}", flush=True)
    print(f"  Ordinateur : {bridge.hostname} ({OS_LABELS.get(system, system)}) · "
          f"terminal : {SHELL_LABELS.get(bridge.shell_kind, bridge.shell_kind)} · {python}")
    print(f"  Dossier de travail : {pretty_path(bridge.workspace, bridge.home)}")
    if kenobi:
        print(f"  Kenobi : {page or kenobi}")
    newer = _newer_copy()
    if newer:
        print()
        print(f"Attention : une copie plus récente du pont est à côté de celle-ci ({newer.name}).")
        print("  Ferme cette fenêtre (Ctrl+C) et lance la plus récente : la commande donnée par Kenobi la choisit seule.")
    for port in bridge.busy_ports:
        other = _bridge_on(port)
        if other:
            where = "le service de cet ordinateur" if other.get("service") else "une autre fenêtre"
            print(f"  Un autre pont Kenobi ({other.get('version', '?')}) occupe déjà le port {port} ({where}) : "
                  f"celui-ci prend le port {bridge.port}.")
    print()
    print(f"Pont prêt sur {bridge.host}:{bridge.port} : il n'écoute que cet ordinateur.")
    print("Garde cette fenêtre ouverte pendant que tu codes ; ferme-la (ou Ctrl+C) pour débrancher le terminal.")
    # Le lien passe dans la ligne de commande du navigateur : il ne porte que le code d'ouverture (à usage unique,
    # valable deux minutes), jamais le jeton.
    link = f"{page or kenobi + '/'}#terminal={bridge.port}-{bridge.issue_open_code()}" if kenobi else ""
    opened = _open_browser(link) if link and open_browser and not args.sans_navigateur and _can_open_browser() else ""
    if opened:
        print(f"Kenobi s'ouvre dans {opened}, déjà branché.")
    elif link:
        print(f"Lien qui ouvre Kenobi déjà branché (une seule fois, dans les {OPEN_CODE_TTL // 60} minutes) : {link}")
    print()
    print("Code à coller dans Kenobi (Terminal › Brancher), si la page le demande :")
    print(f"  {bridge.pairing_code}", flush=True)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception:  # noqa: BLE001 - dernier filet : le message doit rester lisible
        traceback.print_exc()
        _pause_on_windows()
        sys.exit(1)
