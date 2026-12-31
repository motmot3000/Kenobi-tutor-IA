"""Réglages privés de Kenobi : modèle d'IA, voix et profil de l'apprenant.

Un fichier JSON en 0600 dans le dossier de configuration du compte, jamais dans le dépôt ni dans l'état du
parcours. Une clé d'API n'en sort que vers le service qu'elle ouvre : le navigateur apprend seulement qu'une clé
est enregistrée. Une clé reste liée à l'adresse pour laquelle elle a été saisie : changer de fournisseur ou
d'adresse sans redonner la clé l'efface, pour qu'elle ne parte jamais ailleurs. Un fichier que Kenobi ne lit pas
(droits ouverts, lien, JSON abîmé, version plus récente) est ignoré, mais jamais écrasé : l'enregistrement est refusé
avec un message.
"""
import ipaddress
import json
import os
import re
import stat
import sys
import threading
from pathlib import Path

from state_store import atomic_write

VERSION = 1

# Fournisseurs proposés. `kind` : protocole (« openai » = /chat/completions, « anthropic » = /messages).
# Aucun nom de modèle n'est supposé : la liste vient du fournisseur une fois la clé donnée.
PROVIDERS = (
    {"id": "mistral", "label": "Mistral", "kind": "openai", "baseUrl": "https://api.mistral.ai/v1",
     "env": "MISTRAL_API_KEY", "keyUrl": "https://console.mistral.ai/api-keys"},
    {"id": "openai", "label": "OpenAI", "kind": "openai", "baseUrl": "https://api.openai.com/v1",
     "env": "OPENAI_API_KEY", "keyUrl": "https://platform.openai.com/api-keys"},
    {"id": "anthropic", "label": "Anthropic (Claude)", "kind": "anthropic", "baseUrl": "https://api.anthropic.com/v1",
     "env": "ANTHROPIC_API_KEY", "keyUrl": "https://console.anthropic.com/settings/keys"},
    {"id": "google", "label": "Google (Gemini)", "kind": "openai",
     "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai",
     "env": "GEMINI_API_KEY", "keyUrl": "https://aistudio.google.com/apikey"},
    {"id": "openrouter", "label": "OpenRouter", "kind": "openai", "baseUrl": "https://openrouter.ai/api/v1",
     "env": "OPENROUTER_API_KEY", "keyUrl": "https://openrouter.ai/keys"},
    {"id": "deepseek", "label": "DeepSeek", "kind": "openai", "baseUrl": "https://api.deepseek.com/v1",
     "env": "DEEPSEEK_API_KEY", "keyUrl": "https://platform.deepseek.com/api_keys"},
    {"id": "groq", "label": "Groq", "kind": "openai", "baseUrl": "https://api.groq.com/openai/v1",
     "env": "GROQ_API_KEY", "keyUrl": "https://console.groq.com/keys"},
    {"id": "ollama", "label": "Ollama (sur cet ordinateur)", "kind": "openai", "baseUrl": "http://127.0.0.1:11434/v1",
     "keyless": True, "editableUrl": True},
    {"id": "custom", "label": "Autre service compatible OpenAI", "kind": "openai", "baseUrl": "",
     "keyOptional": True, "editableUrl": True},
)
PROVIDER_IDS = {item["id"]: item for item in PROVIDERS}
REASONING = ("none", "auto", "low", "medium", "high", "xhigh")
VOICE_ENGINES = ("local", "mistral", "elevenlabs")
LOCAL_VOICES = ("pierre", "jessica")
# Voix françaises préréglées de Voxtral (Mistral), relevées le 2026-10-29.
MISTRAL_VOICES = (("voice_589", "Léa"), ("voice_3141", "Camille"), ("voice_3137", "Manon"), ("voice_592", "Marie"))
ELEVENLABS_MODEL = "eleven_flash_v2_5"

_MODEL_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}")
_VOICE_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
_KEY_MAX = 512
# Blancs retirés aux bords d'une clé ou d'une adresse, ceux du collage compris (espace insécable, U+0085, U+FEFF) ;
# la même liste dans browser/backend.js, car `strip()` et `trim()` n'en retirent pas les mêmes.
_EDGE = re.compile(r"^[\x00-\x20\x7f-\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+"
                   r"|[\x00-\x20\x7f-\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+\Z")
