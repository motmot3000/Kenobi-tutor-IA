"""Passerelle vocale (gateway.py) : une ligne d'appel extérieure parle à Kenobi comme à un agent."""
import contextlib
import http.client
import io
import json
import os
import socket
import stat
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_gateway
    from tests import hermetic  # noqa: F401

import gateway
import providers
from server import HOST, create_server

try:
    from stub_llm import StubLLM
    from test_server import sample_state
except ImportError:
    from tests.stub_llm import StubLLM
    from tests.test_server import sample_state

CALL_APP_PREFIX = ("[Mode appel vocal : Alex est au téléphone, il t'entend et ne lit rien. Réponds comme au "
                   "téléphone.]\n[Système de tâches : cette demande est une tâche.]\n")


def openai_chunks(raw):
    """Les objets JSON d'un flux SSE compatible OpenAI, et s'il s'est terminé par [DONE]."""
    chunks, done = [], False
    for block in raw.decode("utf-8").split("\n\n"):
        for line in block.split("\n"):
            if line.startswith("data: "):
                data = line[6:]
                if data == "[DONE]":
                    done = True
                else:
                    chunks.append(json.loads(data))
    return chunks, done


class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name)
        self.data_dir = self.root / "data"
        self.data_dir.mkdir()
        state = sample_state()
        state["courses"][0]["sessions"].append({
            "id": "session-2", "title": "Variables", "startedAt": "2026-11-03T10:00:00Z",
            "updatedAt": "2026-11-03T10:05:00Z", "duration": "20 min", "status": "active", "lessonId": "variables",
            "summary": "", "messages": [], "contract": {"objective": "Créer une variable", "criteria": ["nommer"]}})
        (self.data_dir / "default-state.json").write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        self.token_file = self.root / "config" / "gateway.token"
        self.saved_env = {name: os.environ.get(name) for name in ("KENOBI_GATEWAY_TOKEN_FILE",
                                                                   "KENOBI_TERMINAL_TOKEN_FILE")}
        os.environ["KENOBI_GATEWAY_TOKEN_FILE"] = str(self.token_file)
        os.environ["KENOBI_TERMINAL_TOKEN_FILE"] = str(self.root / "run" / "token")
        self.server = create_server(port=0, data_dir=self.data_dir, static_dir=self.root, config_dir=self.root / "config",
                                    voice_dir=self.root / "voix")
        self.port = self.server.server_address[1]
        providers._quirks.clear()
        self.thread = threading.Thread(target=lambda: self.server.serve_forever(poll_interval=0.01), daemon=True)
        self.thread.start()
        self.stub = StubLLM()
        self.server.settings.update({"learner": {"name": "Camille"},
                                     "ai": {"provider": "custom", "baseUrl": self.stub.base_url,
                                            "apiKey": "clef-de-test", "model": "stub-fast"}})

    def tearDown(self):
        self.stub.close()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        for name, value in self.saved_env.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
        self.temporary_directory.cleanup()

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection(HOST, self.port, timeout=10)
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        result = response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
        connection.close()
        return result

    def call(self, text, token=None, stream=True, model="kenobi", host=None):
        token = token if token is not None else gateway.read_token(self.token_file)
        headers = {"Content-Type": "application/json", "Authorization": f"Bearer {token}",
                   "X-Hermes-Session-Id": "voice-line-kenobi"}
        if host:
            headers["Host"] = host
        body = {"model": model, "stream": stream, "messages": [{"role": "user", "content": text}]}
        return self.request("POST", "/v1/chat/completions", json.dumps(body, ensure_ascii=False).encode(), headers)

    def session(self, session_id="session-2"):
        state = json.loads(self.request("GET", "/api/state")[2])
        return next(item for item in state["courses"][0]["sessions"] if item["id"] == session_id)

    def test_closed_until_a_token_exists(self):
        status, _, body = self.call("Bonjour", token="x" * 40)
        self.assertEqual(status, 404)
        self.assertIn("fermée", json.loads(body)["error"]["message"])
        self.assertFalse(json.loads(self.request("GET", "/health")[2])["gateway"])

    def test_token_file_is_private_and_kept(self):
        path = gateway.create_token(self.token_file)
        token = gateway.read_token(path)
        self.assertTrue(token and len(token) >= 40)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertEqual(gateway.create_token(self.token_file), path)
        self.assertEqual(gateway.read_token(path), token)
        os.chmod(path, 0o644)
        self.assertIsNone(gateway.read_token(path), "un jeton lisible par d'autres comptes est ignoré")

    def test_the_folder_of_the_token_is_private_when_it_is_new_and_left_alone_otherwise(self):
        shared = self.root / "partage"
        shared.mkdir()
        os.chmod(shared, 0o755)
        for folder, expected in ((self.root / "neuf", 0o700), (shared, 0o755)):
            path = gateway.create_token(folder / "gateway.token")
            self.assertTrue(gateway.read_token(path))
            self.assertEqual([stat.S_IMODE(os.stat(item).st_mode) for item in (folder, path)], [expected, 0o600])

    def test_refuses_bad_token_foreign_host_and_unknown_model(self):
        gateway.create_token(self.token_file)
        self.assertEqual(self.call("Bonjour", token="mauvais-jeton-0123456789abcdef")[0], 401)
        self.assertEqual(self.call("Bonjour", host="kenobi.example.org")[0], 403)
        self.assertEqual(self.call("Bonjour", model="gpt-6")[0], 404)
        status, _, body = self.call("[Mode appel vocal : rien]\n   ")
        self.assertEqual(status, 400)
        self.assertEqual(self.stub.chat_requests(), [], "rien n'est demandé au modèle")

    def test_an_empty_last_message_never_asks_an_answered_sentence_again(self):
        def heard(*messages):
            return gateway.heard_text({"messages": [{"role": role, "content": content} for role, content in messages]})

        rules = CALL_APP_PREFIX
        self.assertEqual(heard(("user", "Avant"), ("assistant", "Oui."), ("user", rules + "Après")), "Après")
        self.assertEqual(heard(("user", "Une question"), ("user", rules)), "Une question")  # its instructions, apart
        self.assertEqual(heard(("user", "Une question"), ("assistant", "")), "Une question")
        for messages in ([("user", "Avant"), ("assistant", "Oui."), ("user", "  ")],
                         [("user", "Avant"), ("assistant", "Oui."), ("user", rules), ("user", "")], [("user", "")], []):
            with self.assertRaises(gateway.GatewayError) as caught:
                heard(*messages)
            self.assertEqual((caught.exception.status, caught.exception.message),
                             (400, "Aucune phrase à transmettre à Kenobi."))

    def test_spoken_turn_is_answered_without_blocks_and_recorded(self):
        gateway.create_token(self.token_file)
        self.assertTrue(json.loads(self.request("GET", "/health")[2])["gateway"])
        tag_before = json.loads(self.request("GET", "/api/state/tag")[2])["tag"]
        self.stub.say("Une variable garde une valeur. ", "**Par exemple**, age vaut 12.\n\n```kenobi-boutons\n",
                      "bouton: On continue\n```")
        status, headers, raw = self.call(CALL_APP_PREFIX + "C'est quoi une variable ?")
        self.assertEqual(status, 200)
        self.assertIn("text/event-stream", headers["content-type"])
        chunks, done = openai_chunks(raw)
        self.assertTrue(done)
        self.assertTrue(all(chunk["model"] == "kenobi" for chunk in chunks))
        spoken = "".join(choice["delta"].get("content", "") for chunk in chunks for choice in chunk["choices"])
        self.assertIn("Une variable garde une valeur.", spoken)
        self.assertIn("Par exemple, age vaut 12.", spoken)
        self.assertNotIn("kenobi", spoken)
        self.assertNotIn("**", spoken)
        self.assertEqual(chunks[-1]["choices"][0]["finish_reason"], "stop")

        sent = self.stub.chat_requests()[-1]["body"]["messages"]
        last = sent[-1]["content"]
        self.assertIn("Appel téléphonique", last)
        self.assertIn("[Appel vocal] C'est quoi une variable ?", last)
        self.assertNotIn("Système de tâches", last, "les consignes de l'application d'appel ne vont pas au modèle")
        self.assertNotIn("Alex est au téléphone", last)

        messages = self.session()["messages"]
        self.assertEqual([item["role"] for item in messages], ["user", "tutor"])
        self.assertEqual(messages[0]["content"], "[Appel vocal] C'est quoi une variable ?")
        self.assertEqual((messages[0]["voice"], messages[0]["via"]), (True, "gateway"))
        self.assertIn("```kenobi-boutons", messages[1]["content"], "la discussion garde la réponse entière")
        self.assertNotEqual(json.loads(self.request("GET", "/api/state/tag")[2])["tag"], tag_before)

    def test_history_of_previous_calls_reaches_the_model(self):
        gateway.create_token(self.token_file)
        self.stub.say("Première réponse.")
        self.call("Première question")
        self.stub.say("Deuxième réponse.")
        self.call("Deuxième question")
        sent = self.stub.chat_requests()[-1]["body"]["messages"]
        contents = [item["content"] for item in sent]
        self.assertTrue(any("Première question" in content for content in contents))
        self.assertTrue(any("Première réponse." in content for content in contents))
        self.assertEqual(sum("Deuxième question" in content for content in contents), 1, "la question n'arrive qu'une fois")

    def contents(self):
        return [item["content"].replace("[Appel vocal] ", "") for item in self.session()["messages"]]

    @contextlib.contextmanager
    def model_held_on_its_first_reply(self):
        """A model whose first reply waits for `release` ; `seen` : the discussion as each reply found it."""
        model = types.SimpleNamespace(answering=threading.Event(), release=threading.Event(), seen=[])

        def stream_reply(state, payload, **options):
            session = gateway.tutor.find_session(state, payload["sessionId"])[1]
            model.seen.append([item["content"].replace("[Appel vocal] ", "") for item in session["messages"]])
            number = len(model.seen)
            if number == 1:
                model.answering.set()
                model.release.wait(10)
            yield "delta", {"text": f"Réponse {number}."}
            yield "done", {}

        with mock.patch.object(gateway.tutor, "stream_reply", stream_reply):
            try:
                yield model
            finally:
                model.release.set()

    def later(self, action, *args, **options):
        """`action` in a thread of its own, whose `join` gives the result."""
        results = []
        thread = threading.Thread(target=lambda: results.append(action(*args, **options)), daemon=True)
        thread.start()

        def result(timeout=5):
            thread.join(timeout)
            return results[0] if results else None

        return result

    def test_a_sentence_said_during_a_reply_waits_for_its_end(self):
        gateway.create_token(self.token_file)
        for stream in (True, False):
            with self.subTest(stream=stream), self.model_held_on_its_first_reply() as model:
                before = self.contents()
                first = self.later(self.call, "Un", stream=stream)
                self.assertTrue(model.answering.wait(5))
                second = self.later(self.call, "Deux", stream=stream)
                self.assertIsNone(second(0.3), "answered during the first reply")
                model.release.set()
                self.assertEqual([first()[0], second()[0]], [200, 200])
                self.assertEqual(self.contents(), before + ["Un", "Réponse 1.", "Deux", "Réponse 2."])
                self.assertEqual(model.seen[1], before + ["Un", "Réponse 1.", "Deux"], "it knows the first reply")

    def test_a_sentence_that_waited_too_long_is_refused_and_leaves_no_trace(self):
        gateway.create_token(self.token_file)
        refused = {"error": {"message": "Kenobi répond encore à la phrase d’avant : réessaie dans un instant.",
                             "type": "kenobi_error"}}
        with self.model_held_on_its_first_reply() as model:
            first = self.later(self.call, "Un")
            self.assertTrue(model.answering.wait(5))
            with mock.patch.object(gateway, "TURN_WAIT", 0.05):
                status, _, raw = self.call("Deux", stream=False)
                self.assertEqual((status, json.loads(raw)), (409, refused))
                chunks, done = openai_chunks(self.call("Trois")[2])
                self.assertEqual((chunks[-1], done), (refused, True))
            model.release.set()
            self.assertEqual(self.spoken(first()[2]), ("Réponse 1.", True))
            self.assertEqual(self.spoken(self.call("Quatre")[2]), ("Réponse 2.", True))
        self.assertEqual(self.contents(), ["Un", "Réponse 1.", "Quatre", "Réponse 2."])

    def test_sentences_wait_in_the_order_they_came_and_one_that_was_cut_is_skipped(self):
        def ask(text, cancel=None):
            written = []
            gateway.stream(self.server, {"messages": [{"role": "user", "content": text}]}, written.append, cancel)
            return b"".join(written)

        with self.model_held_on_its_first_reply() as model:
            asked, cut = [self.later(ask, "Un")], gateway.new_cancel()
            self.assertTrue(model.answering.wait(5))
            line = gateway._lines[self.server]
            for place, (text, cancel) in enumerate((("Deux", None), ("Coupée", cut), ("Trois", None)), 2):
                asked.append(self.later(ask, text, cancel))
                while len(line._turns) < place:
                    time.sleep(0.001)
            cut.set()  # its client has left
            model.release.set()
            for answer in asked:
                self.assertTrue(answer().endswith(b"data: [DONE]\n\n"))
        self.assertEqual(self.contents(), ["Un", "Réponse 1.", "Deux", "Réponse 2.", "Trois", "Réponse 3."])
        self.assertEqual(line._turns, [])

    def test_the_sentence_that_cuts_a_reply_comes_after_what_was_said(self):
        token = gateway.read_token(gateway.create_token(self.token_file))
        replies = []

        def stream_reply(state, payload, *, cancel, **options):
            replies.append(payload["message"])
            if len(replies) > 1:
                yield "delta", {"text": "Alors autrement."}
            while len(replies) == 1:
                yield "delta", {"text": "Une phrase. "}
                time.sleep(0.01)
            yield "done", {}

        body = json.dumps({"stream": True, "messages": [{"role": "user", "content": "Un"}]}).encode()
        with mock.patch.object(gateway.tutor, "stream_reply", stream_reply):
            with socket.create_connection((HOST, self.port), timeout=5) as connection:
                connection.sendall(b"POST /v1/chat/completions HTTP/1.0\r\nHost: 127.0.0.1\r\n"
                                   b"Content-Type: application/json\r\nContent-Length: %d\r\n" % len(body)
                                   + b"Authorization: Bearer %s\r\n\r\n" % token.encode() + body)
                received = b""
                while b"Une phrase." not in received:
                    received += connection.recv(4096)
            self.assertEqual(self.spoken(self.call("Deux")[2]), ("Alors autrement.", True))
        question, said, *rest = self.contents()
        self.assertEqual((question, said[:11], rest), ("Un", "Une phrase.", ["Deux", "Alors autrement."]))
        self.assertEqual([item.get("stopped") for item in self.session()["messages"]], [None, True, None, None])

    def test_a_caller_who_hangs_up_while_kenobi_thinks_frees_the_line(self):
        token = gateway.read_token(gateway.create_token(self.token_file))
        for stream in (True, False):
            with self.subTest(stream=stream):
                thinking, stopped = threading.Event(), threading.Event()

                def stream_chat(config, system, messages, *, cancel=None, **options):
                    if thinking.is_set():
                        yield "delta", "Me revoilà."
                        yield "done", {}
                        return
                    thinking.set()
                    end = time.monotonic() + 10
                    while time.monotonic() < end:
                        if cancel.is_set():
                            stopped.set()
                            raise providers.ProviderError(499, "Réponse interrompue.", "cancelled")
                        time.sleep(0.02)
                    yield "done", {}

                body = json.dumps({"stream": stream, "messages": [{"role": "user", "content": "Un"}]}).encode()
                with mock.patch.object(providers, "stream_chat", stream_chat):
                    with socket.create_connection((HOST, self.port), timeout=5) as connection:
                        connection.sendall(b"POST /v1/chat/completions HTTP/1.0\r\nHost: 127.0.0.1\r\n"
                                           b"Content-Type: application/json\r\nContent-Length: %d\r\n" % len(body)
                                           + b"Authorization: Bearer %s\r\n\r\n" % token.encode() + body)
                        self.assertTrue(thinking.wait(5))
                    self.assertTrue(stopped.wait(5), "the model went on for nobody")
                    self.assertEqual(self.spoken(self.call("Deux")[2]), ("Me revoilà.", True))

    def test_a_whole_reply_stops_when_its_client_leaves(self):
        cancel, asked = gateway.new_cancel(), []

        def stream_chat(config, system, messages, *, cancel=None, **options):
            asked.append(cancel)
            yield "delta", "Une phrase entière. "
            cancel.set()
            raise providers.ProviderError(499, "Réponse interrompue.", "cancelled")

        question = {"messages": [{"role": "user", "content": "Une question"}]}
        with mock.patch.object(providers, "stream_chat", stream_chat), \
                self.assertRaises(gateway.GatewayError) as caught:
            gateway.complete(self.server, question, cancel=cancel)
        self.assertEqual((asked, caught.exception.status), ([cancel], 499))
        self.assertEqual(self.contents(), [], "a reply that nobody received is not in the discussion")
        # Without a client that leaves, `cancel` changes nothing.
        self.stub.say("Réponse entière.")
        reply = gateway.complete(self.server, question, cancel=gateway.new_cancel())
        self.assertEqual(reply["choices"][0]["message"]["content"], "Réponse entière.")
        self.assertEqual(self.contents(), ["Une question", "Réponse entière."])

    def test_a_cut_reply_is_kept_once_some_of_it_was_heard(self):
        question = {"messages": [{"role": "user", "content": "Une question"}]}
        unbroken = "mot " * 200  # said in several pieces, all at the end
        for reply, heard, kept in ((["Une phrase. ", "Une autre. ", "Une dernière."], 0, ""), ([unbroken], 0, ""),
                                   (["Une phrase. ", "Une autre. ", "Une dernière."], 1, "Une phrase. Une autre."),
                                   ([unbroken], 1, unbroken.strip())):
            sent, before = [], self.contents()

            def write(data):
                if len(sent) > heard:  # the first piece opens the stream, before any sentence
                    raise BrokenPipeError()
                sent.append(data)

            self.stub.say(*reply)
            with self.assertRaises(BrokenPipeError):
                gateway.stream(self.server, question, write, gateway.new_cancel())
            self.assertEqual(self.contents(), before + (["Une question", kept] if kept else []))
        self.assertEqual([item.get("stopped") for item in self.session()["messages"]], [None, True] * 2)

    def test_model_error_removes_the_unanswered_question(self):
        gateway.create_token(self.token_file)
        self.stub.fail(401)
        status, _, raw = self.call("Une question")
        self.assertEqual(status, 200)
        chunks, done = openai_chunks(raw)
        self.assertTrue(done, "a client that waits for [DONE] is not left waiting")
        self.assertIn("Clé refusée", chunks[-1]["error"]["message"])
        self.assertEqual(self.session()["messages"], [], "rien ne reste d'un tour sans réponse")

    def test_the_latest_session_is_found_whatever_the_form_of_its_date(self):
        for older, latest in (("2026-11-03T12:30:00+02:00", "2026-11-03T11:00:00Z"),
                              ("2026-11-03T11:00:00Z", "2026-11-03T11:00:00.250Z"),
                              ("2026-11-03", "2026-11-03T00:00:01"), ("hier", "2026-11-03T11:00:00Z")):
            for dates in ((older, latest), (latest, older)):
                sessions = [{"id": date, "status": "active", "updatedAt": date} for date in dates]
                state = {"activeCourseId": "python", "courses": [{"id": "python", "sessions": sessions}]}
                self.assertEqual(gateway.current_session(state)[1]["id"], latest)

    def sessions(self):
        return json.loads(self.request("GET", "/api/state")[2])["courses"][0]["sessions"][1:]  # session-2 and after

    def talk(self, first, last):
        for number in range(first, last + 1):
            self.stub.say(f"Réponse {number}.")
            self.assertEqual(self.spoken(self.call(f"Question {number}")[2]), (f"Réponse {number}.", True))

    def test_a_long_call_goes_on_in_a_new_session_of_the_same_lesson(self):
        gateway.create_token(self.token_file)
        with mock.patch.object(gateway, "SESSION_MESSAGES", 4):
            self.talk(1, 5)
        first, second, third = sessions = self.sessions()
        self.assertEqual([[item["content"].split()[-1] for item in session["messages"]] for session in sessions],
                         [["1", "1.", "2", "2."], ["3", "3.", "4", "4."], ["5", "5."]])
        self.assertEqual([session["status"] for session in sessions], ["completed", "completed", "active"])
        self.assertEqual([session.get("continues") for session in sessions], [None, first["id"], second["id"]])
        for key in ("title", "lessonId", "contract"):
            self.assertEqual([session[key] for session in sessions], [first[key]] * 3)
        self.assertEqual(third["summary"], "Séance consacrée à « Variables », suite de l’appel.")
        # Kenobi follows the conversation from one session to the next, and the lesson does not start again.
        asked = json.dumps(self.stub.chat_requests()[2]["body"], ensure_ascii=False)
        for text in ("Question 1", "Réponse 1.", "Question 2", "Réponse 2.", "Question 3", "Contrat de la leçon (déjà"):
            self.assertEqual(asked.count(text), 1, text)
        self.assertNotIn("Séance : début de séance", asked)

    def test_a_full_session_that_a_page_still_shows_does_not_open_one_more_at_each_sentence(self):
        gateway.create_token(self.token_file)
        with mock.patch.object(gateway, "SESSION_MESSAGES", 4):
            self.talk(1, 3)
            state = json.loads(self.request("GET", "/api/state")[2])
            shown = state["courses"][0]["sessions"][1]
            shown.update(status="active", updatedAt="2099-01-01T00:00:00.000Z")
            self.assertEqual(self.request("POST", "/api/state", json.dumps(state).encode(),
                                          {"Content-Type": "application/json"})[0], 200)
            self.talk(4, 4)
        self.assertEqual([len(session["messages"]) for session in self.sessions()], [4, 4])

    def test_the_room_of_a_session_is_counted_in_messages_of_calls(self):
        def course(*sessions):
            return {"id": "python", "sessions": [
                {"id": name, "title": "Variables", "lessonId": "variables", "status": status, **extra,
                 "messages": [{"via": "gateway"}] * calls + [{}] * page}
                for name, status, calls, page, extra in sessions]}

        with mock.patch.object(gateway, "SESSION_MESSAGES", 4):
            # A long discussion in the page stays one session.
            value = course(("a", "active", 3, 500, {}))
            self.assertEqual(gateway._with_room(value, value["sessions"][0], "")["id"], "a")
            # The lesson of a session that is over does not start again.
            value = course(("a", "completed", 4, 0, {}))
            following = gateway._with_room(value, value["sessions"][0], "")
            self.assertEqual((following["status"], following["continues"]), ("completed", "a"))
            self.assertNotIn("contract", following)
            # Sessions that continue each other, in a state written by hand, do not hold the call.
            value = course(("a", "active", 4, 0, {"continues": "b"}), ("b", "completed", 4, 0, {"continues": "a"}))
            self.assertEqual(gateway._with_room(value, value["sessions"][0], "")["continues"], "b")
            self.assertEqual(len(value["sessions"]), 3)

    def test_no_session_says_so_and_records_nothing(self):
        gateway.create_token(self.token_file)
        state = json.loads(self.request("GET", "/api/state")[2])
        state["courses"][0]["sessions"] = []
        self.assertEqual(self.request("POST", "/api/state", json.dumps(state).encode(),
                                      {"Content-Type": "application/json"})[0], 200)
        chunks, done = openai_chunks(self.call("Bonjour")[2])
        self.assertTrue(done)
        spoken = "".join(choice["delta"].get("content", "") for chunk in chunks for choice in chunk["choices"])
        self.assertIn("Ouvre d'abord une leçon", spoken)
        self.assertEqual(self.stub.chat_requests(), [])

    def spoken(self, raw):
        chunks, done = openai_chunks(raw)
        return "".join(choice["delta"].get("content", "") for chunk in chunks for choice in chunk["choices"]), done

    def test_a_reply_that_cannot_be_recorded_is_traced_and_the_question_is_removed(self):
        gateway.create_token(self.token_file)
        self.stub.say("Réponse dite à l'appel.")
        real = type(self.server)._write_locked
        writes = []

        def flaky(server, state, data):
            writes.append(1)
            if len(writes) == 2:  # the question is written (1), the reply is not (2), the question is removed (3)
                raise OSError(28, "No space left SECRET-DISK")
            return real(server, state, data)

        with mock.patch.object(type(self.server), "_write_locked", flaky), \
                mock.patch("sys.stderr", new_callable=io.StringIO) as stderr:
            status, _, raw = self.call("Question orale")
        said, done = self.spoken(raw)
        self.assertEqual((status, done, said), (200, True, "Réponse dite à l'appel."))  # the call is not an error
        self.assertEqual(self.session()["messages"], [], "no question left alone in the discussion")
        trace = stderr.getvalue()
        self.assertEqual(len(trace.strip().splitlines()), 1)
        self.assertIn("OSError", trace)
        for content in ("SECRET-DISK", "Question orale", "Réponse dite"):
            self.assertNotIn(content, trace)

        # Writing fails every time: still no error for the call, and each failure is traced.
        self.stub.say("Autre réponse.")
        real_writes = len(writes)

        def broken(server, state, data):
            if len(writes) > real_writes:
                raise OSError(5, "I/O")
            writes.append(1)
            return real(server, state, data)

        with mock.patch.object(type(self.server), "_write_locked", broken), \
                mock.patch("sys.stderr", new_callable=io.StringIO) as stderr:
            status, _, raw = self.call("Seconde question")
        self.assertEqual((status, self.spoken(raw)), (200, ("Autre réponse.", True)))
        self.assertEqual(stderr.getvalue().count("OSError"), 2)

    def test_a_state_that_becomes_unreadable_during_the_reply_does_not_lose_it(self):
        gateway.create_token(self.token_file)
        self.request("GET", "/api/state")
        saved = self.server.state_path.read_bytes()

        def stream_reply(state, payload, **options):
            yield "delta", {"text": "Réponse dite à l'appel."}
            self.server.state_path.write_bytes(b'{"version": 1, "SECRET-STATE')
            yield "done", {}

        for stream in (True, False):
            with self.subTest(stream=stream), mock.patch.object(gateway.tutor, "stream_reply", stream_reply), \
                    mock.patch("sys.stderr", new_callable=io.StringIO) as stderr:
                status, _, raw = self.call("Question orale", stream=stream)
                said = self.spoken(raw) if stream else (json.loads(raw)["choices"][0]["message"]["content"], True)
                self.assertEqual((status, said), (200, ("Réponse dite à l'appel.", True)))
                self.assertEqual(stderr.getvalue().count("ApiError"), 2)  # neither recorded, nor the question removed
                for content in ("SECRET-STATE", "Question orale", "Réponse dite"):
                    self.assertNotIn(content, stderr.getvalue())
                # Unreadable from the start: the reason is given in the shape the call application reads.
                error = {"message": "Le fichier d’état ne contient pas un JSON valide.", "type": "kenobi_error"}
                status, _, raw = self.call("Question", stream=stream)
                self.assertEqual((status, openai_chunks(raw)[0][-1] if stream else json.loads(raw)),
                                 (200 if stream else 500, {"error": error}))
            self.server.state_path.write_bytes(saved)
        self.assertEqual(self.stub.chat_requests(), [])

    def test_a_programming_error_while_recording_is_not_hidden(self):
        gateway.create_token(self.token_file)
        self.stub.say("Une réponse.")
        real = type(self.server)._write_locked
        writes = []

        def buggy(server, state, data):
            writes.append(1)
            if len(writes) == 2:
                raise TypeError("SECRET-BUG")  # not a disk or a validation problem: nobody expected it
            return real(server, state, data)

        with mock.patch.object(type(self.server), "_write_locked", buggy), \
                mock.patch("sys.stderr", new_callable=io.StringIO) as stderr:
            status, _, raw = self.call("Question")
        chunks, done = openai_chunks(raw)
        self.assertEqual((status, done), (200, True))
        self.assertEqual(chunks[-1]["error"]["message"], "Erreur interne de Kenobi.")
        self.assertIn("TypeError", stderr.getvalue())
        self.assertNotIn("SECRET-BUG", stderr.getvalue())

    def test_body_over_the_gateway_limit_is_refused(self):
        gateway.create_token(self.token_file)
        status, _, raw = self.call("x " * (gateway.MAX_BODY // 2))
        error = json.loads(raw)["error"]
        self.assertEqual((status, error["type"]), (413, "invalid_request_error"))
        self.assertIn("512 Kio", error["message"])
        self.assertEqual(self.stub.chat_requests(), [], "nothing is asked to the model")
        # Just under the limit it is served, and only the first sentence-worth of it is kept.
        self.stub.say("D'accord.")
        status, _, body = self.call("mot " * (gateway.MAX_BODY // 4 - 100), stream=False)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["choices"][0]["message"]["content"], "D'accord.")

    def test_a_body_that_is_not_an_object_is_refused_in_the_openai_shape(self):
        gateway.create_token(self.token_file)
        token = gateway.read_token(self.token_file)
        status, _, raw = self.request("POST", "/v1/chat/completions", b"[]",
                                      {"Content-Type": "application/json", "Authorization": f"Bearer {token}"})
        self.assertEqual((status, json.loads(raw)["error"]["message"]), (400, "Un objet JSON est attendu."))

    def test_a_foreign_host_gets_the_gateway_error_shape(self):
        gateway.create_token(self.token_file)
        status, _, raw = self.call("Bonjour", host="evil.test")
        self.assertEqual((status, json.loads(raw)["error"]["type"]), (403, "permission_error"))

    def test_non_streaming_request(self):
        gateway.create_token(self.token_file)
        self.stub.say("Réponse entière.")
        status, _, body = self.call("Question", stream=False)
        self.assertEqual(status, 200)
        value = json.loads(body)
        self.assertEqual(value["model"], "kenobi")
        self.assertEqual(value["choices"][0]["message"]["content"], "Réponse entière.")


class StateVersionTests(unittest.TestCase):
    """L'étiquette de version de l'état : une page qui enregistre un état périmé est refusée (409) et relit."""

    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        root = Path(self.temporary_directory.name)
        (root / "data").mkdir()
        (root / "data" / "default-state.json").write_text(json.dumps(sample_state()), encoding="utf-8")
        self.saved = os.environ.get("KENOBI_TERMINAL_TOKEN_FILE")
        os.environ["KENOBI_TERMINAL_TOKEN_FILE"] = str(root / "run" / "token")
        self.server = create_server(port=0, data_dir=root / "data", static_dir=root, config_dir=root / "config",
                                    voice_dir=root / "voix")
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=lambda: self.server.serve_forever(poll_interval=0.01), daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        if self.saved is None:
            os.environ.pop("KENOBI_TERMINAL_TOKEN_FILE", None)
        else:
            os.environ["KENOBI_TERMINAL_TOKEN_FILE"] = self.saved
        self.temporary_directory.cleanup()

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection(HOST, self.port, timeout=5)
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        result = response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
        connection.close()
        return result

    def save(self, state, tag=None):
        headers = {"Content-Type": "application/json"}
        if tag:
            headers["If-Match"] = f'"{tag}"'
        return self.request("POST", "/api/state", json.dumps(state).encode(), headers)

    def test_tags_follow_saves_and_refuse_stale_pages(self):
        status, headers, body = self.request("GET", "/api/state")
        tag = headers["etag"].strip('"')
        self.assertEqual(json.loads(self.request("GET", "/api/state/tag")[2])["tag"], tag)
        state = json.loads(body)
        state["courses"][0]["memory"]["notes"] = "Page A"
        status, _, body = self.save(state, tag)
        self.assertEqual(status, 200)
        new_tag = json.loads(body)["tag"]
        self.assertNotEqual(new_tag, tag)

        state["courses"][0]["memory"]["notes"] = "Page B, restée sur l'ancienne version"
        status, _, body = self.save(state, tag)
        self.assertEqual(status, 409)
        self.assertEqual(json.loads(body)["tag"], new_tag)
        self.assertEqual(json.loads(self.request("GET", "/api/state")[2])["courses"][0]["memory"]["notes"], "Page A")

        status, _, _ = self.save(state)  # une page d'avant les étiquettes enregistre comme avant
        self.assertEqual(status, 200)

    def test_update_state_changes_the_tag(self):
        tag = json.loads(self.request("GET", "/api/state/tag")[2])["tag"]

        def change(state):
            state["courses"][0]["memory"]["notes"] = "Modifié par la passerelle"

        new_tag = self.server.update_state(change)
        self.assertNotEqual(new_tag, tag)
        self.assertEqual(self.server.current_tag(), new_tag)
        self.assertIsNone(self.server.update_state(lambda state: False))
        self.assertEqual(self.server.current_tag(), new_tag)


if __name__ == "__main__":
    unittest.main()
