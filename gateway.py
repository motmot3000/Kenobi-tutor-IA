"""Passerelle vocale : une ligne d'appel extérieure parle à Kenobi comme à un agent.

Une application d'appel (une ligne vocale pour téléphone, par exemple) tourne sur le même ordinateur. Elle envoie ce qu'elle a entendu à `POST /v1/chat/completions`
(protocole compatible OpenAI, en flux SSE, modèle « kenobi ») avec un jeton dans l'en-tête Authorization, et dit la
réponse avec sa propre voix. Kenobi répond dans la séance en cours du cours actif, avec le même contexte que dans
l'application, mais en appel sans écran (`tutor.PHONE_RULES`) ; le tour s'ajoute à la discussion de cette séance.

La passerelle est fermée tant que son jeton n'existe pas :

    python3 gateway.py --creer-jeton      # crée <dossier des réglages>/gateway.token (0600) et dit où il est
    python3 gateway.py --etat             # dit si la passerelle est ouverte, sans afficher le jeton

Seule une requête de cet ordinateur (client et en-tête Host en boucle locale) avec le bon jeton est servie.
"""
import argparse
import contextlib
import hmac
import json
import os
import re
import secrets
import socket
import stat
import sys
import threading
import time
import uuid
import weakref
from datetime import datetime, timezone
from pathlib import Path

import providers
import settings as settings_module
import speech_text
import tutor
from state_store import ApiError

MODEL = "kenobi"
MAX_BODY = 512 * 1024
MAX_HEARD = 4000
TURN_WAIT = 30  # seconds a sentence waits for the reply in progress
SESSION_MESSAGES = 300  # messages of calls in one session, about an hour: the call then goes on in a new one
TOKEN_NAME = "gateway.token"
# Consignes que l'application d'appel place avant la phrase entendue : Kenobi a les siennes (tutor.PHONE_RULES).
_LEADING_RULES = re.compile(r"^(?:\s*\[[^\]\n]*\]\s*\n)+")


class GatewayError(Exception):
    def __init__(self, status, message, kind="invalid_request_error"):
        super().__init__(message)
        self.status = status
        self.message = message
        self.kind = kind


def log_error(what, error):
    """One line on stderr for a failure nobody expected: what failed and the exception type, never its message.

    The message of an exception may hold what the learner said or a key, and Kenobi writes no content in any log.
    """
    trace = error.__traceback__
    while trace is not None and trace.tb_next is not None:
        trace = trace.tb_next
    where = f" ({os.path.basename(trace.tb_frame.f_code.co_filename)}:{trace.tb_lineno})" if trace else ""
    print(f"Kenobi : {what} : {type(error).__name__}{where}", file=sys.stderr, flush=True)


def token_path():
    override = os.environ.get("KENOBI_GATEWAY_TOKEN_FILE")
    return Path(os.path.expanduser(override)) if override else settings_module.config_dir() / TOKEN_NAME


def read_token(path=None):
    """Le jeton, s'il existe dans un fichier privé (0600, même propriétaire) ; sinon None : passerelle fermée."""
    path = Path(path) if path else token_path()
    try:
        info = os.lstat(path)
    except OSError:
        return None
    if not stat.S_ISREG(info.st_mode):
        return None
    if os.name != "nt" and (info.st_uid != os.getuid() or info.st_mode & 0o077):
        return None
    try:
        token = path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        return None
    return token if re.fullmatch(r"[A-Za-z0-9_-]{24,128}", token) else None


def create_token(path=None):
    """Crée le jeton s'il n'existe pas encore (0600) ; le garde sinon. Renvoie le chemin du fichier."""
    path = Path(path) if path else token_path()
    if read_token(path):
        return path
    # A folder that is already there keeps its mode: with KENOBI_GATEWAY_TOKEN_FILE it may be anyone's, a home or /tmp.
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags, 0o600)
    with os.fdopen(descriptor, "w", encoding="ascii") as stream:
        stream.write(secrets.token_urlsafe(32) + "\n")
    if os.name != "nt":
        os.chmod(path, 0o600)
    return path


