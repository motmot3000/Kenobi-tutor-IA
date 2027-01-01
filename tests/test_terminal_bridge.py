import argparse
import ast
import asyncio
import base64
import contextlib
import errno
import http.client
import io
import json
import os
import queue
import re
import select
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
import types
import unittest
from pathlib import Path
from unittest import mock

try:
    import hermetic  # noqa: F401  (no real key, no real service)
except ImportError:  # run as tests.test_terminal_bridge
    from tests import hermetic  # noqa: F401

import terminal_bridge as bridge_module
from terminal_bridge import (
    BridgeError,
    CommandTracker,
    TerminalBridge,
    clean_output,
    encode_frame,
    read_token,
    unescape_mark,
    unmask,
    websocket_accept,
    write_token,
)

ROOT = Path(__file__).resolve().parent.parent
ORIGIN = "http://127.0.0.1:8193"


def mark(payload):
    return b"\x1b]633;" + payload.encode("utf-8") + b"\x07"


class HelperTests(unittest.TestCase):
    def test_websocket_accept_matches_rfc_6455_example(self):
        self.assertEqual(websocket_accept("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")

    def test_masked_frames_round_trip(self):
        payload = "é" * 70000
        frame = encode_frame(0x1, payload.encode("utf-8"), mask=b"\x01\x02\x03\x04")
        self.assertEqual(frame[1] & 0x7F, 127)
        self.assertEqual(unmask(frame[14:], b"\x01\x02\x03\x04").decode("utf-8"), payload)
        self.assertEqual(unmask(b"", b"abcd"), b"")

    def test_clean_output_removes_colors_and_applies_carriage_returns(self):
        raw = b"\x1b[31mErreur\x1b[0m\r\nprogress 10%\rprogress 99%\r\nab\x08c\n/home/lea/x.py\n\x1b(B\x1b=ok\x1b>\n\n"
        self.assertEqual(
            clean_output(raw, home="/home/lea"),
            "Erreur\nprogress 99%\nac\n~/x.py\nok",
        )

    def test_clean_output_applies_line_erasures_like_a_terminal(self):
        cases = (
            (b"Compilation 100%\r\x1b[2KTermine\n", "Termine"),
            (b"Telechargement 42%\r\x1b[K", ""),
            (b"Ligne longue de test\r\x1b[K\nok\n", "ok"),
            (b"Compilation 100%\rTermine\x1b[K\n", "Termine"),
            (b"abcdef\x1b[3D\x1b[K\n", "abcdef"),  # un déplacement du curseur reste ignoré
            (b"\x1b[0Kseul\n", "seul"),
            (b"un\ndeux\r\x1b[2Ktrois\n", "un\ntrois"),
            (b"abc\rX\x08Y\n", "Ybc"),
            (b"abc\x08 \x08\n", "ab"),
            (b"abc\x08\x08\n", "a"),
            (b"\x08\x08ok\n", "ok"),
            (b"|\x08/\x08-\x08\\\n", "\\"),
        )
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(clean_output(raw, home="/home/t"), expected)

    def test_clean_output_stays_linear_on_long_backspace_runs(self):
        # 64 Kio de lettres puis 64 Kio de retours arrière : la boucle d'avant mettait plus de 18 s.
        size = 64 * 1024
        for raw in (b"a" * size + b"\x08" * size, (b"a\x08" * size), b"ab\x08\x08" * (size // 2)):
            started = time.monotonic()
            self.assertEqual(clean_output(raw), "")
            self.assertLess(time.monotonic() - started, 1.5)
        started = time.monotonic()
        text = clean_output(b"\r\x1b[2Kprogress\r" * size + b"fin\n")
        self.assertEqual(text, "fingress")
        self.assertLess(time.monotonic() - started, 1.5)

    def test_mark_escapes_are_decoded(self):
        self.assertEqual(unescape_mark(r"a\\b\nc"), "a\\b\nc")

    @unittest.skipIf(os.name == "nt", "file modes and links")
    def test_a_folder_that_was_there_keeps_its_rights_and_no_link_is_followed(self):
        with tempfile.TemporaryDirectory() as folder:
            shared, mine = Path(folder) / "shared", Path(folder) / "mine"
            shared.mkdir(mode=0o755)
            os.chmod(shared, 0o755)
            mine.write_text("à moi", encoding="utf-8")
            for name in ("token", f".token.{os.getpid()}"):  # links left where the token, or its draft, is written
                os.symlink(mine, shared / name)
            write_token(shared / "token", "a" * 48)
            self.assertEqual((read_token(shared / "token"), mine.read_text(encoding="utf-8")), ("a" * 48, "à moi"))
            self.assertEqual(shared.stat().st_mode & 0o777, 0o755)
            write_token(Path(folder) / "new" / "token", "b" * 48)
            self.assertEqual((Path(folder) / "new").stat().st_mode & 0o777, 0o700)

    def test_token_file_must_be_private(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "sub" / "token"
            write_token(path, "a" * 48)
            self.assertEqual(oct(path.stat().st_mode & 0o777), "0o600")
            self.assertEqual(read_token(path), "a" * 48)
            os.chmod(path, 0o644)
            self.assertIsNone(read_token(path))
            self.assertIsNone(read_token(Path(folder) / "absent"))

    def test_local_origins_are_this_computer_the_lan_or_the_tailnet(self):
        local = (
            "http://127.0.0.1:8192", "http://localhost:8192", "http://[::1]:8192", "http://192.168.1.20:8192",
            "http://10.0.0.5:8192", "http://172.20.1.2:8192", "http://100.101.102.103:8192", "http://169.254.3.4",
            "http://poste-salon:8192", "http://poste-salon.local:8192", "http://poste-salon.tail1234.ts.net:8192",
            "http://kenobi.lan", "http://kenobi.home.arpa", "http://[fd7a:115c:a1e0::1]:8192", "http://[fe80::1]",
        )
        public = (
            "http://evil.test", "https://kenobi.example.com", "http://8.8.8.8:8192", "http://100.128.0.1",
            "http://[2001:4860::8888]", "http://ts.net.evil.test", "javascript:alert(1)", "", None,
        )
        for origin in local:
            with self.subTest(origin=origin):
                self.assertTrue(bridge_module.local_origin(origin))
        for origin in public:
            with self.subTest(origin=origin):
                self.assertFalse(bridge_module.local_origin(origin))

    def test_exit_code_works_without_waitstatus_to_exitcode(self):
        status = 3 << 8  # exit(3) selon waitpid
        self.assertEqual(bridge_module.exit_code(status), 3)
        saved = getattr(os, "waitstatus_to_exitcode", None)
        if saved:
            del os.waitstatus_to_exitcode  # comme Python 3.8
        try:
            self.assertEqual(bridge_module.exit_code(status), 3)
            self.assertEqual(bridge_module.exit_code(9), -9)  # tué par SIGKILL
        finally:
            if saved:
                os.waitstatus_to_exitcode = saved

    def test_kenobi_opens_in_firefox_when_it_is_there(self):
        started, popen = [], subprocess.Popen
        with mock.patch.object(bridge_module, "_firefox_command", return_value=[sys.executable, "-c", "pass"]), \
                mock.patch.object(bridge_module.subprocess, "Popen", lambda *a, **k: started.append(popen(*a, **k))), \
                mock.patch.object(bridge_module.webbrowser, "open") as default:
            self.assertEqual(bridge_module._open_browser("http://192.168.1.20:8192/#terminal=8194-x"), "Firefox")
            default.assert_not_called()
        self.assertEqual(started[0].wait(20), 0)
        with mock.patch.object(bridge_module, "_firefox_command", return_value=None), \
                mock.patch.object(bridge_module.webbrowser, "open", return_value=True) as default:
            self.assertEqual(bridge_module._open_browser("http://kenobi/"), "ton navigateur")
            default.assert_called_once_with("http://kenobi/")
        with mock.patch.object(bridge_module, "_firefox_command", return_value=None), \
                mock.patch.object(bridge_module.webbrowser, "open", side_effect=RuntimeError):
            self.assertEqual(bridge_module._open_browser("http://kenobi/"), "")

    def test_a_refusal_is_written_once_however_often_a_tab_insists(self):
        with tempfile.TemporaryDirectory() as folder:
            bridge = TerminalBridge(port=0, workspace=folder, origins=ORIGIN, token_file=Path(folder) / "token",
                                    announce=True)
            written = io.StringIO()
            with contextlib.redirect_stdout(written):
                for _ in range(5):
                    bridge._refusal("token", "Refusé : ancien code.", "  8194-…")
                bridge._refusal("origin", "Refusé : adresse.")
            self.assertEqual(written.getvalue().splitlines(), ["Refusé : ancien code.", "  8194-…", "Refusé : adresse."])

    def test_a_token_renewed_by_another_bridge_is_picked_up(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "token"
            bridge = TerminalBridge(port=0, workspace=folder, origins=ORIGIN, token_file=path)
            first = bridge.load_or_create_token()
            self.assertEqual(bridge.current_token(), first)
            time.sleep(0.01)
            write_token(path, "c" * 48)
            self.assertEqual(bridge.current_token(), "c" * 48)
            os.chmod(path, 0o644)  # fichier devenu lisible par d'autres : ignoré, le jeton en mémoire reste
            os.utime(path, None)
            self.assertEqual(bridge.current_token(), "c" * 48)


def end_in_pty(argv, timeout=10):
    """Lance une commande dans un pseudo-terminal du pont : (tout ce qu'elle a affiché avant sa fin, code de sortie)."""
    async def scenario():
        loop = asyncio.get_running_loop()
        chunks = []
        done = loop.create_future()
        pty = bridge_module.PosixPty(loop, lambda data: done.done() or chunks.append(data),
                                     lambda code: done.done() or done.set_result(code))
        pty.spawn(argv, dict(os.environ), tempfile.gettempdir(), 80, 24)
        try:
            code = await asyncio.wait_for(done, timeout)
        finally:
            pty.terminate()
        return b"".join(chunks).decode("utf-8", "replace"), code

    return asyncio.run(scenario())


def run_in_pty(argv, timeout=10):
    return end_in_pty(argv, timeout)[0]


@unittest.skipIf(os.name == "nt", "pseudo-terminal POSIX")
class ShellProcessTests(unittest.TestCase):
    @unittest.skipUnless(os.path.exists("/proc/self/status"), "lit /proc")
    def test_the_shell_gets_sigpipe_and_sigxfsz_back_at_their_default(self):
        self.assertEqual(signal.getsignal(signal.SIGPIPE), signal.SIG_IGN)  # ce que Python transmettrait
        text = run_in_pty(["/bin/sh", "-c", "grep SigIgn /proc/self/status"])
        ignored = int(re.search(r"SigIgn:\s+([0-9a-f]+)", text).group(1), 16)
        for number in (signal.SIGPIPE, signal.SIGXFSZ):
            self.assertEqual(ignored & (1 << (number - 1)), 0, f"signal {number} encore ignoré")

    def test_a_pipe_closed_early_prints_no_write_error(self):
        if not shutil.which("yes") or not shutil.which("head"):
            self.skipTest("yes ou head absent")
        text = run_in_pty(["/bin/sh", "-c", "yes | head -n 1; echo fin"])
        self.assertIn("fin", text)
        self.assertNotIn("Broken pipe", text)
        self.assertNotIn("write error", text)

    def test_the_exit_code_is_never_lost(self):
        # The terminal closes a little before the process can be waited for: on a busy computer, one code in five was lost.
        waitpid = os.waitpid
        for command, expected in (("exit 3", 3), ("kill -9 $$", -9)):
            early = [(0, 0)]  # what the first look gets then
            with self.subTest(command=command), mock.patch.object(
                    bridge_module.os, "waitpid", lambda *arguments: early.pop() if early else waitpid(*arguments)):
                self.assertEqual(end_in_pty(["/bin/sh", "-c", command])[1], expected)
                self.assertEqual(early, [])

    def test_a_shell_that_closed_its_terminal_is_not_dead_yet(self):
        self.assertEqual(end_in_pty(["/bin/sh", "-c", "trap '' HUP; exec <&- >&- 2>&-; sleep 0.5; exit 4"])[1], 4)
        with mock.patch.object(bridge_module, "KILL_DELAY", 0.3):  # nobody can reach it any more: it is not kept for ever
            self.assertEqual(end_in_pty(["/bin/sh", "-c", "trap '' HUP; exec <&- >&- 2>&-; sleep 30"])[1], -9)

    def test_a_program_left_in_the_background_does_not_hide_the_end_of_the_shell(self):
        started = time.monotonic()
        # With job control (set -m), as at the prompt, the background program outlives the shell and keeps the terminal.
        text, code = end_in_pty(["/bin/sh", "-c", "set -m; sleep 20 & echo derniers mots; exit 5"])
        self.assertEqual((text.strip(), code), ("derniers mots", 5))
        self.assertLess(time.monotonic() - started, 5)

    def test_a_shell_that_ended_is_never_signalled(self):
        """Its number may belong to another program by then, and 0 would name the bridge's own group."""
        async def scenario():
            loop = asyncio.get_running_loop()
            done = loop.create_future()
            pty = bridge_module.PosixPty(loop, lambda data: None, lambda code: done.done() or done.set_result(code))
            pty.spawn(["/bin/sh", "-c", "read x"], dict(os.environ), tempfile.gettempdir(), 80, 24)
            with mock.patch.object(bridge_module.os, "killpg") as killpg:
                pty.write_buffer += b"une saisie que rien ne lit"
                with mock.patch.object(bridge_module.os, "tcgetpgrp", return_value=0):
                    pty.interrupt()
                self.assertEqual(killpg.call_args_list, [mock.call(pty.pid, signal.SIGINT)])
                killpg.reset_mock()
                pty.write(b"fin\r")
                self.assertEqual(await asyncio.wait_for(done, 10), 0)
                pty.interrupt()
                pty.terminate()
                await asyncio.sleep(0.3)
                killpg.assert_not_called()

        asyncio.run(scenario())


class FakeConsole:
    """What the bridge uses of pywinpty's PtyProcess: like the real one, `read` and `write` wait."""

    def __init__(self):
        self.output = queue.Queue()
        self.takes_input = threading.Event()
        self.written = []
        self.exitstatus = None

    def read(self, size):
        data = self.output.get()
        if data is None:
            raise EOFError("Pty is closed")
        return data

    def write(self, text):
        self.takes_input.wait(3)
        self.written.append(text)
        return len(text)

    def isalive(self):
        return self.exitstatus is None

    def terminate(self, force=False):
        self.exitstatus = 1
        self.output.put(None)


class ShellConsole:
    """A real shell behind the same few methods, to run the whole bridge on the Windows terminal."""

    def __init__(self, argv, cwd, env, dimensions):
        self.exitstatus = None
        self.pid, self.fd = bridge_module.pty.fork()
        if self.pid == 0:
            try:
                os.chdir(cwd)
                os.execvpe(argv[0], argv, env)
            finally:
                os._exit(127)

    def read(self, size):
        try:
            return os.read(self.fd, size).decode("utf-8", "replace")
        except OSError:
            raise EOFError("Pty is closed") from None

    def write(self, text):
        return os.write(self.fd, text.encode("utf-8"))

    def isalive(self):
        if self.exitstatus is None:
            pid, status = os.waitpid(self.pid, os.WNOHANG)
            self.exitstatus = bridge_module.exit_code(status) if pid else None
        return self.exitstatus is None

    def setwinsize(self, rows, cols):
        pass

    def terminate(self, force=False):
        os.kill(self.pid, signal.SIGKILL)


class WindowsPtyTests(unittest.TestCase):
    """The Windows terminal against a fake console: the loop never waits for it, and nothing piles up."""

    @unittest.skipUnless(os.name != "nt" and shutil.which("bash"), "bash plays the part of the console")
    def test_the_whole_bridge_keeps_its_limits_on_this_terminal(self):
        waiting = []

        def browse(bridge):
            client = Client(bridge.port, token=bridge.token)
            if not client.wait_for(lambda event: event["t"] == "ready")["integration"]:
                client.wait_for(lambda event: event["t"] == "state" and event.get("integration"))
            client.send({"t": "input", "d": "yes | head -c 10000000\r"})
            client.wait_for(lambda event: event["t"] == "command-start")
            # The page is late: what waits for it grows, then stays the same. After that, it reads everything.
            while len(waiting) < 200 and not (len(set(waiting[-8:])) == 1 and waiting[-1]):
                time.sleep(0.05)
                waiting.append(bridge.client.buffered())
            done = client.wait_for(lambda event: event["t"] == "command-done", timeout=60)
            client.send({"t": "input", "d": "exit 5\r"})
            ended = client.wait_for(lambda event: event["t"] == "exit")
            client.close()
            return done["exit"], len(client.output) >= 10_000_000, ended["code"]

        winpty = types.SimpleNamespace(PtyProcess=types.SimpleNamespace(spawn=ShellConsole))
        with mock.patch.dict(sys.modules, winpty=winpty), \
                mock.patch.object(bridge_module, "PosixPty", bridge_module.WindowsPty):
            self.assertEqual(serve(browse), (0, True, 5))
        self.assertLess(max(waiting), 2 * bridge_module.HIGH_WATER)

    def play(self, scenario):
        """Runs `scenario(pty, console, data, ends)`, where `data` and `ends` are what the bridge was told."""
        async def run():
            console, data, ends = FakeConsole(), [], []
            pty = bridge_module.WindowsPty(asyncio.get_running_loop(), data.append, ends.append)
            fake = types.SimpleNamespace(PtyProcess=types.SimpleNamespace(spawn=lambda *_, **__: console))
            with mock.patch.dict(sys.modules, winpty=fake):
                pty.spawn(["powershell.exe"], {}, "C:\\", 80, 24)
            try:
                await scenario(pty, console, data, ends)
            finally:
                console.takes_input.set()
                pty.terminate()

        asyncio.run(run())

    async def until(self, condition):
        deadline = time.monotonic() + 5
        while not condition() and time.monotonic() < deadline:
            await asyncio.sleep(0.01)
        self.assertTrue(condition())

    def test_a_program_that_does_not_read_never_holds_the_bridge(self):
        async def scenario(pty, console, data, ends):
            started = time.monotonic()
            pty.write(b"x" * (bridge_module.MAX_PENDING_WRITE - 10))
            await asyncio.sleep(0.05)  # the console has it in hand, and does not take it
            pty.write(b"y" * 10)
            with self.assertRaisesRegex(BridgeError, "ne lit plus"):
                pty.write(b"y")
            with self.assertRaisesRegex(BridgeError, "trop longue"):
                pty.write(b"y" * (bridge_module.MAX_PENDING_WRITE + 1))
            pty.interrupt()  # Ctrl+C goes through: what was not read yet is dropped
            self.assertLess(time.monotonic() - started, 1)
            console.takes_input.set()
            await self.until(lambda: len(console.written) == 2)
            self.assertEqual((console.written[0][-1], console.written[1]), ("x", "\x03"))
            pty.write("é".encode("utf-8") * 400_000)  # and there is room again
            await self.until(lambda: len(console.written) == 3)

        self.play(scenario)

    def test_the_output_waits_while_the_browser_is_late(self):
        async def scenario(pty, console, data, ends):
            pty.pause()
            for number in range(200):
                console.output.put(f"ligne {number}\r\n")
            await asyncio.sleep(0.2)
            self.assertLessEqual(len(data), 1)  # the read already under way when the pause came
            pty.resume()
            await self.until(lambda: len(data) == 200)

        self.play(scenario)

    def test_run_waits_for_the_first_prompt_of_powershell_but_not_for_ever(self):
        async def scenario(pty, console, data, ends):
            self.assertEqual((pty.unready("powershell"), pty.unready("cmd"), pty.unready("bash")), ("starting", None, None))
            pty.started -= 60  # an old Windows never passes the marks on
            self.assertIsNone(pty.unready("powershell"))

        self.play(scenario)

    def test_the_exit_code_comes_even_a_little_late(self):
        async def scenario(pty, console, data, ends):
            console.output.put("fin")
            console.output.put(None)
            await asyncio.sleep(0.2)
            self.assertEqual((data, ends), ([b"fin"], []))
            console.exitstatus = 3
            await self.until(lambda: ends == [3])

        self.play(scenario)


class WindowsInstallTests(unittest.TestCase):
    """pywinpty is installed in a pinned version, checked against its hashes."""

    def test_each_python_gets_a_version_made_for_it(self):
        found = {minor: bridge_module.winpty_requirement((3, minor, 0))[0] for minor in range(8, 16)}
        self.assertEqual((found[8], found[9]), ("pywinpty==2.0.13", "pywinpty==3.0.3"))
        self.assertEqual({found[minor] for minor in range(10, 16)}, {"pywinpty==3.1.2"})
        for _, version, hashes in bridge_module.WINPTY:
            with self.subTest(version=version):
                self.assertEqual(len(set(hashes)), len(hashes))
                self.assertTrue(all(re.fullmatch(r"[0-9a-f]{64}", item) for item in hashes))

    def install(self, answer="", interactive=True, code=0):
        """What `_ensure_windows_pty` prints and runs without pywinpty: (result, text, pip arguments, requirements)."""
        runs, written = [], io.StringIO()

        def run(argv, **_):
            runs.append((argv, Path(argv[-1]).read_text(encoding="ascii")))
            return subprocess.CompletedProcess(argv, code)

        with mock.patch.dict(sys.modules, winpty=None), mock.patch("builtins.input", return_value=answer), \
                mock.patch.object(sys, "stdin", mock.Mock(isatty=lambda: interactive)), \
                mock.patch.object(bridge_module.subprocess, "run", run), contextlib.redirect_stdout(written):
            result = bridge_module._ensure_windows_pty()
        return result, written.getvalue(), runs

    def test_pip_only_takes_the_files_it_was_told(self):
        requirement, hashes = bridge_module.winpty_requirement()
        for code in (0, 1):
            result, text, runs = self.install(code=code)
            self.assertFalse(result)  # the module is still missing here
            (argv, listed), = runs
            self.assertEqual(argv[:5], [sys.executable, "-m", "pip", "install", "--user"])
            self.assertIn("--require-hashes", argv)
            self.assertIn("--only-binary=:all:", argv)
            self.assertEqual(listed, f"{requirement}{hashes}\n")
            self.assertEqual("a échoué" in text, code == 1)

    def test_nothing_is_installed_without_a_yes(self):
        self.assertEqual(self.install(answer="n")[2], [])
        result, text, runs = self.install(interactive=False)
        self.assertEqual((result, runs), (False, []))
        self.assertIn(f"pip install --user {bridge_module.winpty_requirement()[0]}\n", text)


class SmallFixTests(unittest.TestCase):
    def test_a_relative_or_empty_path_entry_never_finds_a_program(self):
        with tempfile.TemporaryDirectory() as folder:
            tool = Path(folder) / "outil-kenobi"
            tool.write_text("#!/bin/sh\n", encoding="utf-8")
            os.chmod(tool, 0o755)
            previous = os.getcwd()
            os.chdir(folder)
            try:
                for path in ("", ":", ".", ":.:rel", f"rel{os.pathsep}"):
                    with self.subTest(path=path), mock.patch.dict(os.environ, {"PATH": path}):
                        self.assertIsNone(bridge_module.find_executable("outil-kenobi"))
                self.assertEqual(bridge_module.find_executable("outil-kenobi", [folder]), str(tool))
            finally:
                os.chdir(previous)

    def test_the_shell_may_be_given_by_its_name(self):
        with tempfile.TemporaryDirectory() as folder:
            shell = Path(folder) / "monshell"
            shell.write_text("#!/bin/sh\n", encoding="utf-8")
            os.chmod(shell, 0o755)
            with mock.patch.dict(os.environ, PATH=folder, SHELL="/bin/sh"):
                for asked, found in (("monshell", str(shell)), (str(shell), str(shell)), ("absent", "/bin/sh")):
                    with self.subTest(asked=asked), mock.patch.dict(os.environ, KENOBI_TERMINAL_SHELL=asked):
                        self.assertEqual(bridge_module.detect_shell(), found)

    def test_windows_names_get_their_extension_from_pathext(self):
        with tempfile.TemporaryDirectory() as folder:
            program = Path(folder) / "pwsh.EXE"
            program.write_text("", encoding="utf-8")
            os.chmod(program, 0o755)
            with mock.patch.object(bridge_module, "WINDOWS", True), \
                    mock.patch.dict(os.environ, {"PATHEXT": ".COM;.EXE"}):
                self.assertEqual(bridge_module.find_executable("pwsh", [folder]), str(program))
                self.assertEqual(bridge_module.find_executable("pwsh.EXE", [folder]), str(program))
                self.assertIsNone(bridge_module.find_executable("pwsh", ["pwsh-relatif", ""]))
                self.assertIsNone(bridge_module.find_executable("cmd", [folder]))


class TrackerTests(unittest.TestCase):
    def test_command_is_captured_even_when_marks_are_split(self):
        tracker = CommandTracker(home="/home/lea")
        stream = (
            mark("P;Cwd=/home/lea/Kenobi") + mark("A") + b"$ "
            + mark("E;python3 exercice.py") + mark("C")
            + b"Traceback (most recent call last):\r\n  File \"/home/lea/Kenobi/exercice.py\", line 2\r\n"
            + b"NameError: name 'x' is not defined\r\n"
            + mark("D;1") + mark("A") + b"$ "
        )
        shown = bytearray()
        events = []
        for index in range(0, len(stream), 7):
            visible, found = tracker.feed(stream[index:index + 7])
            shown += visible
            events += found
        self.assertNotIn(b"633", bytes(shown))
        self.assertIn(b"NameError", bytes(shown))
        kinds = [event["t"] for event in events]
        self.assertEqual(kinds, ["cwd", "state", "command-start", "command-done", "state"])
        done = events[3]
        self.assertEqual(done["cmd"], "python3 exercice.py")
        self.assertEqual(done["exit"], 1)
        self.assertEqual(done["cwd"], "~/Kenobi")
        self.assertTrue(done["output"].startswith("Traceback"))
        self.assertIn('File "~/Kenobi/exercice.py", line 2', done["output"])
        self.assertTrue(tracker.idle)

    def test_marks_without_the_key_of_the_terminal_are_ignored(self):
        key = "0123456789abcdef"
        tracker = CommandTracker(home="/home/lea", key=key)
        # Une sortie forgée (fichier affiché, programme hostile) ne fait ni lire un script ni écrire un résultat.
        visible, events = tracker.feed(
            b"avant" + mark("E;python3 /etc/secret.py") + mark("C") + b"texte" + mark("D;0") + mark("A") + b"apres")
        self.assertEqual((visible, events), (b"avanttexteapres", []))
        self.assertFalse(tracker.seen)
        shown, events = tracker.feed(mark(f"E;ls;{key}") + mark(f"C;{key}") + b"ok\r\n" + mark(f"D;0;{key}")
                                     + mark(f"P;Cwd=/home/lea/Kenobi;{key}") + mark(f"A;{key}"))
        self.assertEqual(shown, b"ok\r\n")
        self.assertEqual([event["t"] for event in events], ["command-start", "command-done", "cwd", "state"])
        self.assertEqual((events[1]["cmd"], events[1]["exit"], events[1]["output"]), ("ls", 0, "ok"))
        self.assertEqual(events[2]["cwd"], "~/Kenobi")

    def test_long_output_keeps_head_and_tail(self):
        tracker = CommandTracker(home="/home/lea")
        tracker.feed(mark("E;python3 boucle.py") + mark("C"))
        tracker.feed(b"debut\n" + b"x" * (bridge_module.CAPTURE_HEAD + bridge_module.CAPTURE_TAIL) + b"\nfin\n")
        _, events = tracker.feed(mark("D;0"))
        self.assertTrue(events[0]["truncated"])
        self.assertTrue(events[0]["output"].startswith("debut"))
        self.assertTrue(events[0]["output"].endswith("fin"))
        self.assertIn("[...]", events[0]["output"])


class Recorder:
    """The socket of a page, as far as `_dispatch` needs one."""

    def __init__(self):
        self.sent = []

    def send_json(self, value):
        self.sent.append(value)


class MessageTests(unittest.TestCase):
    """Whatever a page sends, it gets an answer and keeps its connection."""

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.bridge = TerminalBridge(port=0, workspace=self.folder.name, origins=ORIGIN,
                                     token_file=Path(self.folder.name) / "token")

    def test_only_text_is_typed_into_the_shell(self):
        self.bridge.session = mock.Mock(alive=True)
        client = Recorder()
        for typed in ({"a": 1}, ["rm"], 12, True, None, "\ud800"):
            with self.subTest(typed=typed):
                self.bridge._dispatch({"t": "input", "d": typed}, client)
                self.assertEqual((client.sent[-1]["t"], client.sent[-1]["for"]), ("error", "input"))
        self.bridge._dispatch({"t": "input"}, client)
        self.bridge.session.write.assert_not_called()
        self.bridge._dispatch({"t": "input", "d": "é\r"}, client)
        self.bridge.session.write.assert_called_once_with("é\r".encode("utf-8"))

    def test_a_size_that_is_no_size_is_refused_and_the_connection_stays(self):
        self.bridge.session = bridge_module.ShellSession(self.bridge)
        client = Recorder()
        for cols in ("1e309", "-1e309", "NaN", "null", "[]", '"large"'):
            with self.subTest(cols=cols):
                self.bridge._dispatch(json.loads('{"t": "resize", "rows": 30, "cols": %s}' % cols), client)
                self.assertEqual((client.sent.pop()["for"], client.sent), ("resize", []))
        self.bridge._dispatch({"t": "resize", "cols": 1e6, "rows": 0}, client)
        self.assertEqual((client.sent, self.bridge.session.cols, self.bridge.session.rows), ([], 500, 3))

    def serve_page(self, *frames, meanwhile=lambda: None):
        """What a page connected to the bridge has it do, with `meanwhile` run once its frames are there but not read."""
        done = []

        async def scenario():
            reader = asyncio.StreamReader()
            page = bridge_module.WebSocket(reader, mock.Mock(is_closing=lambda: False, transport=None))
            with mock.patch.object(self.bridge, "ensure_session", return_value=mock.Mock(replay=b"")), \
                    mock.patch.object(self.bridge, "_dispatch", lambda message, _: done.append(message["n"])):
                serving = asyncio.ensure_future(self.bridge._serve(page))
                await asyncio.sleep(0)
                for frame in frames:
                    reader.feed_data(encode_frame(0x1, frame, mask=b"abcd"))
                meanwhile()
                reader.feed_eof()
                await asyncio.wait_for(serving, 5)

        asyncio.run(scenario())
        return done

    def test_a_message_that_cannot_be_read_is_skipped(self):
        self.assertEqual(self.serve_page(b'{"n": 1}', b"[" * 200_000, b"\xff", b"{", b"[1]", b'{"n": 2}'), [1, 2])

    def test_a_page_that_was_replaced_does_nothing_more(self):
        def another_page_comes():
            self.bridge.client = mock.Mock()

        self.assertEqual(self.serve_page(b'{"n": 1}', b'{"n": 2}'), [1, 2])
        self.assertEqual(self.serve_page(b'{"n": 1}', b'{"n": 2}', meanwhile=another_page_comes), [])

    def test_the_reason_of_a_closing_is_never_cut_inside_a_character(self):
        for reason in ("é" * 100, "a" + "é" * 100, "€" * 60, "Pont arrêté", ""):
            with self.subTest(reason=reason):
                writer = mock.Mock(is_closing=lambda: False, transport=None)
                bridge_module.WebSocket(None, writer).close(4000, reason)
                frame = writer.write.call_args[0][0]
                self.assertLessEqual(frame[1], 125)
                self.assertTrue(reason.startswith(frame[4:].decode("utf-8")))
                self.assertGreater(len(frame), min(len(reason.encode("utf-8")), 120))


class FileTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.bridge = TerminalBridge(port=0, workspace=self.folder.name, origins=ORIGIN,
                                     token_file=Path(self.folder.name) / "token")

    def tearDown(self):
        self.folder.cleanup()

    def test_files_stay_inside_the_lesson_folder(self):
        saved = self.bridge.save_file("mimo-basics", "exercice.py", "print('ok')\n")
        self.assertTrue(saved["path"].endswith("mimo-basics/exercice.py"))
        self.assertEqual(self.bridge.open_file("mimo-basics", "exercice.py")["code"], "print('ok')\n")
        self.assertFalse(self.bridge.open_file("mimo-basics", "autre.py")["exists"])
        self.assertEqual([item["name"] for item in self.bridge.list_files("mimo-basics")["files"]], ["exercice.py"])
        for lesson, name in (("../x", "a.py"), ("mimo", "../a.py"), ("mimo", ".cache.py"), ("mimo", "a.exe"), ("Mimo", "a.py")):
            with self.subTest(lesson=lesson, name=name), self.assertRaises(BridgeError):
                self.bridge.file_path(lesson, name)

    @unittest.skipIf(os.name == "nt", "les droits POSIX n'existent pas sous Windows")
    def test_saving_keeps_the_mode_of_the_file(self):
        path = Path(self.folder.name) / "shell" / "exercice.sh"
        saved = self.bridge.save_file("shell", "exercice.sh", "echo 1\n")
        self.assertEqual(path.stat().st_mode & 0o7777, 0o600)  # a new file is the learner's only
        for number, mode in ((2, 0o755), (3, 0o644), (4, 0o600)):
            path.chmod(mode)
            saved = self.bridge.save_file("shell", "exercice.sh", f"echo {number}\n", mtime=saved["mtime"])
            self.assertEqual((path.stat().st_mode & 0o7777, path.read_text()), (mode, f"echo {number}\n"))

    def test_saving_refuses_a_file_changed_since_it_was_opened(self):
        path = Path(self.folder.name) / "mimo" / "exercice.py"
        opened = self.bridge.save_file("mimo", "exercice.py", "print('v1')\n")
        # Same version: the page saves as usual and gets the new date to send next time.
        again = self.bridge.save_file("mimo", "exercice.py", "print('v1 bis')\n", mtime=opened["mtime"])
        path.write_text("print('v2, ailleurs')\n", encoding="utf-8")
        os.utime(path, (again["mtime"] + 5, again["mtime"] + 5))
        with self.assertRaises(bridge_module.FileConflict) as caught:
            self.bridge.save_file("mimo", "exercice.py", "print('v1 + une lettre')\n", mtime=again["mtime"])
        self.assertEqual(caught.exception.mtime, path.stat().st_mtime)
        self.assertEqual(path.read_text(encoding="utf-8"), "print('v2, ailleurs')\n")  # not overwritten
        # Keeping their own version is a choice made with the date of the conflict.
        kept = self.bridge.save_file("mimo", "exercice.py", "print('la mienne')\n", mtime=caught.exception.mtime)
        self.assertEqual(path.read_text(encoding="utf-8"), "print('la mienne')\n")
        self.assertEqual(kept["mtime"], path.stat().st_mtime)

    def test_a_file_created_or_deleted_meanwhile_is_told_apart(self):
        path = Path(self.folder.name) / "mimo" / "neuf.py"
        path.parent.mkdir()
        path.write_text("print('deja la')\n", encoding="utf-8")
        # 0: the page saw no file, but one exists now.
        with self.assertRaises(bridge_module.FileConflict):
            self.bridge.save_file("mimo", "neuf.py", "print('mien')\n", mtime=0)
        self.assertEqual(path.read_text(encoding="utf-8"), "print('deja la')\n")
        # A file deleted since is written again: no conflict, nothing is lost.
        path.unlink()
        self.bridge.save_file("mimo", "neuf.py", "print('mien')\n", mtime=12345.5)
        self.assertEqual(path.read_text(encoding="utf-8"), "print('mien')\n")
        self.bridge.save_file("mimo", "autre.py", "print(1)\n", mtime=0)  # nothing there: first save
        # Who does not say which version it holds replaces none.
        for value in (None, "12", True, [1], float("nan")):
            with self.subTest(mtime=value), self.assertRaises(bridge_module.FileConflict):
                self.bridge.save_file("mimo", "autre.py", "print(2)\n", mtime=value)
        self.assertEqual((path.parent / "autre.py").read_text(encoding="utf-8"), "print(1)\n")

    def test_the_date_of_a_save_is_the_one_of_its_own_text(self):
        path = Path(self.folder.name) / "mimo" / "exercice.py"
        replace = os.replace

        def then_another_editor_writes(source, target, **folders):
            replace(source, target, **folders)
            path.write_text("print('ailleurs')\n", encoding="utf-8")
            os.utime(path, (2_000_000_000, 2_000_000_000))

        with mock.patch.object(bridge_module.os, "replace", then_another_editor_writes):
            saved = self.bridge.save_file("mimo", "exercice.py", "print('moi')\n")
        with self.assertRaises(bridge_module.FileConflict):  # the page does not know the version written after its own
            self.bridge.save_file("mimo", "exercice.py", "print('moi encore')\n", mtime=saved["mtime"])
        self.assertEqual(path.read_text(encoding="utf-8"), "print('ailleurs')\n")

    def test_a_save_puts_the_whole_file_in_place_or_leaves_the_one_before(self):
        path = Path(self.folder.name) / "mimo" / "exercice.py"
        saved = self.bridge.save_file("mimo", "exercice.py", "print('avant')\n")
        steps = []
        fsync, replace = os.fsync, os.replace

        def recorded_fsync(descriptor):
            steps.append("folder" if stat.S_ISDIR(os.fstat(descriptor).st_mode) else "text")
            fsync(descriptor)

        def recorded_replace(source, target, **folders):
            steps.append("rename")
            replace(source, target, **folders)

        with mock.patch.object(bridge_module.os, "fsync", recorded_fsync), \
                mock.patch.object(bridge_module.os, "replace", recorded_replace):
            saved = self.bridge.save_file("mimo", "exercice.py", "print('apres')\n", mtime=saved["mtime"])
        # On the disk before it takes the name, and the name after: a power cut leaves one version or the other.
        self.assertEqual(steps, ["text", "rename"] + ([] if os.name == "nt" else ["folder"]))
        for name in ("fsync", "replace"):
            with self.subTest(failing=name), \
                    mock.patch.object(bridge_module.os, name, side_effect=OSError(errno.ENOSPC, "disque plein")), \
                    self.assertRaises(OSError):
                self.bridge.save_file("mimo", "exercice.py", "print('perdu')\n", mtime=saved["mtime"])
            self.assertEqual([item.name for item in path.parent.iterdir()], ["exercice.py"])  # no copy left behind
        self.assertEqual(path.read_text(encoding="utf-8"), "print('apres')\n")

    def test_the_copy_left_by_a_bridge_that_was_killed_goes_with_the_next_save(self):
        folder = Path(self.folder.name) / "mimo"
        folder.mkdir()
        names = (".exercice.py.kenobi-4242", ".exercice.py.kenobi-recent", ".autre.py.kenobi-4242", ".exercice.py")
        for name in names:
            (folder / name).write_text("reste", encoding="utf-8")
            if not name.endswith("recent"):  # the one another bridge is writing now
                os.utime(folder / name, (time.time() - 3600, time.time() - 3600))
        self.bridge.save_file("mimo", "exercice.py", "print(1)\n")
        self.assertEqual(sorted(item.name for item in folder.iterdir()), sorted(names[1:] + ("exercice.py",)))

    def test_the_save_message_answers_saved_or_conflict(self):
        client = Recorder()
        message = {"t": "save", "id": "s1", "lesson": "mimo", "file": "exercice.py", "code": "print(1)\n", "mtime": 0}
        self.bridge._dispatch(dict(message), client)
        saved = client.sent[-1]
        self.assertEqual((saved["t"], saved["id"], saved["file"]), ("saved", "s1", "exercice.py"))
        path = Path(self.folder.name) / "mimo" / "exercice.py"
        self.assertEqual(saved["mtime"], path.stat().st_mtime)
        os.utime(path, (saved["mtime"] + 5, saved["mtime"] + 5))
        self.bridge._dispatch({**message, "id": "s2", "code": "print(2)\n", "mtime": saved["mtime"]}, client)
        conflict = client.sent[-1]
        self.assertEqual((conflict["t"], conflict["id"], conflict["file"]), ("conflict", "s2", "exercice.py"))
        self.assertEqual(conflict["mtime"], path.stat().st_mtime)
        self.assertTrue(conflict["message"])
        self.assertEqual(path.read_text(encoding="utf-8"), "print(1)\n")
        self.bridge._dispatch({**message, "id": "s3", "code": "print(3)\n", "mtime": conflict["mtime"]}, client)
        self.assertEqual(client.sent[-1]["t"], "saved")
        self.assertEqual(path.read_text(encoding="utf-8"), "print(3)\n")
        # A Run that brings its text saves it under the same rule, before anything starts.
        for known in ({}, {"mtime": 0}, {"mtime": saved["mtime"]}):
            with self.subTest(**known), mock.patch.object(self.bridge, "ensure_session") as started:
                run = {"t": "run", "id": "r1", "lesson": "mimo", "file": "exercice.py", "code": "print(4)\n", **known}
                self.bridge._dispatch(run, client)
                self.assertEqual((client.sent[-1]["t"], client.sent[-1]["mtime"]), ("conflict", path.stat().st_mtime))
                started.assert_not_called()
        self.assertEqual(path.read_text(encoding="utf-8"), "print(3)\n")

    def test_each_course_has_its_own_folder_next_to_the_python_one(self):
        root = Path(self.folder.name)
        python_home = root / "Kenobi" / "python"
        bridge = TerminalBridge(port=0, workspace=python_home, origins=ORIGIN, token_file=root / "token")
        # Le parcours Python d'origine garde son dossier ; un cours importé a le sien, à côté.
        self.assertEqual(bridge.lesson_dir("mimo-basics"), python_home.resolve() / "mimo-basics")
        self.assertEqual(bridge.lesson_dir("mimo-basics", "python"), python_home.resolve() / "mimo-basics")
        self.assertEqual(bridge.lesson_dir("git-0101-depot", "git"), (root / "Kenobi" / "git").resolve() / "git-0101-depot")
        saved = bridge.save_file("git-0101-depot", "exercice.sh", "git status\n", "git")
        self.assertTrue(saved["path"].endswith("Kenobi/git/git-0101-depot/exercice.sh"))
        self.assertEqual(bridge.open_file("git-0101-depot", "exercice.sh", "git")["code"], "git status\n")
        self.assertEqual([item["name"] for item in bridge.list_files("git-0101-depot", "git")["files"]], ["exercice.sh"])
        self.assertFalse(bridge.open_file("git-0101-depot", "exercice.sh")["exists"])  # pas dans le dossier Python
        for course in ("../x", "Git", "a/b", 3):
            with self.subTest(course=course), self.assertRaises(BridgeError):
                bridge.lesson_dir("lecon", course)
        # Un dossier choisi à la main qui ne s'appelle pas « python » accueille les autres cours dedans.
        self.assertEqual(self.bridge.lesson_dir("l1", "git"), Path(self.folder.name).resolve() / "git" / "l1")

    def linked(self, link, target):
        """`link` leads to the folder `target`, or the test is skipped (Windows without the right to make links)."""
        link.parent.mkdir(parents=True, exist_ok=True)
        try:
            link.symlink_to(target, target_is_directory=True)
        except OSError:
            self.skipTest("liens symboliques refusés")

    def test_a_linked_folder_never_takes_the_editor_outside_the_work_folders(self):
        root = Path(self.folder.name) / "Kenobi"
        outside = Path(self.folder.name) / "ailleurs"
        (outside / "lecon").mkdir(parents=True)
        for folder in (outside, outside / "lecon"):
            (folder / "prive.py").write_text("SECRET = 1\n", encoding="utf-8")
        bridge = TerminalBridge(port=0, workspace=root / "python", origins=ORIGIN, token_file=root / "token")
        self.linked(root / "python" / "lecon", outside)
        self.linked(root / "git", outside)
        self.linked(root / "linux", Path(self.folder.name) / "absent")
        for lesson, course in (("lecon", None), ("lecon", "git"), ("lecon", "linux")):
            for ask in (lambda: bridge.open_file(lesson, "prive.py", course), lambda: bridge.list_files(lesson, course),
                        lambda: bridge.save_file(lesson, "neuf.py", "print(1)\n", course),
                        lambda: bridge.run_command(lesson, "prive.py", course)):
                with self.subTest(lesson=lesson, course=course), self.assertRaisesRegex(BridgeError, "est un lien"):
                    ask()
        self.assertEqual(sorted(path.name for path in outside.rglob("*")), ["lecon", "prive.py", "prive.py"])
        self.assertFalse((Path(self.folder.name) / "absent").exists())
        # A link that stays in the work folders is only another name.
        bridge.save_file("boucles", "exercice.py", "print('ok')\n")
        self.linked(root / "python" / "boucles-bis", root / "python" / "boucles")
        self.assertEqual(bridge.open_file("boucles-bis", "exercice.py")["code"], "print('ok')\n")

    def test_the_work_folder_itself_may_be_a_link(self):
        disk = Path(self.folder.name) / "disque"
        (disk / "python").mkdir(parents=True)
        (disk / "mes-exercices").mkdir()
        self.linked(Path(self.folder.name) / "Kenobi", disk)
        self.linked(Path(self.folder.name) / "Autre" / "python", disk / "mes-exercices")
        for workspace, real in (("Kenobi/python", disk / "python"), ("Autre/python", disk / "mes-exercices")):
            with self.subTest(workspace=workspace):
                bridge = TerminalBridge(port=0, workspace=Path(self.folder.name) / workspace, origins=ORIGIN,
                                        token_file=Path(self.folder.name) / "token")
                bridge.save_file("boucles", "exercice.py", "print('ok')\n")
                self.assertEqual((real / "boucles" / "exercice.py").read_text(encoding="utf-8"), "print('ok')\n")
                self.assertEqual(bridge.open_file("boucles", "exercice.py")["code"], "print('ok')\n")
                self.assertEqual([item["name"] for item in bridge.list_files("boucles")["files"]], ["exercice.py"])

    @unittest.skipIf(os.name == "nt", "Windows cannot work from an open folder")
    def test_a_save_ends_in_the_folder_that_was_checked(self):
        root = Path(self.folder.name)
        lesson, away, link, outside = root / "lecon", root / "ecarte", root / "lien", root / "ailleurs"
        outside.mkdir()
        self.linked(link, outside)
        self.bridge.save_file("lecon", "exercice.py", "print('ok')\n")
        replace = os.replace

        def the_name_changes_hands_first(source, target, **folders):
            os.rename(lesson, away)
            os.rename(link, lesson)
            replace(source, target, **folders)

        with mock.patch.object(bridge_module.os, "replace", the_name_changes_hands_first):
            self.bridge.save_file("lecon", "copie.py", "TEXTE = 1\n")
        self.assertEqual(sorted(item.name for item in away.iterdir()), ["copie.py", "exercice.py"])
        self.assertEqual(list(outside.iterdir()), [])

    @unittest.skipUnless(os.path.isdir("/proc/self/fd"), "the system does not say where an open file is")
    def test_a_folder_that_becomes_a_link_at_the_wrong_moment_leads_nowhere(self):
        root = Path(self.folder.name)
        lesson, away, link = root / "lecon", root / "ecarte", root / "lien"
        elsewhere = tempfile.TemporaryDirectory()
        self.addCleanup(elsewhere.cleanup)
        outside = Path(elsewhere.name)
        self.linked(link, outside)
        self.bridge.save_file("lecon", "exercice.py", "print('ok')\n")
        (outside / "exercice.py").write_text("SECRET = 1\n", encoding="utf-8")
        stop = threading.Event()

        def rename(source, target):
            while True:
                try:
                    return os.rename(source, target)
                except OSError:
                    shutil.rmtree(target, ignore_errors=True)  # a save has just made the folder again

        def swap():
            while not stop.is_set():
                for source, target in ((lesson, away), (link, lesson), (lesson, link), (away, lesson)):
                    rename(source, target)

        answers = []
        swapper = threading.Thread(target=swap)
        swapper.start()
        try:
            deadline = time.monotonic() + 1
            while time.monotonic() < deadline:
                for ask in (lambda: self.bridge.open_file("lecon", "exercice.py"),
                            lambda: self.bridge._script_of("python3 exercice.py", str(lesson)),
                            lambda: self.bridge.save_file("lecon", "copie.py", "TEXTE = 1\n")):
                    try:
                        answers.append(str(ask()))
                    except (BridgeError, OSError):
                        pass  # refused, or no folder at all between two renames
        finally:
            stop.set()
            swapper.join()
        self.assertTrue(any("print('ok')" in answer for answer in answers))
        self.assertFalse(any("SECRET" in answer for answer in answers))
        self.assertEqual([item.name for item in outside.iterdir() if "TEXTE" in item.read_text(encoding="utf-8")], [])

    def test_the_text_and_the_date_of_a_file_belong_to_the_same_version(self):
        path = Path(self.folder.name) / "lecon" / "exercice.py"
        path.parent.mkdir()
        versions = {1_700_000_000.0 + number: f"# version {number}\n" * 30_000 for number in (1, 2)}
        stop = threading.Event()

        def replace_forever():  # as another editor does: a whole new file takes the name
            while not stop.is_set():
                for date, version in versions.items():
                    copy = path.with_name("copie")
                    copy.write_text(version, encoding="utf-8")
                    os.utime(copy, (date, date))
                    os.replace(copy, path)

        path.write_text(versions[1_700_000_001.0], encoding="utf-8")
        os.utime(path, (1_700_000_001.0, 1_700_000_001.0))
        writer = threading.Thread(target=replace_forever)
        writer.start()
        mixed, dates = 0, set()
        try:
            deadline = time.monotonic() + 1
            while time.monotonic() < deadline:
                opened = self.bridge.open_file("lecon", "exercice.py")
                dates.add(opened["mtime"])
                mixed += opened["code"] != versions[opened["mtime"]]
        finally:
            stop.set()
            writer.join()
        self.assertEqual((mixed, dates), (0, set(versions)))

    def test_a_folder_or_a_pipe_is_not_opened_as_a_file(self):
        folder = Path(self.folder.name) / "lecon"
        (folder / "dossier.py").mkdir(parents=True)
        names = ["dossier.py"]
        if hasattr(os, "mkfifo"):
            os.mkfifo(folder / "tube.py")  # without a writer, a plain open would wait for ever
            names.append("tube.py")
        for name in names:
            with self.subTest(name=name), self.assertRaisesRegex(BridgeError, "pas un fichier"):
                self.bridge.open_file("lecon", name)
        (folder / "windows.py").write_bytes(b"print(1)\r\nprint(2)\r\n")
        self.assertEqual(self.bridge.open_file("lecon", "windows.py")["code"], "print(1)\nprint(2)\n")
        (Path(self.folder.name) / "fichier").write_text("", encoding="utf-8")
        for lesson in ("lecon", "absente", "fichier"):
            self.assertFalse(self.bridge.open_file(lesson, "absent.py")["exists"])

    def test_a_typed_script_is_found_after_cd_and_stays_in_the_course_folders(self):
        root = Path(self.folder.name)
        (root / "lecon").mkdir()
        (root / "lecon" / "exercice.py").write_text("print('B')\n", encoding="utf-8")
        outside = tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        (Path(outside.name) / "secret.py").write_text("SECRET = 1\n", encoding="utf-8")
        try:
            (root / "lien").symlink_to(outside.name, target_is_directory=True)
        except OSError:
            self.skipTest("liens symboliques refusés")
        found = ("exercice.py", "print('B')\n")
        for command, cwd in (
            ("cd lecon && python3 exercice.py", root),
            ("cd lecon; python3 exercice.py", root),
            ("cd lecon || python3 exercice.py", root),
            ("cd 'lecon' && FOO=1 python3 exercice.py | head", root),
            (f"cd {root}/lecon && python exercice.py > sortie.txt", Path("/")),
            ("python3 lecon/exercice.py", root),
            ("python3 exercice.py", root / "lecon"),
            ("echo debut;python3 ./exercice.py;echo fin", root / "lecon"),
        ):
            with self.subTest(command=command):
                self.assertEqual(self.bridge._script_of(command, str(cwd)), found)
        for command in (
            f"python3 {outside.name}/secret.py",                    # chemin absolu hors du dossier de travail
            f"python3 ../{Path(outside.name).name}/secret.py",       # chemin qui remonte
            "cd lien && python3 secret.py",                          # dossier lié vers l'extérieur
            "python3 lien/secret.py",
            "cd - && python3 exercice.py",
            "cd $HOME && python3 exercice.py",
            "echo python3 exercice.py",
            "python3 -c 'print(1)'",
            "python3 'exercice.py",
        ):
            with self.subTest(command=command):
                self.assertIsNone(self.bridge._script_of(command, str(root)))

    def test_run_is_welcome_from_the_end_of_a_command_on(self):
        session = bridge_module.ShellSession(self.bridge)
        said = []
        for payload in ("P;Cwd=/tmp", "A", "E;python3 x.py", "C", "D;0", "P;Cwd=/tmp", "A"):
            session.tracker.feed(mark(f"{payload};{session.mark_key}"))
            said.append(session.unready())
        # The end of a command and the prompt are two marks: the page may ask for a Run in between.
        self.assertEqual(said, [None, None, None, "busy", None, None, None])

    def test_run_picks_the_interpreter_from_the_file(self):
        python = self.bridge.python_cmd or "python3"
        for name, runner in (("exercice.py", python), ("app.js", "node"), ("script.sh", "bash"), ("main.go", "go run")):
            with self.subTest(name=name):
                self.assertTrue(self.bridge.run_command("lecon", name, "cours").endswith(f"&& {runner} {name}"))
        with self.assertRaises(BridgeError):
            self.bridge.run_command("lecon", "notes.txt")
        with self.assertRaises(BridgeError):
            self.bridge.start_run("lecon", "donnees.csv", "a,b\n")
        self.assertFalse((Path(self.folder.name) / "lecon" / "donnees.csv").exists())  # rien d'écrit pour un Run refusé

    def test_cpp_requires_a_compiler_and_does_not_follow_an_output_link(self):
        with mock.patch.object(bridge_module, "find_executable", return_value=None):
            with self.assertRaisesRegex(BridgeError, "Compilateur C\\+\\+20"):
                self.bridge.start_run("lesson", "main.cpp", "int main() {}")
        self.assertFalse((Path(self.folder.name) / "lesson" / "main.cpp").exists())
        folder = self.bridge.lesson_dir("lesson")
        folder.mkdir()
        output = folder / (".kenobi-run.exe" if bridge_module.WINDOWS else ".kenobi-run")
        try:
            output.symlink_to(folder / "other")
        except OSError:
            self.skipTest("symlinks unavailable")
        with mock.patch.object(bridge_module, "find_executable", return_value="/usr/bin/g++"):
            with self.assertRaisesRegex(BridgeError, "lien"):
                self.bridge.run_command("lesson", "main.cpp")

    def test_cpp_falls_back_to_clang_and_guards_execution_on_windows(self):
        with mock.patch.object(bridge_module, "WINDOWS", True), \
                mock.patch.object(bridge_module, "find_executable", side_effect=lambda name: name == "clang++"):
            self.bridge.shell_kind = "powershell"
            command = self.bridge.run_command("lesson", "sample.cpp")
            self.assertIn("clang++ -std=c++20", command)
            self.assertIn("; if ($?) { ./.kenobi-run.exe }", command)
            self.bridge.shell_kind = "cmd"
            self.assertTrue(self.bridge.run_command("lesson", "sample.cpp").endswith(" && .\\.kenobi-run.exe"))

    def test_run_command_changes_folder_only_when_needed(self):
        command = self.bridge.run_command("mimo-basics", "exercice.py")
        python = self.bridge.python_cmd or "python3"
        self.assertTrue(command.startswith("cd "))
        self.assertTrue(command.endswith(f"&& {python} exercice.py"))

    def test_powershell_and_cmd_get_their_own_syntax(self):
        target = Path(self.folder.name) / "mimo-basics"
        python = self.bridge.python_cmd or "python3"
        self.bridge.shell_kind = "pwsh"
        self.assertEqual(self.bridge.run_command("mimo-basics", "exercice.py"),
                         f"cd {bridge_module.powershell_path(target.resolve())}; {python} exercice.py")
        self.bridge.shell_kind = "cmd"
        self.assertEqual(self.bridge.run_command("mimo-basics", "exercice.py"),
                         f'cd /d "{target.resolve()}" && {python} exercice.py')
        self.assertEqual(bridge_module.powershell_path("/home/t/Kenobi/python", home="/home/t"), "~/Kenobi/python")
        self.assertEqual(bridge_module.powershell_path("/srv/it's here", home="/home/t"), "'/srv/it''s here'")
        # PowerShell prend aussi U+2018 à U+201B pour des guillemets simples : chacun est doublé.
        self.assertEqual(bridge_module.powershell_path("/srv/Cours d\u2019Info/x", home="/home/t"),
                         "'/srv/Cours d\u2019\u2019Info/x'")
        self.assertEqual(bridge_module.powershell_path("/srv/\u2018a\u201a\u201b'", home="/home/t"),
                         "'/srv/\u2018\u2018a\u201a\u201a\u201b\u201b'''")

    def test_run_empties_the_line_being_typed_with_the_keys_of_the_shell(self):
        self.bridge.save_file("lecon", "exercice.py", "print(1)\n")
        keys = {}
        for kind in ("bash", "zsh", "sh", "pwsh", "powershell", "cmd"):
            self.bridge.shell_kind = kind
            with mock.patch.object(self.bridge, "ensure_session") as session:
                session().unready.return_value = None
                self.bridge.start_run("lecon", "exercice.py", None)
                (typed,), _ = session().write.call_args
            keys[kind] = typed[:typed.index(b"cd ")]
            self.assertTrue(keys[kind])
        self.assertEqual({keys[kind] for kind in ("bash", "zsh", "sh", "pwsh")}, {b"\x05\x15"})
        # On Windows, PowerShell and cmd both delete to the end, then to the start of the line. An escape character would
        # be read as Alt with the first letter of the command, and the line would stay.
        with mock.patch.object(bridge_module, "WINDOWS", True):
            self.assertEqual({bridge_module.clearing_keys(kind) for kind in ("powershell", "pwsh", "cmd")}, {keys["cmd"]})
            self.assertEqual(bridge_module.clearing_keys("bash"), keys["bash"])  # Git Bash
        self.assertEqual(keys["cmd"], b"\x1b[1;5F\x1b[1;5H")

    def test_powershell_receives_its_integration_without_a_script_file(self):
        self.bridge.shell, self.bridge.shell_kind = "/usr/bin/pwsh", "pwsh"
        with mock.patch.dict(os.environ):
            os.environ.pop("TERM", None)  # a service has none: without it, PowerShell knows neither colours nor arrows
            argv, env = self.bridge.shell_command()
        self.assertEqual(env.get("TERM"), None if os.name == "nt" else "xterm-256color")
        self.assertEqual(argv[:4], ["/usr/bin/pwsh", "-NoLogo", "-NoExit", "-EncodedCommand"])
        script = base64.b64decode(argv[4]).decode("utf-16-le")
        self.assertIn("633;E;", script)
        self.assertIn("function Global:prompt", script)

    def test_origins_are_strict(self):
        self.assertEqual(bridge_module.normalize_origin("HTTP://192.168.1.20:8192/"), "http://192.168.1.20:8192")
        for value in ("http://evil.test/path", "javascript:alert(1)", "http://a b", "", None):
            with self.subTest(value=value):
                self.assertIsNone(bridge_module.normalize_origin(value))


def bridge_environment(root, shell=None, extra=None):
    home = root / "home"
    home.mkdir(exist_ok=True)
    # Ubuntu's /etc/zsh/zshrc runs compinit unless skipped; on CI runners with group-writable dirs in fpath,
    # compinit blocks waiting for [y/n] in the PTY before .zshrc loads the OSC 633 integration.
    zshenv = home / ".zshenv"
    if not zshenv.exists():
        zshenv.write_text("skip_global_compinit=1\n", encoding="utf-8")
    env = dict(os.environ)
    env.update(
        HOME=str(home),
        KENOBI_TERMINAL_HOME=str(root / "config"),
        KENOBI_WORKSPACE=str(root / "Kenobi"),
    )
    if shell:
        env["KENOBI_TERMINAL_SHELL"] = shell
    env.pop("ZDOTDIR", None)
    env.update(extra or {})
    return env


class BridgeProcess:
    """Pont lancé comme un service, dans un processus à part, avec un dossier et un jeton temporaires. `startup` :
    fichiers de démarrage du shell, {nom: texte}, posés dans son dossier personnel."""

    def __init__(self, shell, startup=None):
        self.folder = tempfile.TemporaryDirectory()
        root = Path(self.folder.name)
        self.workspace = root / "Kenobi"
        self.token_file = root / "run" / "token"
        (root / "home").mkdir()
        for name, text in (startup or {}).items():
            (root / "home" / name).parent.mkdir(parents=True, exist_ok=True)
            (root / "home" / name).write_text(text, encoding="utf-8")
        env = bridge_environment(root, shell, {
            "KENOBI_TERMINAL_PORT": "0",
            "KENOBI_TERMINAL_TOKEN_FILE": str(self.token_file),
            "KENOBI_TERMINAL_ORIGINS": ORIGIN,
        })
        self.process = subprocess.Popen(
            [sys.executable, str(ROOT / "terminal_bridge.py"), "--service"],
            env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        line = self.process.stdout.readline()
        match = re.search(r"127\.0\.0\.1:(\d+)", line)
        if not match:
            self.stop()
            raise RuntimeError(f"Pont non démarré : {line!r} {self.process.stderr.read()}")
        self.port = int(match.group(1))
        self.token = read_token(self.token_file)

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
        self.process.stdout.close()
        self.process.stderr.close()
        self.folder.cleanup()


class Client:
    """Une page de Kenobi : avec un `token`, elle prouve qu'elle le connaît dès que le pont lui ouvre."""

    def __init__(self, port, *, origin=ORIGIN, token=None, host=None, protocol="kenobi-terminal.v1"):
        self.port = port
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=15)
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            "GET /terminal HTTP/1.1\r\n"
            f"Host: {host or f'127.0.0.1:{port}'}\r\n"
            "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
            f"Sec-WebSocket-Key: {key}\r\nOrigin: {origin}\r\n"
            f"Sec-WebSocket-Protocol: {protocol}\r\n\r\n"
        )
        self.sock.sendall(request.encode())
        self.buffer = b""
        head = self._read_until(b"\r\n\r\n")
        self.status = int(head.split(b" ")[1])
        self.output = bytearray()
        self.events = []
        if token and self.status == 101:
            self.handshake(token)

    def _read_until(self, marker):
        while marker not in self.buffer:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("connexion fermée")
            self.buffer += chunk
        head, _, self.buffer = self.buffer.partition(marker)
        return head

    def _read(self, size):
        while len(self.buffer) < size:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("connexion fermée")
            self.buffer += chunk
        data, self.buffer = self.buffer[:size], self.buffer[size:]
        return data

    def send(self, value):
        self.sock.sendall(encode_frame(0x1, json.dumps(value).encode("utf-8"), mask=os.urandom(4)))

    def frame(self):
        header = self._read(2)
        size = header[1] & 0x7F
        if size == 126:
            size = struct.unpack("!H", self._read(2))[0]
        elif size == 127:
            size = struct.unpack("!Q", self._read(8))[0]
        return header[0] & 0x0F, self._read(size)

    def hello(self):
        """Premier temps du protocole 3 : (message `challenge` du pont, nonce de la page)."""
        nonce = os.urandom(16).hex()
        self.send({"t": "hello", "nonce": nonce})
        return self.wait_for(lambda event: event["t"] == "challenge"), nonce

    def prove(self, secret, challenge, nonce, *, port=None, wrong=False):
        proof = bridge_module.auth_proof("page", secret, port or self.port, nonce, challenge["nonce"])
        self.send({"t": "auth", "proof": "0" * 64 if wrong else proof})

    def handshake(self, secret, **options):
        """Preuve mutuelle du protocole 3, comme la page : (message `challenge` du pont, nonce de la page)."""
        challenge, nonce = self.hello()
        self.prove(secret, challenge, nonce, **options)
        return challenge, nonce

    def denial(self):
        """Refus expliqué par le pont : (message « denied », code de fermeture)."""
        event = None
        while True:
            opcode, payload = self.frame()
            if opcode == 0x1:
                event = json.loads(payload)
            elif opcode == 0x8:
                return event, struct.unpack("!H", payload[:2])[0]

    def receive(self):
        """The next event of the bridge, or None for some output of the terminal."""
        opcode, payload = self.frame()
        if opcode == 0x8:
            raise ConnectionError("fermeture par le pont")
        if opcode == 0x1:
            self.events.append(json.loads(payload))
            return self.events[-1]
        self.output += payload
        # Like xterm.js, answer the cursor position requests (PowerShell waits for them).
        for _ in range(payload.count(b"\x1b[6n")):
            self.send({"t": "input", "d": "\x1b[1;1R"})
        return None

    def wait_for(self, predicate, timeout=20):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            event = self.receive()
            if event and predicate(event):
                return event
        raise TimeoutError("évènement attendu absent")

    def wait_output(self, text, timeout=20):
        """Reads until the terminal has shown `text`."""
        deadline = time.monotonic() + timeout
        while text.encode("utf-8") not in self.output:
            if time.monotonic() > deadline:
                raise TimeoutError(f"{text!r} absent : {bytes(self.output)!r}")
            self.receive()

    def listen(self, seconds):
        """Reads whatever comes for a while."""
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if self.buffer or select.select([self.sock], [], [], max(0, deadline - time.monotonic()))[0]:
                self.receive()

    def close(self):
        self.sock.close()


def serve(browse, **limits):
    """Result of `browse(bridge)`, run in a thread while a bridge serves bash from this process, where its limits can be
    changed."""
    async def scenario(folder):
        bridge = TerminalBridge(port=0, workspace=folder / "Kenobi", origins=ORIGIN, token_file=folder / "token",
                                shell=shutil.which("bash"))
        await bridge.start()
        try:
            bridge.ensure_session()  # before the thread: a process with threads should not fork
            return await asyncio.get_running_loop().run_in_executor(None, browse, bridge)
        finally:
            await bridge.close()

    limits.setdefault("AUTH_TIMEOUT", 5)
    with tempfile.TemporaryDirectory() as folder, mock.patch.multiple(bridge_module, **limits), \
            mock.patch.dict(os.environ, bridge_environment(Path(folder)), clear=True):
        return asyncio.run(scenario(Path(folder)))


class LiveBridgeMixin:
    shell = None
    echo = "echo kenobi-$((40+2))"
    # Commande qui affiche des marques forgées pour lire {path} (shells qui savent printf).
    forged = None

    def setUp(self):
        if not shutil.which(self.shell):
            self.skipTest(f"{self.shell} absent")
        self.bridge = BridgeProcess(shutil.which(self.shell))

    def tearDown(self):
        self.bridge.stop()

    def connect(self):
        client = Client(self.bridge.port, token=self.bridge.token)
        self.assertEqual(client.status, 101)
        self.client = client
        ready = client.wait_for(lambda event: event["t"] == "ready")
        self.assertEqual(ready["shell"], self.shell)
        client.wait_for(lambda event: event["t"] == "state" and event.get("integration"), timeout=30)
        return client

    def test_commands_runs_and_files_are_reported(self):
        client = self.connect()
        client.send({"t": "input", "d": f"{self.echo}\r"})
        done = client.wait_for(lambda event: event["t"] == "command-done", timeout=30)
        self.assertEqual(done["cmd"], self.echo)
        self.assertEqual(done["exit"], 0)
        self.assertEqual(done["output"], "kenobi-42")
        self.assertEqual(done["source"], "shell")

        code = "nom = 'Lea'\nprint(nom.uper())\n"
        client.send({"t": "run", "id": "r1", "lesson": "mimo-types", "file": "exercice.py", "code": code})
        started = client.wait_for(lambda event: event.get("id") == "r1")
        self.assertEqual(started["t"], "run-started")
        done = client.wait_for(lambda event: event["t"] == "command-done")
        self.assertEqual(done["source"], "run")
        self.assertEqual(done["runId"], started["runId"])
        self.assertEqual(done["code"], code)
        self.assertNotEqual(done["exit"], 0)
        self.assertIn("AttributeError", done["output"])
        self.assertEqual((self.bridge.workspace / "mimo-types" / "exercice.py").read_text(), code)
        client.wait_for(lambda event: event["t"] == "state")  # the prompt, which tells the folder

        # Second Run from the lesson folder: no cd any more.
        client.send({"t": "open", "id": "o0", "lesson": "mimo-types", "file": "exercice.py"})
        opened = client.wait_for(lambda event: event.get("id") == "o0")
        client.send({"t": "run", "id": "r2", "lesson": "mimo-types", "file": "exercice.py", "code": "print('ok')\n",
                     "mtime": opened["mtime"]})
        started = client.wait_for(lambda event: event.get("id") == "r2")
        self.assertFalse(started["command"].startswith("cd "))
        done = client.wait_for(lambda event: event["t"] == "command-done")
        self.assertEqual((done["exit"], done["output"]), (0, "ok"))

        client.send({"t": "input", "d": "python3 exercice.py\r"})
        done = client.wait_for(lambda event: event["t"] == "command-done")
        self.assertEqual(done["source"], "shell")
        self.assertEqual((done["file"], done["code"]), ("exercice.py", "print('ok')\n"))

        client.send({"t": "list", "id": "l1", "lesson": "mimo-types"})
        files = client.wait_for(lambda event: event.get("id") == "l1")
        self.assertEqual([item["name"] for item in files["files"]], ["exercice.py"])
        client.send({"t": "open", "id": "o1", "lesson": "../etc", "file": "passwd.py"})
        refused = client.wait_for(lambda event: event.get("id") == "o1")
        self.assertEqual(refused["t"], "error")
        client.close()

    @unittest.skipUnless(shutil.which("g++") or shutil.which("clang++"), "C++ compiler unavailable")
    def test_cpp_run_compiles_the_first_example_and_never_runs_a_stale_binary(self):
        document = (ROOT / "data" / "plan-formation-cpp.md").read_text(encoding="utf-8")
        source = document.split("```cpp\n", 1)[1].split("```", 1)[0]
        client = self.connect()
        self.addCleanup(client.close)
        place = {"lesson": "cpp0-affichage", "course": "cpp", "file": "exercice.cpp"}
        for key, code in (("valid", source), ("broken", "int main() { return 0 }\n")):
            client.send({"t": "open", "id": f"open-{key}", **place})
            opened = client.wait_for(lambda event: event.get("id") == f"open-{key}")
            client.send({"t": "run", "id": key, **place, "code": code, "mtime": opened.get("mtime", 0)})
            started = client.wait_for(lambda event: event.get("id") == key)
            self.assertEqual(started["t"], "run-started")
            done = client.wait_for(lambda event: event["t"] == "command-done", timeout=30)
            self.assertEqual((done["source"], done["runId"], done["code"]), ("run", started["runId"], code))
            if key == "valid":
                self.assertEqual((done["exit"], done["output"]), (0, "Quai 3\nDepart"))
            else:
                self.assertNotEqual(done["exit"], 0)
                self.assertIn("exercice.cpp", done["output"])
                self.assertNotIn("Quai 3", done["output"])

    def test_linux_git_sequence_reports_directory_errors_and_silent_success(self):
        if self.shell not in ("bash", "zsh") or not shutil.which("git"):
            self.skipTest("nécessite Bash ou Zsh et Git")
        client = self.connect()

        def execute(command):
            client.send({"t": "input", "d": f"{command}\r"})
            started = client.wait_for(lambda event: event["t"] == "command-start")
            finished = client.wait_for(lambda event: event["t"] == "command-done")
            self.assertEqual(started["cmd"], command)
            self.assertEqual(finished["cmd"], command)
            self.assertEqual(finished["source"], "shell")
            return finished

        self.assertNotEqual(execute("cd missing")["exit"], 0)
        mkdir = execute("mkdir practice")
        self.assertEqual((mkdir["exit"], mkdir["output"]), (0, ""))
        self.assertEqual(execute("cd practice")["exit"], 0)
        initialized = execute("git init --quiet")
        self.assertTrue(initialized["cwd"].endswith("/practice"))
        self.assertEqual(initialized["exit"], 0)
        status = execute("git status --short --branch")
        self.assertEqual(status["exit"], 0)
        self.assertIn("##", status["output"])
        client.close()

    def test_marks_forged_in_a_program_output_are_not_believed(self):
        if not self.forged:
            self.skipTest("pas de printf dans ce shell")
        secret = self.bridge.workspace / "secret.py"
        secret.write_text("TOP_SECRET = 1\n", encoding="utf-8")
        client = self.connect()
        command = self.forged.format(path=secret)
        client.send({"t": "input", "d": command + "\r"})
        done = client.wait_for(lambda event: event["t"] == "command-done" and event["cmd"] == command)
        self.assertEqual(done["source"], "shell")
        self.assertNotIn("file", done)
        self.assertEqual([event["cmd"] for event in client.events if event["t"] == "command-done"], [command])
        self.assertNotIn("TOP_SECRET", json.dumps(client.events))
        client.close()

    def assert_run_replaces_what_is_being_typed(self, client, move="\x1b[D"):
        client.listen(0.3)
        client.send({"t": "input", "d": "echo pas-fini"})
        client.wait_output("pas-fini")
        client.send({"t": "input", "d": move})  # one character to the left: the cursor is not at the end
        client.listen(0.2)
        client.send({"t": "run", "id": "r1", "lesson": "saisie", "file": "exercice.py", "code": "print('ok')\n"})
        self.assertEqual(client.wait_for(lambda event: event.get("id") == "r1")["t"], "run-started")
        done = client.wait_for(lambda event: event["t"] == "command-done")
        self.assertEqual((done["source"], done["exit"], done["output"]), ("run", 0, "ok"))

    def test_run_replaces_what_is_being_typed(self):
        client = self.connect()
        self.assert_run_replaces_what_is_being_typed(client)
        client.close()

    def test_busy_terminal_refuses_run_and_reconnection_replays(self):
        client = self.connect()
        # The program itself has to be there: PowerShell keeps for itself a Ctrl+C that comes sooner. Not Python: it
        # misses the one that falls right before `input` starts to read.
        client.send({"t": "input", "d": "sh -c 'echo pr\"\"et; read x'\r"})
        client.wait_output("pret")
        client.send({"t": "run", "id": "r1", "lesson": "mimo-types", "file": "exercice.py", "code": "print(1)\n"})
        refused = client.wait_for(lambda event: event.get("id") == "r1")
        self.assertEqual((refused["t"], refused["reason"]), ("run-refused", "busy"))
        client.send({"t": "interrupt"})
        done = client.wait_for(lambda event: event["t"] == "command-done")
        self.assertNotEqual(done["exit"], 0)
        client.send({"t": "input", "d": "echo replay-marker\r"})
        client.wait_for(lambda event: event["t"] == "command-done")
        client.close()

        again = Client(self.bridge.port, token=self.bridge.token)
        again.wait_for(lambda event: event["t"] == "ready")
        deadline = time.monotonic() + 5
        while b"replay-marker" not in again.output and time.monotonic() < deadline:
            again.sock.settimeout(1)
            try:
                opcode, payload = again.frame()
            except socket.timeout:
                break
            if opcode == 0x2:
                again.output += payload
        self.assertIn(b"replay-marker", bytes(again.output))
        again.close()

    def test_wrong_origin_token_or_host_are_refused(self):
        # Tout de suite : hôte qui n'est pas la boucle locale (rebond DNS), client qui n'est pas Kenobi, page d'Internet
        # que rien n'autorise, même avec le code.
        attempts = (
            {"token": self.bridge.token, "host": f"evil.test:{self.bridge.port}"},
            {"token": self.bridge.token, "protocol": "autre"},
            {"token": self.bridge.token, "origin": "http://evil.test"},
            {"token": self.bridge.token, "origin": "https://kenobi.example.com"},
        )
        for options in attempts:
            with self.subTest(**options):
                client = Client(self.bridge.port, **options)
                self.assertEqual(client.status, 403)
                client.close()
        # Avec une explication : le code faux d'une page locale.
        client = Client(self.bridge.port, token="0" * 48)
        self.assertEqual(client.status, 101)
        event, closed = client.denial()
        self.assertEqual((event["t"], event["reason"], closed), ("denied", "token", 4401))
        self.assertNotIn(self.bridge.token, json.dumps(event))
        client.close()

    def test_any_address_of_kenobi_on_this_network_enters_with_the_code(self):
        # Le pont n'a été réglé que pour ORIGIN : les autres adresses locales de Kenobi entrent avec le jeton.
        for origin in ("http://192.168.1.20:8192", "http://100.101.102.103:8192", "http://poste-salon:8192",
                       "http://poste-salon.tail1234.ts.net:8192"):
            with self.subTest(origin=origin):
                client = Client(self.bridge.port, token=self.bridge.token, origin=origin)
                self.assertEqual(client.status, 101)
                self.assertEqual(client.wait_for(lambda event: event["t"] == "ready")["protocol"], bridge_module.PROTOCOL)
                client.close()

    def test_health_is_readable_only_by_pages_allowed_in(self):
        def health(method="GET", origin=None, host=None):
            connection = http.client.HTTPConnection("127.0.0.1", self.bridge.port, timeout=5)
            headers = {"Host": host or f"127.0.0.1:{self.bridge.port}"}
            if origin:
                headers["Origin"] = origin
            connection.request(method, "/health", headers=headers)
            response = connection.getresponse()
            result = response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
            connection.close()
            return result

        status, headers, body = health(origin="http://192.168.1.20:8192")
        value = json.loads(body)
        self.assertEqual(status, 200)
        self.assertEqual(headers["access-control-allow-origin"], "http://192.168.1.20:8192")
        self.assertEqual((value["app"], value["protocol"], value["service"]), ("kenobi-terminal", bridge_module.PROTOCOL, True))
        self.assertNotIn(self.bridge.token, body.decode())
        for options in ({"origin": "http://evil.test"}, {"origin": ORIGIN, "host": "evil.test"}, {}):
            with self.subTest(**options):
                self.assertNotIn("access-control-allow-origin", health(**options)[1])
        # Un autre nom d'hôte (rebond DNS) ne lit rien : refusé comme /terminal, avec ou sans origine, sans jeton.
        for host in ("evil.test", f"evil.test:{self.bridge.port}", "127.0.0.1", f"[::2]:{self.bridge.port}", ""):
            for method, origin in (("GET", None), ("GET", ORIGIN), ("OPTIONS", ORIGIN)):
                with self.subTest(host=host, method=method, origin=origin):
                    status, headers, body = health(method, origin=origin, host=host or "-")
                    self.assertEqual(status, 403)
                    self.assertNotIn("access-control-allow-origin", headers)
                    self.assertNotIn(b"kenobi-terminal", body)
        self.assertEqual(health(host=f"localhost:{self.bridge.port}")[0], 200)
        self.assertEqual(health(host=f"[::1]:{self.bridge.port}")[0], 200)
        status, headers, _ = health("OPTIONS", origin=ORIGIN)
        self.assertEqual((status, headers["access-control-allow-origin"]), (204, ORIGIN))
        self.assertEqual(headers["access-control-allow-private-network"], "true")


FORGED_MARKS = "printf '\\033]633;E;python3 {path}\\007\\033]633;C\\007\\033]633;D;0\\007\\n'"


class ZshBridgeTests(LiveBridgeMixin, unittest.TestCase):
    shell = "zsh"
    forged = FORGED_MARKS


class BashBridgeTests(LiveBridgeMixin, unittest.TestCase):
    shell = "bash"
    forged = FORGED_MARKS


class PwshBridgeTests(LiveBridgeMixin, unittest.TestCase):
    """PowerShell 7 : même intégration que sous Windows (prompt et PSConsoleHostReadLine)."""

    shell = "pwsh"
    echo = 'echo "kenobi-$(40+2)"'

    def test_busy_terminal_refuses_run_and_reconnection_replays(self):
        # Once in a few hundred times, PowerShell 7.6 itself crashes on the Ctrl+C that ends a program
        # (https://github.com/PowerShell/PowerShell/issues/28299): only then, the question goes to another one.
        for _ in range(3):
            try:
                return super().test_busy_terminal_refuses_run_and_reconnection_replays()
            except (socket.timeout, TimeoutError):
                if b"The PowerShell process will exit" not in self.client.output:
                    raise
                self.client.close()
                self.bridge.stop()
                self.bridge = BridgeProcess(shutil.which(self.shell))
        self.fail("PowerShell crashed three times in a row")

    def test_run_replaces_what_is_being_typed_in_every_editing_mode(self):
        # Windows is the default mode there, Emacs elsewhere; the profile of the learner may choose another one.
        for mode in ("Windows", "Emacs", "Vi"):
            with self.subTest(mode=mode):
                self.bridge.stop()
                self.bridge = BridgeProcess(shutil.which(self.shell), {
                    ".config/powershell/Microsoft.PowerShell_profile.ps1": f"Set-PSReadLineOption -EditMode {mode}\n"})
                client = self.connect()
                self.assert_run_replaces_what_is_being_typed(client, "" if mode == "Vi" else "\x1b[D")
                client.close()


@unittest.skipIf(os.name == "nt", "groupes de processus POSIX")
class RunWithoutMarksTests(unittest.TestCase):
    """Run before the first mark of the shell, or with a shell that sends none: never into what waits for an answer."""

    def plug(self, shell, startup=None):
        if not shutil.which(shell):
            self.skipTest(f"{shell} absent")
        self.bridge = BridgeProcess(shutil.which(shell), startup)
        self.addCleanup(self.bridge.stop)
        client = Client(self.bridge.port, token=self.bridge.token)
        self.addCleanup(client.close)
        client.wait_for(lambda event: event["t"] == "ready")
        return client

    def run_file(self, client, number, code="print('fait', 6 * 7)\n"):
        lesson = f"lecon-{number}"
        folder = self.bridge.workspace / lesson
        folder.mkdir(exist_ok=True)
        (folder / "exercice.py").write_text(code, encoding="utf-8")
        client.send({"t": "run", "id": f"run{number}", "lesson": lesson, "file": "exercice.py"})
        return client.wait_for(lambda event: event.get("id") == f"run{number}")

    # The text to wait for is not in the command: the terminal shows the command too.
    QUESTION = "python3 -c \"print('repon' + 'se =', repr(input('Ton nom' + ' ? ')))\""

    def assert_refused_until_answered(self, client, number, reasons):
        refused = self.run_file(client, number)
        self.assertEqual(refused["t"], "run-refused")
        self.assertIn(refused["reason"], reasons)
        self.assertTrue(refused["message"])
        client.send({"t": "input", "d": "Lea\r"})
        client.wait_output("reponse = 'Lea'")  # the program got the answer typed, and nothing else

    def test_run_waits_for_a_program_of_a_shell_without_marks(self):
        client = self.plug("sh")
        client.send({"t": "input", "d": self.QUESTION + "\r"})
        client.wait_output("Ton nom ? ")
        self.assert_refused_until_answered(client, 1, ("busy",))
        deadline = time.monotonic() + 10  # nothing tells when the program is quite gone
        started = self.run_file(client, 2)
        while started["t"] == "run-refused" and time.monotonic() < deadline:
            time.sleep(0.05)
            started = self.run_file(client, 2)
        self.assertEqual((started["t"], started.get("captured")), ("run-started", False))
        client.wait_output("fait 42")

    def test_run_waits_for_a_question_of_the_startup_files(self):
        # bash runs them without job control: the program shares the group of the shell, only the terminal tells.
        for shell, name in (("bash", ".bashrc"), ("zsh", ".zshrc")):
            if not shutil.which(shell):
                continue
            with self.subTest(shell=shell):
                client = self.plug(shell, {name: self.QUESTION + "\n"})
                client.wait_output("Ton nom ? ")
                self.assert_refused_until_answered(client, 1, ("busy", "starting"))
                client.wait_for(lambda event: event["t"] == "state" and event.get("integration"))
                self.assertEqual(self.run_file(client, 2)["t"], "run-started")
                done = client.wait_for(lambda event: event["t"] == "command-done")
                self.assertEqual((done["source"], done["output"]), ("run", "fait 42"))

    def test_run_waits_for_a_one_key_question_of_zsh(self):
        # What compinit asks about its folders: the shell itself reads one key, and echoes it.
        client = self.plug("zsh", {".zshrc": "read -q 'reponse?Conti''nuer ? '; print; print -r -- \"repo\"\"nse=$reponse\"\n"})
        client.wait_output("Continuer ? ")
        self.assertEqual(self.run_file(client, 1)["reason"], "starting")
        client.send({"t": "input", "d": "y"})
        client.wait_output("reponse=y")

    def test_run_still_works_in_a_shell_that_took_the_place_of_the_first_one(self):
        client = self.plug("bash", {".bashrc": "exec env PS1='pret> ' bash --norc --noprofile -i\n"})
        client.wait_output("pret> ")
        self.assertEqual(self.run_file(client, 1)["t"], "run-started")
        client.wait_output("fait 42")
        client.send({"t": "input", "d": self.QUESTION + "\r"})
        client.wait_output("Ton nom ? ")
        self.assert_refused_until_answered(client, 2, ("busy",))


class RobustnessTests(unittest.TestCase):
    """Un navigateur qui ne lit plus, une saisie énorme, un dossier supprimé : le pont reste utilisable."""

    def setUp(self):
        shell = shutil.which("bash")
        if not shell:
            self.skipTest("bash absent")
        self.bridge = BridgeProcess(shell)
        self.addCleanup(self.bridge.stop)

    def connect(self):
        client = Client(self.bridge.port, token=self.bridge.token)
        client.wait_for(lambda event: event["t"] == "ready")
        client.wait_for(lambda event: event["t"] == "state" and event.get("integration"), timeout=30)
        return client

    def type(self, client, command, until="command-done"):
        client.send({"t": "input", "d": command + "\r"})
        return client.wait_for(lambda event: event["t"] == until)

    def test_a_long_paste_is_written_whole(self):
        client = self.connect()
        self.type(client, "stty -icanon -echo")
        self.type(client, "head -c 70000 > recu.bin", until="command-start")
        client.send({"t": "input", "d": "a" * 70000})
        client.wait_for(lambda event: event["t"] == "command-done")
        self.assertEqual((self.bridge.workspace / "recu.bin").read_bytes(), b"a" * 70000)
        client.close()

    def test_a_refused_input_is_reported_and_stop_still_works(self):
        client = self.connect()
        self.type(client, "stty -icanon -echo")
        self.type(client, "sleep 60", until="command-start")
        # Une trame binaire trop grande : une erreur, et la connexion reste ouverte.
        client.sock.sendall(encode_frame(0x2, b"x" * (bridge_module.MAX_PENDING_WRITE + 10), mask=os.urandom(4)))
        refused = client.wait_for(lambda event: event["t"] == "error")
        self.assertEqual((refused["for"], "trop longue" in refused["message"]), ("input", True))
        # Une rafale que le programme ne lit pas : l'erreur arrive, et « Arrêter » passe quand même.
        for _ in range(150):
            client.send({"t": "input", "d": "y" * 16384})
        error = client.wait_for(lambda event: event["t"] == "error" and "ne lit plus" in event["message"], timeout=30)
        self.assertEqual(error["for"], "input")
        client.send({"t": "interrupt"})
        done = client.wait_for(lambda event: event["t"] == "command-done", timeout=15)
        self.assertNotEqual(done["exit"], 0)
        client.send({"t": "ping", "id": "p1"})
        self.assertEqual(client.wait_for(lambda event: event.get("id") == "p1")["t"], "pong")
        client.close()

    def flood(self, client):
        """Un programme qui écrit sans fin, et un navigateur qui ne lit plus : le pont suspend la lecture du shell."""
        self.type(client, "yes", until="command-start")
        time.sleep(2.5)

    def test_the_browser_that_takes_over_gets_the_output(self):
        first = self.connect()
        self.flood(first)
        second = Client(self.bridge.port, token=self.bridge.token)
        second.wait_for(lambda event: event["t"] == "ready")
        second.send({"t": "interrupt"})
        second.send({"t": "input", "d": "echo MARK-$((40+2))\r"})
        second.wait_for(lambda event: event["t"] == "command-done" and event["cmd"].startswith("echo MARK"), timeout=30)
        self.assertIn(b"MARK-42", bytes(second.output))
        second.close()
        first.close()

    def test_the_bridge_stops_even_when_a_browser_does_not_read(self):
        client = self.connect()
        self.flood(client)
        started = time.monotonic()
        self.bridge.process.terminate()
        self.assertEqual(self.bridge.process.wait(timeout=10), 0)
        self.assertLess(time.monotonic() - started, 6)
        client.close()

    def test_a_page_that_reads_nothing_any_more_does_not_hold_the_terminal(self):
        def browse(bridge):
            frozen = Client(bridge.port, token=bridge.token)
            if not frozen.wait_for(lambda event: event["t"] == "ready")["integration"]:
                frozen.wait_for(lambda event: event["t"] == "state" and event.get("integration"))
            frozen.send({"t": "input", "d": "yes | head -c 12000000; touch fini\r"})  # more than the system keeps for it
            ended = bridge.workspace / "fini"
            deadline = time.monotonic() + 40
            while not ended.exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            left = bridge.client is None
            back = Client(bridge.port, token=bridge.token)  # the page comes back: the end of the output waits for it
            back.wait_for(lambda event: event["t"] == "ready")
            back.wait_output("y\r\ny\r\n")
            back.close()
            frozen.close()
            return ended.exists(), left

        self.assertEqual(serve(browse, DRAIN_TIMEOUT=0.5), (True, True))

    def test_a_page_that_reads_slowly_keeps_its_terminal(self):
        class Page:
            """What is left to read, seen at each look; the last of it is never read."""

            def __init__(self, *left):
                self.left, self.writer, self.aborted = list(left), self, False

            async def drain(self):
                await asyncio.sleep(60 if self.left else 0)

            def buffered(self):
                return self.left.pop(0)

            def abort(self):
                self.aborted = True

        async def hold(page):
            with tempfile.TemporaryDirectory() as folder:
                bridge = TerminalBridge(port=0, workspace=folder, origins=ORIGIN, token_file=Path(folder) / "token")
                bridge.session = mock.Mock(alive=True)
                bridge._paused = (page, bridge.session)
                await bridge._drain(page, bridge.session)
                bridge.session.resume_reading.assert_called_once_with()  # the shell goes on in every case
                return page.aborted, page.left

        with mock.patch.object(bridge_module, "DRAIN_TIMEOUT", 0.01):
            self.assertEqual(asyncio.run(hold(Page(900, 600, 300))), (False, []))
            self.assertEqual(asyncio.run(hold(Page(900, 600, 600, 100))), (True, [100]))

    def test_a_silent_or_vanished_page_leaves_nothing_behind(self):
        # Why the bridge pings nobody: a page takes the place of a silent one, and the system ends a dead one.
        def browse(bridge):
            def connections(expected):  # the tasks of the bridge, but this scenario
                deadline = time.monotonic() + 5
                while len(asyncio.all_tasks(bridge.loop)) - 1 != expected and time.monotonic() < deadline:
                    time.sleep(0.01)
                return len(asyncio.all_tasks(bridge.loop)) - 1

            silent = [Client(bridge.port, token=bridge.token) for _ in range(10)]
            for page in silent:
                page.wait_for(lambda event: event["t"] == "ready")
            kept = connections(1)
            for page in silent:
                page.close()
            return kept, connections(0), bridge.client

        self.assertEqual(serve(browse), (1, 0, None))

    def test_the_end_of_the_shell_is_told_with_its_code(self):
        client = self.connect()
        self.type(client, "sleep 8 &")  # it keeps the terminal open after the shell
        started = time.monotonic()
        client.send({"t": "input", "d": "exit 5\r"})
        self.assertEqual(client.wait_for(lambda event: event["t"] == "exit")["code"], 5)
        self.assertLess(time.monotonic() - started, 5)
        client.close()

    def test_a_deleted_workspace_is_created_again_for_the_next_shell(self):
        client = self.connect()
        shutil.rmtree(self.bridge.workspace)
        client.send({"t": "restart", "id": "r1"})
        self.assertEqual(client.wait_for(lambda event: event.get("id") == "r1")["t"], "restarted")
        client.wait_for(lambda event: event["t"] == "ready")
        client.wait_for(lambda event: event["t"] == "state" and event.get("integration"), timeout=30)
        self.assertEqual(self.type(client, "echo apres-$((40+2))")["output"], "apres-42")
        self.assertTrue(self.bridge.workspace.is_dir())
        self.assertNotIn("exit", [event["t"] for event in client.events])
        client.close()

    def test_a_terminal_that_cannot_start_says_so_in_plain_french(self):
        client = self.connect()
        shutil.rmtree(self.bridge.workspace)
        self.bridge.workspace.write_text("un fichier à la place du dossier", encoding="utf-8")
        client.send({"t": "restart", "id": "r1"})
        failure = client.wait_for(lambda event: event.get("id") == "r1")
        self.assertEqual(failure["t"], "error")
        self.assertIn("dossier de travail", failure["message"])
        self.assertIn("exit", [event["t"] for event in client.events])  # l'ancien shell est arrêté : la page le sait
        other = Client(self.bridge.port, token=self.bridge.token)
        fatal = other.wait_for(lambda event: event["t"] == "fatal")
        for message in (failure["message"], fatal["message"]):
            self.assertNotIn(str(self.bridge.workspace), message)
            self.assertNotIn("Errno", message)
        other.close()
        client.close()


class HandshakeTests(unittest.TestCase):
    """Protocole 3 : page et pont se prouvent qu'ils connaissent le jeton, qui ne circule plus."""

    def setUp(self):
        shell = shutil.which("bash")
        if not shell:
            self.skipTest("bash absent")
        self.bridge = BridgeProcess(shell)
        self.addCleanup(self.bridge.stop)

    def test_page_and_bridge_prove_the_token_without_sending_it(self):
        client = Client(self.bridge.port)
        self.assertEqual(client.status, 101)
        challenge, nonce = client.handshake(self.bridge.token)
        self.assertEqual((challenge["protocol"], challenge["version"]), (bridge_module.PROTOCOL, bridge_module.VERSION))
        self.assertEqual(challenge["proofs"], [bridge_module.auth_proof("bridge", self.bridge.token, self.bridge.port,
                                                                          nonce, challenge["nonce"])])
        self.assertNotIn(self.bridge.token, json.dumps(challenge))
        ready = client.wait_for(lambda event: event["t"] == "ready")
        self.assertEqual(ready["protocol"], bridge_module.PROTOCOL)
        self.assertNotIn("paired", [event["t"] for event in client.events])  # le jeton est déjà celui de la page
        client.close()

    def test_a_wrong_proof_is_denied_with_an_explanation(self):
        for options in ({"wrong": True}, {"port": self.bridge.port + 1}):
            with self.subTest(**options):
                client = Client(self.bridge.port)
                client.handshake(self.bridge.token, **options)  # preuve fausse, ou liée à un autre pont (relais)
                event, closed = client.denial()
                self.assertEqual((event["t"], event["reason"], closed, event["protocol"]),
                                 ("denied", "token", 4401, bridge_module.PROTOCOL))
                client.close()
        client = Client(self.bridge.port)
        client.handshake("f" * 48)  # une page qui a un autre code : même refus
        self.assertEqual(client.denial()[1], 4401)
        client.close()

    def test_nothing_but_a_proof_opens_a_session(self):
        for first in ({"t": "hello"}, {"t": "hello", "nonce": "zz"}, {"t": "input", "d": "echo piraté\r"},
                      {"t": "auth", "proof": "0" * 64}):
            with self.subTest(first=first):
                client = Client(self.bridge.port)
                client.send(first)
                event, closed = client.denial()
                self.assertEqual((event["t"], closed), ("denied", 4401))
                client.close()
        client = Client(self.bridge.port)
        client.sock.sendall(encode_frame(0x1, b"[" * 200_000, mask=b"abcd"))  # deeper than Python can read
        self.assertEqual(client.denial()[1], 4401)
        client.close()
        client = Client(self.bridge.port)
        client.hello()
        client.send({"t": "auth", "proof": "\ud800"})  # half a character
        self.assertEqual(client.denial()[1], 4401)
        client.close()
        # Not even the code itself, which the pages from before the proof put in the handshake of the WebSocket.
        client = Client(self.bridge.port, protocol=f"kenobi-terminal.v1, token.{self.bridge.token}")
        client.send({"t": "ping", "id": "p1"})
        self.assertEqual(client.denial()[1], 4401)
        client.close()

    def test_the_open_code_lets_one_page_in_even_when_two_present_it_together(self):
        def browse(bridge):
            code = bridge.issue_open_code()
            pages = [Client(bridge.port) for _ in range(3)]
            started = [page.hello() for page in pages]  # each one is told that the bridge knows the code
            answers = []
            for page, (challenge, nonce) in zip(pages, started):
                page.prove(code, challenge, nonce)
            for page in pages:
                answers.append(page.wait_for(lambda event: event["t"] in ("paired", "denied"))["t"])
            late = Client(bridge.port)
            code = bridge.issue_open_code()
            challenge, nonce = late.hello()
            bridge._open_code = (code, time.monotonic() - 1)  # its two minutes end before the proof comes
            late.prove(code, challenge, nonce)
            answers.append(late.wait_for(lambda event: event["t"] in ("paired", "denied"))["t"])
            for page in (*pages, late):
                page.close()
            return sorted(answers[:3]), answers[3]

        self.assertEqual(serve(browse), (["denied", "denied", "paired"], "denied"))

    def test_the_open_code_expires(self):
        with tempfile.TemporaryDirectory() as folder:
            bridge = TerminalBridge(port=0, workspace=folder, origins=ORIGIN, token_file=Path(folder) / "token")
            code = bridge.issue_open_code()
            self.assertEqual(bridge._live_open_code(), code)
            self.assertNotEqual(code, bridge.load_or_create_token())
            bridge._open_code = (code, time.monotonic() - 1)
            self.assertIsNone(bridge._live_open_code())

    def test_the_browser_is_given_a_link_without_the_token(self):
        with tempfile.TemporaryDirectory() as folder:
            bridge = TerminalBridge(port=0, workspace=folder, origins=ORIGIN, token_file=Path(folder) / "token",
                                    announce=True)
            token = bridge.load_or_create_token()
            bridge.port = 8194
            opened = []
            output = io.StringIO()
            with mock.patch.object(bridge_module, "_can_open_browser", return_value=True), \
                    mock.patch.object(bridge_module, "_open_browser", side_effect=lambda url: opened.append(url) or "Firefox"), \
                    contextlib.redirect_stdout(output):
                bridge_module._announce(bridge, "http://127.0.0.1:8192", argparse.Namespace(sans_navigateur=False),
                                        open_browser=True, page="http://127.0.0.1:8192/")
            self.assertEqual(len(opened), 1)
            code = re.fullmatch(r"http://127\.0\.0\.1:8192/#terminal=8194-([0-9a-f]{48})", opened[0]).group(1)
            self.assertNotEqual(code, token)
            self.assertNotIn(token, opened[0])
            self.assertEqual(bridge._live_open_code(), code)
            self.assertIn(f"  8194-{token}", output.getvalue())  # la fenêtre garde le code à coller

    def test_the_page_and_the_bridge_agree_on_the_protocol(self):
        core = (ROOT / "core.js").read_text(encoding="utf-8")
        self.assertEqual(int(re.search(r"BRIDGE_PROTOCOL_MIN = (\d+)", core).group(1)), bridge_module.PROTOCOL)
        self.assertIn(f'"{bridge_module.PROOF_LABEL}', core)
        # Le même vecteur est dans tests/core.test.js : les deux langages calculent la même preuve.
        self.assertEqual(
            bridge_module.auth_proof("bridge", "a" * 48, 8194, "0123456789abcdef", "fedcba9876543210"),
            "c7ac7945b96b8717d2d242637e2e16a93e190a5d6122e536df0d138c2e78a234")


def read_line_matching(stream, pattern, timeout=15):
    """Lit la sortie du pont ligne à ligne, sans tampon Python (select voit alors chaque ligne)."""
    deadline = time.monotonic() + timeout
    buffer = b""
    lines = []
    while time.monotonic() < deadline:
        ready, _, _ = select.select([stream], [], [], max(0.1, deadline - time.monotonic()))
        if not ready:
            break
        chunk = os.read(stream.fileno(), 4096)
        if not chunk:
            break
        buffer += chunk
        while b"\n" in buffer:
            raw, buffer = buffer.split(b"\n", 1)
            line = raw.decode("utf-8", "replace")
            lines.append(line)
            match = re.search(pattern, line)
            if match:
                return match, lines
    raise TimeoutError(f"ligne absente : {lines!r}")


class OtherComputerTests(unittest.TestCase):
    """Le pont lancé à la main sur un autre ordinateur : il retient Kenobi, garde son jeton et affiche un code."""

    kenobi = "http://127.0.0.2:8193"

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.root = Path(self.folder.name)
        self.env = bridge_environment(self.root, shutil.which("bash") or "/bin/sh", {"KENOBI_TERMINAL_PORT": "0"})

    def tearDown(self):
        self.folder.cleanup()

    def start(self, *arguments):
        process = subprocess.Popen(
            [sys.executable, str(ROOT / "terminal_bridge.py"), *arguments],
            env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0,
        )
        self.addCleanup(lambda: (process.poll() is None and process.terminate(), process.wait(5),
                                 process.stdout.close(), process.stderr.close()))
        return process

    def launch(self, *arguments):
        process = self.start(*arguments, "--sans-navigateur")
        match, lines = read_line_matching(process.stdout, r"^\s+(\d+)-([0-9a-f]{48})\s*$")
        return process, int(match.group(1)), match.group(2), "\n".join(lines)

    def test_a_stop_is_clean_as_soon_as_the_bridge_says_it_is_ready(self):
        for signum in (signal.SIGTERM, signal.SIGINT) * 5:
            process = self.start("--service")
            read_line_matching(process.stdout, r"sur 127\.0\.0\.1:\d+")
            process.send_signal(signum)
            self.assertEqual(process.wait(20), 0)

    def test_the_service_leaves_the_remembered_addresses_alone(self):
        settings = self.root / "config" / "settings.json"
        bridge_module.write_private(settings, json.dumps({"origins": [self.kenobi]}))
        process = self.start("--service", "--kenobi", "http://127.0.0.3:8193")
        read_line_matching(process.stdout, r"sur 127\.0\.0\.1:\d+")
        self.assertEqual(json.loads(settings.read_text())["origins"], [self.kenobi])

    def test_damaged_settings_never_keep_the_bridge_from_starting(self):
        settings = self.root / "config" / "settings.json"
        page = f"{self.kenobi}/kenobi/"
        cases = {
            '{"origins": 5, "pages": []}': ([], {}),
            '{"origins": {"a": 1}, "pages": "x"}': ([], {}),
            json.dumps({"origins": [5, None, ["x"], "pas une adresse", self.kenobi],
                        "pages": {self.kenobi: page, "http://127.0.0.4:8193": 5, "http://127.0.0.5:8193": page}}):
                ([self.kenobi], {self.kenobi: page}),
            "[1]": ([], {}), "null": ([], {}), "{": ([], {}), "": ([], {}), "[" * 200_000: ([], {}),
        }
        with mock.patch.dict(os.environ, KENOBI_TERMINAL_HOME=str(self.root / "config")):
            self.assertEqual(bridge_module.load_settings().get("origins", []), [])  # no file yet
            for content, (origins, pages) in cases.items():
                with self.subTest(content=content[:60]):
                    bridge_module.write_private(settings, content)
                    kept = bridge_module.load_settings()
                    self.assertEqual((kept["origins"], kept["pages"]), (origins, pages))
        # The whole program, on settings that used to stop it, then on the ones it has put right.
        bridge_module.write_private(settings, '{"origins": 5, "pages": []}')
        for arguments in (("--kenobi", page), ()):
            _, port, _, text = self.launch(*arguments)
            self.assertIn(f"{page}#terminal={port}-", text)

    def test_pairing_code_origin_and_token_survive_a_restart(self):
        process, port, token, text = self.launch("--kenobi", f"{self.kenobi}/")
        self.assertIn(f"Pont prêt sur 127.0.0.1:{port}", text)
        # Le lien qui ouvre Kenobi passe dans la ligne de commande du navigateur : il ne porte jamais le jeton.
        link = re.search(rf"{re.escape(self.kenobi)}/#terminal={port}-([0-9a-f]{{48}})", text)
        self.assertIsNotNone(link)
        self.assertNotEqual(link.group(1), token)
        self.assertNotIn(f"#terminal={port}-{token}", text)
        settings = json.loads((self.root / "config" / "settings.json").read_text())
        self.assertEqual(settings["origins"], [self.kenobi])
        self.assertEqual(read_token(self.root / "config" / "token"), token)

        # L'adresse retenue, puis une autre adresse locale de Kenobi : toutes deux entrent avec le code.
        for origin in (self.kenobi, "http://127.0.0.3:8193"):
            client = Client(port, token=token, origin=origin)
            self.assertEqual(client.status, 101)
            self.assertEqual(client.wait_for(lambda event: event["t"] == "ready")["t"], "ready")
            client.close()
        match, _ = read_line_matching(process.stdout, r"Kenobi est branché \((http://127\.0\.0\.3:8193)\)")
        self.assertEqual(match.group(1), "http://127.0.0.3:8193")

        # Un ancien code : refus expliqué à la page, et la fenêtre du pont redonne le bon code.
        refused = Client(port, token="0" * 48, origin=self.kenobi)
        self.assertEqual(refused.denial()[1], 4401)
        refused.close()
        match, _ = read_line_matching(process.stdout, r"^\s+(\d+-[0-9a-f]{48})\s*$")
        self.assertEqual(match.group(1), f"{port}-{token}")
        process.terminate()
        process.wait(5)

        _, _, again, _ = self.launch()
        self.assertEqual(again, token)
        _, _, renewed, _ = self.launch("--nouveau-jeton")
        self.assertNotEqual(renewed, token)

    def test_the_link_carries_a_one_time_code_that_hands_the_token_over(self):
        _, port, token, text = self.launch("--kenobi", f"{self.kenobi}/")
        code = re.search(rf"#terminal={port}-([0-9a-f]{{48}})", text).group(1)
        client = Client(port, origin=self.kenobi)
        challenge, nonce = client.handshake(code)
        # Le pont prouve qu'il connaît le code d'ouverture (et, sans le dire, le jeton) ; la page le vérifie.
        self.assertIn(bridge_module.auth_proof("bridge", code, port, nonce, challenge["nonce"]), challenge["proofs"])
        self.assertEqual(len(challenge["proofs"]), 2)
        self.assertNotIn(token, json.dumps(challenge))
        paired = client.wait_for(lambda event: event["t"] == "paired")
        self.assertEqual(paired["token"], token)
        client.wait_for(lambda event: event["t"] == "ready")
        client.close()
        # Le code est à usage unique : le suivant n'ouvre rien, et le pont ne le prouve plus.
        again = Client(port, origin=self.kenobi)
        challenge, nonce = again.handshake(code)
        self.assertEqual(challenge["proofs"], [bridge_module.auth_proof("bridge", token, port, nonce, challenge["nonce"])])
        event, closed = again.denial()
        self.assertEqual((event["reason"], closed), ("token", 4401))
        again.close()

    def test_an_older_copy_points_to_the_newer_one(self):
        downloads = self.root / "Téléchargements"
        downloads.mkdir()
        old = downloads / "kenobi-terminal.py"
        new = downloads / "kenobi-terminal(1).py"
        source = (ROOT / "terminal_bridge.py").read_text(encoding="utf-8")
        old.write_text(source, encoding="utf-8")
        new.write_text(source, encoding="utf-8")
        os.utime(old, (time.time() - 3600, time.time() - 3600))
        process = subprocess.Popen([sys.executable, str(old), "--sans-navigateur"], env=self.env,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
        self.addCleanup(lambda: (process.poll() is None and process.terminate(), process.wait(5),
                                 process.stdout.close(), process.stderr.close()))
        match, _ = read_line_matching(process.stdout, r"copie plus récente du pont est à côté de celle-ci \((.+)\)")
        self.assertEqual(match.group(1), "kenobi-terminal(1).py")

    def test_a_running_bridge_is_recognised_and_its_port_left_alone(self):
        _, port, _, _ = self.launch()
        found = bridge_module._bridge_on(port)
        self.assertEqual((found["app"], found["version"], found["service"]), ("kenobi-terminal", bridge_module.VERSION, False))
        blocker = socket.socket()
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        self.addCleanup(blocker.close)
        self.assertIsNone(bridge_module._bridge_on(blocker.getsockname()[1]))

        env = dict(self.env)
        env.pop("KENOBI_TERMINAL_PORT")
        second = subprocess.Popen(
            [sys.executable, str(ROOT / "terminal_bridge.py"), "--sans-navigateur", "--port", str(port)],
            env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
        self.addCleanup(lambda: (second.poll() is None and second.terminate(), second.wait(5),
                                 second.stdout.close(), second.stderr.close()))
        second.wait(10)
        self.assertEqual(second.returncode, 1)  # --port imposé et occupé : pas de port de secours
        self.assertIn("n'a pas pu démarrer", second.stdout.read().decode("utf-8"))

    def test_a_busy_port_falls_back_to_a_spare_one(self):
        blocker = socket.socket()
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        self.addCleanup(blocker.close)
        probe = socket.socket()
        probe.bind(("127.0.0.1", 0))
        free = probe.getsockname()[1]
        probe.close()
        bridge = TerminalBridge(port=blocker.getsockname()[1], workspace=self.root / "ws", origins=ORIGIN,
                                token_file=self.root / "token", spare_ports=True)

        async def scenario():
            await bridge.start()
            port = bridge.port
            await bridge.close()
            return port

        with mock.patch.object(bridge_module, "SPARE_PORTS", [free]):
            self.assertEqual(asyncio.run(scenario()), free)


class KenobiPageTests(unittest.TestCase):
    """L'adresse de Kenobi inscrite au téléchargement peut porter un chemin (version web dans un sous-dossier)."""

    def test_origin_and_page(self):
        cases = {
            "http://127.0.0.1:8192": ("http://127.0.0.1:8192", "http://127.0.0.1:8192/"),
            "http://127.0.0.1:8192/": ("http://127.0.0.1:8192", "http://127.0.0.1:8192/"),
            "https://Exemple.github.io/Kenobi-tutor-IA/": ("https://exemple.github.io",
                                                           "https://exemple.github.io/Kenobi-tutor-IA/"),
            "https://exemple.github.io/Kenobi-tutor-IA": ("https://exemple.github.io",
                                                          "https://exemple.github.io/Kenobi-tutor-IA/"),
            "https://exemple.github.io/Kenobi-tutor-IA/index.html": ("https://exemple.github.io",
                                                                     "https://exemple.github.io/Kenobi-tutor-IA/"),
            # Un nom de dépôt peut contenir un point : seul un nom de page se retire.
            "https://exemple.github.io/kenobi.v2": ("https://exemple.github.io", "https://exemple.github.io/kenobi.v2/"),
            "https://exemple.github.io/kenobi.v2/": ("https://exemple.github.io", "https://exemple.github.io/kenobi.v2/"),
            "https://exemple.github.io/kenobi.v2/index.htm": ("https://exemple.github.io",
                                                              "https://exemple.github.io/kenobi.v2/"),
            "https://exemple.github.io/index.html": ("https://exemple.github.io", "https://exemple.github.io/"),
        }
        for value, expected in cases.items():
            self.assertEqual(bridge_module.kenobi_page(value), expected, value)
        for value in ("", "ftp://exemple.org", "https://exemple.org/?x=1", "https://exemple.org/#a",
                      "https://moi:secret@exemple.org/", "pas une adresse", "https://exemple.org/<script>",
                      "http://[::1", "http://[::1/x", "https://[exemple.org/"):
            self.assertEqual(bridge_module.kenobi_page(value), (None, None), value)

    def test_embedded_marker_stays_unique(self):
        source = Path(bridge_module.__file__).read_text(encoding="utf-8")
        self.assertEqual(source.count('EMBEDDED_KENOBI_URL = ""'), 1)


class CompatibilityTests(unittest.TestCase):
    """Learners run the downloaded file with the Python they have, 3.8 or later."""

    def test_the_bridge_is_python_3_8(self):
        source = Path(bridge_module.__file__).read_text(encoding="utf-8")
        ast.parse(source, feature_version=(3, 8))  # no match statement, no newer grammar
        for newer in (".removeprefix(", ".removesuffix(", ".is_relative_to(", "functools.cache", "strict=True",
                      "asyncio.to_thread", "asyncio.timeout", "math.lcm"):
            self.assertNotIn(newer, source)

    def test_the_oldest_pythons_run_the_bridge(self):
        found = [python for python in map(shutil.which, ("python3.8", "python3.9")) if python]
        if not found:
            self.skipTest("ni Python 3.8 ni 3.9 ici")
        for python in found:
            with self.subTest(python=python):
                result = subprocess.run([python, bridge_module.__file__, "--help"], stdout=subprocess.PIPE,
                                        stderr=subprocess.STDOUT, universal_newlines=True, timeout=60)
                self.assertEqual((result.returncode, "--kenobi" in result.stdout), (0, True), result.stdout)


class DocumentationTests(unittest.TestCase):
    def test_every_environment_variable_the_bridge_reads_is_documented(self):
        source = Path(bridge_module.__file__).read_text(encoding="utf-8")
        text = (ROOT / "docs" / "terminal.md").read_text(encoding="utf-8")
        read = set(re.findall(r'environ(?:\.get\(|\[)"(KENOBI_[A-Z_]+)"', source))
        documented = set(re.findall(r"`(KENOBI_[A-Z_]+)`", text))
        self.assertIn("KENOBI_TERMINAL_PORT", read)
        self.assertEqual(documented, read)


if __name__ == "__main__":
    unittest.main()