# Une clé est du texte ASCII visible : un en-tête HTTP n'en accepte pas d'autre.
_KEY_RE = re.compile(r"[\x21-\x7e]{1,%d}" % _KEY_MAX)
# Adresse d'une API : hôte ASCII ou IPv6 entre crochets, port facultatif, chemin ASCII visible. Même règle dans
# browser/backend.js (la page ne joint que ces adresses, voir la CSP de index.html).
_URL_RE = re.compile(r"(https?)://(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::([0-9]{1,5}))?(/[\x21-\x7e]*)?",
                     re.ASCII | re.IGNORECASE)
# Plain HTTP is accepted only where the key does not cross the Internet. The server calls the model itself: it
# reaches this computer and its owner's network (Ollama on another machine, a gateway of the local network or of the
# tailnet), that is private addresses, the tailnet range (100.64.0.0/10) and the names that do not exist on the
# Internet, as in terminal_bridge.py. Link-local addresses (169.254.0.0/16) are left out.
_LOCAL_NETWORKS = tuple(ipaddress.ip_network(network) for network in (
    "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "::1/128", "fc00::/7"))
_LOCAL_SUFFIXES = (".localhost", ".local", ".lan", ".home", ".home.arpa", ".internal", ".ts.net")
# A name without a dot starts with a letter: "2130706433" and "0x7f000001" are addresses written as numbers.
_LOCAL_NAME = re.compile(r"[a-z][a-z0-9_-]*")
# The page of the web version only reaches this computer: the CSP of index.html names these two hosts only (it cannot
# name `::1`). This is the rule of browser/backend.js, kept here to compare the two.
_PLAIN_HTTP_HOSTS = ("localhost", "127.0.0.1")
_lock = threading.RLock()
# Dotted paths of the saved keys, sorted: the web and the hosted versions name them the same way in `keyLost`.
KEY_SLOTS = ("ai.apiKey", "voice.elevenlabs.apiKey", "voice.mistral.apiKey")

_FILE_PROBLEMS = {
    "link": "Le fichier de réglages est un lien, ou n’est pas un fichier ordinaire : Kenobi ne l’utilise pas et "
            "refuse de le remplacer. Remplace-le par un fichier ordinaire de droits 0600, puis recharge la page.",
    "open": "Le fichier de réglages est lisible par d’autres comptes, ou appartient à un autre compte : Kenobi "
            "l’ignore et refuse de l’écraser. Donne-lui les droits 0600 (chmod 600), puis recharge la page.",
    "broken": "Le fichier de réglages est illisible (JSON abîmé, ou accès refusé) : Kenobi refuse de l’écraser pour "
              "ne pas perdre tes clés. Répare-le ou renomme-le, puis recharge la page.",
    "newer": "Le fichier de réglages a été écrit par une version plus récente de Kenobi : la tienne l’ignore et refuse "
             "de l’écraser, pour ne rien en perdre. Mets Kenobi à jour, ou renomme ce fichier pour repartir de zéro, "
             "puis recharge la page.",
}


class SettingsError(ValueError):
    """Réglage refusé : le message est destiné à la personne qui règle Kenobi."""


class SettingsFileError(SettingsError):
    """Le fichier de réglages existe mais Kenobi ne le lit pas : l'écrire effacerait ce qu'il contient."""

    def __init__(self, problem, path):
        super().__init__(f"{_FILE_PROBLEMS[problem]} Fichier : {path}")
        self.problem = problem


def config_dir():
    override = os.environ.get("KENOBI_CONFIG_DIR")
    if override:
        return Path(os.path.expanduser(override))
    if os.name == "nt":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "kenobi"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "kenobi"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "kenobi"


def _clean_text(value, limit):
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", str(value or "")).strip()
    return text[:limit]


def _clean_key(value):
    key = _EDGE.sub("", str(value or ""))
    if not key:
        return ""
    if not _KEY_RE.fullmatch(key):
        raise SettingsError("Clé d’API illisible : colle-la sans espace, retour à la ligne ni caractère accentué.")
    return key


def _on_local_network(host):
    """True for a host that plain HTTP reaches without crossing the Internet: this computer, a private address (local
    network, tailnet) or a name that does not exist on the Internet (no dot, .local, .lan, .ts.net…)."""
    name = host.lower()
    if name.startswith("["):
        try:
            address = ipaddress.IPv6Address(name[1:-1])
        except ValueError:
            return False
    else:
        try:
            address = ipaddress.IPv4Address(name)
        except ValueError:
            name = name.rstrip(".")
            return bool(_LOCAL_NAME.fullmatch(name)) or name.endswith(_LOCAL_SUFFIXES)
        if str(address) != name:
            return False  # "010.0.0.1": decimal for an old Python, octal for the system
    return any(address in network for network in _LOCAL_NETWORKS)


def normalize_base_url(value, local_network=True):
    """An API address: http(s)://host[:port][/path], without credentials or parameters.

    Plain HTTP is accepted only where the key does not cross the Internet: towards this computer and its owner's
    network, which the server reaches itself. Without `local_network`, it is the rule of the page of the web version,
    which only reaches this computer (localhost, 127.0.0.1).
    """
    text = _EDGE.sub("", str(value or "")).rstrip("/")
    if not text:
        return ""
    head = re.split(r"[?#]", text, maxsplit=1)[0]
    found = _URL_RE.fullmatch(head)
    if not found or (found.group(3) and not 0 < int(found.group(3)) < 65536):
        raise SettingsError("Adresse de l’API invalide : attendu http(s)://hôte[:port]/v1.")
    if head != text or len(text) > 200:
        raise SettingsError("Adresse de l’API invalide : sans paramètres ni ancre.")
    if found.group(1).lower() == "http":
        host = found.group(2).lower()
        if not local_network and host not in _PLAIN_HTTP_HOSTS:
            raise SettingsError("Adresse de l’API invalide : le HTTP simple n’est accepté que vers cet ordinateur "
                                "(localhost ou 127.0.0.1) ; pour un autre hôte, utilise https://.")
        if local_network and not _on_local_network(host):
            raise SettingsError("Adresse de l’API invalide : le HTTP simple n’est accepté que vers cet ordinateur "
                                "ou ton réseau local ; pour un service d’Internet, utilise https://.")
    return text


def _defaults():
    return {
        "version": VERSION,
        "learner": {"name": "", "about": ""},
        "ai": {"provider": "", "baseUrl": "", "model": "", "apiKey": "", "reasoning": "none"},
        "voice": {
            "engine": "local",
            "local": {"voice": LOCAL_VOICES[0]},
            "mistral": {"apiKey": "", "voice": MISTRAL_VOICES[0][0]},
            "elevenlabs": {"apiKey": "", "voice": "", "voiceName": "", "model": ELEVENLABS_MODEL},
            "swissNumbers": False,
            "fillers": True,
        },
    }


def _merge(base, extra):
    for key, value in (extra or {}).items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            _merge(base[key], value)
        elif key in base and type(value) is type(base[key]):  # isinstance() would take True for a number
            base[key] = value
    return base


class Settings:
    """Lecture, validation et écriture des réglages ; rien d'autre ne touche au fichier."""

    # The server reaches its owner's network over plain HTTP (see normalize_base_url).
    local_network = True

    def __init__(self, directory=None):
        self.directory = Path(directory) if directory else config_dir()
        self.path = self.directory / "settings.json"

    # Fichier

    def load(self):
        return self._read()[0]

    def _read(self):
        """Les réglages, et ce qui cloche avec le fichier : '' (absent, ou lu), 'link', 'open', 'broken' ou 'newer'.

        Un fichier avec un défaut est ignoré (valeurs par défaut) : un fichier que d'autres comptes peuvent lire, ou
        un lien, n'est pas un coffre. Mais il n'est pas absent : `save` ne l'écrase pas.
        """
        data = _defaults()
        with _lock:
            try:
                info = os.lstat(self.path)
            except (FileNotFoundError, NotADirectoryError):
                return data, ""
            except OSError:
                return data, "broken"
            if not stat.S_ISREG(info.st_mode):
                return data, "link"
            if os.name != "nt" and (info.st_uid != os.getuid() or info.st_mode & 0o077):
                return data, "open"
            try:
                stored = json.loads(self.path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return data, "broken"
        if not isinstance(stored, dict):
            return data, "broken"
        version = stored.get("version")
        if isinstance(version, (int, float)) and version > VERSION:
            return data, "newer"  # saving would drop what this version does not know
        _merge(data, stored)
        data["version"] = VERSION  # an older file is read as it is, and saved in this format
        return data, ""

    def lost_keys(self):
        """The saved keys that cannot be read because the settings file is ignored (`load`): all of them, even if it may
        hold none. It is the only sign, on the page, that the settings are ignored; saving then says what to do."""
        if not getattr(self, "path", None) or not self._read()[1]:
            return []
        return list(KEY_SLOTS)

    def save(self, data):
        payload = (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        with _lock:
            problem = self._read()[1]
            if problem:
                raise SettingsFileError(problem, self.path)
            # A folder that is already there keeps its mode: with KENOBI_CONFIG_DIR it may be anyone's, a home or /tmp.
            self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            atomic_write(self.path, payload, 0o600)

    # Modèle d'IA

    def ai(self, data=None, allow_env=True):
        """Réglage du modèle prêt à l'emploi : la clé enregistrée, sinon celle de l'environnement (`allow_env`)."""
        ai = (data or self.load())["ai"]
        preset = PROVIDER_IDS.get(ai["provider"])
        if not preset:
            return {"provider": "", "label": "", "kind": "openai", "baseUrl": "", "model": "", "apiKey": "",
                    "keySource": "", "reasoning": "none", "configured": False, "keyless": False}
        key, source = ai["apiKey"], "saved" if ai["apiKey"] else ""
        if not key and allow_env and preset.get("env") and os.environ.get(preset["env"]):
            key, source = os.environ[preset["env"]].strip(), "env"
        base = (ai["baseUrl"] or preset["baseUrl"]) if preset.get("editableUrl") else preset["baseUrl"]
        keyless = bool(preset.get("keyless") or preset.get("keyOptional"))
        return {
            "provider": preset["id"], "label": preset["label"], "kind": preset["kind"], "baseUrl": base or "",
            "model": ai["model"], "apiKey": key, "keySource": source, "reasoning": ai["reasoning"],
            "keyless": keyless,
            "configured": bool(base and ai["model"] and (key or keyless)),
        }

    def _update_ai(self, current, patch):
        provider = str(patch.get("provider", current["provider"]) or "")
        if provider and provider not in PROVIDER_IDS:
            raise SettingsError("Fournisseur inconnu.")
        preset = PROVIDER_IDS.get(provider, {})
        if preset.get("editableUrl"):
            # Un autre fournisseur sans adresse donnée reprend la sienne, pas celle de l'ancien.
            kept = current["baseUrl"] if provider == current["provider"] else ""
            base = normalize_base_url(patch.get("baseUrl", kept), self.local_network) or preset.get("baseUrl", "")
        else:
            base = preset.get("baseUrl", "")
        previous_base = current["baseUrl"] or PROVIDER_IDS.get(current["provider"], {}).get("baseUrl", "")
        key = current["apiKey"]
        if provider != current["provider"] or base != previous_base:
            key = ""
        if patch.get("clearKey"):
            key = ""
        if patch.get("apiKey"):
            key = _clean_key(patch["apiKey"])
        model = str(patch.get("model", current["model"]) or "").strip()
        if provider != current["provider"] and "model" not in patch:
            model = ""
        if model and not _MODEL_RE.fullmatch(model):
            raise SettingsError("Nom de modèle invalide.")
        reasoning = str(patch.get("reasoning", current["reasoning"]) or "none")
        if reasoning not in REASONING:
            raise SettingsError("Réglage de raisonnement inconnu.")
        current.update(provider=provider, baseUrl=base if preset.get("editableUrl") else "", model=model,
                       apiKey=key, reasoning=reasoning)

    # Voix

    def voice(self, data=None, allow_env=True):
        """Réglage de la voix prêt à l'emploi. Voxtral peut reprendre la clé Mistral du modèle : même service.

        Les clés de l'environnement ne servent que si `allow_env`.
        """
        data = data or self.load()
        voice = data["voice"]
        engine = voice["engine"] if voice["engine"] in VOICE_ENGINES else "local"
        mistral_key = voice["mistral"]["apiKey"]
        if not mistral_key:
            ai = self.ai(data)
            if ai["provider"] == "mistral" and ai["apiKey"] and (allow_env or ai.get("keySource") != "env"):
                mistral_key = ai["apiKey"]
            elif allow_env and os.environ.get("MISTRAL_API_KEY"):
                mistral_key = os.environ["MISTRAL_API_KEY"].strip()
        eleven_key = voice["elevenlabs"]["apiKey"]
        if not eleven_key and allow_env:
            eleven_key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
        return {
            "engine": engine,
            "local": {"voice": voice["local"]["voice"] if voice["local"]["voice"] in LOCAL_VOICES else LOCAL_VOICES[0]},
            "mistral": {"apiKey": mistral_key, "voice": voice["mistral"]["voice"] or MISTRAL_VOICES[0][0]},
            "elevenlabs": {"apiKey": eleven_key, "voice": voice["elevenlabs"]["voice"],
                           "model": voice["elevenlabs"]["model"] or ELEVENLABS_MODEL},
            "swissNumbers": bool(voice["swissNumbers"]),
            "fillers": bool(voice["fillers"]),
        }

    def _update_voice(self, current, patch):
        engine = str(patch.get("engine", current["engine"]) or "local")
        if engine not in VOICE_ENGINES:
            raise SettingsError("Moteur de voix inconnu.")
        current["engine"] = engine
        for flag in ("swissNumbers", "fillers"):
            if flag in patch:
                current[flag] = bool(patch[flag])
        local = patch.get("local") if isinstance(patch.get("local"), dict) else {}
        if "voice" in local:
            if local["voice"] not in LOCAL_VOICES:
                raise SettingsError("Voix locale inconnue.")
            current["local"]["voice"] = local["voice"]
        for name in ("mistral", "elevenlabs"):
            part = patch.get(name) if isinstance(patch.get(name), dict) else {}
            if part.get("clearKey"):
                current[name]["apiKey"] = ""
            if part.get("apiKey"):
                current[name]["apiKey"] = _clean_key(part["apiKey"])
            if "voice" in part:
                voice = str(part["voice"] or "").strip()
                if voice and not _VOICE_RE.fullmatch(voice):
                    raise SettingsError("Identifiant de voix invalide.")
                current[name]["voice"] = voice
        eleven = patch.get("elevenlabs") if isinstance(patch.get("elevenlabs"), dict) else {}
        if "voiceName" in eleven:
            current["elevenlabs"]["voiceName"] = _clean_text(eleven["voiceName"], 60)
        if "model" in eleven:
            model = str(eleven["model"] or "").strip() or ELEVENLABS_MODEL
            if not _MODEL_RE.fullmatch(model):
                raise SettingsError("Modèle ElevenLabs invalide.")
            current["elevenlabs"]["model"] = model

    # Mise à jour et vue publique

    def update(self, patch):
        if not isinstance(patch, dict):
            raise SettingsError("Réglages illisibles.")
        with _lock:
            data = self.load()
            learner = patch.get("learner")
            if isinstance(learner, dict):
                if "name" in learner:
                    data["learner"]["name"] = _clean_text(learner["name"], 40)
                if "about" in learner:
                    data["learner"]["about"] = _clean_text(learner["about"], 600)
            if isinstance(patch.get("ai"), dict):
                self._update_ai(data["ai"], patch["ai"])
            if isinstance(patch.get("voice"), dict):
                self._update_voice(data["voice"], patch["voice"])
            self.save(data)
        return data

    def public(self, data=None):
        """Ce que le navigateur peut voir : jamais une clé, seulement sa présence."""
        data = data or self.load()
        ai = self.ai(data)
        voice = self.voice(data)
        stored = data["voice"]
        return {
            "keyLost": self.lost_keys(),
            "learner": dict(data["learner"]),
            "ai": {
                "provider": ai["provider"], "label": ai["label"], "baseUrl": ai["baseUrl"], "model": ai["model"],
                "reasoning": ai["reasoning"], "hasKey": bool(ai["apiKey"]), "keySource": ai["keySource"],
                "configured": ai["configured"],
            },
            "voice": {
                "engine": voice["engine"],
                "local": voice["local"],
                "mistral": {"hasKey": bool(voice["mistral"]["apiKey"]), "ownKey": bool(stored["mistral"]["apiKey"]),
                            "voice": voice["mistral"]["voice"]},
                "elevenlabs": {"hasKey": bool(voice["elevenlabs"]["apiKey"]), "voice": voice["elevenlabs"]["voice"],
                               "voiceName": stored["elevenlabs"]["voiceName"], "model": voice["elevenlabs"]["model"]},
                "swissNumbers": voice["swissNumbers"],
                "fillers": voice["fillers"],
            },
            "providers": [
                {"id": item["id"], "label": item["label"], "baseUrl": item["baseUrl"], "keyUrl": item.get("keyUrl", ""),
                 "keyless": bool(item.get("keyless")), "keyOptional": bool(item.get("keyOptional")),
                 "editableUrl": bool(item.get("editableUrl")),
                 "envKey": bool(item.get("env") and os.environ.get(item["env"]))}
                for item in PROVIDERS
            ],
            "mistralVoices": [{"id": voice_id, "label": label} for voice_id, label in MISTRAL_VOICES],
            "localVoices": [{"id": "pierre", "label": "Pierre"}, {"id": "jessica", "label": "Jessica"}],
        }

    def learner_name(self, data=None):
        return (data or self.load())["learner"]["name"]
