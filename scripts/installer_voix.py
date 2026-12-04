#!/usr/bin/env python3
"""Installe la voix locale de Kenobi : Piper (parler) et faster-whisper (entendre), sur cet ordinateur.

    python3 scripts/installer_voix.py            # installe, ou complète une installation
    python3 scripts/installer_voix.py --verifier # redit et réécoute une phrase d'essai

Bibliothèque standard seulement. Tout va dans un dossier du compte (`~/.local/share/kenobi/voice` sous Linux),
hors du dépôt : un environnement Python à part, la voix française et le modèle de transcription. Environ 1,1 Go.
Rien d'autre n'est modifié sur l'ordinateur ; supprimer ce dossier désinstalle la voix.

Versions figées, vérifiées ensemble le 2026-11-12 (Python 3.13) : faster-whisper 1.2.1 demande PyAV 15.1.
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

PACKAGES = ("piper-tts==1.8.0", "faster-whisper==1.2.1", "av==15.1.0", "huggingface-hub==1.33.0")
# SHA-256 of every file PyPI lists for these versions (wheels and sources), read from its JSON API on 2026-12-04.
# pip checks the named packages against them (--require-hashes); what they need in turn, pip resolves alone.
PACKAGE_HASHES = {
    "piper-tts==1.8.0": (
        "25b4d3f31ff70c8fa7151908e00aaa5650cbdf16bca8fcf21299f3941b89a7d3",
        "33e7425933e9290fe651ae127916ed1ca6104cfa3d94e9049295dd3a5c449382",
        "3f60c1917de6d8e8033f395878ad3f88f6dfee88a8b05f98971a275f76a38484",
        "5da9bfdb05dfe15da3536859d422e605483ffa6d2b3ec2c5b9593bae6b5aa6a4",
        "830588aded347df579c91a32703e0fc2a3685d84f1e3533b14f2de69135d4904",
        "98c7dd791b2be0f8732e5c9cefd86c54200ac0360e43c643c937bf18ac0e941a",
    ),
    "faster-whisper==1.2.1": (
        "79a66ad50688c0b794dd501dc340a736992a6342f7f95e5811be60b5224a26a7",
    ),
    "av==15.1.0": (
        "07a8ae30c0cfc3132eff320a6b27d18a5e0dda36effd0ae28892888f4ee14729",
        "08eac47a90ebae1e2bd5935f400dd515166019bab4ff5b03c4625fa6ac3a0a5e",
        "11326f197e7001c4ca53a83b2dbc67fd39ddff8cdf62ce6be3b22d9f3f9338bd",
        "26426163d96fc3bde9a015ba4d60da09ef848d9284fe79b4ca5e60965a008fc5",
        "2b9623ae848625c59213b610c8665817924f913580c7c5c91e0dc18936deb00d",
        "2f77853c3119c59d1bff4214ccbe46e3133eccff85ed96adee51c68684443f4e",
        "2f80ec387f04aa34868662b11018b5f09654ae1530a61e24e92a142a24b10b62",
        "315915f6fef9f9f4935153aed8a81df56690da20f4426ee5b9fa55b4dae4bc0b",
        "37839d4fa1407f047af82560dfc0f94d8d6266071eff49e1cbe16c4483054621",
        "39cda2dc810e11c1938f8cb5759c41d6b630550236b3365790e67a313660ec85",
        "406fc29103865f17de0f684c5fb2e3d2e43e15c1fa65fcc488f65d20c7a7c7f3",
        "40c5df37f4c354ab8190c6fd68dab7881d112f527906f64ca73da4c252a58cee",
        "46875a57562a72d9b11b4b222628eaf7e5b1a723c4225c869c66d5704634c1d1",
        "4975e03177d37d8165c99c8d494175675ba8acb72458fb5d7e43f746a53e0374",
        "4a2a52a56cd8c6a8f0f005d29c3a0ebc1822d31b0d0f39990c4c8e3a69d6c96e",
        "4abdf085bfa4eec318efccff567831b361ea56c045cc38366811552e3127c665",
        "53fbdae45aa2a49a22e864ff4f4017416ef62c060a172085d3247ba0a101104e",
        "57b99544d91121b8bea570e4ddf61700f679a6b677c1f37966bc1a22e1d4cd5c",
        "57cc7a733a7e7d7a153682f35c9cf5d01e8269367b049c954779de36fc3d0b10",
        "5dd73c6447947edcb82e5fecf96e1f146aeda0f169c7ad4c54df4d9f66f63fde",
        "5f895315ecfe5821a4a3a178cbbe7f62e6a73ae1f726138bef5bb153b2885ed8",
        "60666833d7e65ebcfc48034a072de74349edbb62c9aaa3e6722fef31ca028eb6",
        "659f9d6145fb2c58e8b31907283b6ba876570f5dd6e7e890d74c09614c436c8e",
        "729179cd8622815e8b6f6854d13a806fe710576e08895c77e5e4ad254609de9a",
        "7d7804a44c8048bb4b014a99353dd124663a12cd1d4613ba2bd3b457c3b1d539",
        "86226d2474c80c3393fa07a9c366106029ae500716098b72b3ec3f67205524c3",
        "8a7bf5a34dee15c86790414fa86a144e6d0dcc788bc83b565fdcbc080b4fbc90",
        "8f383949b010c3e731c245f80351d19dc0c08f345e194fc46becb1cb279be3ff",
        "8f78f3dad11780b4cdd024cdb92ce43cb170929297c00f2f4555c2b103f51e55",
        "92f524541ce74b8a12491d8934164a5c57e983da24826547c212f60123de400b",
        "9a0c1840959e1742dcd7fa4f7e9b80eea298049542f233e98d6d7a9441ed292c",
        "9a20c5eba3ec49c2f4b281797021923fc68a86aeb66c5cda4fd0252fa8004951",
        "9c7131494a3a318612b4ee4db98fe5bc50eb705f6b6536127c7ab776c524fd8b",
        "a631ea879cc553080ee62874f4284765c42ba08ee0279851a98a85e2ceb3cc8d",
        "a77b75bdb6899a64302ff923a5246e0747b3f0a3ecee7d61118db407a22c3f53",
        "a81cd515934a5d51290aa66b059b7ed29c4a212e704f3c5e99e32877ff1c312c",
        "aa4bf12bdce20edc2a3b13a2776c474c5ab63e1817d53793714504476eeba82e",
        "af455ce65ada3d361f80c90c810d9bced4db5655ab9aa513024d6c71c5c476d5",
        "b785948762a8d45fc58fc24a20251496829ace1817e9a7a508a348d6de2182c3",
        "c0bc4471c156a0a1c70a607502434f477bc8dfe085eef905e55b4b0d66bcd3a5",
        "c8ef597087db560514617143532b1fafc4825ebb2dda9a22418f548b113a0cc7",
        "cf067b66cee2248220b29df33b60eb4840d9e7b9b75545d6b922f9c41d88c4ee",
        "d0a1154ce081f1720082a133cfe12356c59f62dad2b93a7a1844bf1dcd010d85",
        "d3f66ff200ea166e606cb3c5cb1bd2fc714effbec2e262a5d67ce60450c8234a",
        "d5921aa45f4c1f8c1a8d8185eb347e02aa4c3071278a2e2dd56368d54433d643",
        "e30c9a6fd9734784941384a2e25fad3c22881a7682f378914676aa7e795acdb7",
        "e33a76e38f03bb5de026b9f66ccf23dc01ddd2223221096992cb52ac22e62538",
        "e6c51061667983dc801502aff9140bbc4f0e0d97f879586f17fb2f9a7e49c381",
        "f985661644879e4520d28a995fcb2afeb951bc15a1d51412eb8e5f36da85b6fe",
        "fe07cf7de162acc09d021e02154b1f760bca742c62609ec0ae586a6a1e0579ac",
    ),
    "huggingface-hub==1.33.0": (
        "04e434b06e100eddbce9a6e817d72693a7884b10a79bd67ab48080d5c07eb899",
        "367be21a201db9523eddf8aeac7048f2602c1b308691c97640d5e72ed188007e",
    ),
}
VOICE = "fr_FR-upmc-medium"
# The voice and the Whisper models come from Hugging Face at a fixed revision (a branch moves) and every file is
# checked before it is used. A fingerprint is "sha256:<hex>", or "git:<hex>" for a small file the Hub keeps
# outside LFS and only identifies by git (SHA-1 of "blob <size>", a NUL byte, then the content).
# The voice revision is the last one before upmc was retrained (2026-11-30): its sizes are those Kenobi was tested with.
VOICE_REVISION = "7d1912925c997866f80a3948d2122926c87a6058"
VOICE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/" + VOICE_REVISION + "/fr/fr_FR/upmc/medium/"
VOICE_FILES = (
    (VOICE + ".onnx", 76_733_615, "sha256:9abb3800c199148897a9ed64e100d224f3de83579f100044174ad19418f1786f"),
    (VOICE + ".onnx.json", 4_996, "git:ad64e0d4727318ffc0ab4caad0d02f944686ee24"),
)
WHISPER_MODELS = ("base", "small", "medium", "large-v3-turbo")
# Revision and files of each model, as faster-whisper downloads them (large-v3-turbo has moved to dropbox-dash).
WHISPER_REVISIONS = {
    "base": "ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66",
    "small": "536b0662742c02347bc0e980a01041f333bce120",
    "medium": "08e178d48790749d25932bbc082711ddcfdfbc4f",
    "large-v3-turbo": "0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf",
}
WHISPER_FILES = {
    "base": (
        ("config.json", 2_309, "git:867cf1a0fece1394e01d55e287ba2f09a577c046"),
        ("model.bin", 145_217_532, "sha256:d01c3014881c9c6f3133c182f3d2887eb6ca1c789a7538c5c007196857a0a6a9"),
        ("tokenizer.json", 2_203_239, "git:7818adb6de9fa3064d3ff81226fdd675be1f6344"),
        ("vocabulary.txt", 459_861, "git:c9074644d9d1205686f16d411564729461324b75"),
    ),
    "small": (
        ("config.json", 2_370, "git:e5047537059bd8f182d9ca64c470201585015187"),
        ("model.bin", 483_546_902, "sha256:3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671"),
        ("tokenizer.json", 2_203_239, "git:7818adb6de9fa3064d3ff81226fdd675be1f6344"),
        ("vocabulary.txt", 459_861, "git:c9074644d9d1205686f16d411564729461324b75"),
    ),
    "medium": (
        ("config.json", 2_257, "git:242aa06a480a7b5509375c645097e87af5136774"),
        ("model.bin", 1_527_906_378, "sha256:9b45e1009dcc4ab601eff815b61d80e60ce3fd8c74c1a14f4a282258286b51ae"),
        ("tokenizer.json", 2_203_239, "git:7818adb6de9fa3064d3ff81226fdd675be1f6344"),
        ("vocabulary.txt", 459_861, "git:c9074644d9d1205686f16d411564729461324b75"),
    ),
    "large-v3-turbo": (
        ("config.json", 2_263, "git:0351d1d6870005e865747b781b5d7c23ea0459cd"),
        ("model.bin", 1_617_884_929, "sha256:e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da"),
        ("preprocessor_config.json", 340, "git:931c77a740890c46365c7ae0c9d350ba3cca908f"),
        ("tokenizer.json", 2_710_337, "git:17456db595adc78a973f97d69d8cb50bc87c0b1c"),
        ("vocabulary.json", 1_068_114, "git:0adcd01e7c237205d593b707e66dd5d7bc785d2d"),
    ),
}
TEST_SENTENCE = "Bonjour, je suis Kenobi, ton tuteur."
SMOKE_SECONDS = 120  # as voice_bridge.py: the longest wait for the voice to start or to answer
PROJECT_ROOT = Path(__file__).resolve().parent.parent


def default_dir():
    override = os.environ.get("KENOBI_VOICE_DIR")
    if override:
        return Path(os.path.expanduser(override))
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "kenobi" / "voice"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "kenobi" / "voice"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "kenobi" / "voice"


class Failure(Exception):
    pass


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


def _requirements():
    """The pinned packages, each with the SHA-256 of every file PyPI lists for it, as pip reads them."""
    return "".join(f"{package} " + " ".join(f"--hash=sha256:{digest}" for digest in PACKAGE_HASHES[package]) + "\n"
                   for package in PACKAGES)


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
        # The named packages first, refused unless each file is one PyPI published; then what they need, which pip
        # resolves (a full lock of every dependency, for every system, would have to be made with a network).
        run(install + ["--require-hashes", "--no-deps", "-r", str(requirements)],
            "Installation des paquets impossible : vérification des empreintes.")
    run(install + list(PACKAGES), "Installation des paquets impossible.")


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
    refused = Failure(f"Téléchargement refusé : {target.name} ne correspond pas à l’empreinte attendue.")
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "Kenobi/1.0"})
        with _network(url, lambda: urllib.request.urlopen(request, timeout=60)) as response:
            total = _network(url, lambda: int(response.headers.get("Content-Length") or size))
            done, last = 0, 0.0
            with open(temporary, "wb") as output:
                while True:
                    block = _network(url, lambda: response.read(1024 * 256))
                    if not block:
                        break
                    output.write(block)
                    done += len(block)
                    if done > size:
                        raise refused
                    if total and time.monotonic() - last > 0.7:
                        last = time.monotonic()
                        report.step("voice", f"{label} ({done // 1_000_000} / {total // 1_000_000} Mo)",
                                    round(start + (end - start) * done / total))
        if os.path.getsize(temporary) != size:
            raise Failure("Téléchargement de la voix incomplet : relance l'installation.")
        if not _fingerprint_ok(temporary, digest):
            raise refused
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
    code = ("import sys\nfrom faster_whisper import WhisperModel\n"
            "WhisperModel(sys.argv[1], device='cpu', compute_type='int8', download_root=sys.argv[2], "
            "revision=sys.argv[3])\n")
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

        spoken = ask({"op": "tts", "text": TEST_SENTENCE, "path": str(wav), "speaker": "pierre"})
        heard = ask({"op": "stt", "path": str(wav), "language": "fr"})
        if not spoken.get("ok") or not heard.get("ok") or not heard.get("text"):
            raise Failure("L'essai de la voix a échoué.")
        return {"speakers": sorted(ready.get("speakers") or {}), "tts_seconds": spoken.get("took"),
                "stt_seconds": heard.get("took"), "heard": heard.get("text")}
    except (OSError, ValueError):
        raise Failure("L'essai de la voix a échoué.") from None
    finally:
        try:
            process.stdin.close()
            process.wait(timeout=10)
        except Exception:
            process.kill()
        reader.join(5)
        process.stdout.close()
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
        if sys.version_info < (3, 10):
            raise Failure("Python 3.10 ou plus récent est nécessaire.")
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
        (root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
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
