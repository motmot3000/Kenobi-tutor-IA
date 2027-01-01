"""providers.py against real sockets that misbehave: cut streams, slow headers, redirects, garbage, stops.

A scripted TCP server stands in for the provider (loopback only, no real service, no real key).
"""
import importlib.util
import json
import os
import shutil
import socket
import socketserver
import ssl
import struct
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.request
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_providers_network
    from tests import hermetic  # noqa: F401

import providers

try:
    from stub_llm import StubLLM
except ImportError:  # run as tests.test_providers_network
    from tests.stub_llm import StubLLM

OPENAI_END = b'data: {"choices":[{"delta":{"content":" fin"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
OPENAI_PART = b'data: {"choices":[{"delta":{"content":"Bonjour, je"}}]}\n\n'
ANTHROPIC_PART = (b'event: content_block_delta\ndata: {"type": "content_block_delta", '
                  b'"delta": {"type": "text_delta", "text": "Bonjour, je"}}\n\n')
USER = [{"role": "user", "content": "Salut"}]


def read_request(conn):
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = conn.recv(4096)
        if not chunk:
            return None
        data += chunk
    head, _, rest = data.partition(b"\r\n\r\n")
    lines = head.decode("latin-1").split("\r\n")
    method, path, _version = lines[0].split(" ", 2)
    headers = {name.lower(): value.strip() for name, value in (line.split(":", 1) for line in lines[1:])}
    while len(rest) < int(headers.get("content-length", "0")):
        rest += conn.recv(4096)
    return {"method": method, "path": path, "headers": headers, "body": rest}


def send(conn, status=200, headers=None, body=b""):
    lines = "".join(f"{name}: {value}\r\n" for name, value in (headers or {}).items())
    conn.sendall(f"HTTP/1.1 {status} X\r\n{lines}\r\n".encode("latin-1") + body)


def stream_headers(conn, **extra):
    send(conn, 200, {"Content-Type": "text/event-stream", "Connection": "close", **extra})


def chunk(data):
    return f"{len(data):x}\r\n".encode() + data + b"\r\n"


def provider_config(url, kind="openai", **extra):
    return {"provider": "custom", "label": "Stub", "kind": kind, "baseUrl": url, "model": "stub-fast",
            "apiKey": "test-key-not-real", "reasoning": "none", "configured": True, **extra}


def reset(conn):
    conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    conn.close()


class RawServer:
    """`script(connection, request)` runs for each connection; the connection closes when it returns."""

    def __init__(self, script, host="127.0.0.1", context=None):
        self.requests = []
        owner = self

        class Handler(socketserver.BaseRequestHandler):
            def handle(self):
                try:
                    request = read_request(self.request)
                    if request is None:
                        return
                    owner.requests.append(request)
                    script(self.request, request)
                except OSError:
                    pass  # the client left: that is what several tests do

        class Server(socketserver.ThreadingTCPServer):
            allow_reuse_address = True
            daemon_threads = True

        self.server = Server((host, 0), Handler)
        if context is not None:
            self.server.socket = context.wrap_socket(self.server.socket, server_side=True)
        self.url = f"{'https' if context is not None else 'http'}://{host}:{self.server.server_address[1]}/v1"
        self.thread = threading.Thread(target=lambda: self.server.serve_forever(poll_interval=0.01), daemon=True)
        self.thread.start()

    def config(self, kind="openai", **extra):
        return provider_config(self.url, kind, **extra)

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)


class NetworkCase(unittest.TestCase):
    def setUp(self):
        providers._quirks.clear()
        self.servers = []

    def tearDown(self):
        for server in self.servers:
            server.close()

    def raw(self, script, host="127.0.0.1"):
        server = RawServer(script, host)
        self.servers.append(server)
        return server

    def failure(self, config, **options):
        with self.assertRaises(providers.ProviderError) as caught:
            list(providers.stream_chat(config, "", USER, **options))
        return caught.exception