def check_token(header, path=None):
    """Vrai si l'en-tête Authorization porte le jeton de la passerelle (comparaison à temps constant)."""
    expected = read_token(path)
    if not expected:
        raise GatewayError(404, "Passerelle vocale fermée : lance « python3 gateway.py --creer-jeton ».", "not_found")
    scheme, _, value = str(header or "").partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(value.strip().encode(), expected.encode()):
        raise GatewayError(401, "Jeton de la passerelle refusé.", "authentication_error")


def heard_text(payload):
    """La phrase entendue : le dernier message de l'utilisateur, sans les consignes de l'application d'appel.

    S'il est vide, c'est celui d'avant, tant qu'aucune réponse ne les sépare : une phrase qui a eu la sienne n'est pas
    posée une seconde fois.
    """
    if not isinstance(payload, dict):
        raise GatewayError(400, "Corps JSON attendu.")
    model = payload.get("model")
    if model not in (None, "", MODEL):
        raise GatewayError(404, f"Modèle inconnu : seul « {MODEL} » répond ici.", "not_found")
    messages = payload.get("messages")
    if not isinstance(messages, list):
        raise GatewayError(400, "Champ messages manquant.")
    empty = False
    for item in reversed(messages):
        role = item.get("role") if isinstance(item, dict) else None
        if empty and role == "assistant":
            break
        if role == "user":
            content = item.get("content")
            if isinstance(content, list):
                content = "".join(part.get("text", "") for part in content
                                  if isinstance(part, dict) and isinstance(part.get("text"), str))
            text = _LEADING_RULES.sub("", str(content or "")).strip()
            text = re.sub(r"\s+", " ", text)
            if text:
                return text[:MAX_HEARD]
            empty = True
    raise GatewayError(400, "Aucune phrase à transmettre à Kenobi.")


def _moment(date):
    """An ISO date as a number: two of them compare whatever their form, milliseconds or not, « Z » or an offset."""
    try:
        moment = datetime.fromisoformat(str(date).replace("Z", "+00:00"))
    except ValueError:
        return 0.0
    return (moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)).timestamp()


def _lesson_sessions(course):
    # Une révision à la demande se fait à l'écran : la ligne vocale reste dans les séances de leçon.
    return [item for item in course.get("sessions") or []
            if isinstance(item, dict) and item.get("id") and not item.get("recallId")]


def current_session(state):
    """La séance où l'appel répond : la plus récente du cours actif, une séance en cours de préférence."""
    course = tutor.course_of(state)
    if not course:
        return None, None
    sessions = _lesson_sessions(course)
    if not sessions:
        return course, None
    active = [item for item in sessions if item.get("status") == "active"] or sessions
    return course, max(active, key=lambda item: _moment(item.get("updatedAt") or item.get("startedAt")))


def _following(session, now):
    """A new session that continues this one, made like the page makes one (core.js, createSession). It has the same
    contract: the lesson does not start again."""
    title = session.get("title")
    following = {"id": f"session-{uuid.uuid4()}", "title": title, "startedAt": now, "updatedAt": now, "duration": 0,
                 "status": session.get("status"), "lessonId": session.get("lessonId"),
                 "summary": f"Séance consacrée à « {title} », suite de l’appel.", "messages": [],
                 "continues": session["id"]}
    if session.get("contract"):
        following["contract"] = session["contract"]
    return following


def _with_room(course, session, now):
    """The session that takes the sentence: this one or, once it is full of calls, the one that continues it. Nothing
    is moved; the full one is over if it was in progress, as when the page opens a new session."""
    seen = set()
    while sum(isinstance(item, dict) and item.get("via") == "gateway"
              for item in session.get("messages") or []) >= SESSION_MESSAGES:
        seen.add(session["id"])
        # It may be there already: a page that still shows the full session saves it as the latest one in progress.
        following = next((item for item in _lesson_sessions(course)
                          if item.get("continues") == session["id"] and item["id"] not in seen), None)
        if following is None:
            following = _following(session, now)
            course["sessions"].append(following)
            if session.get("status") == "active":
                session["status"] = "completed"
        session = following
    return session


