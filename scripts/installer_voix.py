#!/usr/bin/env python3
"""Installe la voix locale de Kenobi : Piper (parler) et faster-whisper (entendre), sur cet ordinateur.

    python3 scripts/installer_voix.py            # installe, ou complète une installation
    python3 scripts/installer_voix.py --verifier # redit et réécoute une phrase d'essai

Bibliothèque standard seulement. Tout va dans un dossier du compte (`~/.local/share/kenobi/voice` sous Linux),
hors du dépôt : un environnement Python à part, la voix française et le modèle de transcription. Environ 1,1 Go.
Rien d'autre n'est modifié sur l'ordinateur ; supprimer ce dossier désinstalle la voix.

Versions figées (voice_bridge.py), vérifiées ensemble le 2026-11-12 (Python 3.13) : faster-whisper 1.2.1 demande
PyAV 15.1.
"""
import argparse
import contextlib
import errno
import hashlib
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

# What is installed, with its fingerprints, is written once: in the bridge, which has to hold in a single file.
from voice_bridge import (  # noqa: E402, F401
    DOWNLOAD_SECONDS, PACKAGE_HASHES, PACKAGES, SMOKE_SENTENCE, VOICE, VOICE_FILES, VOICE_URL, WHISPER_FILES,
    WHISPER_MODELS, WHISPER_REVISIONS, Failure, _requirements, check_folder, installation_lock, offline, python_problem,
    write_whole)

SMOKE_SECONDS = 120  # as voice_bridge.py: the longest wait for the voice to start or to answer


def default_dir():
    override = os.environ.get("KENOBI_VOICE_DIR")
    if override:
        return Path(os.path.expanduser(override))
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "kenobi" / "voice"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "kenobi" / "voice"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "kenobi" / "voice"


class Reporter:
    def __init__(self, as_json):
        self.as_json = as_json

    def step(self, step, label, percent=None):
        if self.as_json:
            print(json.dumps({"step": step, "label": label, "percent": percent}, ensure_ascii=False), flush=True)
        else:
            print(f"[{percent if percent is not None else '··':>3} %] {label}", flush=True)


