"""Petit backend local pour l'interface Kenobi, sans dépendance externe."""

import base64
import binascii
import errno
import ipaddress
import json
import math
import mimetypes
import os
import re
import selectors
import signal
import socket
import threading
import time
from contextlib import contextmanager, suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from memory import StateValidationError, render_course_memory
from state_store import COURSE_ID_RE, ApiError, DefaultPlan, StateConflict, StateStore, atomic_write
import courses
import gateway
import providers
import settings as settings_module
import terminal_bridge
import tutor
import voice as voice_module


HOST = os.environ.get("KENOBI_HOST", "127.0.0.1")
DEFAULT_PORT = 8192
MAX_STATE_BYTES = 64 * 1024 * 1024  # tout le parcours : la conversation garde les fichiers joints aux messages
MAX_BODY_BYTES = 16 * 1024 * 1024  # any other request
# A refused body is still read (and dropped) up to this size after the 413, so that the client can read it.
MAX_DISCARD_BYTES = 2 * MAX_STATE_BYTES
PROJECT_ROOT = Path(__file__).resolve().parent
BRIDGE_PATH = PROJECT_ROOT / "terminal_bridge.py"
VERSION = "0.8.0"
_atomic_write = atomic_write
_WINDOWS = os.name == "nt"
LOOPBACK_CLIENTS = {"127.0.0.1", "::1", "::ffff:127.0.0.1"}
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "[::1]"}
# A JSON escape of half a UTF-16 pair: valid in JSON, but not text that UTF-8 can hold.
_ESCAPED_SURROGATE = re.compile(r"\\u[dD][89a-fA-F][0-9a-fA-F]{2}")
_ESCAPED_PAIR_OR_LONE = re.compile(
    r"(?<!\\)((?:\\\\)*)(?:(\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2})|"
    r"\\u[dD][89a-fA-F][0-9a-fA-F]{2})")
HOST_LABEL = re.compile(r"[a-z0-9_-]+")
# A client that left (or stopped reading for the whole timeout) while the answer was written: nothing to report.
CLIENT_GONE = (ConnectionError, socket.timeout)
DISK_FULL = (errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC))
# What http.server would write as an HTML page, said in the language of the API.
HTTP_ERRORS = {
    400: "Requête illisible.",
    414: "Adresse trop longue.",
    431: "En-têtes de la requête trop longs.",
    501: "Méthode HTTP non prise en charge.",
    505: "Version HTTP non prise en charge.",
}
STATIC_FILES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/styles.css": "styles.css",
    "/app.js": "app.js",
    "/core.js": "core.js",
    "/editor.js": "editor.js",
    "/terminal.js": "terminal.js",
    "/settings.js": "settings.js",
    "/call.js": "call.js",
    "/sounds.js": "sounds.js",
    "/vad.js": "vad.js",
    "/vad-worklet.js": "vad-worklet.js",
    "/tour.js": "tour.js",
    "/account/account.js": "account/account.js",
    "/account/account.css": "account/account.css",
}
# Mots que la transcription doit écrire juste pendant un appel, selon le langage du cours.
VOICE_TERMS = {
    "python": ("Python", "boucle for", "boucle while", "print", "input", "variable", "if", "elif", "else", "def",
               "return", "liste", "dictionnaire", "tuple", "range", "import", "str", "int", "float"),
    "javascript": ("JavaScript", "console.log", "const", "let", "function", "return", "tableau", "objet", "Node",
                   "async", "await", "Promise", "fetch", "DOM", "querySelector", "addEventListener", "map", "filter",
                   "reduce", "closure", "JSON", "import", "export", "npm"),
    "cpp": ("C++", "g++", "clang++", "CMake", "CTest", "std::cout", "std::vector", "const", "pointeur",
            "référence", "RAII", "compilateur", "éditeur de liens"),
    "shell": ("Linux", "terminal", "commande", "dossier", "bash", "cd", "ls", "chmod", "sudo", "grep", "pipe",
              "SSH", "systemd", "journalctl", "Docker", "git", "commit", "branche", "merge", "rebase", "diff",
              "stash", "reflog", "pull", "push", "remote"),
}


def _reject_json_constant(value):
    raise ValueError(f"Valeur JSON non standard : {value}")


def _json_float(text):
    value = float(text)
    return value if math.isfinite(value) else _reject_json_constant(text)  # 1e999 is read as an infinity


def _repair_surrogates(text):
    """JSON text with every escaped half of a UTF-16 pair replaced by U+FFFD (whole pairs are kept).

    `json.loads` turns such a half into a lone surrogate, which then fails to encode when the state is written: one
    cut emoji would make every later save fail.
    """
    if not _ESCAPED_SURROGATE.search(text):
        return text
    return _ESCAPED_PAIR_OR_LONE.sub(lambda match: match.group(0) if match.group(2) else match.group(1) + "\\ufffd", text)


def _size_label(size):
    return f"{size // (1024 * 1024)} Mio" if size >= 1024 * 1024 else f"{size // 1024} Kio"


def _host_without_port(value):
    host = (value or "").strip().lower()
    return host.split("]", 1)[0] + "]" if host.startswith("[") else host.rsplit(":", 1)[0]