def _join_former(state, session_id):
    """Puts the messages of the session that this one continues in front of its own, in this copy of the state only:
    the model follows the call as if it had not changed session."""
    course, session = tutor.find_session(state, session_id)
    former = next((item for item in _lesson_sessions(course) if item["id"] == session.get("continues")), None)
    if former is not None:
        session["messages"] = (former.get("messages") or []) + session["messages"]


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _message_id():
    return f"message-{uuid.uuid4()}"


def _chunk(completion_id, created, delta=None, finish=None):
    return {"id": completion_id, "object": "chat.completion.chunk", "created": created, "model": MODEL,
            "choices": [{"index": 0, "delta": delta or {}, "finish_reason": finish}]}


class _Line:
    """The sentences of a call get their reply one at a time, in the order they came: two replies written together would
    mix in the session, and the second would be given without knowing the first."""

    def __init__(self):
        self._turns = []  # the one that is answered, then those that wait
        self._moved = threading.Condition()

    @contextlib.contextmanager
    def turn(self, cancel):
        mine = object()
        try:
            with self._moved:
                self._turns.append(mine)
                if not self._moved.wait_for(lambda: self._turns[0] is mine, TURN_WAIT):
                    raise GatewayError(409, "Kenobi répond encore à la phrase d’avant : réessaie dans un instant.",
                                       "kenobi_error")
            if cancel is not None and cancel.is_set():  # its client left while it waited: nothing is written of it
                raise GatewayError(499, "Réponse interrompue.", "kenobi_error")
            yield
        finally:
            with self._moved:
                self._turns.remove(mine)
                self._moved.notify_all()


_lines = weakref.WeakKeyDictionary()  # one for each server


def answer(server, payload, cancel=None, streamed=True):
    """Évènements d'un tour : ('text', morceau à dire)…, puis ('done', {reply}) ; les erreurs lèvent GatewayError.

    La phrase entendue est enregistrée dans la séance avant la réponse, la réponse complète après ; un tour coupé
    avant que rien ne soit dit est retiré (l'application d'appel reprend ces mots au tour suivant). Sans flux
    (`streamed`), la réponse est dite entière ou pas du tout. Un tour qui arrive pendant un autre attend sa fin.
    """
    heard = heard_text(payload)
    with _lines.setdefault(server, _Line()).turn(cancel):
        yield from _answer(server, heard, cancel, streamed)


def _answer(server, heard, cancel, streamed):
    message = f"[Appel vocal] {heard}"
    user_id = _message_id()
    turn = {}

    def add_question(state):
        course, session = current_session(state)
        if not session:
            return False
        now = _now()
        session = _with_room(course, session, now)
        session.setdefault("messages", []).append({"id": user_id, "role": "user", "createdAt": now, "content": message,
                                                   "text": heard, "voice": True, "via": "gateway"})
        session["updatedAt"] = now
        turn.update(state=state, session=session["id"])
        return True

    try:
        server.update_state(add_question)
    except ApiError as error:  # the state cannot be read: the call application gets the reason in the shape it knows
        raise GatewayError(error.status, error.message, "kenobi_error") from None
    if not turn:
        yield "text", "Ouvre d'abord une leçon dans Kenobi, puis rappelle-moi."
        yield "done", {"reply": "", "recorded": False}
        return
    _join_former(turn["state"], turn["session"])
    segmenter = speech_text.StreamSegmenter()
    parts, result = [], {}
    events = tutor.stream_reply(turn["state"], {"sessionId": turn["session"], "message": message, "terminal": "closed"},
                                settings=server.settings, data_dir=server.data_dir, runtime_dir=server.runtime_dir,
                                phone=True, cancel=cancel)

    def pieces():
        for kind, data in events:
            if kind == "delta":
                parts.append(data["text"])
                yield from segmenter.feed(data["text"])
            elif kind == "done":
                result.update(data)
        yield from segmenter.finish()

    finished = said = False
    try:
        for piece in pieces():
            yield "text", piece
            said = streamed
        finished = True
    except tutor.ChatError as error:
        raise GatewayError(error.status if error.status >= 400 else 502, error.message, "kenobi_error") from None
    finally:
        events.close()
        reply = "".join(parts).strip() if finished or said else ""
        recorded = _record_reply(server, turn["session"], user_id, reply, result, finished)
    yield "done", {"reply": reply, "recorded": recorded}