def venv_python(root):
    return root / "venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def run(arguments, failure, timeout=3600):
    try:
        result = subprocess.run(arguments, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                encoding="utf-8", errors="replace", timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        raise Failure(failure) from None
    if result.returncode != 0:
        tail = " ".join((result.stdout or "").strip().splitlines()[-2:])[-260:]
        raise Failure(f"{failure} {tail}".strip())
    return result.stdout


def _has_pip(python):
    try:
        return subprocess.run([str(python), "-m", "pip", "--version"], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=60).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def create_venv(root, report):
    folder = root / "venv"
    python = venv_python(root)
    uv = shutil.which("uv")
    # Without pip a venv is ready only when uv can install into it: a creation that stopped before pip is not ready.
    if python.is_file() and (uv or _has_pip(python)):
        return python
    if (folder / "pyvenv.cfg").is_file():
        # What an earlier attempt left (venv writes pyvenv.cfg first): start again. A folder named venv without it is
        # not ours, and is never deleted.
        shutil.rmtree(folder, ignore_errors=True)
    report.step("venv", "Création de l'environnement Python de la voix", 4)
    created = not folder.exists()  # only what this call creates is deleted when it fails
    try:
        try:
            run([sys.executable, "-m", "venv", str(folder)], "Création de l'environnement impossible.")
        except Failure:
            # Certaines distributions livrent Python sans le module venv complet : uv sait s'en passer.
            if not uv:
                raise Failure("Création de l'environnement impossible : installe le paquet python3-venv "
                              "(Debian, Ubuntu : sudo apt install python3-venv), ou uv.") from None
            if created:
                shutil.rmtree(folder, ignore_errors=True)
            run([uv, "venv", str(folder)], "Création de l'environnement impossible avec uv.")
    except Failure:
        if created:
            shutil.rmtree(folder, ignore_errors=True)
        raise
    return python


def install_packages(python, report):
    report.step("pip", "Installation de Piper et de Whisper (≈ 500 Mo)", 10)
    uv = shutil.which("uv")
    if _has_pip(python):
        install = [str(python), "-m", "pip", "install", "--disable-pip-version-check"]
    elif uv:
        install = [uv, "pip", "install", "--python", str(python)]
    else:
        raise Failure("Ni pip ni uv dans l'environnement : installe python3-venv, puis relance.")
    with tempfile.TemporaryDirectory(prefix="kenobi-voix-") as folder:
        requirements = Path(folder) / "requirements.txt"
        requirements.write_text(_requirements(), encoding="utf-8")
        # Everything at once, each file refused unless its hash is the pinned one, and nothing to compile. Then pip says,
        # without the network, whether these packages lack anything.
        run(install + ["--require-hashes", "--no-deps", "--only-binary", ":all:", "-r", str(requirements)],
            "Installation des paquets impossible.")
    with offline():
        run(install + list(PACKAGES), "Installation des paquets incomplète.")


def _fingerprint_ok(path, digest):
    """True when the file at `path` has the fingerprint `digest`: "sha256:<hex>", or "git:<hex>" (see VOICE_FILES)."""
    kind, _, expected = digest.partition(":")
    if kind not in ("sha256", "git"):
        return False
    try:
        size = os.path.getsize(path)
        hasher = hashlib.sha256() if kind == "sha256" else hashlib.sha1()
        if kind == "git":
            hasher.update(b"blob %d\0" % size)
        with open(path, "rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                hasher.update(block)
    except OSError:
        return False
    return hasher.hexdigest() == expected


def _network(url, call):
    """call(), with whatever goes wrong on the network turned into a Failure: a full disk is not the network's fault."""
    try:
        return call()
    except Exception:  # URLError, timeout, TLS, a reply cut short…
        raise Failure(f"Téléchargement impossible : {url}") from None


def download(url, target, size, digest, report, label, start, end):
    if target.is_file() and os.path.getsize(target) == size and _fingerprint_ok(target, digest):
        return
    temporary = target.with_name(target.name + ".part")
    end_time = time.monotonic() + DOWNLOAD_SECONDS
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "Kenobi/1.0"})
        with _network(url, lambda: urllib.request.urlopen(request, timeout=60)) as response:
            total = _network(url, lambda: int(response.headers.get("Content-Length") or size))
            done, last = 0, 0.0
            with open(temporary, "wb") as output:
                # What has arrived, without waiting for a whole block: the time is looked at even if it comes in drops.
                read = getattr(response, "read1", response.read)
                while True:
                    block = _network(url, lambda: read(1024 * 256))
                    if not block:
                        break
                    output.write(block)
                    done += len(block)
                    if done > size:
                        raise Failure(f"Téléchargement refusé : {target.name} est plus gros que prévu, ce n’est pas le "
                                      "fichier dont Kenobi connaît l’empreinte.")
                    if time.monotonic() > end_time:
                        raise Failure(f"Téléchargement trop lent : {target.name} n’est pas arrivé en "
                                      f"{DOWNLOAD_SECONDS // 60} min. Relance l’installation avec une meilleure connexion.")
                    if total and time.monotonic() - last > 0.7:
                        last = time.monotonic()
                        report.step("voice", f"{label} ({done // 1_000_000} / {total // 1_000_000} Mo)",
                                    round(start + (end - start) * done / total))
        if os.path.getsize(temporary) != size:
            raise Failure("Téléchargement de la voix incomplet : relance l'installation.")
        if not _fingerprint_ok(temporary, digest):
            raise Failure(f"Téléchargement refusé : {target.name} ne correspond pas à l’empreinte attendue.")
        os.replace(temporary, target)
    finally:
        # Whatever stopped it (a failure, a full disk, Ctrl+C), no half file stays; nothing is left after the replace.
        with contextlib.suppress(OSError):
            temporary.unlink(missing_ok=True)