class EndOfStreamTests(NetworkCase):
    def test_a_stream_closed_without_any_end_marker_is_flagged_truncated(self):
        for kind, part in (("openai", OPENAI_PART), ("anthropic", ANTHROPIC_PART)):
            with self.subTest(kind=kind):
                server = self.raw(lambda conn, request, part=part: (stream_headers(conn), conn.sendall(part)))
                events = list(providers.stream_chat(server.config(kind), "", USER))
                self.assertEqual([value for name, value in events if name == "delta"], ["Bonjour, je"])
                self.assertTrue(events[-1][1]["truncated"])

    def test_a_stream_with_its_end_marker_is_not_truncated(self):
        server = self.raw(lambda conn, request: (stream_headers(conn), conn.sendall(OPENAI_PART + OPENAI_END)))
        self.assertFalse(list(providers.stream_chat(server.config(), "", USER))[-1][1]["truncated"])
        # [DONE] alone, or a finish_reason alone, also ends a reply.
        done_only = self.raw(lambda conn, request: (stream_headers(conn), conn.sendall(OPENAI_PART + b"data: [DONE]\n\n")))
        self.assertFalse(list(providers.stream_chat(done_only.config(), "", USER))[-1][1]["truncated"])
        finish_only = self.raw(lambda conn, request: (stream_headers(conn), conn.sendall(
            b'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n')))
        self.assertFalse(list(providers.stream_chat(finish_only.config(), "", USER))[-1][1]["truncated"])

    def test_a_chunked_stream_cut_between_two_chunks_is_never_taken_for_complete(self):
        def script(conn, request):
            send(conn, 200, {"Content-Type": "text/event-stream", "Transfer-Encoding": "chunked"})
            conn.sendall(chunk(OPENAI_PART))
        server = self.raw(script)
        try:
            events = list(providers.stream_chat(server.config(), "", USER))
        except providers.ProviderError as error:
            self.assertEqual(error.status, 504)
        else:
            self.assertTrue(events[-1][1]["truncated"])

    def test_a_chunked_stream_cut_inside_a_chunk_is_a_provider_error(self):
        def script(conn, request):
            send(conn, 200, {"Content-Type": "text/event-stream", "Transfer-Encoding": "chunked"})
            conn.sendall(chunk(OPENAI_PART) + b"100\r\ndata: {")
        error = self.failure(self.raw(script).config())
        self.assertEqual((error.status, error.code, error.message), (504, "timeout", "Le modèle ne répond plus."))

    def test_a_json_error_answered_with_status_200_gives_the_providers_sentence(self):
        body = json.dumps({"error": {"message": "Rate limit reached for this model."}}).encode()
        server = self.raw(lambda conn, request: send(conn, 200, {"Content-Type": "application/json",
                                                                 "Content-Length": len(body)}, body))
        error = self.failure(server.config())
        self.assertEqual((error.status, error.code, error.message),
                         (502, "upstream", "Le modèle a signalé une erreur : Rate limit reached for this model."))
        # A pretty-printed error is read in full, and an Anthropic one too.
        pretty = json.dumps({"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}, indent=2).encode()
        server = self.raw(lambda conn, request: send(conn, 200, {"Content-Length": len(pretty)}, pretty))
        self.assertEqual(self.failure(server.config("anthropic")).message, "Le modèle a signalé une erreur : Overloaded")

    def test_a_body_without_any_event_and_without_error_is_still_an_empty_reply(self):
        server = self.raw(lambda conn, request: send(conn, 200, {"Content-Length": 2}, b"{}"))
        self.assertEqual(self.failure(server.config()).code, "empty_reply")

    def test_events_and_streams_have_a_size_limit(self):
        lines = b"data: " + b"x" * 1000 + b"\n"
        server = self.raw(lambda conn, request: (stream_headers(conn), conn.sendall(lines * 10 + b"\n")))
        with mock.patch.object(providers, "MAX_EVENT", 5000):
            error = self.failure(server.config())
        self.assertEqual((error.code, error.message), ("too_long", "Réponse du modèle trop longue."))
        keepalive = self.raw(lambda conn, request: (stream_headers(conn), conn.sendall(b": keep-alive\n" * 1000)))
        with mock.patch.object(providers, "MAX_STREAM", 5000):
            self.assertEqual(self.failure(keepalive.config()).code, "too_long")

    def test_a_byte_order_mark_before_the_stream_hides_nothing(self):
        for kind, part in (("openai", OPENAI_PART), ("anthropic", ANTHROPIC_PART)):
            with self.subTest(kind=kind):
                server = self.raw(lambda conn, request, part=part: (stream_headers(conn), conn.sendall(b"\xef\xbb\xbf" + part)))
                self.assertEqual("".join(value for name, value in providers.stream_chat(server.config(kind), "", USER)
                                         if name == "delta"), "Bonjour, je")
        body = b"\xef\xbb\xbf" + json.dumps({"error": {"message": "Overloaded"}}).encode()
        server = self.raw(lambda conn, request: send(conn, 200, {"Content-Length": len(body)}, body))
        self.assertEqual(self.failure(server.config()).message, "Le modèle a signalé une erreur : Overloaded")

    def test_a_line_is_read_whole_up_to_the_size_of_an_event_and_refused_past_it(self):
        def line(size):
            event = {"choices": [{"delta": {"content": "Dans la longue ligne,", "reasoning_content": "x" * size}}]}
            return b"data: " + json.dumps(event).encode() + b"\n\n"
        server = self.raw(lambda conn, request: (stream_headers(conn), conn.sendall(line(1100000) + OPENAI_END)))
        events = list(providers.stream_chat(server.config(), "", USER))
        self.assertEqual([value for name, value in events if name == "delta"], ["Dans la longue ligne,", " fin"])
        self.assertFalse(events[-1][1]["truncated"])
        for long in (line(providers.MAX_LINE), b": " + b"k" * providers.MAX_LINE + b"\n"):
            server = self.raw(lambda conn, request, long=long: (stream_headers(conn), conn.sendall(OPENAI_PART + long + OPENAI_END)))
            error = self.failure(server.config())
            self.assertEqual((error.status, error.code, error.message), (502, "too_long", "Réponse du modèle trop longue."))


class TransportErrorTests(NetworkCase):
    def test_an_answer_that_is_not_http_is_a_provider_error(self):
        server = self.raw(lambda conn, request: conn.sendall(b"HELLO WORLD\r\n\r\n"))
        error = self.failure(server.config())
        self.assertEqual((error.status, error.code), (502, "upstream"))
        self.assertNotIn("HELLO", error.message)
        with self.assertRaises(providers.ProviderError):
            providers.list_models(server.config())

    def test_reasons_are_told_in_french_without_technical_output(self):
        closed = socket.socket()
        closed.bind(("127.0.0.1", 0))
        port = closed.getsockname()[1]
        closed.close()
        error = self.failure(provider_config(f"http://127.0.0.1:{port}/v1"))
        self.assertEqual((error.status, error.code, error.message), (503, "unreachable", "Stub est injoignable (connexion refusée)."))
        unknown = self.failure(provider_config("http://sans-adresse.invalid/v1"))
        self.assertEqual(unknown.message, "Stub est injoignable (adresse introuvable).")

    def test_an_address_that_is_not_http_is_refused_before_any_request(self):
        for base in ("v1", "", "file:///etc", "ftp://127.0.0.1/v1"):
            with self.subTest(base=base):
                error = self.failure(provider_config(base))
                self.assertEqual((error.status, error.code, error.message),
                                 (503, "unreachable", "Stub est injoignable (adresse invalide)."))

    def test_a_key_with_a_character_outside_ascii_is_a_key_problem_not_a_network_one(self):
        server = self.raw(lambda conn, request: (stream_headers(conn), conn.sendall(OPENAI_END)))
        for key in ("cle\u200bfactice", "cle\u2018factice", "clé", "cle factice", "cle\nfactice"):
            with self.subTest(key=key):
                for kind in ("openai", "anthropic"):
                    error = self.failure(server.config(kind, apiKey=key))
                    self.assertEqual((error.status, error.code), (502, "auth"))
                    self.assertTrue(error.message.startswith("Clé illisible pour Stub"), error.message)
                    self.assertNotIn(key, error.message)
        self.assertEqual(server.requests, [])
        with self.assertRaises(providers.ProviderError) as caught:
            providers.list_models(server.config(apiKey="cle\u200bfactice"))
        self.assertEqual(caught.exception.code, "auth")
        self.assertEqual(server.requests, [])

    def test_a_models_listing_cut_on_its_way_says_so_and_not_that_the_provider_is_unreachable(self):
        def dropped(conn, request):
            send(conn, 200, {"Content-Type": "application/json", "Content-Length": 1000}, b'{"data": [')
            time.sleep(0.05)
            reset(conn)

        def short(conn, request):
            send(conn, 200, {"Content-Length": 1000}, b'{"data": []}')

        def short_chunk(conn, request):
            send(conn, 200, {"Transfer-Encoding": "chunked"}, b'100\r\n{"data": [')
        for script in (dropped, short, short_chunk):
            with self.subTest(script=script.__name__):
                with self.assertRaises(providers.ProviderError) as caught:
                    providers.list_models(self.raw(script).config())
                self.assertEqual((caught.exception.status, caught.exception.code, caught.exception.message),
                                 (502, "upstream", "La liste des modèles est arrivée incomplète : réessaie dans un instant."))

    def test_a_models_listing_that_stops_coming_is_a_timeout(self):
        def silent(conn, request):
            send(conn, 200, {"Content-Length": 1000}, b'{"data": [')
            time.sleep(2)
        opened = providers._open
        with mock.patch.object(providers, "_open", lambda *args, **options: opened(*args, **{**options, "timeout": 0.3})):
            with self.assertRaises(providers.ProviderError) as caught:
                providers.list_models(self.raw(silent).config())
        self.assertEqual((caught.exception.status, caught.exception.code, caught.exception.message),
                         (503, "unreachable", "Stub est injoignable (délai dépassé)."))

    def test_models_listing_refused_with_404_does_not_name_an_empty_model(self):
        stub = StubLLM()
        self.addCleanup(stub.close)
        with self.assertRaises(providers.ProviderError) as caught:
            providers.list_models(stub.config(baseUrl=stub.base_url.replace("/v1", "/nope")))
        self.assertEqual((caught.exception.code, caught.exception.message), ("not_found", "Adresse de l’API introuvable chez Stub."))


class RedirectTests(NetworkCase):
    def test_no_redirect_is_followed_so_the_key_never_leaves_the_configured_host(self):
        target = self.raw(lambda conn, request: (stream_headers(conn), conn.sendall(OPENAI_END)))
        for status in (301, 302, 303, 307, 308):
            for kind in ("openai", "anthropic"):
                with self.subTest(status=status, kind=kind):
                    location = f"{target.url}/chat/completions"
                    mover = self.raw(lambda conn, request, status=status, location=location: send(
                        conn, status, {"Location": location, "Content-Length": 0}))
                    error = self.failure(mover.config(kind))
                    self.assertEqual((error.status, error.code), (502, "redirect"))
                    self.assertIn("redirection", error.message)
                    self.assertNotIn("test-key-not-real", error.message)
        self.assertEqual(target.requests, [])

    def test_a_redirected_models_listing_is_refused_too(self):
        target = self.raw(lambda conn, request: send(conn, 200, {"Content-Length": 11}, b'{"data": []}'))
        mover = self.raw(lambda conn, request: send(conn, 307, {"Location": f"{target.url}/models", "Content-Length": 0}))
        with self.assertRaises(providers.ProviderError) as caught:
            providers.list_models(mover.config())
        self.assertEqual(caught.exception.code, "redirect")
        self.assertEqual(target.requests, [])


class ProxyTests(NetworkCase):
    """A server started where http_proxy and https_proxy are set."""

    def setUp(self):
        super().setUp()
        self.proxy = self.raw(lambda conn, request: send(conn, 502, {"Content-Length": 0}))
        address = self.proxy.url[:-len("/v1")]
        spec = importlib.util.spec_from_file_location("providers_behind_a_proxy", providers.__file__)
        self.providers = importlib.util.module_from_spec(spec)
        with mock.patch.dict(os.environ, {"http_proxy": address, "https_proxy": address}):
            spec.loader.exec_module(self.providers)  # the openers read the environment when they are built

    def test_a_plain_http_address_is_reached_without_showing_the_key_to_the_proxy(self):
        def script(conn, request):
            if request["method"] == "GET":
                send(conn, 200, {"Content-Length": 23}, b'{"data": [{"id": "m"}]}')
            else:
                stream_headers(conn)
                conn.sendall(OPENAI_PART + OPENAI_END)
        for host in ("127.0.0.1", "127.0.0.2"):  # this computer, then what stands for another one of the network
            with self.subTest(host=host):
                try:
                    gateway = self.raw(script, host=host)
                except OSError:
                    self.skipTest(f"{host} is not available")
                self.assertEqual(self.providers.list_models(gateway.config()), [{"id": "m", "label": ""}])
                self.assertEqual(self.providers.complete(gateway.config(), "", USER)[0], "Bonjour, je fin")
                self.assertEqual([request["headers"]["authorization"] for request in gateway.requests],
                                 ["Bearer test-key-not-real"] * 2)
        self.assertEqual(self.proxy.requests, [])

    def test_https_goes_through_the_proxy_with_the_key_inside_the_tunnel(self):
        with self.assertRaises(self.providers.ProviderError):
            self.providers.list_models(provider_config("https://api.exemple.test/v1"))
        self.assertEqual([(request["method"], request["path"]) for request in self.proxy.requests],
                         [("CONNECT", "api.exemple.test:443")])
        self.assertNotIn("test-key-not-real", repr(self.proxy.requests))


class StopAndDeadlineTests(NetworkCase):
    def test_a_stop_asked_before_the_call_sends_nothing(self):
        server = self.raw(lambda conn, request: (stream_headers(conn), conn.sendall(OPENAI_END)))
        cancel = providers.Cancel()
        cancel.set()
        error = self.failure(server.config(), cancel=cancel)
        self.assertEqual((error.status, error.code), (499, "cancelled"))
        time.sleep(0.1)
        self.assertEqual(server.requests, [])

    def test_a_stop_while_waiting_for_the_headers_ends_at_once(self):
        server = self.raw(lambda conn, request: time.sleep(4))
        cancel = providers.Cancel()
        threading.Timer(0.3, cancel.set).start()
        started = time.monotonic()
        error = self.failure(server.config(), cancel=cancel)
        self.assertEqual((error.status, error.code, error.message), (499, "cancelled", "Réponse interrompue."))
        self.assertLess(time.monotonic() - started, 1.5)

    def test_the_total_deadline_cuts_a_line_that_arrives_slowly(self):
        def script(conn, request):
            stream_headers(conn)
            for byte in b'data: {"choices": [{"delta": {"content": "lent"}}]}':
                conn.sendall(bytes([byte]))
                time.sleep(0.1)
        started = time.monotonic()
        error = self.failure(self.raw(script).config(), timeout=1)
        self.assertEqual((error.status, error.code, error.message), (504, "timeout", "Le modèle n’a pas terminé à temps."))
        self.assertLess(time.monotonic() - started, 2.5)

    def test_the_total_deadline_cuts_a_stream_that_falls_silent(self):
        def script(conn, request):
            stream_headers(conn)
            conn.sendall(OPENAI_PART)
            time.sleep(5)
        started = time.monotonic()
        with mock.patch.object(providers, "READ_TIMEOUT", 4):
            error = self.failure(self.raw(script).config(), timeout=0.6)
        self.assertEqual((error.status, error.code, error.message), (504, "timeout", "Le modèle n’a pas terminé à temps."))
        self.assertLess(time.monotonic() - started, 2.5)

    def test_the_total_deadline_applies_while_waiting_for_the_headers_of_a_local_model(self):
        started = time.monotonic()
        error = self.failure(self.raw(lambda conn, request: time.sleep(5)).config(), timeout=0.6)
        self.assertEqual((error.status, error.code), (504, "timeout"))
        self.assertLess(time.monotonic() - started, 2.5)

    def test_a_model_of_the_house_that_loads_slowly_is_not_declared_unreachable(self):
        def script(conn, request):
            time.sleep(0.8)
            stream_headers(conn)
            conn.sendall(OPENAI_PART + OPENAI_END)
        for host in ("127.0.0.1", "127.0.0.2"):  # this computer, then what stands for another one of the network
            with self.subTest(host=host):
                try:
                    server = self.raw(script, host=host)
                except OSError:
                    self.skipTest(f"{host} is not available")
                with mock.patch.object(providers, "CONNECT_TIMEOUT", 0.3):
                    events = list(providers.stream_chat(server.config(), "", USER, timeout=10))
                self.assertEqual("".join(value for name, value in events if name == "delta"), "Bonjour, je fin")

    def test_a_service_of_the_internet_keeps_the_short_wait_for_the_headers(self):
        self.assertFalse(providers._at_home("https://api.exemple.test/v1"))
        server = self.raw(lambda conn, request: time.sleep(3))
        started = time.monotonic()
        with mock.patch.object(providers, "CONNECT_TIMEOUT", 0.4), mock.patch.object(providers, "_at_home", lambda url: False):
            error = self.failure(server.config(), timeout=10)
        self.assertEqual((error.status, error.code, error.message), (503, "unreachable", "Stub est injoignable (délai dépassé)."))
        self.assertLess(time.monotonic() - started, 2)


class SeveralCallsTests(NetworkCase):
    def test_what_is_learnt_of_the_models_is_bounded_and_the_oldest_goes_first(self):
        stub = StubLLM()
        self.addCleanup(stub.close)
        stub.rejected_params.add("temperature")

        def refusals(model):
            before = len(stub.chat_requests())
            providers.complete(stub.config(model=model), "", USER)
            return len(stub.chat_requests()) - before - 1
        for index in range(providers.QUIRKS_KEPT):
            self.assertEqual(refusals(f"m{index}"), 1)
        self.assertEqual([refusals("m0"), refusals("m99")], [0, 0], "learnt")
        self.assertEqual(refusals("another"), 1)
        self.assertEqual(len(providers._quirks), providers.QUIRKS_KEPT)
        self.assertEqual([refusals("m1"), refusals("another"), refusals("m0")], [0, 0, 1])

    def test_a_call_that_fails_neither_misleads_nor_erases_what_another_one_learns(self):
        waiting, learnt = threading.Event(), threading.Event()

        def refuse(conn, message):
            body = json.dumps({"error": {"message": message}}).encode()
            send(conn, 400, {"Content-Length": len(body)}, body)

        def script(conn, request):
            body = json.loads(request["body"])
            if body["messages"][-1]["content"] == "Trop long":
                if "temperature" not in body:  # tried again without its optional settings: the other call runs meanwhile
                    waiting.set()
                    learnt.wait(20)
                refuse(conn, "This model's maximum context length is 8192 tokens.")
            elif "max_tokens" in body:
                refuse(conn, "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.")
            else:
                stream_headers(conn)
                conn.sendall(OPENAI_PART + OPENAI_END)
        server = self.raw(script)
        failed = []

        def too_long():
            try:
                providers.complete(server.config(), "", [{"role": "user", "content": "Trop long"}])
            except providers.ProviderError as error:
                failed.append(error.code)
        other = threading.Thread(target=too_long)
        other.start()
        self.assertTrue(waiting.wait(20))
        providers.complete(server.config(), "", USER, max_tokens=50)
        learnt.set()
        other.join(20)
        self.assertEqual(failed, ["bad_request"])
        bodies = [json.loads(request["body"]) for request in server.requests]
        sent = [{name: value for name, value in body.items() if name not in ("model", "stream", "messages")}
                for body in bodies if body["messages"] == USER]
        self.assertEqual(sent, [{"max_tokens": 50, "temperature": 0.4, "reasoning_effort": "none"},
                                {"max_completion_tokens": 50, "temperature": 0.4, "reasoning_effort": "none"}])
        self.assertEqual(list(providers._quirks.values()), [{"max_key": "max_completion_tokens"}])


@unittest.skipUnless(shutil.which("openssl"), "openssl absent")
class TlsTests(NetworkCase):
    """The real providers are HTTPS: the tracked connections must work through TLS as through plain HTTP."""

    def setUp(self):
        super().setUp()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        cert, key = f"{folder.name}/cert.pem", f"{folder.name}/key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"],
                       check=True, capture_output=True)
        self.server_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.server_context.load_cert_chain(cert, key)
        client = ssl.create_default_context(cafile=cert)
        self.trusting = urllib.request.build_opener(providers._NoRedirect, providers._HttpHandler,
                                                    providers._HttpsHandler(context=client))

    def tls(self, script):
        server = RawServer(script, context=self.server_context)
        self.servers.append(server)
        return server

    def test_a_stream_over_tls_is_read_and_a_cut_one_is_flagged(self):
        whole = self.tls(lambda conn, request: (stream_headers(conn), conn.sendall(OPENAI_PART + OPENAI_END)))
        cut = self.tls(lambda conn, request: (stream_headers(conn), conn.sendall(OPENAI_PART)))
        with mock.patch.object(providers, "_opener", lambda url: self.trusting):
            events = list(providers.stream_chat(whole.config(), "", USER))
            self.assertFalse(events[-1][1]["truncated"])
            self.assertEqual("".join(value for kind, value in events if kind == "delta"), "Bonjour, je fin")
            self.assertTrue(list(providers.stream_chat(cut.config(), "", USER))[-1][1]["truncated"])
            self.assertEqual(whole.requests[0]["headers"]["authorization"], "Bearer test-key-not-real")
            models = b'{"data": [{"id": "m"}]}'
            self.assertEqual(providers.list_models(self.tls(lambda conn, request: send(
                conn, 200, {"Content-Length": len(models)}, models)).config()), [{"id": "m", "label": ""}])

    def test_a_stop_over_tls_while_waiting_for_the_headers_ends_at_once(self):
        server = self.tls(lambda conn, request: time.sleep(4))
        cancel = providers.Cancel()
        threading.Timer(0.3, cancel.set).start()
        started = time.monotonic()
        with mock.patch.object(providers, "_opener", lambda url: self.trusting):
            error = self.failure(server.config(), cancel=cancel)
        self.assertEqual((error.status, error.code), (499, "cancelled"))
        self.assertLess(time.monotonic() - started, 1.5)

    def test_an_untrusted_certificate_is_told_in_french(self):
        error = self.failure(self.tls(lambda conn, request: None).config())
        self.assertEqual((error.status, error.code, error.message),
                         (503, "unreachable", "Stub est injoignable (connexion sécurisée refusée)."))