def _extra_host_names():
    """Names the owner chose: the address Kenobi listens on, and KENOBI_ALLOWED_HOSTS (comma-separated)."""
    names = [HOST] + os.environ.get("KENOBI_ALLOWED_HOSTS", "").split(",")
    return {_host_without_port(name).strip("[]").rstrip(".") for name in names if name.strip()}


def is_known_host(name):
    """Whether a `Host` name (port already removed) designates this computer, or a name its owner trusts.

    A page can only reach this server under a name that resolves here, and DNS rebinding lets any domain do that:
    such a page would read the state and use the saved key. So a name with dots is refused, unless it is a local
    network name (.local, .ts.net) or listed by the owner. An IP address, `localhost` and a name without a dot
    (the machine) cannot belong to someone else's domain.
    """
    name = name.strip("[]").rstrip(".")
    if not name:
        return False
    try:
        ipaddress.ip_address(name.split("%", 1)[0])
        return True
    except ValueError:
        pass
    if name == socket.gethostname().lower() or name in _extra_host_names():
        return True
    if not all(HOST_LABEL.fullmatch(label) for label in name.split(".")):
        return False
    return "." not in name or name.endswith((".localhost", ".local", ".ts.net"))


class KenobiServer(ThreadingHTTPServer, StateStore):
    daemon_threads = True
    # On Windows SO_REUSEADDR lets another process share the port of a live server and answer in its place.
    allow_reuse_address = not _WINDOWS

    def __init__(self, server_address, data_dir, static_dir, config_dir=None, voice_dir=None):
        ThreadingHTTPServer.__init__(self, server_address, KenobiRequestHandler)
        self.data_dir = Path(data_dir)
        self.init_store(self.data_dir / "runtime", DefaultPlan(self.data_dir / "default-state.json"))
        self.static_dir = Path(static_dir).resolve()
        self.settings = settings_module.Settings(config_dir)
        self.voice = voice_module.VoiceManager(self.settings, voice_dir)

    def server_bind(self):
        if _WINDOWS and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def server_close(self):
        super().server_close()
        self.voice.close()