def verify_whisper(root, model):
    """Check the files of the downloaded model against their fingerprints, and make that revision the one to load.

    The model is fetched by faster-whisper at a fixed revision, which huggingface-hub keeps under that commit and does
    not record as "main": the voice process, which loads "main" from the disk, finds it through refs/main, written here.
    A file that is not the pinned one removes the whole model folder: the voice never loads it.
    """
    revision = WHISPER_REVISIONS[model]
    found = list((root / "models" / "whisper").glob(f"models--*/snapshots/{revision}"))
    snapshot = found[0] if len(found) == 1 else None
    if snapshot and all((snapshot / name).is_file() and os.path.getsize(snapshot / name) == size
                        and _fingerprint_ok(snapshot / name, digest) for name, size, digest in WHISPER_FILES[model]):
        refs = snapshot.parent.parent / "refs"
        refs.mkdir(exist_ok=True)
        (refs / "main").write_text(revision, encoding="ascii")
        return
    if not found:
        raise Failure(f"Le modèle de transcription « {model} » est introuvable après le téléchargement : relance "
                      "l’installation.")
    for folder in found:
        shutil.rmtree(folder.parent.parent, ignore_errors=True)
    raise Failure(f"Le modèle de transcription « {model} » téléchargé ne correspond pas aux empreintes attendues : "
                  "il est supprimé, relance l’installation.")


def download_whisper(python, root, model, report):
    report.step("whisper", f"Téléchargement du modèle de transcription « {model} »", 62)
    # Downloaded only: the model is not opened before its files are checked.
    code = ("import sys\nfrom faster_whisper import download_model\n"
            "download_model(sys.argv[1], cache_dir=sys.argv[2], revision=sys.argv[3])\n")
    run([str(python), "-c", code, model, str(root / "models" / "whisper"), WHISPER_REVISIONS[model]],
        "Téléchargement du modèle de transcription impossible.")
    verify_whisper(root, model)