class AdaptiveSettingsTests(unittest.TestCase):
    def setUp(self):
        self.stub = StubLLM()
        providers._quirks.clear()

    def tearDown(self):
        self.stub.close()

    def sent(self):
        return [item["body"].get("max_tokens") for item in self.stub.chat_requests()]

    def test_a_too_large_max_tokens_is_lowered_to_the_announced_limit_and_kept(self):
        self.stub.fail(400, "max_tokens is too large: 5000. This model supports at most 2048 completion tokens, "
                            "whereas you provided 5000.")
        self.stub.say("ok")
        self.stub.say("encore")
        config = self.stub.config()
        providers.complete(config, "", USER, max_tokens=5000)
        providers.complete(config, "", USER, max_tokens=5000)
        self.assertEqual(self.sent(), [5000, 2048, 2048])

    def test_a_too_large_max_tokens_without_a_number_is_halved(self):
        self.stub.fail(400, "max_tokens is too large for this model")
        self.stub.say("ok")
        providers.complete(self.stub.config(), "", USER, max_tokens=4000)
        self.assertEqual(self.sent(), [4000, 2000])

    def test_a_max_tokens_the_model_does_not_support_is_dropped_for_good(self):
        self.stub.fail(400, "Unsupported parameter: 'max_tokens' is not supported with this model.")
        self.stub.say("ok")
        self.stub.say("encore")
        config = self.stub.config()
        providers.complete(config, "", USER, max_tokens=500)
        providers.complete(config, "", USER, max_tokens=500)
        self.assertEqual(self.sent(), [500, None, None])

    def test_a_403_that_is_not_about_the_key_tells_its_reason(self):
        cases = (("Requests from referer <https://kenobi.example.org/> are blocked.", "forbidden",
                  "Accès refusé par Stub : Requests from referer <https://kenobi.example.org/> are blocked."),
                 ("The API key is invalid.", "auth", "Clé refusée par Stub : vérifie-la dans les réglages."),
                 ("", "forbidden", "Accès refusé par Stub (erreur 403) : vérifie ta clé, ses droits et le modèle choisi."))
        for detail, code, message in cases:
            with self.subTest(detail=detail):
                self.stub.fail(403, detail)
                with self.assertRaises(providers.ProviderError) as caught:
                    providers.complete(self.stub.config(), "", USER)
                self.assertEqual((caught.exception.status, caught.exception.code, caught.exception.message), (502, code, message))
        self.stub.fail(401, "whatever")
        with self.assertRaises(providers.ProviderError) as caught:
            providers.complete(self.stub.config(), "", USER)
        self.assertEqual(caught.exception.code, "auth")


if __name__ == "__main__":
    unittest.main()