class KenobiRequestHandler(BaseHTTPRequestHandler):
    server_version = f"Kenobi/{VERSION}"
    sys_version = ""
    # Nom de la version que sert ce serveur, lu par la page dans config.js et dans /api/health.
    backend_name = "server"
    # Une clé d'API de l'environnement du serveur peut servir à lister les modèles (jamais en ligne, avec comptes).
    allow_env_keys = True
    # Seconds a connection may stay silent (no request, or a body that stops coming) before it is closed. Streams
    # are not concerned: they write, and the server waits for the model, not for the socket.
    timeout = 30
    unread_body = 0  # bytes of the body still to come

    @property
    def space(self):
        """L'espace de l'apprenant que sert cette requête : son état, ses réglages, sa voix.

        Ici, le serveur lui-même (un seul apprenant). La version en ligne y met l'espace du compte connecté.
        """
        return self.server

    def log_message(self, format, *args):
        # Ni journal HTTP, ni contenu de message, ni clé : rien n'est écrit.
        pass

    def send_response(self, code, message=None):
        self._sent_headers = set()
        super().send_response(code, message)

    def send_header(self, keyword, value):
        self._sent_headers.add(keyword.lower())
        super().send_header(keyword, value)

    def end_headers(self):
        # The interface must not be shown in another page's frame (clickjacking); a <meta> CSP cannot say so. A subclass
        # that already says it (the online version, on its own pages) is not told twice: two copies of
        # X-Frame-Options read as « DENY, DENY », which some browsers drop.
        sent = self._sent_headers
        if "x-frame-options" not in sent:
            self.send_header("X-Frame-Options", "DENY")
        if "content-security-policy" not in sent:
            self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
        super().end_headers()

    def _send_bytes(self, status, body, content_type, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_json(self, status, value, headers=None):
        body = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._send_bytes(status, body, "application/json; charset=utf-8", headers)

    def _send_error_json(self, status, message, headers=None):
        self._send_json(status, {"error": message}, headers)

    def send_error(self, code, message=None, explain=None):
        """Errors that http.server answers by itself (unreadable request, unknown method) in JSON, like the API."""
        self.close_connection = True
        text = HTTP_ERRORS.get(code) or message or self.responses.get(code, ("Requête refusée.",))[0]
        self._send_error_json(code, text, {"Connection": "close"})

    def _log_unexpected(self, error):
        gateway.log_error(f"erreur interne sur {self.command} {urlsplit(self.path).path[:120]}", error)

    def _handle_errors(self, action):
        self.unread_body = self._announced_body()
        try:
            self._answer_errors(action)
        except CLIENT_GONE:
            pass  # the client left while the error was being written: nothing more to say
        finally:
            self._discard_unread()

    def _answer_errors(self, action):
        try:
            action()
        except ApiError as error:
            self._send_error_json(error.status, error.message)
        except StateConflict as error:
            self._send_json(409, {"error": "L’état a changé ailleurs (appel, autre onglet) : la page le relit.",
                                  "conflict": True, "tag": error.tag})
        except gateway.GatewayError as error:
            self._send_json(error.status, {"error": {"message": error.message, "type": error.kind}})
        except StateValidationError as error:
            self._send_error_json(400, str(error))
        except settings_module.SettingsError as error:
            self._send_error_json(400, str(error))
        except courses.CourseError as error:
            self._send_error_json(400, str(error))
        except tutor.ChatError as error:
            self._send_error_json(error.status, error.message)
        except providers.ProviderError as error:
            self._send_error_json(error.status, error.message)
        except voice_module.VoiceError as error:
            self._send_error_json(error.status, error.message)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self._log_unexpected(error)
            if isinstance(error, OSError) and error.errno in DISK_FULL:
                self._send_error_json(507, "Le disque de l’ordinateur qui héberge Kenobi est plein : rien ne "
                                           "s’enregistre tant qu’il n’a pas de place libre.")
            else:
                self._send_error_json(500, "Erreur interne de Kenobi.")

    def _serve(self, route):
        """Every method comes in here: a `Host` that is not this computer's is refused before any route runs.

        The check lives in the `do_*` methods, never in `_get` or `_post`: the online version routes by itself and
        calls those two, behind its own domain name.
        """
        def action():
            self._require_known_host()
            route()
        self._handle_errors(action)

    def do_GET(self):
        self._serve(self._get)

    def do_POST(self):
        self._serve(self._post)

    def do_PUT(self):
        self._serve(self._other_method)

    def do_PATCH(self):
        self._serve(self._other_method)

    def do_DELETE(self):
        self._serve(self._other_method)

    def do_OPTIONS(self):
        self._serve(self._other_method)

    def do_HEAD(self):
        self._serve(self._get)  # the same answer: _send_bytes leaves its body out

    def _other_method(self):
        """Methods no route takes: 405 with Allow on a path that exists, 404 on one that does not."""
        path = urlsplit(self.path).path
        allowed = self._allowed_methods(path)
        if not allowed:
            raise ApiError(404, "Route API inconnue." if path == "/api" or path.startswith("/api/") else "Route inconnue.")
        self._method_not_allowed(allowed)

    def _method_not_allowed(self, allowed=()):
        self._send_error_json(405, "Méthode HTTP non autorisée.", {"Allow": ", ".join(allowed)} if allowed else None)

    def _allowed_methods(self, path):
        allowed = []
        if path in self._get_routes() or path in STATIC_FILES:
            allowed += ["GET", "HEAD"]
        if path in self._post_routes():
            allowed.append("POST")
        return allowed

    # ── Qui demande ─────────────────────────────────────────────────────────

    def _host_name(self):
        return _host_without_port(self.headers.get("Host"))

    def _require_known_host(self):
        if is_known_host(self._host_name()):
            return
        port = self.server.server_address[1]
        message = (f"Adresse refusée : l’en-tête Host ne désigne pas cet ordinateur. Ouvre Kenobi par "
                   f"http://127.0.0.1:{port}, ou ajoute ce nom dans KENOBI_ALLOWED_HOSTS.")
        if urlsplit(self.path).path.startswith("/v1/"):
            raise gateway.GatewayError(403, message, "permission_error")
        raise ApiError(403, message)

    def _local_page(self):
        """Vrai si la page est ouverte sur cet ordinateur (client et en-tête Host en boucle locale)."""
        return self.client_address[0] in LOOPBACK_CLIENTS and self._host_name() in LOOPBACK_HOSTS

    def _same_computer(self):
        """Page ouverte sur cet ordinateur, par la boucle locale ou par une de ses propres adresses (réseau, tailnet).

        Le client et le serveur ont alors la même adresse. L'en-tête Host doit nommer cet ordinateur (boucle locale,
        adresse reçue, nom de la machine) : un nom de domaine qui pointerait ici par rebond DNS est refusé.
        """
        if self._local_page():
            return True
        try:
            local = self.connection.getsockname()[0]
        except OSError:
            return False
        client = self.client_address[0]
        if client != local and client not in LOOPBACK_CLIENTS:
            return False
        hostname = self._host_name().strip("[]")
        machine = socket.gethostname().lower()
        return hostname in {local, machine, f"{machine}.local"} or (
            hostname.startswith(f"{machine}.") and hostname.endswith(".ts.net"))

    def _same_site(self):
        fetch_site = self.headers.get("Sec-Fetch-Site")
        return not fetch_site or fetch_site in {"same-origin", "none"}

    def _can_edit_settings(self):
        """Les réglages portent des clés : seule une page de cet ordinateur les modifie, sauf choix contraire."""
        return self._same_site() and (self._local_page() or os.environ.get("KENOBI_REMOTE_SETTINGS") == "1")

    def _require_settings_access(self):
        if not self._can_edit_settings():
            raise ApiError(403, "Les réglages se modifient depuis l’ordinateur qui héberge Kenobi (http://127.0.0.1).")

    def _check_api_address(self, preset, base):
        """Avant d'appeler l'API d'un fournisseur pour un réglage : ici tout est permis (c'est l'ordinateur de l'apprenant)."""

    # ── Routes ──────────────────────────────────────────────────────────────

    def _get_routes(self):
        return {
            "/api/health": self._get_health,
            "/api/state": self._get_state,
            "/api/state/tag": self._get_state_tag,
            "/health": self._get_probe,
            "/config.js": self._get_config,
            "/api/memory": self._get_memory,
            "/api/settings": self._get_settings,
            "/api/voice/status": self._get_voice_status,
            "/api/courses/template": self._get_course_template,
            "/api/courses/source": self._get_course_source,
            "/api/terminal": self._get_terminal,
            "/api/terminal/pont": self._get_bridge_download,
        }

    def _post_routes(self):
        return {
            "/api/state": self._post_state,
            "/api/chat/stream": self._post_chat_stream,
            "/api/chat": self._post_chat,
            "/api/settings": self._post_settings,
            "/api/settings/models": self._post_settings_models,
            "/api/settings/test": self._post_settings_test,
            "/api/courses/import": self._post_course_import,
            "/api/courses/write": self._post_course_write,
            "/api/voice/install": self._post_voice_install,
            "/api/voice/voices": self._post_voice_voices,
            "/api/voice/test": self._post_voice_test,
            "/api/call/phrases": self._post_call_phrases,
            "/api/call/greeting": self._post_call_greeting,
            "/api/call/turn": self._post_call_turn,
            "/v1/chat/completions": self._post_gateway,
        }

    def _get(self):
        path = urlsplit(self.path).path
        handler = self._get_routes().get(path)
        if handler:
            handler()
        elif path in self._post_routes():
            self._method_not_allowed(self._allowed_methods(path))
        elif path == "/api" or path.startswith("/api/"):
            raise ApiError(404, "Route API inconnue.")
        else:
            self._get_static()

    def _post(self):
        path = urlsplit(self.path).path
        handler = self._post_routes().get(path)
        if handler:
            handler()
        elif path in self._get_routes() or path in STATIC_FILES:
            self._method_not_allowed(self._allowed_methods(path))
        elif path == "/api" or path.startswith("/api/"):
            raise ApiError(404, "Route API inconnue.")
        else:
            raise ApiError(404, "Route inconnue.")

    def _get_health(self):
        self._send_json(200, {
            "status": "ok",
            "version": VERSION,
            "mode": self.backend_name,
            "agent": tutor.status(self.space.settings),
        })

    def _get_state(self):
        state, tag = self.space.load_state_with_tag()
        self._send_json(200, state, {"ETag": f'"{tag}"', "Cache-Control": "no-store"})

    def _get_state_tag(self):
        self._send_json(200, {"tag": self.space.cached_tag()}, {"Cache-Control": "no-store"})

    def _get_probe(self):
        # Sonde des applications d'appel (passerelle vocale) : rien de privé.
        self._send_json(200, {"status": "ok", "app": "kenobi", "version": VERSION,
                              "gateway": bool(gateway.read_token())})

    def _get_config(self):
        # Servie par ce serveur : l'interface utilise son API. Publiée seule (GitHub Pages), config.js dit
        # « browser » et tout tourne dans le navigateur.
        self._send_bytes(200, f'window.KENOBI_BACKEND = "{self.backend_name}";\n'.encode("ascii"),
                         "text/javascript; charset=utf-8", {"Cache-Control": "no-cache"})

    def _get_settings(self):
        value = self.space.settings.public()
        value["editable"] = self._can_edit_settings()
        value["mode"] = self.backend_name
        self._send_json(200, value, {"Cache-Control": "no-store"})

    def _get_voice_status(self):
        self._send_json(200, self.space.voice.status(), {"Cache-Control": "no-store"})

    def _get_course_template(self):
        self._send_bytes(200, courses.TEMPLATE.encode("utf-8"), "text/markdown; charset=utf-8", {
            "Content-Disposition": 'attachment; filename="modele-de-cours.md"',
        })

    def _post_state(self):
        expected = (self.headers.get("If-Match") or "").strip().strip('"') or None
        too_big = (f"Ton parcours dépasse {_size_label(MAX_STATE_BYTES)} et ne s’enregistre plus. Supprime un cours "
                   "dont tu n’as plus besoin : une copie part à la corbeille, et le reste s’enregistre.")
        tag = self.space.save_state(self._read_json_body(MAX_STATE_BYTES, too_big), expected)
        self._send_json(200, {"ok": True, "tag": tag}, {"ETag": f'"{tag}"'})

    # ── Passerelle vocale (lignes d'appel extérieures) ──────────────────────

    def _post_gateway(self):
        """Un tour d'une ligne d'appel extérieure, protocole compatible OpenAI (gateway.py)."""
        if not self._local_page():
            raise gateway.GatewayError(403, "Passerelle réservée aux applications de cet ordinateur.", "permission_error")
        gateway.check_token(self.headers.get("Authorization"))
        try:
            payload = self._read_json_body(gateway.MAX_BODY)
        except ApiError as error:  # the call application reads errors in the OpenAI shape
            raise gateway.GatewayError(error.status, error.message) from None
        gateway.heard_text(payload)  # une demande invalide reçoit son code d'erreur avant le flux
        if not payload.get("stream"):
            with self._cancel_if_client_leaves() as cancel:
                reply = gateway.complete(self.server, payload, cancel=cancel)
            self._send_json(200, reply)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        def write(data):
            self.wfile.write(data)
            self.wfile.flush()

        try:
            # The caller who cuts in hangs up on the reply: it stops at once, or the next sentence would wait for it.
            with self._cancel_if_client_leaves() as cancel:
                gateway.stream(self.server, payload, write, cancel=cancel)
        except CLIENT_GONE:
            pass

    # ── Discussion ──────────────────────────────────────────────────────────

    def _reply_options(self):
        return {"settings": self.space.settings, "data_dir": self.space.data_dir,
                "runtime_dir": self.space.runtime_dir}

    @contextmanager
    def _cancel_if_client_leaves(self):
        """A `Cancel` set as soon as the client closes its connection, for an answer that writes nothing before its end:
        nobody would read it, and the model would be paid to finish it."""
        cancel, answered = providers.Cancel(), threading.Event()

        def watch():
            try:
                with selectors.DefaultSelector() as selector:
                    selector.register(self.connection, selectors.EVENT_READ)
                    while not answered.is_set():
                        if selector.select(0.2):
                            if not self.connection.recv(1, socket.MSG_PEEK):
                                cancel.set()
                            return  # gone, or sending something more: still there
            except (OSError, ValueError):
                cancel.set()

        threading.Thread(target=watch, daemon=True).start()
        try:
            yield cancel
        finally:
            answered.set()

    def _post_chat(self):
        payload = self._read_json_body()
        with self._cancel_if_client_leaves() as cancel:
            reply = tutor.chat(self.space.load_state(), payload, cancel=cancel, **self._reply_options())
        self._send_json(200, reply)

    def _start_stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        def emit(kind, data):
            message = f"event: {kind}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
            self.wfile.write(message.encode("utf-8"))
            self.wfile.flush()

        return emit

    def _relay(self, events, emit):
        """Relaie un générateur d'évènements en SSE ; une erreur devient un évènement, une coupure arrête tout."""
        try:
            for kind, data in events:
                emit(kind, data)
        except (tutor.ChatError, providers.ProviderError, voice_module.VoiceError) as error:
            self._emit_quietly(emit, {"message": error.message, "status": error.status})
        except CLIENT_GONE:
            pass
        except Exception as error:
            self._log_unexpected(error)
            self._emit_quietly(emit, {"message": "Erreur interne de Kenobi.", "status": 500})
        finally:
            events.close()

    def _post_chat_stream(self):
        """Réponse de Kenobi en flux SSE : delta, done ou error."""
        payload = self._read_json_body()
        events = tutor.stream_reply(self.space.load_state(), payload, **self._reply_options())
        self._relay(events, self._start_stream())

    @staticmethod
    def _emit_quietly(emit, data):
        try:
            emit("error", data)
        except OSError:
            pass

    # ── Réglages ────────────────────────────────────────────────────────────

    def _post_settings(self):
        self._require_settings_access()
        data = self.space.settings.update(self._read_json_body())
        value = self.space.settings.public(data)
        value["editable"] = True
        value["mode"] = self.backend_name
        self._send_json(200, value, {"Cache-Control": "no-store"})

    def _post_settings_models(self):
        """Modèles proposés par un fournisseur, avec la clé saisie ou celle déjà enregistrée pour lui."""
        self._require_settings_access()
        payload = self._read_json_body()
        wanted = payload.get("ai") if isinstance(payload.get("ai"), dict) else {}
        preset = settings_module.PROVIDER_IDS.get(str(wanted.get("provider") or ""))
        if not preset:
            raise ApiError(400, "Fournisseur inconnu.")
        saved = self.space.settings.ai()
        if saved.get("keySource") == "env" and not self.allow_env_keys:
            saved = {**saved, "apiKey": ""}
        if preset.get("editableUrl"):
            typed = settings_module.normalize_base_url(wanted.get("baseUrl"), self.space.settings.local_network)
            base = typed or preset["baseUrl"]
        else:
            base = preset["baseUrl"]
        key = settings_module._clean_key(wanted.get("apiKey"))
        if not key and saved["provider"] == preset["id"] and saved["baseUrl"] == base:
            key = saved["apiKey"]
        if not key and preset.get("env") and self.allow_env_keys:
            key = os.environ.get(preset["env"], "").strip()
        if not base:
            raise ApiError(400, "Adresse de l’API manquante.")
        if not key and not (preset.get("keyless") or preset.get("keyOptional")):
            raise ApiError(400, "Colle d’abord la clé d’API.")
        self._check_api_address(preset, base)
        config = {"kind": preset["kind"], "label": preset["label"], "baseUrl": base, "apiKey": key, "model": ""}
        self._send_json(200, {"models": providers.list_models(config)}, {"Cache-Control": "no-store"})

    def _post_settings_test(self):
        self._require_settings_access()
        self._read_json_body()
        self._send_json(200, tutor.test_connection(self.space.settings), {"Cache-Control": "no-store"})

    # ── Cours ───────────────────────────────────────────────────────────────

    def _taken_course_ids(self, document):
        """The ids a new course cannot take: those of the state, those of the trash, and those of the other documents
        kept by an import (a course joins the state when the page saves it). The same document finds its folder back.
        Called under `state_lock`."""
        space = self.space
        taken = {course.get("id") for course in space.load_state().get("courses") or []}
        trash = space.trash_dir()
        if trash.is_dir():
            taken |= {entry.name.rsplit("-", 2)[0] for entry in trash.iterdir()}
        kept = space.runtime_dir.glob("*/COURSE.md")
        return taken | {path.parent.name for path in kept if path.read_bytes() != document}

    def _keep_document(self, course, document):
        with self.space.state_lock:
            # Again: an analysis lasts, and another import may have taken the id meanwhile.
            course["id"] = courses._unique(course["id"], self._taken_course_ids(document), 24)
            _atomic_write(self.space.runtime_dir / course["id"] / "COURSE.md", document)

    def _post_course_import(self):
        """Importe un cours Markdown : flux SSE progress, puis done {course, notice} ou error."""
        payload = self._read_json_body()
        filename = str(payload.get("filename") or "cours.md")[:120]
        text = courses.check_document(payload.get("markdown"))
        document = text.encode("utf-8")
        with self.space.state_lock:
            existing = self._taken_course_ids(document)
        ai = self.space.settings.ai() if payload.get("useAi", True) else None
        emit = self._start_stream()
        last = [0.0]

        def on_progress(received):
            if time.monotonic() - last[0] > 0.4:
                last[0] = time.monotonic()
                emit("progress", {"stage": "analysis", "received": received})

        try:
            analysed = bool(ai and ai.get("configured"))
            emit("progress", {"stage": "analysis" if analysed else "outline", "chars": len(text),
                              "model": ai["model"] if analysed else ""})
            course, notice = courses.import_course(text, filename, ai=ai, existing_ids=existing, on_progress=on_progress)
            self._keep_document(course, document)
            emit("done", {"course": course, "notice": notice})
        except (courses.CourseError, providers.ProviderError) as error:
            self._emit_quietly(emit, {"message": getattr(error, "message", str(error)), "status": 400})
        except CLIENT_GONE:
            pass
        except Exception as error:
            self._log_unexpected(error)
            self._emit_quietly(emit, {"message": "Erreur interne de Kenobi.", "status": 500})

    def _post_course_write(self):
        """Écrit le document d'un cours avec le modèle branché : flux SSE delta, puis done {markdown} ou error."""
        payload = self._read_json_body()
        wish = courses.check_wish(payload.get("wish"))
        ai = self.space.settings.ai()
        if not ai.get("configured"):
            raise ApiError(409, "Branche d’abord un modèle d’IA dans les réglages : c’est lui qui écrit le cours.")
        cancel = providers.Cancel()
        events = courses.write_course(wish, ai, cancel=cancel)
        try:
            self._relay(events, self._start_stream())
        finally:
            cancel.set()

    def _course_id_param(self):
        query = parse_qs(urlsplit(self.path).query)
        course_id = query.get("courseId", [""])[0]
        if not course_id:
            raise ApiError(400, "Le paramètre courseId est requis.")
        if not COURSE_ID_RE.fullmatch(course_id):
            raise ApiError(400, "courseId ne peut contenir que a-z, 0-9 et -.")
        return course_id, query

    def _get_course_source(self):
        course_id, query = self._course_id_param()
        path = tutor.course_document({"id": course_id}, self.space.data_dir, self.space.runtime_dir)
        if not path:
            raise ApiError(404, "Ce cours n’a pas de document Markdown.")
        headers = {}
        content_type = "text/plain; charset=utf-8"  # the page opens it in a tab: a Markdown type would be downloaded
        if query.get("download") == ["1"]:
            headers["Content-Disposition"] = f'attachment; filename="{course_id}.md"'
            content_type = "text/markdown; charset=utf-8"
        self._send_bytes(200, path.read_bytes(), content_type, headers)

    def _current_memory(self, course_id):
        """MEMORY.md tel que le prochain enregistrement l'écrira : le fichier d'une mémoire d'avant le profil resterait
        lu dans son ancien format jusque-là. None si l'état n'a pas ce cours ou ne se laisse pas rendre."""
        try:
            state = self.space.load_state()
            course = next(item for item in state["courses"] if item["id"] == course_id)
            return render_course_memory(state, course).encode("utf-8")
        except (StopIteration, KeyError, TypeError, AttributeError, ApiError):
            return None

    def _get_memory(self):
        course_id, query = self._course_id_param()
        content = self._current_memory(course_id)
        if content is None:
            try:
                content = (self.space.runtime_dir / course_id / "MEMORY.md").read_bytes()
            except FileNotFoundError as error:
                raise ApiError(404, "MEMORY.md introuvable pour ce cours.") from error
        headers = {}
        if query.get("download") == ["1"]:
            headers["Content-Disposition"] = (
                f'attachment; filename="{course_id}-MEMORY.md"'
            )
        self._send_bytes(200, content, "text/markdown; charset=utf-8", headers)

    # ── Voix et appel ───────────────────────────────────────────────────────

    def _post_voice_install(self):
        self._require_settings_access()
        self._read_json_body()
        self.space.voice.local.install()
        self._send_json(202, self.space.voice.status(), {"Cache-Control": "no-store"})

    def _post_voice_voices(self):
        self._require_settings_access()
        payload = self._read_json_body()
        key = str(payload.get("apiKey") or "").strip()[:512]
        self._send_json(200, {"voices": self.space.voice.voices(key or None)}, {"Cache-Control": "no-store"})

    def _post_voice_test(self):
        self._require_settings_access()
        self._read_json_body()
        self._send_json(200, self.space.voice.test(), {"Cache-Control": "no-store"})

    def _post_call_phrases(self):
        self._read_json_body()
        status = self.space.voice.status()
        phrases = self.space.voice.phrases(self.space.settings.learner_name()) if status["ready"] else {
            "greetings": [], "fillers": []}
        self._send_json(200, {**phrases, "delayMs": status["fillerDelayMs"], "ready": status["ready"],
                              "problem": status["problem"], "engine": status["label"]}, {"Cache-Control": "no-store"})

    def _voice_terms(self, state, place):
        # On the home page, the course he is taking: without its words, Whisper writes « piton » for « Python ».
        course = tutor._course_by_id(state, place["courseId"] or state.get("activeCourseId"))
        terms = ["Kenobi"]
        name = self.space.settings.learner_name()
        if name:
            terms.append(name.split()[0])
        if course:
            terms += VOICE_TERMS.get(tutor.course_tools(course)["language"], ())
        return terms

    def _post_call_greeting(self):
        """Ce que Kenobi dit en décrochant, selon l'endroit où l'apprenant est, déjà dit dans la voix choisie."""
        payload = self._read_json_body()
        state = self.space.load_state()
        text = tutor.call_greeting(state, payload.get("place"), self.space.settings.load()["learner"])
        value = {"text": text}
        if self.space.voice.status()["ready"]:
            try:
                audio, mime = self.space.voice.speak(text)
                value.update(audio=base64.b64encode(audio).decode("ascii"), mime=mime)
            except voice_module.VoiceError as error:
                value["problem"] = error.message
        self._send_json(200, value, {"Cache-Control": "no-store"})

    def _post_call_turn(self):
        """Un tour d'appel, à part de la discussion : une phrase enregistrée (WAV en base64) ou un texte, l'endroit où
        l'apprenant est et les échanges de l'appel ; la réponse est dite morceau par morceau (SSE)."""
        payload = self._read_json_body()
        audio, text = None, None
        raw = payload.get("audio")
        if raw is not None:
            if not isinstance(raw, str) or not raw:
                raise ApiError(400, "Enregistrement illisible.")
            if len(raw) > (voice_module.MAX_AUDIO + 2) // 3 * 4:
                raise ApiError(413, "Enregistrement trop long.")
            try:
                audio = base64.b64decode(raw, validate=True)
            except (binascii.Error, ValueError) as error:
                raise ApiError(400, "Enregistrement illisible.") from error
            voice_module.check_wav(audio)  # refused with its own status, before the stream answers 200
        else:
            text = str(payload.get("text") or "").strip()
            if not text:
                raise ApiError(400, "Message vide.")
        carry = str(payload.get("carry") or "")[:2000] if audio is not None else ""
        state = self.space.load_state()
        place = tutor.call_place(state, payload.get("place"))
        history = payload.get("history")
        options = self._reply_options()

        def start_reply(heard, cancel):
            return tutor.stream_call_reply(state, {"message": heard, "place": place, "history": history,
                                                   "today": payload.get("today")}, cancel=cancel, **options)

        events = self.space.voice.turn(start_reply, audio=audio, text=text, carry=carry,
                                        terms=self._voice_terms(state, place))
        self._relay(events, self._start_stream())

    # ── Corps des requêtes ──────────────────────────────────────────────────

    def _announced_body(self):
        try:
            return max(0, int(self.headers.get("Content-Length") or 0))
        except ValueError:
            return 0

    def _read_body(self, limit, too_big=None):
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            raise ApiError(411, "Content-Length requis.")
        try:
            length = int(raw_length)
        except ValueError as error:
            raise ApiError(400, "Content-Length invalide.") from error
        if length < 0:
            raise ApiError(400, "Content-Length invalide.")
        if length > limit:
            raise ApiError(413, too_big or f"Le corps de la requête ne doit pas dépasser {_size_label(limit)}.")
        self.unread_body = 0
        try:
            body = self.rfile.read(length)
        except socket.timeout as error:
            self.close_connection = True
            raise ApiError(408, "Le corps de la requête n’est pas arrivé à temps.") from error
        if len(body) != length:
            raise ApiError(400, "Corps de requête incomplet.")
        return body

    def _discard_unread(self):
        """Reads and drops the body that no route has read, in small blocks, once the answer is sent.

        A client that sends its whole body before reading would otherwise get a broken connection instead of the
        403, the 404 or the 413. A body past MAX_DISCARD_BYTES, or one that stops coming (the timeout), is not
        waited for.
        """
        remaining, self.unread_body = self.unread_body, 0
        if not remaining:
            return
        self.close_connection = True
        try:
            # The answer is complete: a client that waits for the end of it can stop waiting.
            self.connection.shutdown(socket.SHUT_WR)
            while 0 < remaining <= MAX_DISCARD_BYTES:
                chunk = self.rfile.read(min(remaining, 64 * 1024))
                if not chunk:
                    break
                remaining -= len(chunk)
        except OSError:
            pass

    def _read_json_body(self, limit=MAX_BODY_BYTES, too_big=None):
        content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            raise ApiError(415, "Content-Type application/json requis.")
        body = self._read_body(limit, too_big)
        try:
            value = json.loads(_repair_surrogates(body.decode("utf-8")), parse_constant=_reject_json_constant,
                               parse_float=_json_float)
        except (UnicodeDecodeError, ValueError, RecursionError) as error:
            raise ApiError(400, "Corps JSON invalide.") from error
        if not isinstance(value, dict):
            raise ApiError(400, "Un objet JSON est attendu.")
        return value

    # ── Terminal ────────────────────────────────────────────────────────────

    def _get_terminal(self):
        """Adresse et jeton du pont du terminal, donnés seulement à une page ouverte sur cet ordinateur."""
        if not self._same_site():
            raise ApiError(403, "Requête refusée.")
        if not self._same_computer():
            # Un autre ordinateur : son propre pont, jumelé une fois par un code ; ce jeton-ci ne sort jamais.
            value = {
                "available": False,
                "reason": "remote",
                "pairing": True,
                "download": "api/terminal/pont",
                "message": "Branche le terminal de cet ordinateur : télécharge le pont et lance-le.",
            }
        else:
            token = terminal_bridge.read_token()
            if token:
                value = {
                    "available": True,
                    "url": f"ws://127.0.0.1:{terminal_bridge.configured_port()}/terminal",
                    "token": token,
                }
            else:
                value = {
                    "available": False,
                    "reason": "bridge",
                    "message": "Le pont du terminal ne tourne pas (service kenobi-terminal.service).",
                }
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self._send_bytes(200, body, "application/json; charset=utf-8", {"Cache-Control": "no-store"})

    def _get_bridge_download(self):
        """Le pont en un fichier, réglé pour la page qui le demande (son adresse doit être celle de ce serveur).

        Sans paramètre (téléchargement par une commande), l'adresse est celle par laquelle on a joint Kenobi.
        """
        query = parse_qs(urlsplit(self.path).query)
        host = (self.headers.get("Host") or "").strip().lower()
        origin = terminal_bridge.normalize_origin(query.get("kenobi", [f"http://{host}"])[0])
        if not origin or origin.split("://", 1)[1] != host:
            raise ApiError(400, "Adresse de Kenobi invalide pour le pont.")
        source = BRIDGE_PATH.read_text(encoding="utf-8")
        marker = 'EMBEDDED_KENOBI_URL = ""'
        if source.count(marker) != 1:
            raise ApiError(500, "Pont du terminal introuvable.")
        body = source.replace(marker, f'EMBEDDED_KENOBI_URL = "{origin}"').encode("utf-8")
        self._send_bytes(200, body, "text/x-python; charset=utf-8", {
            "Content-Disposition": 'attachment; filename="kenobi-terminal.py"',
            "Cache-Control": "no-store",
        })

    # ── Fichiers de l'interface ─────────────────────────────────────────────

    def _get_static(self):
        raw_path = urlsplit(self.path).path
        path = unquote(raw_path)
        try:
            # A ValueError is a path outside the folder (relative_to) or an invalid one (a NUL byte in resolve).
            if path in STATIC_FILES:
                file_path = (self.server.static_dir / STATIC_FILES[path]).resolve()
                file_path.relative_to(self.server.static_dir)
            elif path.startswith("/assets/") and len(path) > len("/assets/"):
                assets_root = (self.server.static_dir / "assets").resolve()
                file_path = (assets_root / path[len("/assets/") :]).resolve()
                file_path.relative_to(assets_root)
            elif re.fullmatch(r"/browser/[a-z0-9-]+\.js", path):
                # Modules de la version web : chargés aussi ici, ils restent inactifs quand ce serveur répond.
                file_path = (self.server.static_dir / path.lstrip("/")).resolve()
            else:
                raise ApiError(404, "Fichier statique introuvable.")
            if not file_path.is_file():
                raise ApiError(404, "Fichier statique introuvable.")
            content = file_path.read_bytes()
        except (OSError, ValueError) as error:
            raise ApiError(404, "Fichier statique introuvable.") from error
        content_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        if content_type.startswith("text/") or file_path.suffix in {".js", ".svg"}:
            content_type += "; charset=utf-8"
        # L'interface change avec Kenobi : le navigateur ne doit jamais faire tourner un app.js périmé.
        self._send_bytes(200, content, content_type, {"Cache-Control": "no-cache"})


def create_server(port=None, data_dir=None, static_dir=None, config_dir=None, voice_dir=None):
    """Crée un serveur loopback ; port=0 est disponible pour les tests."""
    if port is None:
        port = int(os.environ.get("KENOBI_PORT", DEFAULT_PORT))
    if data_dir is None:
        data_dir = os.environ.get("KENOBI_DATA_DIR", PROJECT_ROOT / "data")
    if static_dir is None:
        static_dir = PROJECT_ROOT
    return KenobiServer((HOST, port), data_dir, static_dir, config_dir, voice_dir)


def _interrupt(signum, frame):
    raise KeyboardInterrupt


def _catch_stops():
    """Whatever stops the server closes it like Ctrl+C: the `finally` of main() ends the local voice engine and removes its
    sounds. SIGHUP is a window that is closed (nohup has it ignored: it stays so), SIGBREAK is Ctrl+Break."""
    for name in ("SIGTERM", "SIGHUP", "SIGBREAK"):
        signum = getattr(signal, name, None)
        if signum is not None and signal.getsignal(signum) != signal.SIG_IGN:
            with suppress(ValueError, OSError):
                signal.signal(signum, _interrupt)


def main():
    server = create_server()
    host, port = server.server_address
    try:
        _catch_stops()
        voice_module.remove_old_sounds()
        print(f"Kenobi disponible sur http://{host}:{port}/", flush=True)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