def smoke_test(python, root, model):
    """Dit une phrase avec Piper, la fait transcrire par Whisper : la preuve que la voix marche de bout en bout."""
    wav = root / "essai.wav"
    process = subprocess.Popen(
        [str(python), str(PROJECT_ROOT / "voice_worker.py"), "--voice", str(root / "models" / "piper" / (VOICE + ".onnx")),
         "--whisper", model, "--whisper-root", str(root / "models" / "whisper")],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
    replies = queue.Queue()

    def read():
        try:
            for line in process.stdout:
                replies.put(line)
        except (OSError, ValueError):
            pass
        finally:
            replies.put("")  # end of the stream: the process has stopped

    reader = threading.Thread(target=read, daemon=True)
    reader.start()

    def receive():
        try:
            return json.loads(replies.get(timeout=SMOKE_SECONDS) or "{}")
        except queue.Empty:
            process.kill()
            raise Failure(f"La voix locale ne répond pas (plus de {SMOKE_SECONDS // 60} minutes) : l'essai est "
                          "arrêté.") from None

    try:
        ready = receive()
        if not ready.get("ready"):
            raise Failure("La voix locale ne démarre pas.")

        def ask(payload):
            process.stdin.write(json.dumps(payload) + "\n")
            process.stdin.flush()
            return receive()

        spoken = ask({"op": "tts", "text": SMOKE_SENTENCE, "path": str(wav), "speaker": "pierre"})
        heard = ask({"op": "stt", "path": str(wav), "language": "fr"})
        if not spoken.get("ok") or not heard.get("ok") or not heard.get("text"):
            raise Failure("L'essai de la voix a échoué.")
        return {"speakers": sorted(ready.get("speakers") or {}), "tts_seconds": spoken.get("took"),
                "stt_seconds": heard.get("took"), "heard": heard.get("text")}
    except (OSError, ValueError):
        raise Failure("L'essai de la voix a échoué.") from None
    finally:
        # Nothing here may replace the verdict above.
        with contextlib.suppress(OSError):
            process.stdin.close()  # the end of its input ends the process
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            with contextlib.suppress(subprocess.TimeoutExpired):
                process.wait(timeout=10)
        reader.join(5)
        with contextlib.suppress(OSError):
            process.stdout.close()
        with contextlib.suppress(OSError):
            wav.unlink(missing_ok=True)


def read_manifest(root):
    """(Python, Whisper model) of the installed voice; a Failure says why when it is absent or unreadable."""
    path = root / "manifest.json"
    if not path.is_file():
        raise Failure("La voix locale n’est pas installée : lance l’installation.")
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
        return Path(manifest["python"]), manifest["whisper"]["model"]
    except (OSError, ValueError, KeyError, TypeError):
        raise Failure("Le fichier manifest.json de la voix est illisible : relance l’installation.") from None


def main(argv=None):
    parser = argparse.ArgumentParser(description="Installe la voix locale de Kenobi (Piper + faster-whisper).")
    parser.add_argument("--dir", type=Path, default=None, help="dossier d'installation")
    parser.add_argument("--whisper", choices=WHISPER_MODELS, default="small",
                        help="modèle de transcription : base (léger), small (défaut), medium ou large-v3-turbo (plus justes, plus lents)")
    parser.add_argument("--verifier", action="store_true", help="essayer la voix déjà installée, sans rien télécharger")
    parser.add_argument("--json", action="store_true", help="avancement en lignes JSON (pour l'interface)")
    args = parser.parse_args(argv)
    root = (args.dir or default_dir()).expanduser().resolve()
    report = Reporter(args.json)
    try:
        if args.verifier:
            python, model = read_manifest(root)
            result = smoke_test(python, root, model)
            report.step("done", f"Voix locale en état : « {result['heard']} »", 100)
            return 0
        problem = python_problem(root)  # outside (3, 10) to (3, 14), unless the environment is already there
        if problem:
            raise Failure(f"Pour installer la voix, {problem}")
        with installation_lock(root):
            check_folder(root)
            (root / "models" / "piper").mkdir(parents=True, exist_ok=True)
            (root / "models" / "whisper").mkdir(parents=True, exist_ok=True)
            python = create_venv(root, report)
            install_packages(python, report)
            report.step("voice", "Téléchargement de la voix française (77 Mo)", 48)
            for name, size, digest in VOICE_FILES:
                download(VOICE_URL + name, root / "models" / "piper" / name, size, digest, report, "Voix française", 48, 60)
            download_whisper(python, root, args.whisper, report)
            report.step("test", "Essai : dire une phrase et la réécouter", 94)
            result = smoke_test(python, root, args.whisper)
            manifest = {
                "version": 1,
                "installedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                "python": str(python),
                "packages": list(PACKAGES),
                "piper": {"voice": VOICE, "file": f"models/piper/{VOICE}.onnx", "speakers": result["speakers"]},
                "whisper": {"model": args.whisper, "root": "models/whisper"},
                "test": {"tts_seconds": result["tts_seconds"], "stt_seconds": result["stt_seconds"]},
            }
            write_whole(root / "manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
        report.step("done", f"Voix locale prête dans {root}", 100)
        return 0
    except Failure as failure:
        report.step("error", str(failure), None)
        return 1
    except (OSError, ValueError, KeyError) as error:
        if isinstance(error, OSError) and error.errno == errno.ENOSPC:
            report.step("error", "Le disque est plein : libère de la place, puis relance l’installation.", None)
        else:
            report.step("error", "Installation de la voix interrompue par une erreur inattendue.", None)
        return 1


if __name__ == "__main__":
    sys.exit(main())