def _record_reply(server, session_id, user_id, reply, result, finished):
    """Writes the reply (or removes the question when there is none) in the session; True if the reply is there.

    The reply has been said whatever happens here: a write that fails is traced (exception type only) and never
    turns the call into an error, but the question is not left alone in the discussion.
    """
    def drop_question(state):
        _course, session = tutor.find_session(state, session_id)
        if not session:
            return False
        messages = session.get("messages") or []
        kept = [item for item in messages if item.get("id") != user_id]
        if len(kept) == len(messages):
            return False
        session["messages"] = kept
        return True

    def add_reply(state):
        _course, session = tutor.find_session(state, session_id)
        if not session:
            return False
        now = _now()
        entry = {"id": _message_id(), "role": "tutor", "createdAt": now, "content": reply, "voice": True,
                 "via": "gateway"}
        if not finished:
            entry["stopped"] = True
        for key in ("elapsed", "firstToken"):
            if isinstance(result.get(key), (int, float)):
                entry[key] = result[key]
        messages = session.get("messages") or []
        messages.append(entry)
        session["messages"] = messages
        session["updatedAt"] = now
        return True

    try:
        # Nothing was answered: the question does not stay alone in the discussion.
        return server.update_state(add_reply if reply else drop_question) is not None and bool(reply)
    except (ApiError, OSError, ValueError) as error:
        log_error("réponse de l'appel non enregistrée", error)
    if reply:
        try:
            server.update_state(drop_question)
        except (ApiError, OSError, ValueError) as error:
            log_error("question de l'appel sans réponse non retirée", error)
    return False


def stream(server, payload, write, cancel=None):
    """Répond en SSE compatible OpenAI ; `write(bytes)` envoie au client. Une coupure du client arrête Kenobi."""
    completion_id = f"chatcmpl-kenobi-{uuid.uuid4().hex[:24]}"
    created = int(time.time())

    def send(value):
        write(("data: " + (value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)) + "\n\n")
              .encode("utf-8"))

    def fail(message, kind="kenobi_error"):
        send({"error": {"message": message, "type": kind}})
        send("[DONE]")  # the end of the stream too: a client may read until it comes

    events = answer(server, payload, cancel=cancel)
    try:
        send(_chunk(completion_id, created, {"role": "assistant", "content": ""}))
        first = True
        for kind, data in events:
            if kind == "text":
                send(_chunk(completion_id, created, {"content": ("" if first else " ") + data}))
                first = False
        send(_chunk(completion_id, created, {}, "stop"))
        send("[DONE]")
    except GatewayError as error:
        fail(error.message, error.kind)
    except (ConnectionError, socket.timeout):
        raise
    except Exception as error:
        log_error("erreur interne de la passerelle", error)
        fail("Erreur interne de Kenobi.")
    finally:
        if cancel is not None:
            cancel.set()
        events.close()


def complete(server, payload, cancel=None):
    """Réponse entière (requête sans flux). `cancel`, posé quand le client part, arrête Kenobi."""
    pieces = [data for kind, data in answer(server, payload, cancel, streamed=False) if kind == "text"]
    return {"id": f"chatcmpl-kenobi-{uuid.uuid4().hex[:24]}", "object": "chat.completion", "created": int(time.time()),
            "model": MODEL, "choices": [{"index": 0, "message": {"role": "assistant", "content": " ".join(pieces)},
                                         "finish_reason": "stop"}]}


def new_cancel():
    return providers.Cancel()


def main(argv=None):
    parser = argparse.ArgumentParser(description="Passerelle vocale de Kenobi (lignes d'appel extérieures).")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--creer-jeton", action="store_true", help="crée le jeton (s'il n'existe pas) et dit où il est")
    group.add_argument("--etat", action="store_true", help="dit si la passerelle est ouverte")
    args = parser.parse_args(argv)
    if args.creer_jeton:
        path = create_token()
        print(f"Jeton de la passerelle : {path} (0600). Donne ce chemin à l'application d'appel ; ne l'affiche pas.")
        return 0
    path = token_path()
    print(f"Passerelle {'ouverte' if read_token(path) else 'fermée'} ({path}).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
