#!/usr/bin/env python3
"""Kenobi voice bridge: Whisper to hear and Piper to speak, on this computer, for Kenobi in the browser.

Downloaded from Kenobi as kenobi-voice.py, then started with `python3 kenobi-voice.py` (`py kenobi-voice.py` on
Windows). One file, three roles:

- install (first start, or --installer): the virtual environment, pinned packages, models and manifest.json of
  scripts/installer_voix.py, in the folder voice.py uses: either one reuses the other's installation;
- server (default): a subset of the OpenAI audio API on 127.0.0.1:8196, standard library only;
- worker (--worker): started by the server with the voice's own Python; Piper and faster-whisper behind JSON lines
  on stdin and stdout, as voice_worker.py.

Security: loopback only, Host header checked (DNS rebinding), bearer token on the /v1/ routes, CORS for Kenobi's
pages only. The token is never shown: Kenobi's page gets it for a one-time code (POST /pair). Audio and text are
never logged nor kept. Python 3.8 or later (3.10 or later to install).
"""
import argparse
import collections
import contextlib
import errno
import hashlib
import hmac
import io
import json
import os
import platform
import queue
import re
import secrets
import shutil
import signal
import socket
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.request
import wave
import webbrowser
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

WINDOWS = os.name == "nt"
APP = "kenobi-voice"
VERSION = "1.1.0"
PROTOCOL = 2  # 2: the page gives a one-time code for the token (POST /pair); before, the link and the window held it
# Set by Kenobi when the bridge is downloaded: the address of the app's page, path included
# (https://example.github.io/kenobi/), or a bare origin (http://127.0.0.1:8192).
EMBEDDED_KENOBI_URL = ""
HOST = "127.0.0.1"
DEFAULT_PORT = 8196
SPARE_PORTS = range(8197, 8200)
DEFAULT_ORIGINS = ("http://127.0.0.1:8192", "http://localhost:8192")
TOKEN_RE = re.compile(r"[0-9a-f]{48}")
CODE_SIGNS = "ACDEFGHJKMNPQRTVWXY23456789"  # one-time codes, sometimes typed by hand: no sign that looks like another
CODE_LENGTH = 8
CODE_TRIES = 5  # wrong codes before those in force are dropped
LINK_SECONDS = 120  # life of the code in the link that opens Kenobi, as in terminal_bridge.py
ORIGIN_RE = re.compile(r"https?://(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d{1,5})?", re.IGNORECASE)
PAGE_PATH_RE = re.compile(r"(?:/[A-Za-z0-9._~%!$&'()*+,;=:@/-]*)?")
OS_LABELS = {"Darwin": "macOS", "Windows": "Windows", "Linux": "Linux"}

# Installation: scripts/installer_voix.py reads all this here.
PACKAGES = ("piper-tts==1.8.0", "faster-whisper==1.2.1", "av==15.1.0", "huggingface-hub==1.33.0")
FIRST_PYTHON, LAST_PYTHON = (3, 10), (3, 14)  # the versions of Python these packages are published for
# SHA-256 of their wheels for these Pythons, on Linux (x86-64, ARM), macOS and Windows (x86-64), read from PyPI's JSON
# API on 2026-12-31. pip refuses any other file (--require-hashes).
PACKAGE_HASHES = {
    "piper-tts==1.8.0": (
        "25b4d3f31ff70c8fa7151908e00aaa5650cbdf16bca8fcf21299f3941b89a7d3",
        "33e7425933e9290fe651ae127916ed1ca6104cfa3d94e9049295dd3a5c449382",
        "3f60c1917de6d8e8033f395878ad3f88f6dfee88a8b05f98971a275f76a38484",
        "5da9bfdb05dfe15da3536859d422e605483ffa6d2b3ec2c5b9593bae6b5aa6a4",
        "98c7dd791b2be0f8732e5c9cefd86c54200ac0360e43c643c937bf18ac0e941a",
    ),
    "faster-whisper==1.2.1": (
        "79a66ad50688c0b794dd501dc340a736992a6342f7f95e5811be60b5224a26a7",
    ),
    "av==15.1.0": (
        "11326f197e7001c4ca53a83b2dbc67fd39ddff8cdf62ce6be3b22d9f3f9338bd",
        "26426163d96fc3bde9a015ba4d60da09ef848d9284fe79b4ca5e60965a008fc5",
        "2b9623ae848625c59213b610c8665817924f913580c7c5c91e0dc18936deb00d",
        "2f77853c3119c59d1bff4214ccbe46e3133eccff85ed96adee51c68684443f4e",
        "37839d4fa1407f047af82560dfc0f94d8d6266071eff49e1cbe16c4483054621",
        "40c5df37f4c354ab8190c6fd68dab7881d112f527906f64ca73da4c252a58cee",
        "57b99544d91121b8bea570e4ddf61700f679a6b677c1f37966bc1a22e1d4cd5c",
        "57cc7a733a7e7d7a153682f35c9cf5d01e8269367b049c954779de36fc3d0b10",
        "5dd73c6447947edcb82e5fecf96e1f146aeda0f169c7ad4c54df4d9f66f63fde",
        "659f9d6145fb2c58e8b31907283b6ba876570f5dd6e7e890d74c09614c436c8e",
        "729179cd8622815e8b6f6854d13a806fe710576e08895c77e5e4ad254609de9a",
        "7d7804a44c8048bb4b014a99353dd124663a12cd1d4613ba2bd3b457c3b1d539",
        "86226d2474c80c3393fa07a9c366106029ae500716098b72b3ec3f67205524c3",
        "92f524541ce74b8a12491d8934164a5c57e983da24826547c212f60123de400b",
        "9c7131494a3a318612b4ee4db98fe5bc50eb705f6b6536127c7ab776c524fd8b",
        "a77b75bdb6899a64302ff923a5246e0747b3f0a3ecee7d61118db407a22c3f53",
        "a81cd515934a5d51290aa66b059b7ed29c4a212e704f3c5e99e32877ff1c312c",
        "aa4bf12bdce20edc2a3b13a2776c474c5ab63e1817d53793714504476eeba82e",
        "af455ce65ada3d361f80c90c810d9bced4db5655ab9aa513024d6c71c5c476d5",
        "b785948762a8d45fc58fc24a20251496829ace1817e9a7a508a348d6de2182c3",
        "c0bc4471c156a0a1c70a607502434f477bc8dfe085eef905e55b4b0d66bcd3a5",
        "c8ef597087db560514617143532b1fafc4825ebb2dda9a22418f548b113a0cc7",
        "cf067b66cee2248220b29df33b60eb4840d9e7b9b75545d6b922f9c41d88c4ee",
        "d5921aa45f4c1f8c1a8d8185eb347e02aa4c3071278a2e2dd56368d54433d643",
        "e30c9a6fd9734784941384a2e25fad3c22881a7682f378914676aa7e795acdb7",
    ),
    "huggingface-hub==1.33.0": (
        "04e434b06e100eddbce9a6e817d72693a7884b10a79bd67ab48080d5c07eb899",
    ),
}
# The same for all they need in turn. With Python 3.13 on Linux, these are the versions tried together on 2026-11-12;
# onnxruntime 1.23.2 is the last one for macOS 13 and for Macs with an Intel chip. To renew them all:
# `uv pip compile --universal --generate-hashes`, then keep the wheels of these Pythons and systems.
DEPENDENCY_HASHES = {
    "anyio==4.16.0": (
        "c66ae634e0b8228396b801741beb3294326d4b6102f7bba4041c0dfb58c29026",
    ),
    "certifi==2026.10.23": (
        "e9b54de76e530bb6cf0ccd036787103acb58fd42ba930ea8bf948ddbaa2f61d1",
    ),
    "click==8.5.1": (
        "8bb5376d2006950386f8c6427613334a2acadc5f559cb80e638d00b4df957e37",
    ),
    "colorama==0.4.6 ; sys_platform == 'win32'": (
        "4f1d9991f5acc0ca119f9d443620b77f9d6b33703e51011c16baf57afb285fc6",
    ),
    "coloredlogs==15.0.2 ; python_version < '3.11' or (sys_platform == 'darwin' and python_version < '3.14')": (
        "1b36ffc4103ce4ff3ad35c4d442b5d536f9352663eaf3e84756bb2f3470a9afb",
    ),
    "ctranslate2==4.9.0": (
        "0f8bb74a0268f08adfaf01ed74209949a344f01f86713421f12810b99e7d46c9",
        "159afd25eca6720b14cb87a6a45f745091510ae00454ed1207e0fe08260e4cdf",
        "1f1c344d26368f8dc2d4b46a6d9a7115fa6308124b82de64dcaa6f6907b1e97a",
        "239e704b0c4de0450f2eafaece45569a9f2c097e4ae382b5deb9de339a869c25",
        "2eb36861ed233e830eef47c1cdcbc1ae7f9c72d38b835a401a8a7aec5590c296",
        "36ec6213ec7ff7609229db0a35f7b2403a66e1b5e1bd4c606f51e4e3ea56c330",
        "3b258e28e5a37177ace32939238100aa3ea6c8e916704266e98c475741120169",
        "5d9b3edd73ba665f16a19cd3a498ce74fbfb6204bc0ac321f00f2600a41e8810",
        "78a0a59721031193e52732b1e565bfaee7c22ec0d1c48d40e9ed4bc7341a843e",
        "7dd5e790e1343aeb4ee0156551e60bb04f2c1a38bfdb3d187c9483da4ad9c4e3",
        "851f5fdb37b99203a2e875a89c55ee424d87303a7ae79ade090875b4c0c0bf64",
        "9cb2363ff54810a3a38d0579fe2818138ba8d605215906e9e68022cfe5b663eb",
        "a2488042f823647050f1e55bb598da8326e14a691a14661f555624b3b2e51fac",
        "a7067415c9ecacc3cf80e5200742392bc804aaefaf39e480815d73fd42a5c337",
        "a81306ee947ff9e8fdffd016c9131801c56472a89c50161a00dc802bd55d47b9",
        "a8c74d2c77ff23560b29dad4ebbf61b1bc5e19da40b69e60edf14cc582d75926",
        "b31ef0802cd25c15321813f4bc3b83b822c5660acfed437c25e47b04eea3c08e",
        "b571791dcf69ad763ccc3a4c337806042b019321c196840a645c38eef2875c27",
        "b7b5a4626508258991e0c5bec4d172cf72f194ad10193cddaf4f0c43d8fd26a3",
        "c749bdd14f91994f92ff455969a5a7daff85f72ba7240187357aa262e75346e3",
        "ca2cc29f5d561e231c15e9e97b13dcbd1913d6615b727fafa1eeffcb0c1f242a",
        "d009840a95a5ced75563da030d1aa79dba85c7f280a658e518d575aed40ef095",
        "d84fcbbe7d0d1344a9479d157269d6c284e3e9befd827755076ce9c3b7614bd2",
        "ea9e15a05f0fe2fe33ed7ed79350e96043112f85299d56393134655166911ad3",
        "ee930e984679ad16c5fb7bc8da2eaca8c269f86d02cb9eeec087baa1837b5bd2",
    ),
    "exceptiongroup==1.3.2 ; python_version < '3.11'": (
        "41c6a70dfec22050d3d8b43386b059a4dc0bca3f3d40a40971cb206fff1785af",
    ),
    "filelock==4.1.0 ; python_version < '3.11'": (
        "2ce9818e3e2d8f284c1a964414447ef148d42a5fd5e2a477a7118e574b293ec1",
    ),
    "filelock==4.2.10 ; python_version >= '3.11'": (
        "9479aaeb4db20b5a53e3da28493edd24720b66b8a0b84030aa56ccdf243d6857",
    ),
    "flatbuffers==25.12.19": (
        "7634f50c427838bb021c2d66a3d1168e9d199b0607e6329399f04846d42e20b4",
    ),
    "fsspec==2026.9.0": (
        "8dd6e646e99ea382bd85f97a45e6b526a442d79423a7dc673f1e2756d05fcb5f",
    ),
    "h11==0.16.0": (
        "63cf8bbe7522de3bf65932fda1d9c2772064ffb3dae62d55932da54b31cb6c86",
    ),
    "hf-xet==1.8.0": (
        "29dab7c904cd1914a0439c6e1306c12c7497c8bd32290fbe563ebf51ca4b6d6d",
        "3e8934784425781f0f779b91044df441f3a7af4dab47375d7e3aeaecbb8eecb4",
        "8800e3444770f2c630b361bc6d5c6ebb770b7830646cf632fbb79d0e5bbc9e7f",
        "92188598dedc1e1f5609bd718d4db8687a6c89915553912571e2f587892eecec",
        "e00d8f60170cd3dd55d98306e41dbaf28b27ff1bcfefbfa84279d197221be83e",
    ),
    "httpcore==1.0.9": (
        "2d400746a40668fc9dec9810239072b40b4484b640a8c38fd654a024c7a1bf55",
    ),
    "httpx==0.28.1": (
        "d909fcccc110f8c7faf814ca82a9a4d816bc5a6dbfea25d6591d6985b8ba59ad",
    ),
    "humanfriendly==10.1 ; python_version < '3.11' or (sys_platform == 'darwin' and python_version < '3.14')": (
        "4b81ab6caae69668d04ba85f5446bf193a96e98ecc585ed211043892e912ac87",
    ),
    "idna==3.20": (
        "ab7ae7122974553370f0bdb919e1a960b2cd1bc1ef0276416d896db81c14582c",
    ),
    "mpmath==1.3.0 ; python_version < '3.11' or (sys_platform == 'darwin' and python_version < '3.14')": (
        "a0b2b9fe80bbcd81a6647ff13108738cfb482d481d826cc0e02f5b35e5c88d2c",
    ),
    "numpy==2.2.6 ; python_version < '3.11'": (
        "37e990a01ae6ec7fe7fa1c26c55ecb672dd98b19c3d0e1d1f326fa13cb38d163",
        "5a6429d4be8ca66d889b7cf70f536a397dc45ba6faeb5f8c5427935d9592e9cf",
        "8e41fd67c52b86603a91c1a505ebaef50b3314de0213461c7a6e99c9a3beff90",
        "b412caa66f72040e6d268491a59f2c43bf03eb6c96dd8f0307829feb7fa2b6fb",
        "efd28d4e9cd7d7a8d39074a4d44c63eda73401580c5c76acda2ce969e0a38e83",
        "f0fd6321b839904e15c46e0d257fdd101dd7f530fe03fd6359c1ea63738703f3",
        "fc7b73d02efb0e18c000e9ad8b83480dfcd5dfd11065997ed4c6747470ae8915",
    ),
    "numpy==2.4.6 ; python_version == '3.11'": (
        "0280e0356c0829a18d9de1cb7eee50ec22ca639878d7240307ca0943d73cd2c4",
        "0ab0a9c4ffb1a6d95ef519fe4247dba8eb6b18ad93999f76b7f657039acabd47",
        "110f8b71aacb688ec69062bb7f6938a0f8acb01b7c1c4beb453c65b6d234584d",
        "1e254a00cdf42b1e4d5b3d68d33af63268d41340d8885df2ab6470f2e1500147",
        "4cfe66903cc32a9921a6733d96b19bb6abf310397581bbad89c228f5abaf0ee8",
        "8155154c7c691289fe18f510b5d4657c68c67989f293f0535a91360392ff6538",
        "89cd468399cfd2504718f0ba50e410dca55a170b61a02ad92bb18c8a65186e93",
    ),
    "numpy==2.5.4 ; python_version >= '3.12'": (
        "1c2e71b04c6cad90026e544501bbe0ab9290fa8a4d845e7e8c0d124fb429c988",
        "2377da2dd3ba2c1200956acbab2a358c83b8e1f8531191672d1cd6ad83250d53",
        "2c2c4afffdeb7920e445028dd71eb932cac3e704792e964bc2a232426d4f1255",
        "2ca144f15135b6212a5c47b1e2aeca6e412f102f95a2d5d88d8aec77eb255de3",
        "4054173604cd8658796053f1f3bc0befb68ec1c0762c57fdad61e199256a8617",
        "6d6a71b9d9a97c03633aa12565ef2825ffa036cc1d99cfd50dacf0f128af4fe2",
        "6ffa07666f8da0eef81d149934a626d0d95fbd6838432a33e66245423a9062c0",
        "7415db95818b39ec475a5eea54d9e3b6bc83e3912158e46da3438cdce399804d",
        "8b4d2fd2d34e5f8c9235ee787de5631a37a28402b15cb80814df973d2be54129",
        "956555e0603a4d38019ae6925711cb9dc43195c076a928accf7ea5d50bddfe53",
        "9cb18a327b49c5c337f972b03682f6a49855525faaf3c0d3e9c96cd0fd8880a8",
        "a7b1b6353e36a7e50de2973a38d705c88ee93adcf120673cee7f45a4a3fa223a",
        "aec3fc4b32ff82421274f5d205c559c51c840c8df66a78efd7f3612dd005a26a",
        "b11e8fda06a7d69f15ebf542660b74466c2e51094800c1fb794f47ad4faeef17",
        "c6342f54c67093cae5c0227eb0eb772fdb79f2a2c37a6eb278b9909ee06aa356",
        "c668b2f0d651605b58892644b0e302c7157f7159544227758c896982ef384b18",
        "d549420b8858885cea8838a727842249218b9c1da24dd517e25c9c7a948310a3",
        "d8200f16437b289a5bb927c6e184eccc3e8389bc0070fea4cd5b9e13c1757959",
        "fbde6962867ee75b48b0ee29b2b9372ec5d617799dbaf38e82dc0596f2f7738a",
        "fe4d21ab149f15e4e6043dfb0de87e6e5f34ac176cde83060e9802981fca2ac2",
        "ffa6ce09a1c6a08e9667dd9c97aa0b14184e8d18f2a14b78b2a2328c9147f076",
    ),
    "onnxruntime==1.23.2 ; python_version < '3.11' or (sys_platform == 'darwin' and python_version < '3.14')": (
        "0be6a37a45e6719db5120e9986fcd30ea205ac8103fd1fb74b6c33348327a0cc",
        "162f4ca894ec3de1a6fd53589e511e06ecdc3ff646849b62a9da7489dee9ce95",
        "218295a8acae83905f6f1aed8cacb8e3eb3bd7513a13fe4ba3b2664a19fc4a6b",
        "2ff531ad8496281b4297f32b83b01cdd719617e2351ffe0dba5684fb283afa1f",
        "4ca88747e708e5c67337b0f65eed4b7d0dd70d22ac332038c9fc4635760018f7",
        "6f91d2c9b0965e86827a5ba01531d5b669770b01775b23199565d6c1f136616c",
        "87d8b6eaf0fbeb6835a60a4265fde7a3b60157cf1b2764773ac47237b4d48612",
        "8f7d1fe034090a1e371b7f3ca9d3ccae2fabae8c1d8844fb7371d1ea38e8e8d2",
        "a7730122afe186a784660f6ec5807138bf9d792fa1df76556b27307ea9ebcbe3",
        "b28740f4ecef1738ea8f807461dd541b8287d5650b5be33bca7b474e3cbd1f36",
        "b8f029a6b98d3cf5be564d52802bb50a8489ab73409fa9db0bf583eabb7c2321",
    ),
    "onnxruntime==1.31.1 ; python_version >= '3.14' or (python_version >= '3.11' and sys_platform != 'darwin')": (
        "0558f29d5f6ac09957390c9c5495931485ee8ae7f0ce781ccee86a0ae5c2348b",
        "0a3998e18cb667ef54287556bd62291a788ed235723dd90c83b2294b24e71d81",
        "0b9a492176886992e0e875f06bc0367e333f5fff11711a2d642e18b02f3009cc",
        "1f3dea47f2f0e5117c2404cea7d21fd253ae7836a3bf167a501cdfbb2600d536",
        "5752bd508126ae7c49894d3b9d2e83f0c3d487319246d04c444b393308d7ad7f",
        "74a6a52994616c4d18b33db1e13c226333a70a6ba07480a5cab9c2a50dff1430",
        "8536ac43682caa7492c46d6cfd4c3c8db288dcf0619508431a22170b670ee1d0",
        "ae8a9a351efda685cc59a66226cdefaa37a126c1d66872ca23a2de9425326130",
        "c20d7f15d84427db070b163f78c2c7146cc93edd6113fa7327671259a24184fe",
        "c3d91b5de31e2fc82d71bd65b2b22bddee8b49057a3a36338e9a868e0ea90c05",
        "c878686b75cade1ed59131aa018ab004b1e64368b0d54041912450b9642cf04f",
        "da05378364c44d4407e463982d2bf8d5e4cfea873283757e48beeb41df97b7f3",
        "dcaedc50333876f3829ab966b242147f0e548229e29c36fe44622ecf748c25ee",
    ),
    "packaging==26.3": (
        "d7193f7c8e4e93f444fde0262bf90af30e16fa0ad0ad44cb553c87339b23cd1c",
    ),
    "pathvalidate==3.3.1": (
        "5263baab691f8e1af96092fa5137ee17df5bdfbd6cff1fcac4d6ef4bc2e1735f",
    ),
    "protobuf==7.36.2": (
        "89f23aa53c24553a2416fd4fd1ec06f74fa42b14b546d8883128813f775bbfd2",
        "a300819d441e078a5608c0d3c709796bb548136058fda017ae51d425b44fd353",
        "bdb3a345d48db958e6ce1f18e508beb0cc981d64f24088427549c866cd039f1e",
        "cbc70b17ee27e28894c7fee8bb04be1abead49e936bc70eb60052531eee2079e",
        "e11e1f0180583a2af89db6a2ecd9e8dc40aa6d2988ca175bfd0e6d12ea72d74e",
    ),
    "pyreadline3==3.8.1 ; python_version < '3.11' and sys_platform == 'win32'": (
        "8e4b947d5f86610bfaa3591201de65116a4576cdb6d7384f34bf004ab1994009",
    ),
    "pyyaml==6.0.3": (
        "02ea2dfa234451bbb8772601d7b8e426c2bfa197136796224e50e35a78777956",
        "0f29edc409a6392443abf94b9cf89ce99889a1dd5376d94316ae5145dfedd5d6",
        "10892704fc220243f5305762e276552a0395f7beb4dbf9b14ec8fd43b57f126c",
        "214ed4befebe12df36bcc8bc2b64b396ca31be9304b8f59e25c11cf94a4c033b",
        "2283a07e2c21a2aa78d9c4442724ec1eb15f5e42a723b99cb3d822d48f5f7ad1",
        "34d5fcd24b8445fadc33f9cf348c1047101756fd760b4dacb5c3e99755703310",
        "44edc647873928551a01e7a563d7452ccdebee747728c1080d881d68af7b997e",
        "4a2e8cebe2ff6ab7d1050ecd59c25d4c8bd7e6f400f5f82b96557ac0abafd0ac",
        "501a031947e3a9025ed4405a168e6ef5ae3126c59f90ce0cd6f2bfc477be31b7",
        "5fcd34e47f6e0b794d17de1b4ff496c00986e1c83f7ab2fb8fcfe9616ff7477b",
        "652cb6edd41e718550aad172851962662ff2681490a8a711af6a4d288dd96824",
        "79005a0d97d5ddabfeeea4cf676af11e647e41d81c9a7722a193022accdb6b7c",
        "7f047e29dcae44602496db43be01ad42fc6f1cc0d8cd6c83d342306c32270196",
        "8d1fab6bb153a416f9aeb4b8763bc0f22a5586065f86f7664fc23339fc1c1fac",
        "8da9669d359f02c0b91ccc01cac4a67f16afec0dac22c2ad09f46bee0697eba8",
        "9149cad251584d5fb4981be1ecde53a1ca46c891a79788c0df828d2f166bda28",
        "9c7708761fccb9397fe64bbc0395abcae8c4bf7b0eac081e12b809bf47700d0b",
        "9f3bfb4965eb874431221a3ff3fdcddc7e74e3b07799e0e84ca4a0f867d449bf",
        "b30236e45cf30d2b8e7b3e85881719e98507abed1011bf463a8fa23e9c3e98a8",
        "b8bb0864c5a28024fac8a632c443c87c5aa6f215c0b126c449ae1a150412f31d",
        "ba1cc08a7ccde2d2ec775841541641e4548226580ab850948cbfda66a1befcdc",
        "bdb2c67c6c1390b63c6ff89f210c8fd09d9a1217a465701eac7316313c915e4c",
        "c458b6d084f9b935061bc36216e8a69a7e293a2f1e68bf956dcd9e6cbcd143f5",
        "ee2922902c45ae8ccada2c5b501ab86c36525b883eff4255313a253a3160861c",
        "fc09d0aa354569bc501d4e787133afc08552722d3ab34836a80547331bb5d4a0",
    ),
    "sympy==1.14.0 ; python_version < '3.11' or (sys_platform == 'darwin' and python_version < '3.14')": (
        "e091cc3e99d2141a0ba2847328f5479b05d94a6635cb96148ccb3f34671bd8f5",
    ),
    "tokenizers==0.23.3": (
        "1f0823bb00c5fdc98e487354d54dd55a03848d61a1a0bf29a68c77f24f3b26c3",
        "376851d22bcf9d650a5c3090bb83e6cf9e895fbf0595369fa4cd43c1f69b5f87",
        "68649e97d5b43c44c031d8d848874a6eecae8f8fe40ea989aa777a5a83aca716",
        "9d2b5c97daf61688c2ad1803ca851800feaba50fb68d5821779e9ea5880d968c",
        "ec82e80e65a862275b97c3d90b7a523df8d9519ee48aeb4e9625b2cc909274e0",
    ),
    "tomli==2.5.0 ; python_version < '3.11'": (
        "32a7b79ac57a2e83670ce329ccf675798bc5a2094783a63676866b70503f2e2b",
    ),
    "tqdm==4.70.1": (
        "c293e525e6fef9c20e8728fd4612df02a0aa31bb5fe91ecd93e123b1b7bffa73",
    ),
    "typing-extensions==4.16.0": (
        "481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8",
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
DEFAULT_WHISPER = "small"
SMOKE_SENTENCE = "Bonjour, je suis Kenobi, ton tuteur."  # said and heard again at the end of the installation
SPEAKERS = ("pierre", "jessica")
# Approximate download sizes in MB, shown before installing.
PACKAGES_MB = 500
VOICE_MB = 77
WHISPER_MB = {"base": 145, "small": 484, "medium": 1530, "large-v3-turbo": 1620}
HEARTBEAT_SECONDS = 30
DOWNLOAD_SECONDS = 3600  # for one file, as for each command of the installation

# HTTP API (audio limits as in voice.py).
MAX_AUDIO = 8 * 1024 * 1024
MAX_SECONDS = 60
MAX_TEXT = 4000
MAX_PROMPT = 400
MAX_BODY = MAX_AUDIO + 256 * 1024
MAX_JSON = 64 * 1024
MAX_PARTS = 16
DRAIN_LIMIT = 32 * 1024 * 1024
MAX_CONNECTIONS = 32  # at the same time: a page opens a few
SOCKET_SECONDS = 30  # without a byte
HEAD_SECONDS = 10  # for the whole head of a request, its whole body, then a body that nobody reads
BODY_SECONDS = 60
DRAIN_SECONDS = 10
LANGUAGE_RE = re.compile(r"[a-z]{2,3}")
BOUNDARY_RE = re.compile(r'(?:^|;)\s*boundary\s*=\s*(?:"([^"]{1,70})"|([^\s;"]{1,70}))', re.IGNORECASE)
MODELS = ("whisper", "piper")

# Worker process, as in voice.py: started on the first request, stopped after 15 idle minutes.
IDLE_SECONDS = 15 * 60
START_SECONDS = 120
REQUEST_SECONDS = 90
LATE_SECONDS = 15  # a reply given up is waited for this long by the next request: about what a new start would take
BUSY_SECONDS = 120
MAX_REPLY_LINE = 65536

# Worker role: the same values as voice_worker.py.
WORKER_MAX_SECONDS = 120
EDGE_MS = 50
SILENCE_FRACTION = 0.02
PEAK_TARGET = 30000
STT_RATE = 16000
PCM_SUBFORMAT = b"\x01\x00\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x008\x9bq"


class VoiceBridgeError(Exception):
    """Refused or failed request: `message` (French) is shown by the page, `kind` is the OpenAI error type."""

    def __init__(self, message, status=500, kind="server_error", headers=None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.kind = kind
        self.headers = headers or {}


def typeset(message):
    """The French of the page: curly apostrophes, no-break spaces. The window keeps what every console can write."""
    return re.sub(r" (?=[:;?!»])|(?<=«) ", "\u00a0", re.sub(r"(?<=\w)'(?=\w)", "’", message))


def bad_request(message, status=400, headers=None):
    return VoiceBridgeError(message, status, "invalid_request_error", headers)


def unavailable(message, status=503):
    return VoiceBridgeError(message, status, "unavailable")


class Failure(Exception):
    """Installation step that failed; the message says what to do."""


# ── Folders, token and origins ──────────────────────────────────────────────


def voice_dir():
    """Folder of the local voice: the same as voice.py and scripts/installer_voix.py."""
    override = os.environ.get("KENOBI_VOICE_DIR")
    if override:
        return Path(os.path.expanduser(override))
    if WINDOWS:
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "kenobi" / "voice"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "kenobi" / "voice"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "kenobi" / "voice"


def config_dir():
    """Folder of the bridge's own settings: its token."""
    explicit = os.environ.get("KENOBI_VOICE_HOME")
    if explicit:
        return Path(os.path.expanduser(explicit))
    if WINDOWS:
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "kenobi-voice"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "kenobi-voice"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "kenobi-voice"


def token_path():
    return config_dir() / "token"


def _private_file(path):
    try:
        info = os.lstat(path)
    except OSError:
        return False
    if not path.is_file() or path.is_symlink():
        return False
    return WINDOWS or (info.st_uid == os.getuid() and not info.st_mode & 0o077)


def read_token(path=None):
    """The bridge's token, or None if the file is missing or not private (0600, same owner)."""
    path = Path(path or token_path())
    if not _private_file(path):
        return None
    try:
        value = path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        return None
    return value if TOKEN_RE.fullmatch(value) else None


def write_private(path, text):
    """Write a file only its owner can read (0600). A folder that was already there keeps its rights."""
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Always a new file: a link that someone left there is never followed.
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            output.write(text)
        os.replace(temporary, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(temporary)
        raise


def normalize_origin(value):
    text = str(value or "").strip().rstrip("/")
    return text.lower() if ORIGIN_RE.fullmatch(text) else None


def kenobi_page(value):
    """(origin, page) of the address of Kenobi's page, or None if it is not a plain http(s) address.

    https://Example.github.io/Kenobi-tutor-IA/index.html gives ("https://example.github.io",
    "https://example.github.io/Kenobi-tutor-IA/"): the origin, lower-cased and without a default port, is what
    browsers send in Origin; the page keeps its path, ends with "/" and loses a file name. Credentials, query and
    fragment are refused.
    """
    text = str(value or "").strip()
    if not text or re.search(r"[\s\x00-\x1f\x7f?#\\]", text):
        return None
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError:
        return None
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https") or not parts.hostname or "@" in parts.netloc:
        return None
    host = parts.netloc.lower().rsplit(":", 1)[0] if port is not None else parts.netloc.lower()
    default = 80 if scheme == "http" else 443
    origin = normalize_origin(f"{scheme}://{host}" + (f":{port}" if port not in (None, default) else ""))
    if not origin or not PAGE_PATH_RE.fullmatch(parts.path):
        return None
    path = parts.path or "/"
    if re.search(r"\.html?$", path, re.IGNORECASE):
        path = path[:path.rfind("/") + 1]
    elif not path.endswith("/"):
        path += "/"
    return origin, origin + path


def allowed_origins(kenobi=None):
    """Pages allowed to use the bridge: Kenobi on this computer, the page that downloaded the bridge, --kenobi and
    KENOBI_VOICE_ORIGINS (comma separated)."""
    values = list(DEFAULT_ORIGINS) + [EMBEDDED_KENOBI_URL, kenobi or ""]
    values += os.environ.get("KENOBI_VOICE_ORIGINS", "").split(",")
    origins = []
    for value in values:
        page = kenobi_page(value)
        if page and page[0] not in origins:
            origins.append(page[0])
    return origins


# ── Installed voice ─────────────────────────────────────────────────────────


def venv_python(root):
    return Path(root) / "venv" / ("Scripts/python.exe" if WINDOWS else "bin/python")


def load_manifest(root):
    """(manifest, None) when the voice installed in `root` is complete, else (None, what is missing, in French)."""
    root = Path(root)
    path = root / "manifest.json"
    if not path.is_file():
        return None, f"La voix locale n'est pas encore installée sur cet ordinateur ({pretty_path(root)})."
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        python = Path(data["python"])
        voice_file = root / data["piper"]["file"]
        whisper_root = root / data["whisper"]["root"]
        model = str(data["whisper"].get("model") or DEFAULT_WHISPER)
        if model not in WHISPER_MODELS:
            raise ValueError(model)  # like installed_model: a model the installer never writes is not a manifest of ours
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None, "Le fichier manifest.json de la voix est illisible : la voix est à réinstaller."
    if not python.is_file():
        return None, f"L'environnement Python de la voix manque ({pretty_path(python)})."
    if not voice_file.is_file():
        return None, f"La voix de Piper manque ({pretty_path(voice_file)})."
    if not whisper_root.is_dir():
        return None, f"Le modèle de Whisper manque ({pretty_path(whisper_root)})."
    return dict(data, _python=python, _voice=voice_file, _whisper_root=whisper_root, _model=model), None


def installed_model(root):
    """Whisper model named in the manifest, even when the installation is incomplete."""
    try:
        model = json.loads((Path(root) / "manifest.json").read_text(encoding="utf-8"))["whisper"]["model"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return model if model in WHISPER_MODELS else None


def worker_command(python, voice_file, model, whisper_root):
    """The worker role: this very file, run with the voice's Python."""
    return [str(python), str(Path(__file__).resolve()), "--worker", "--voice", str(voice_file),
            "--whisper", str(model), "--whisper-root", str(whisper_root)]


def _own_group():
    """Popen options that keep Ctrl+C for the bridge, which then stops the worker itself."""
    if WINDOWS:
        return {"creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)}
    return {"start_new_session": True}


class Worker:
    """A worker process: one JSON request per line on its stdin, one JSON reply per line on its stdout."""

    def __init__(self, command):
        self.command = [str(part) for part in command]
        self.process = None
        self.stopped = False
        self.replies = queue.Queue()
        self.asked = 0  # number of the last request: its reply bears it
        self.late = False  # that reply was given up, and is still owed
        # Only what the worker says while loading: once ready, its stderr is read and dropped (no content kept).
        self.errors = collections.deque(maxlen=4)
        self.collect_errors = True
        self.ready = {}

    @property
    def alive(self):
        return self.process is not None and self.process.poll() is None

    def exit_code(self, wait=0.0):
        """Exit code of a stopped worker (waiting at most `wait` seconds for it to end), else None."""
        if self.process is None:
            return None
        try:
            return self.process.wait(timeout=wait) if wait else self.process.poll()
        except subprocess.TimeoutExpired:
            return None

    def start(self, timeout=START_SECONDS):
        try:
            self.process = subprocess.Popen(
                self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                encoding="utf-8", errors="replace", **_own_group())
        except OSError:
            raise unavailable(f"Impossible de lancer la voix ({self.command[0]}) : relance kenobi-voice.py avec "
                              "--installer pour la réparer.") from None
        process = self.process
        if self.stopped:  # asked while the process was being launched: there was nothing to stop yet
            self.stop()
            raise unavailable("La voix locale s'est arrêtée : elle redémarre à la prochaine demande.")
        threading.Thread(target=self._read_replies, args=(process,), daemon=True).start()
        errors = threading.Thread(target=self._read_errors, args=(process,), daemon=True)
        errors.start()
        try:
            ready = self.receive(timeout)
        except VoiceBridgeError as error:
            if error.status == 504:
                self.stop()
                raise unavailable("La voix met trop de temps à démarrer (plus de 2 minutes).", 504) from None
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
            errors.join(2)
            self.stop()
            detail = f" ({self.errors[-1][:200]})" if self.errors else ""
            raise unavailable(f"La voix n'a pas démarré{detail}. Relance kenobi-voice.py avec --installer pour la "
                              "réparer.") from None
        self.collect_errors = False
        self.errors.clear()
        if not ready.get("ready"):
            self.stop()
            raise unavailable("La voix n'a pas démarré : réponse inattendue.")
        self.ready = ready
        return ready

    def request(self, payload, timeout):
        if not self.alive:
            raise unavailable("La voix locale s'est arrêtée : elle redémarre à la prochaine demande.")
        self.asked += 1
        try:
            self.process.stdin.write(json.dumps(dict(payload, id=self.asked)) + "\n")
            self.process.stdin.flush()
        except (OSError, ValueError, AttributeError):
            raise unavailable("La voix locale s'est arrêtée : elle redémarre à la prochaine demande.") from None
        return self.receive(timeout, self.asked)

    def receive(self, timeout, number=None):
        """The reply to request `number`, whatever comes before it; without a number, the next line (the first one)."""
        deadline = time.monotonic() + timeout
        while True:
            try:
                reply = self.replies.get(timeout=max(0.0, deadline - time.monotonic()))
            except queue.Empty:
                raise unavailable("La voix locale ne répond pas : réessaie dans un instant.", 504) from None
            if reply is None:
                raise unavailable("La voix locale s'est arrêtée : elle redémarre à la prochaine demande.")
            if number is None or reply.get("id") == number:
                return reply

    def _read_replies(self, process):
        try:
            for line in process.stdout:
                if len(line) > MAX_REPLY_LINE:
                    break
                try:
                    reply = json.loads(line)
                except ValueError:
                    continue  # a library writing on stdout: not a reply
                if isinstance(reply, dict):
                    self.replies.put(reply)
        except (OSError, ValueError):
            pass
        finally:
            self.replies.put(None)

    def _read_errors(self, process):
        try:
            for line in process.stderr:
                if self.collect_errors and line.strip():
                    self.errors.append(line.strip()[:300])
        except (OSError, ValueError):
            pass

    def stop(self):
        self.stopped = True
        process, self.process = self.process, None
        if process is None:
            return
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    pass
        for stream in (process.stdin, process.stdout, process.stderr):
            try:
                if stream:
                    stream.close()
            except OSError:
                pass


class LocalEngine:
    """Piper and faster-whisper in a worker process: started on the first request, stopped after 15 idle
    minutes, started again on the next request after a crash.

    The server uses any engine with this interface (the tests inject a fake one): info() -> dict,
    transcribe(wav_bytes, language, prompt, gone) -> text, speak(text, voice, gone) -> WAV bytes, close(). Errors are
    VoiceBridgeError. gone() is true once whoever asked has hung up: a request that waits for its turn is then dropped.
    `command` replaces the installed worker (tests).
    """

    def __init__(self, root=None, command=None, idle_seconds=IDLE_SECONDS, say=None):
        self.root = Path(root) if root else voice_dir()
        self.command = list(command) if command else None
        self.idle_seconds = idle_seconds
        self.say = say or (lambda message: None)
        self.lock = threading.Lock()
        self.worker = None
        self.folders = set()  # one per request in progress: its sound
        self.last_used = 0.0
        self.closed = False

    def info(self):
        manifest, _problem = load_manifest(self.root)
        piper = manifest.get("piper") if manifest else None
        return {
            "ready": bool(manifest) or self.command is not None,
            "voice": (piper.get("voice") if isinstance(piper, dict) else None) or VOICE,
            "speakers": list(SPEAKERS),
            "stt": manifest["_model"] if manifest else "",
        }

    def transcribe(self, audio, language="fr", prompt="", gone=None):
        with self._sound() as path:
            path.write_bytes(audio)
            reply = self._request({"op": "stt", "path": str(path), "language": language or "fr",
                                   "prompt": (prompt or "")[:MAX_PROMPT]}, gone)
        if not reply.get("ok"):
            error = str(reply.get("error") or "")
            if error == "unsupported_audio":
                raise bad_request("Format audio non pris en charge : WAV 16 bits, mono ou stéréo, 8 kHz ou plus.")
            if "language" in error:
                raise bad_request(f"Langue inconnue de Whisper : {language}.")
            raise VoiceBridgeError("La transcription a échoué.", 500)
        return str(reply.get("text") or "").strip()

    def speak(self, text, voice=SPEAKERS[0], gone=None):
        with self._sound() as path:
            reply = self._request({"op": "tts", "text": text[:MAX_TEXT], "path": str(path), "speaker": voice}, gone)
            if not reply.get("ok"):
                if reply.get("error") in ("invalid_text", "empty_synthesis"):
                    raise bad_request("Rien à dire dans ce texte.")
                raise VoiceBridgeError("La synthèse de la voix a échoué.", 500)
            try:
                return path.read_bytes()
            except OSError:
                raise VoiceBridgeError("La synthèse de la voix n'a rien produit.", 500) from None

    @contextlib.contextmanager
    def _sound(self):
        """File of the sound of one request, removed with it."""
        folder = tempfile.mkdtemp(prefix="kenobi-voix-")
        self.folders.add(folder)
        try:
            if self.closed:  # close() may have removed the others already: nothing more is written
                raise unavailable("Le pont de la voix s'arrête.")
            yield Path(folder) / "phrase.wav"
        finally:
            shutil.rmtree(folder, ignore_errors=True)
            self.folders.discard(folder)

    def close(self):
        """Stop the worker for good, even in the middle of a request: closing the window does not wait for it. The sound
        is removed here: the thread of the request ends with the program, perhaps before it has done so."""
        self.closed = True  # first: no worker starts from now on, one that is loading is stopped below
        acquired = self.lock.acquire(timeout=1)
        try:
            self._stop_worker()
        finally:
            if acquired:
                self.lock.release()
            for folder in list(self.folders):
                shutil.rmtree(folder, ignore_errors=True)

    def _command(self):
        if self.command:
            return self.command
        manifest, problem = load_manifest(self.root)
        if not manifest:
            raise unavailable(f"{problem} Relance kenobi-voice.py pour l'installer.")
        return worker_command(manifest["_python"], manifest["_voice"], manifest["_model"], manifest["_whisper_root"])

    def _request(self, payload, gone=None):
        self._take_turn(gone or (lambda: False))
        try:
            self._wait_late_reply()
            worker = self._ensure_worker()
            self.last_used = time.monotonic()
            try:
                return worker.request(payload, REQUEST_SECONDS)
            except VoiceBridgeError as error:
                if error.status == 504 and worker.alive:
                    worker.late = True  # slow is not broken: the worker and its models are kept
                    self.say(f"La voix met plus de {REQUEST_SECONDS} secondes à répondre : cette demande est abandonnée.")
                    raise
                code = worker.exit_code(wait=1)
                self._stop_worker()
                if not self.closed:  # stopped by close(), it is not a crash
                    detail = f" (code {code})" if code is not None else ""
                    self.say(f"La voix s'est arrêtée pendant une demande{detail} : elle redémarrera à la prochaine.")
                raise
            finally:
                self.last_used = time.monotonic()
        except VoiceBridgeError:
            if self.closed:  # whatever the worker was doing: nothing is broken, and nothing will start again
                raise unavailable("Le pont de la voix s'arrête.") from None
            raise
        finally:
            self.lock.release()

    def _wait_late_reply(self):
        """The worker answers in order: what it owes to the request given up comes before the reply to the next one. If
        it still says nothing, the next request gets a new worker."""
        worker = self.worker
        if worker is None or not worker.late:
            return
        try:
            worker.receive(LATE_SECONDS, worker.asked)
            worker.late = False
        except VoiceBridgeError as error:
            self._stop_worker()
            if error.status == 504 and not self.closed:
                self.say("La voix ne répond plus : elle redémarre.")

    def _take_turn(self, gone):
        """Hold the lock, one request at a time. What has begun is finished, even for nobody: the models cannot be
        interrupted, and loading them again takes longer. What has not begun is dropped with whoever asked for it."""
        end = time.monotonic() + BUSY_SECONDS
        while not self.lock.acquire(timeout=0.5):
            if gone():
                raise ConnectionAbortedError
            if time.monotonic() > end:
                raise unavailable("La voix est occupée par une autre demande : réessaie dans un instant.")
        if gone():
            self.lock.release()
            raise ConnectionAbortedError

    def _ensure_worker(self):
        if self.closed:
            raise unavailable("Le pont de la voix s'arrête.")
        if self.worker is not None and self.worker.alive:
            return self.worker
        if self.worker is not None:
            code = self.worker.exit_code()
            self._stop_worker()
            self.say(f"La voix s'était arrêtée (code {code}) : elle redémarre.")
        command = self._command()
        self.say("Démarrage de Piper et Whisper…")
        begin = time.monotonic()
        worker = Worker(command)
        # Set before it loads, so that close() finds it and stops it even while the models are loading.
        self.worker = worker
        try:
            worker.start()
        except VoiceBridgeError as error:
            if self.worker is worker:
                self.worker = None
            if not self.closed:
                self.say(error.message)
            raise
        if self.closed:
            worker.stop()
            if self.worker is worker:
                self.worker = None
            raise unavailable("Le pont de la voix s'arrête.")
        self.say(f"Voix prête en {_decimal(time.monotonic() - begin)} s.")
        threading.Thread(target=self._watch_idle, args=(worker,), daemon=True).start()
        return worker

    def _watch_idle(self, worker):
        interval = max(0.05, min(30.0, self.idle_seconds / 4))
        while True:
            time.sleep(interval)
            with self.lock:
                if self.worker is not worker or not worker.alive:
                    return
                if time.monotonic() - self.last_used > self.idle_seconds:
                    self.say(f"Voix au repos après {round(self.idle_seconds / 60)} min sans demande : elle redémarrera "
                             "à la prochaine.")
                    self._stop_worker()
                    return

    def _stop_worker(self):
        worker, self.worker = self.worker, None
        if worker is not None:
            worker.stop()


# ── Requests: multipart, WAV, language ──────────────────────────────────────


def _param(header, name):
    pattern = r'(?:^|;)\s*' + re.escape(name) + r'\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s;"]*))'
    match = re.search(pattern, header, re.IGNORECASE)
    if not match:
        return None
    if match.group(1) is not None:
        return re.sub(r"\\(.)", r"\1", match.group(1))
    return match.group(2)


def _disposition(head):
    for line in head.decode("utf-8", "replace").split("\r\n"):
        key, _, value = line.partition(":")
        if key.strip().lower() == "content-disposition":
            return _param(value, "name"), _param(value, "filename")
    return None, None


def _next_delimiter(body, delimiter, start):
    """Index of the CRLF that opens the next delimiter line, or -1. A delimiter is followed by "--" or by an end
    of line: the same bytes followed by anything else belong to the data."""
    marker = b"\r\n" + delimiter
    index = body.find(marker, start)
    while index != -1:
        after = index + len(marker)
        line_end = body.find(b"\r\n", after)
        if body.startswith(b"--", after) or (line_end != -1 and not body[after:line_end].strip(b" \t")):
            return index
        index = body.find(marker, index + 1)
    return -1


def parse_multipart(body, content_type):
    """Parts of a multipart/form-data body: {name: (filename or None, data)}; the first part of a name wins."""
    kind, _, params = str(content_type or "").partition(";")
    if kind.strip().lower() != "multipart/form-data":
        raise bad_request("Envoie l'enregistrement en multipart/form-data, dans le champ « file ».")
    match = BOUNDARY_RE.search(params)
    if not match:
        raise bad_request("Envoi multipart sans délimiteur (boundary).")
    delimiter = b"--" + (match.group(1) or match.group(2)).encode("latin-1")
    broken = bad_request("Envoi multipart illisible.")
    if body.startswith(delimiter):
        position = len(delimiter)
    else:
        start = _next_delimiter(body, delimiter, 0)
        if start == -1:
            raise broken
        position = start + 2 + len(delimiter)
    parts = {}
    count = 0
    while not body.startswith(b"--", position):
        line_end = body.find(b"\r\n", position)
        if line_end == -1 or body[position:line_end].strip(b" \t"):
            raise broken
        head_start = line_end + 2
        end = _next_delimiter(body, delimiter, head_start)
        if end == -1:
            raise broken
        if body.startswith(b"\r\n", head_start):
            head, data_start = b"", head_start + 2
        else:
            head_end = body.find(b"\r\n\r\n", head_start, end + 2)
            if head_end == -1:
                raise broken
            head, data_start = body[head_start:head_end], head_end + 4
        count += 1
        if count > MAX_PARTS:
            raise bad_request("Trop de champs dans l'envoi.")
        name, filename = _disposition(head)
        if name is not None and name not in parts:
            parts[name] = (filename, body[data_start:end])
        position = end + 2 + len(delimiter)
    return parts


def _text(parts, name):
    item = parts.get(name)
    return item[1].decode("utf-8", "replace").strip() if item else ""


def plain_pcm(audio):
    """Some programs give a PCM recording the « extensible » header, which `wave` reads only from Python 3.12: it gets
    the plain one. Anything else is left as it is."""
    position = 12
    while audio[:4] == b"RIFF" and audio[8:12] == b"WAVE" and position + 8 <= len(audio):
        size = int.from_bytes(audio[position + 4:position + 8], "little")
        if audio[position:position + 4] == b"fmt ":
            body = audio[position + 8:position + 8 + size]
            if size >= 40 and body[:2] == b"\xfe\xff" and body[24:40] == PCM_SUBFORMAT:
                return audio[:position + 8] + b"\x01\x00" + audio[position + 10:]
            return audio
        position += 8 + size + size % 2
    return audio


def check_wav(audio):
    """Duration in seconds of a 16-bit PCM WAV recording (mono or stereo, 8 kHz or more), or VoiceBridgeError."""
    if not audio:
        raise bad_request("Enregistrement vide.")
    if len(audio) > MAX_AUDIO:
        raise bad_request("Enregistrement trop volumineux (8 Mio au plus).", 413)
    try:
        with wave.open(io.BytesIO(plain_pcm(audio)), "rb") as source:
            width, channels = source.getsampwidth(), source.getnchannels()
            rate, frames = source.getframerate(), source.getnframes()
    except Exception:  # wave raises several kinds of errors on a damaged file
        raise bad_request("Enregistrement illisible : envoie un fichier WAV.") from None
    if width != 2 or channels not in (1, 2) or rate < 8000:
        raise bad_request("Format audio non pris en charge : WAV 16 bits, mono ou stéréo, 8 kHz ou plus.")
    if frames <= 0:
        raise bad_request("Enregistrement vide.")
    seconds = frames / rate
    if seconds > MAX_SECONDS:
        raise bad_request("Phrase trop longue (60 secondes au plus).", 413)
    return seconds


def parse_language(value):
    """Whisper language code: fr by default, fr-CH gives fr, auto lets Whisper detect it."""
    text = str(value or "").strip().lower().replace("_", "-")
    if not text:
        return "fr"
    if text == "auto":
        return text
    text = text.split("-", 1)[0]
    if not LANGUAGE_RE.fullmatch(text):
        raise bad_request("Langue illisible : donne un code comme fr ou en.")
    return text


# ── HTTP server ─────────────────────────────────────────────────────────────


class _Incoming(io.RawIOBase):
    """What a client sends, until a deadline: with a timeout on each read only, a client that sends a byte from time to
    time would stay as long as it likes."""

    def __init__(self, connection, timeout):
        super().__init__()
        self.connection, self.timeout = connection, timeout
        self.allow(HEAD_SECONDS)

    def allow(self, seconds):
        self.end = time.monotonic() + seconds

    def readable(self):
        return True

    def readinto(self, buffer):
        left = self.end - time.monotonic()
        if left <= 0:
            raise socket.timeout("timed out")
        self.connection.settimeout(min(left, self.timeout))
        try:
            return self.connection.recv_into(buffer)
        finally:
            self.connection.settimeout(self.timeout)


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False
    allow_reuse_address = not WINDOWS  # on Windows it would let a second program share the port

    def __init__(self, *arguments):
        self.places = threading.BoundedSemaphore(MAX_CONNECTIONS)
        super().__init__(*arguments)

    def process_request(self, request, client_address):
        if not self.places.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.places.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.places.release()

    def server_bind(self):
        if WINDOWS and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        socketserver.TCPServer.server_bind(self)  # HTTPServer's version also looks up a host name: slow, useless
        self.server_name, self.server_port = self.server_address[:2]

    def handle_error(self, request, client_address):
        pass  # a client that hangs up is not worth a traceback


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = f"{APP}/{VERSION}"
    sys_version = ""
    timeout = SOCKET_SECONDS

    def setup(self):
        super().setup()
        self.rfile.close()
        self.incoming = _Incoming(self.connection, self.timeout)
        self.rfile = io.BufferedReader(self.incoming)

    def log_message(self, format, *args):  # noqa: A002 - signature of the base class
        pass  # nothing about the requests is written anywhere

    def do_GET(self):
        self._handle()

    def do_POST(self):
        self._handle()

    def do_OPTIONS(self):
        self._handle()

    def _handle(self):
        self.cors = {}
        self.body_read = self.command != "POST"
        self.close_connection = True
        try:
            self._route(self.server.bridge)
        except VoiceBridgeError as error:
            self._fail(error)
        except (ConnectionError, socket.timeout):
            pass
        except Exception as error:  # noqa: BLE001 - the page gets a clean error, never a traceback
            self.server.bridge.crashed(error)
            self._fail(VoiceBridgeError("Erreur inattendue du pont de la voix.", 500))

    def _route(self, bridge):
        path = urlsplit(self.path).path
        if not bridge.host_allowed(self.headers.get("Host")):
            raise VoiceBridgeError("Hôte refusé : le pont de la voix ne répond qu'à 127.0.0.1.", 403, "forbidden")
        origin = self.headers.get("Origin")
        if origin is not None:
            allowed = bridge.origin_allowed(origin)
            if not allowed:
                bridge.refused("origin", origin)
                raise VoiceBridgeError("Page refusée : le pont de la voix ne sert que Kenobi.", 403, "forbidden")
            self.cors = {"Access-Control-Allow-Origin": allowed}
        if self.command == "OPTIONS":
            return self._preflight()
        if path == "/health":
            self._only("GET")
            return self._json(200, bridge.health())
        if path == "/pair":
            self._only("POST")
            return self._pair(bridge, origin)
        if not path.startswith("/v1/"):
            raise bad_request("Route inconnue.", 404)
        if not bridge.token_ok(self.headers.get("Authorization")):
            bridge.refused("token")
            raise VoiceBridgeError("Code du pont absent ou faux : colle dans Kenobi le code qu'affiche la fenêtre "
                                   "de la voix.", 401, "auth", {"WWW-Authenticate": f'Bearer realm="{APP}"'})
        bridge.first_use(origin)
        if path == "/v1/models":
            self._only("GET")
            models = [{"id": name, "object": "model", "created": 0, "owned_by": APP} for name in MODELS]
            return self._json(200, {"object": "list", "data": models})
        if path == "/v1/audio/transcriptions":
            self._only("POST")
            return self._transcription(bridge.engine)
        if path == "/v1/audio/speech":
            self._only("POST")
            return self._speech(bridge.engine)
        raise bad_request("Route inconnue.", 404)

    def _only(self, method):
        if self.command != method:
            raise bad_request(f"Méthode refusée : {method} seulement.", 405, {"Allow": f"{method}, OPTIONS"})

    def _preflight(self):
        headers = {"Allow": "GET, POST, OPTIONS"}
        if self.cors:
            headers.update({"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                            "Access-Control-Allow-Headers": "authorization, content-type",
                            "Access-Control-Max-Age": "600"})
            if self.headers.get("Access-Control-Request-Private-Network", "").strip().lower() == "true":
                headers["Access-Control-Allow-Private-Network"] = "true"
        self._send(204, b"", None, headers)

    def _pair(self, bridge, origin):
        if origin is None:  # a browser always says which page is asking
            raise VoiceBridgeError("Page refusée : le pont de la voix ne sert que Kenobi.", 403, "forbidden")
        token = bridge.redeem(self._json_body().get("code"))
        if not token:
            bridge.refused("token")
            raise VoiceBridgeError("Ce code n'est pas le bon, ou ne sert plus : colle celui que la fenêtre de la voix "
                                   "affiche maintenant.", 403, "auth")
        bridge.first_use(origin)
        self._json(200, {"token": token})

    def _transcription(self, engine):
        body = self._body(MAX_BODY, "Enregistrement trop volumineux (8 Mio au plus).")
        parts = parse_multipart(body, self.headers.get("Content-Type"))
        if "file" not in parts:
            raise bad_request("Il manque l'enregistrement : le champ « file ».")
        audio = parts["file"][1]
        check_wav(audio)
        language = parse_language(_text(parts, "language"))
        prompt = _text(parts, "prompt")[:MAX_PROMPT]
        output = _text(parts, "response_format").lower() or "json"
        if output not in ("json", "text"):
            raise bad_request("Format de réponse non pris en charge : json ou text.")
        text = engine.transcribe(audio, language, prompt, self._gone)
        if output == "text":
            self._send(200, text.encode("utf-8"), "text/plain; charset=utf-8")
        else:
            self._json(200, {"text": text})

    def _json_body(self):
        body = self._body(MAX_JSON, "Demande trop volumineuse.")
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError, RecursionError):
            raise bad_request("Demande illisible : il faut du JSON.") from None
        if not isinstance(payload, dict):
            raise bad_request("Demande illisible : il faut un objet JSON.")
        return payload

    def _speech(self, engine):
        payload = self._json_body()
        text = payload.get("input")
        if not isinstance(text, str):
            raise bad_request("Il manque le texte à dire : le champ « input ».")
        text = " ".join(text.split())
        if not text:
            raise bad_request("Texte vide : rien à dire.")
        if len(text) > MAX_TEXT:
            raise bad_request(f"Texte trop long ({MAX_TEXT} caractères au plus).")
        voice = payload.get("voice")
        voice = SPEAKERS[0] if voice is None else (voice.strip().lower() if isinstance(voice, str) else "")
        if voice not in SPEAKERS:
            raise bad_request("Voix inconnue : pierre ou jessica.")
        output = payload.get("response_format") or "wav"
        if not isinstance(output, str) or output.lower() != "wav":
            raise bad_request("Format audio non pris en charge : wav seulement.")
        self._send(200, engine.speak(text, voice, self._gone), "audio/wav")

    def _gone(self):
        """True once the client has hung up: the page gave this request up, or was closed."""
        try:
            self.connection.settimeout(0)
            return not self.connection.recv(1, socket.MSG_PEEK)
        except BlockingIOError:
            return False  # nothing more to read: it is waiting for its answer
        except OSError:
            return True
        finally:
            self.connection.settimeout(self.timeout)

    def _body(self, limit, too_big):
        if self.headers.get("Transfer-Encoding"):
            raise bad_request("Envoi par morceaux non pris en charge : il faut un Content-Length.", 411)
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            raise bad_request("Il manque la taille de l'envoi (Content-Length).", 411) from None
        if length < 0:
            raise bad_request("Taille d'envoi invalide.")
        if length > limit:
            raise bad_request(too_big, 413)
        chunks, remaining = [], length
        self.incoming.allow(BODY_SECONDS)
        try:
            while remaining > 0:
                chunk = self.rfile.read1(min(remaining, 65536))
                if not chunk:
                    break
                chunks.append(chunk)
                remaining -= len(chunk)
        except OSError:
            raise bad_request("Envoi interrompu ou trop lent.", 408) from None
        finally:
            self.body_read = True
        if remaining:
            raise bad_request("Envoi incomplet.")
        return b"".join(chunks)

    def _drain(self):
        """Read an unread request body, so that the client gets the answer instead of a reset connection."""
        if self.body_read or self.headers.get("Transfer-Encoding"):
            return
        self.body_read = True
        try:
            remaining = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return
        if remaining > DRAIN_LIMIT:
            return
        self.incoming.allow(DRAIN_SECONDS)
        try:
            while remaining > 0:
                chunk = self.rfile.read1(min(remaining, 65536))
                if not chunk:
                    return
                remaining -= len(chunk)
        except OSError:
            pass

    def _fail(self, error):
        try:
            self._drain()
            self._json(error.status, {"error": {"message": typeset(error.message), "type": error.kind}}, error.headers)
        except (OSError, ValueError):
            pass

    def _json(self, status, value, extra=None):
        self._send(status, json.dumps(value, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8",
                   extra)

    def _send(self, status, body, content_type, extra=None):
        self.send_response(status)
        if content_type:
            self.send_header("Content-Type", content_type)
        if status != 204:
            self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Vary", "Origin")
        headers = dict(self.cors)
        headers.update(extra or {})
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("Connection", "close")
        self.end_headers()
        if body:
            self.wfile.write(body)


class VoiceBridge:
    """The engine behind an HTTP subset of the OpenAI audio API, on the loopback interface only."""

    def __init__(self, engine, *, port=DEFAULT_PORT, origins=(), token_file=None, spare_ports=False, host=HOST,
                 announce=False):
        self.engine = engine
        self.host = host
        self.requested_port = port
        self.spare_ports = spare_ports
        # Window opened by hand: refusals and the first use of each page are written in it.
        self.announce = announce
        self.origins = {origin for origin in (normalize_origin(item) for item in origins) if origin}
        self.token_file = Path(token_file) if token_file else token_path()
        self.token = None
        self.token_created = False
        self._token_stamp = None
        self._codes = {}  # one-time codes in force: when each one ends, None for the one in the window
        self._shown = None
        self._misses = set()  # wrong codes given since the last new one: the same one given again teaches nothing
        self.port = None
        self.server = None
        self.thread = None
        self.busy_ports = []
        self._lock = threading.Lock()
        self._said = {}
        self._users = set()

    def load_or_create_token(self, renew=False):
        token = None if renew else read_token(self.token_file)
        if not token:
            token = secrets.token_hex(24)
            write_private(self.token_file, token)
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
        """The token in force, read again when it changed: another bridge of this computer may have renewed it."""
        stamp = self._stamp()
        if stamp is not None and stamp != self._token_stamp:
            self._token_stamp = stamp
            value = read_token(self.token_file)
            if value:
                self.token = value
        return self.token

    def _new_code(self, end=None):
        """A code Kenobi's page can give, once, for the token. The link goes through the browser's command line and
        history, the window gets copied and shown to others: neither holds the token."""
        code = "".join(secrets.choice(CODE_SIGNS) for _ in range(CODE_LENGTH))
        self._codes[code] = end
        self._misses.clear()
        return code

    def link_code(self):
        """<port>-<code> for the link that opens Kenobi."""
        with self._lock:
            return self._written(self._new_code(time.monotonic() + LINK_SECONDS))

    def window_code(self):
        """<port>-<code> to paste in Kenobi: the same until it has served, then another one."""
        with self._lock:
            if self._shown not in self._codes:
                self._shown = self._new_code()
            return self._written(self._shown)

    def _written(self, code):
        half = CODE_LENGTH // 2
        return f"{self.port}-{code[:half]}-{code[half:]}"

    def redeem(self, code):
        """The token for a code in force, which has then served; None for any other."""
        given, now = str(code).encode("utf-8", "replace"), time.monotonic()
        with self._lock:
            self._codes = {known: end for known, end in self._codes.items() if end is None or end > now}
            found = [known for known in self._codes if hmac.compare_digest(known.encode("ascii"), given)]
            if not found:
                self._misses.add(given)
                if len(self._misses) >= CODE_TRIES:
                    self._codes.clear()
                    self._misses.clear()
                return None
            del self._codes[found[0]]
        return self.current_token()

    def host_allowed(self, host):
        return (host or "").strip().lower() in {f"127.0.0.1:{self.port}", f"localhost:{self.port}",
                                                 f"[::1]:{self.port}"}

    def origin_allowed(self, origin):
        """The origin to answer to when this page may use the bridge, else None."""
        value = normalize_origin(origin)
        return value if value in self.origins else None

    def token_ok(self, authorization):
        scheme, _, value = (authorization or "").strip().partition(" ")
        expected = self.current_token() or ""
        return (scheme.lower() == "bearer" and bool(expected)
                and hmac.compare_digest(value.strip().encode("utf-8"), expected.encode("utf-8")))

    def health(self):
        info = self.engine.info()
        return {"ok": True, "app": APP, "version": VERSION, "protocol": PROTOCOL, "ready": bool(info.get("ready")),
                "voice": info.get("voice") or VOICE, "speakers": list(info.get("speakers") or SPEAKERS),
                "stt": info.get("stt") or ""}

    def _due(self, reason):
        """True when `reason` may be written in the window: at most once every 20 s, a page may retry in a loop."""
        now = time.monotonic()
        with self._lock:
            if now - self._said.get(reason, -60.0) < 20:
                return False
            self._said[reason] = now
            return True

    def crashed(self, error):
        """Name the class of an unexpected error in the window, never its message: it could hold the text or the sound."""
        if self.announce and self._due("crash"):
            _print(f"Erreur interne du pont : {type(error).__name__}.")

    def refused(self, reason, origin=None):
        """Explain a refusal in the window, at most once every 20 s per reason: a page may retry in a loop."""
        if not self.announce or not self._due(reason):
            return
        if reason == "token":
            _print("Refusé : une demande avec un code faux ou ancien. Le code à coller dans Kenobi est :")
            _print(f"  {self.window_code()}")
            return
        shown = normalize_origin(origin)
        if shown:
            _print(f"Refusé : la page {shown} n'est pas Kenobi. Si c'en est bien un, relance ce pont avec : "
                   f"--kenobi {shown}")
        else:
            _print("Refusé : une page à l'adresse illisible.")

    def first_use(self, origin):
        key = normalize_origin(origin) or ""
        with self._lock:
            if key in self._users:
                return
            self._users.add(key)
        if self.announce:
            _print(f"Kenobi est branché ({key})." if key else "Un programme de cet ordinateur utilise la voix.")

    def start(self):
        if not self.token:
            self.load_or_create_token()
        ports = [self.requested_port] + (list(SPARE_PORTS) if self.spare_ports and self.requested_port else [])
        server = None
        for port in ports:
            try:
                server = _Server((self.host, port), _Handler)
            except OSError as error:
                if port != ports[-1]:
                    self.busy_ports.append(port)
                    continue
                if len(ports) > 1:
                    raise OSError(error.errno, f"les ports {ports[0]} à {ports[-1]} sont tous pris") from error
                raise OSError(error.errno, f"le port {port} est pris ({error.strerror or error})") from error
            break
        server.bridge = self
        self.server = server
        self.port = server.server_address[1]
        self.thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.25},
                                       name="kenobi-voice-http", daemon=True)
        self.thread.start()

    def close(self):
        server, self.server = self.server, None
        if server:
            server.shutdown()
        self.engine.close()
        if server:
            server.server_close()


# ── Installation (the steps of scripts/installer_voix.py) ───────────────────


@contextlib.contextmanager
def installation_lock(root):
    """One installation at a time in a folder: two would write the same files, and pip would break the environment.
    The system frees the lock when the program ends, however it ends."""
    root.mkdir(parents=True, exist_ok=True)
    with open(root / "installation.lock", "a", encoding="ascii") as handle:
        try:
            if WINDOWS:
                import msvcrt  # noqa: PLC0415

                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl  # noqa: PLC0415

                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                raise Failure("Une autre installation de la voix est en cours dans ce dossier : attends qu’elle "
                              "finisse.") from None
            # Otherwise a file system without locks (some network folders): go on without.
        yield


def check_folder(root):
    """Refuse a folder that holds someone else's « venv »: its packages would be changed, or itself deleted. Ours comes
    after models/piper, even when the installation was interrupted."""
    if (root / "venv").exists() and not (root / "models" / "piper").is_dir():
        raise Failure(f"Le dossier {pretty_path(root)} contient déjà un « venv » qui n’est pas celui de la voix : "
                      "choisis un autre dossier.")


def write_whole(path, text):
    """The file appears whole or not at all, whenever the installation is cut."""
    temporary = path.with_name(path.name + ".part")
    with open(temporary, "w", encoding="utf-8") as output:
        output.write(text)
        output.flush()
        os.fsync(output.fileno())
    os.replace(temporary, path)


@contextlib.contextmanager
def offline():
    """pip and uv started here download nothing."""
    names = ("PIP_NO_INDEX", "UV_OFFLINE")
    before = {name: os.environ.get(name) for name in names}
    os.environ.update(dict.fromkeys(names, "1"))
    try:
        yield
    finally:
        for name, value in before.items():
            if value is None:
                del os.environ[name]
            else:
                os.environ[name] = value


def report(label, percent=None):
    _print(f"[{percent if percent is not None else '··':>3} %] {label}")


def run(arguments, failure, timeout=3600):
    """Run an installation command quietly; a long step says it is still going; a failure shows its last lines."""
    try:
        process = subprocess.Popen([str(item) for item in arguments], stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    except OSError:
        raise Failure(failure) from None
    tail = collections.deque(maxlen=2)

    def read():
        for line in process.stdout:
            if line.strip():
                tail.append(line.strip())

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    started = time.monotonic()
    while True:
        try:
            process.wait(timeout=HEARTBEAT_SECONDS)
            break
        except subprocess.TimeoutExpired:
            elapsed = time.monotonic() - started
            if elapsed > timeout:
                process.kill()
                process.wait()
                raise Failure(failure) from None
            _print(f"      … toujours en cours ({_duration(elapsed)})")
    reader.join(5)
    process.stdout.close()
    if process.returncode != 0:
        raise Failure(f"{failure} {' '.join(tail)[-260:]}".strip())


def _has_pip(python):
    try:
        return subprocess.run([str(python), "-m", "pip", "--version"], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=60).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def create_venv(root, report=report):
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
    report("Création de l'environnement Python de la voix", 4)
    created = not folder.exists()  # only what this call creates is deleted when it fails
    try:
        try:
            run([sys.executable, "-m", "venv", str(folder)], "Création de l'environnement impossible.")
        except Failure:
            # Some distributions ship Python without a complete venv module: uv does without it.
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
    """Everything to install, each package with the SHA-256 of its files, as pip reads it."""
    return "".join(f"{package} " + " ".join(f"--hash=sha256:{digest}" for digest in hashes) + "\n"
                   for hashes_of in (PACKAGE_HASHES, DEPENDENCY_HASHES) for package, hashes in hashes_of.items())


def install_packages(python, report=report):
    report("Installation de Piper et de Whisper (≈ 500 Mo, quelques minutes)", 10)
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


class _CertificateError(Exception):
    pass


CERTIFICATE_HELP = ("Téléchargement impossible : ce Python ne connaît pas les certificats des sites. Sous macOS, "
                    "ouvre le dossier Python des Applications, lance « Install Certificates.command », puis relance.")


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
    except Exception as error:  # noqa: BLE001 - URLError, timeout, TLS, a reply cut short…
        if isinstance(getattr(error, "reason", error), ssl.SSLCertVerificationError):
            raise _CertificateError() from None
        raise Failure(f"Téléchargement impossible : {url}") from None


def _fetch(url, target, size, digest, report, label, start, end, context):
    temporary = target.with_name(target.name + ".part")
    end_time = time.monotonic() + DOWNLOAD_SECONDS
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "Kenobi/1.0"})
        with _network(url, lambda: urllib.request.urlopen(request, timeout=60, context=context)) as response:
            total = _network(url, lambda: int(response.headers.get("Content-Length") or size))
            done, last = 0, time.monotonic()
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
                                      f"{_duration(DOWNLOAD_SECONDS)}. Relance l’installation avec une meilleure connexion.")
                    if total and time.monotonic() - last > 5:
                        last = time.monotonic()
                        report(f"{label} ({done // 1_000_000} / {total // 1_000_000} Mo)",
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


def _certifi(python):
    """Certificates of the voice's Python (certifi comes with its packages), or None."""
    try:
        result = subprocess.run([str(python), "-c", "import certifi; print(certifi.where())"],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return None
    path = result.stdout.strip()
    return path if result.returncode == 0 and os.path.isfile(path) else None


def download(url, target, size, digest, report, label, start, end, python=None):
    if target.is_file() and os.path.getsize(target) == size and _fingerprint_ok(target, digest):
        return
    try:
        _fetch(url, target, size, digest, report, label, start, end, None)
    except _CertificateError:
        # python.org's Python on macOS may come without certificates: those of the voice's Python serve instead.
        cafile = _certifi(python) if python else None
        if not cafile:
            raise Failure(CERTIFICATE_HELP) from None
        try:
            _fetch(url, target, size, digest, report, label, start, end, ssl.create_default_context(cafile=cafile))
        except _CertificateError:
            raise Failure(CERTIFICATE_HELP) from None


def verify_whisper(root, model):
    """Check the files of the downloaded model against their fingerprints, and make that revision the one to load.

    The model is fetched by faster-whisper at a fixed revision, which huggingface-hub keeps under that commit and does
    not record as "main": the worker, which loads "main" from the disk, finds it through refs/main, written here.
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


def download_whisper(python, root, model, report=report):
    report(f"Téléchargement du modèle de transcription « {model} » (≈ {WHISPER_MB.get(model, '?')} Mo)", 62)
    # Downloaded only: the model is not opened before its files are checked.
    code = ("import sys\nfrom faster_whisper import download_model\n"
            "download_model(sys.argv[1], cache_dir=sys.argv[2], revision=sys.argv[3])\n")
    run([str(python), "-c", code, model, str(root / "models" / "whisper"), WHISPER_REVISIONS[model]],
        "Téléchargement du modèle de transcription impossible.")
    verify_whisper(root, model)


def smoke_test(python, root, model):
    """Say a sentence with Piper and transcribe it with Whisper: the proof that the voice works end to end."""
    wav = root / "essai.wav"
    worker = Worker(worker_command(python, root / "models" / "piper" / (VOICE + ".onnx"), model,
                                   root / "models" / "whisper"))
    try:
        ready = worker.start()
        spoken = worker.request({"op": "tts", "text": SMOKE_SENTENCE, "path": str(wav), "speaker": "pierre"}, 120)
        heard = worker.request({"op": "stt", "path": str(wav), "language": "fr"}, 120)
        if not spoken.get("ok") or not heard.get("ok") or not heard.get("text"):
            raise Failure("L'essai de la voix a échoué.")
        return {"speakers": sorted(ready.get("speakers") or {}), "tts_seconds": spoken.get("took"),
                "stt_seconds": heard.get("took"), "heard": heard.get("text")}
    except VoiceBridgeError as error:
        raise Failure(error.message) from None
    finally:
        worker.stop()
        with contextlib.suppress(OSError):  # a file that stays does not change the verdict
            wav.unlink(missing_ok=True)


def build_manifest(python, model, result, now=None):
    """manifest.json, field for field as scripts/installer_voix.py writes it."""
    return {
        "version": 1,
        "installedAt": (now or datetime.now(timezone.utc)).isoformat().replace("+00:00", "Z"),
        "python": str(python),
        "packages": list(PACKAGES),
        "piper": {"voice": VOICE, "file": f"models/piper/{VOICE}.onnx", "speakers": result["speakers"]},
        "whisper": {"model": model, "root": "models/whisper"},
        "test": {"tts_seconds": result["tts_seconds"], "stt_seconds": result["stt_seconds"]},
    }


def python_problem(root):
    """Why this Python cannot install the voice in `root` (French), or None: an environment that is already there works
    with its own Python, whichever starts this program."""
    if FIRST_PYTHON <= sys.version_info[:2] <= LAST_PYTHON or venv_python(root).is_file():
        return None
    first, last = ("%d.%d" % version for version in (FIRST_PYTHON, LAST_PYTHON))
    return (f"il faut Python {first} à {last} (ici Python {platform.python_version()}) : installe Python {last} depuis "
            f"python.org, puis relance avec lui (python{last}, ou py -{last} sous Windows).")


def install_voice(root, model, report=report):
    """Install or complete the voice in `root`, as scripts/installer_voix.py does; Failure says why it stopped."""
    problem = python_problem(root)
    if problem:
        raise Failure(problem)
    with installation_lock(root):
        check_folder(root)
        (root / "models" / "piper").mkdir(parents=True, exist_ok=True)
        (root / "models" / "whisper").mkdir(parents=True, exist_ok=True)
        python = create_venv(root, report)
        install_packages(python, report)
        report(f"Téléchargement de la voix française ({VOICE_MB} Mo)", 48)
        for name, size, digest in VOICE_FILES:
            download(VOICE_URL + name, root / "models" / "piper" / name, size, digest, report, "Voix française", 48, 60,
                     python)
        download_whisper(python, root, model, report)
        report("Essai : dire une phrase et la réécouter", 94)
        result = smoke_test(python, root, model)
        manifest = build_manifest(python, model, result)
        write_whole(root / "manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    report(f"Voix locale prête dans {pretty_path(root)} (essai entendu : « {result['heard']} »)", 100)


def offer_install(root, model, reason, assume_yes):
    """Say what will be downloaded and where, ask, then install. True when the voice is ready."""
    _print(reason)
    problem = python_problem(root)
    if problem:
        _print(f"Pour installer la voix, {problem}")
        return False
    total = PACKAGES_MB + VOICE_MB + WHISPER_MB[model]
    _print("Pour que Kenobi t'entende et te parle sans envoyer ta voix sur Internet, ce programme installe une fois "
           "pour toutes :")
    _print(f"  · Piper (la voix) et faster-whisper (la transcription), dans un environnement Python à part : "
           f"environ {PACKAGES_MB} Mo ;")
    _print(f"  · la voix française {VOICE} (Pierre et Jessica) : {VOICE_MB} Mo, depuis huggingface.co ;")
    _print(f"  · le modèle de transcription Whisper « {model} » : environ {WHISPER_MB[model]} Mo, "
           "depuis huggingface.co.")
    _print(f"Au total, environ {_gigabytes(total)}, dans {pretty_path(root)}")
    _print("Rien d'autre n'est modifié sur l'ordinateur, et ce qui est déjà téléchargé est gardé. Supprimer ce dossier "
           "désinstalle la voix.")
    free = _free_space(root)
    if free is not None and free < total * 1_000_000:
        _print(f"Attention : il ne reste que {_gigabytes(free / 1_000_000)} de libre sur ce disque.")
    if not assume_yes:
        if not sys.stdin or not sys.stdin.isatty():
            _print("Pour installer sans question, relance avec --oui.")
            return False
        try:
            answer = input("Installer la voix maintenant ? [o/N] ").strip().lower()
        except EOFError:
            answer = ""
        if answer not in ("o", "oui", "y", "yes"):
            _print("Installation annulée : rien n'a été téléchargé.")
            return False
    _print()
    try:
        install_voice(root, model)
    except Failure as failure:
        _print(f"Installation interrompue : {failure}")
        _print("Relance kenobi-voice.py pour reprendre : ce qui est déjà téléchargé est gardé.")
        return False
    except KeyboardInterrupt:
        _print()
        _print("Installation interrompue. Relance kenobi-voice.py pour reprendre : ce qui est déjà téléchargé "
               "est gardé.")
        return False
    except OSError as error:
        if error.errno == errno.ENOSPC:
            _print(f"Installation interrompue : le disque est plein. Libère de la place sur {pretty_path(root)}, "
                   "puis relance kenobi-voice.py : ce qui est déjà téléchargé est gardé.")
        else:
            _print(f"Installation interrompue par une erreur du disque : {error}")
        return False
    return True


# ── Worker role (runs with the voice's Python; numpy, Piper and faster-whisper come from there) ──────────────
#
# A copy of voice_worker.py, which a single downloaded file cannot import: a change made here is made there too,
# tests/test_voice_bridge.py compares them.

_np = None


def _numpy():
    global _np
    if _np is None:
        import numpy  # noqa: PLC0415 - only in the voice's environment

        _np = numpy
    return _np


def _samples(data):
    np = _numpy()
    return np.frombuffer(data, dtype="<i2").astype(np.int32)


def _pcm(samples):
    np = _numpy()
    return np.clip(np.rint(samples), -32768, 32767).astype("<i2").tobytes()


def pcm_trim(data, rate, margin_ms=EDGE_MS):
    """Keep the useful sound and at most margin_ms of silence at each edge."""
    np = _numpy()
    samples = _samples(data)
    if not samples.size or not samples.any():
        return b""
    loud = np.abs(samples) > max(1, int(np.max(np.abs(samples)) * SILENCE_FRACTION))
    if not loud.any():
        return b""
    first, last = int(np.argmax(loud)), len(loud) - 1 - int(np.argmax(loud[::-1]))
    margin = rate * margin_ms // 1000
    return _pcm(samples[max(first - margin, 0):min(last + margin, len(samples) - 1) + 1])


def pcm_normalize(data, target=PEAK_TARGET):
    np = _numpy()
    samples = _samples(data)
    peak = int(np.max(np.abs(samples))) if samples.size else 0
    return data if peak == 0 else _pcm(samples * (target / peak))


def read_wav(path):
    """Mono float32 samples at 16 kHz, as Whisper expects them."""
    np = _numpy()
    with wave.open(io.BytesIO(plain_pcm(Path(path).read_bytes())), "rb") as source:
        channels, width = source.getnchannels(), source.getsampwidth()
        rate, frames = source.getframerate(), source.getnframes()
        if width != 2 or channels not in (1, 2) or rate < 8000 or frames <= 0 or frames / rate > WORKER_MAX_SECONDS:
            raise ValueError("unsupported_audio")
        raw = source.readframes(frames)
    audio = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if channels == 2:
        audio = audio.reshape(-1, 2).mean(axis=1)
    if rate != STT_RATE:
        target = int(round(len(audio) * STT_RATE / rate))
        audio = np.interp(np.linspace(0, len(audio) - 1, target), np.arange(len(audio)), audio).astype(np.float32)
    return audio


def worker_main(argv):
    """Worker role: Piper and faster-whisper behind JSON lines on stdin and stdout, as voice_worker.py.

      {"op": "tts", "text": "...", "path": "/tmp/x.wav", "speaker": "pierre"}  → {"ok": true, "seconds": 1.2, ...}
      {"op": "stt", "path": "/tmp/y.wav", "language": "fr", "prompt": "..."}   → {"ok": true, "text": "..."}

    Nothing is kept nor sent elsewhere; the models are read from the disk, never downloaded here.
    """
    started = time.perf_counter()
    parser = argparse.ArgumentParser(prog="kenobi-voice --worker")
    parser.add_argument("--voice", required=True, type=Path, help="fichier .onnx de la voix Piper")
    parser.add_argument("--whisper", required=True, help="dossier ou nom du modèle faster-whisper")
    parser.add_argument("--whisper-root", type=Path, help="dossier des modèles Whisper téléchargés")
    parser.add_argument("--threads", type=int, default=max(2, min(8, (os.cpu_count() or 4) // 2)))
    args = parser.parse_args(argv)

    # Libraries write on the standard output, some of them without Python (onnxruntime, ctranslate2): it becomes the
    # error output, and the replies keep the real one for themselves.
    replies = os.fdopen(os.dup(1), "w", encoding="utf-8", newline="\n")
    os.dup2(2, 1)

    def answer(reply):
        replies.write(json.dumps(reply) + "\n")
        replies.flush()

    import piper  # noqa: PLC0415
    from faster_whisper import WhisperModel  # noqa: PLC0415
    from piper import SynthesisConfig  # noqa: PLC0415

    voice = piper.PiperVoice.load(str(args.voice))
    speakers = dict(voice.config.speaker_id_map or {})
    whisper = WhisperModel(args.whisper, device="cpu", compute_type="int8", cpu_threads=args.threads,
                           download_root=str(args.whisper_root) if args.whisper_root else None, local_files_only=True)
    for _chunk in voice.synthesize("Bonjour.", syn_config=SynthesisConfig(
            speaker_id=sorted(speakers.values())[0] if speakers else None)):
        break

    def speak(request):
        text = " ".join(str(request.get("text") or "").split())
        if not text or len(text) > MAX_TEXT:
            raise ValueError("invalid_text")
        speaker = request.get("speaker")
        speaker_id = speakers.get(speaker) if speakers else None
        if speakers and speaker_id is None:
            speaker_id = sorted(speakers.values())[0]
        scale = float(request.get("length_scale") or 1.0)
        config = SynthesisConfig(speaker_id=speaker_id, length_scale=max(0.8, min(1.25, scale)), normalize_audio=False)
        begin = time.perf_counter()
        rate, pieces = None, []
        for chunk in voice.synthesize(text, syn_config=config):
            rate = chunk.sample_rate
            pieces.append(pcm_trim(chunk.audio_int16_bytes, chunk.sample_rate))
        audio = pcm_normalize(b"".join(piece for piece in pieces if piece))
        if not audio or not rate:
            raise ValueError("empty_synthesis")
        with wave.open(str(request["path"]), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(rate)
            out.writeframes(audio)
        return {"sample_rate": rate, "seconds": round(len(audio) / (2 * rate), 3),
                "took": round(time.perf_counter() - begin, 3)}

    def transcribe(request):
        begin = time.perf_counter()
        audio = read_wav(request["path"])
        language = str(request.get("language") or "fr")
        prompt = str(request.get("prompt") or "")[:MAX_PROMPT] or None
        segments, _info = whisper.transcribe(
            audio, language=None if language == "auto" else language, beam_size=5, temperature=0.0,
            condition_on_previous_text=False, vad_filter=False, without_timestamps=True, initial_prompt=prompt)
        kept = []
        for segment in segments:
            # A passage the model itself judges without speech is not a sentence.
            if segment.no_speech_prob > 0.6 and segment.avg_logprob < -1.0:
                continue
            kept.append(segment.text.strip())
        return {"text": " ".join(part for part in kept if part).strip(),
                "audio_seconds": round(len(audio) / STT_RATE, 2), "took": round(time.perf_counter() - begin, 3)}

    answer({"ready": True, "speakers": speakers, "sample_rate": voice.config.sample_rate, "threads": args.threads,
            "load_seconds": round(time.perf_counter() - started, 2)})
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            operation = request.get("op")
            if operation == "tts":
                reply = {"ok": True, **speak(request)}
            elif operation == "stt":
                reply = {"ok": True, **transcribe(request)}
            elif operation == "ping":
                reply = {"ok": True}
            else:
                reply = {"ok": False, "error": "unknown_op"}
        except Exception as error:  # the request is refused, the process stays alive
            known = isinstance(error, ValueError) and error.args
            reply = {"ok": False, "error": str(error.args[0])[:200] if known else "failed"}
        if isinstance(request, dict) and "id" in request:
            reply["id"] = request["id"]  # the reply says which request it is for
        answer(reply)
    return 0


# ── Command line ────────────────────────────────────────────────────────────


def _print(*values):
    with contextlib.suppress(OSError, ValueError):  # the window may be gone: the voice does without it
        print(*values, flush=True)


def _decimal(value):
    return f"{value:.1f}".replace(".", ",")


def _gigabytes(megabytes):
    return f"{_decimal(megabytes / 1000)} Go"


def _duration(seconds):
    minutes, rest = divmod(int(seconds), 60)
    if not minutes:
        return f"{rest} s"
    return f"{minutes} min {rest} s" if rest else f"{minutes} min"


def _free_space(path):
    path = Path(path)
    while not path.exists() and path != path.parent:
        path = path.parent
    try:
        return shutil.disk_usage(str(path)).free
    except OSError:
        return None


def pretty_path(path, home=None):
    text = str(path)
    home = home or str(Path.home())
    if text == home:
        return "~"
    if text.startswith(home + os.sep):
        return "~" + os.sep + text[len(home) + 1:]
    return text


def _replace_unprintable():
    """A console that cannot write a character replaces it instead of stopping the bridge."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass


def _pause_on_windows():
    """Started by a double click, Windows would close the window before the message could be read."""
    if WINDOWS and sys.stdin and sys.stdin.isatty():
        try:
            input("Appuie sur Entrée pour fermer…")
        except (EOFError, KeyboardInterrupt):
            pass


def _can_open_browser():
    # Without a screen (SSH), Python would open a text browser in this very window.
    return WINDOWS or sys.platform == "darwin" or bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def _open_browser(url):
    """Open Kenobi in the default browser; True when one was launched."""
    try:
        return bool(webbrowser.open(url))
    except Exception:  # noqa: BLE001 - no browser is not an error
        return False


def _bridge_on(port):
    """What answers /health on this port of this computer, or None."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"http://127.0.0.1:{port}/health", timeout=1) as response:
            data = json.loads(response.read(4096).decode("utf-8"))
    except Exception:  # noqa: BLE001 - anything else is "another program"
        return None
    return data if isinstance(data, dict) and data.get("ok") else None


def _interrupt(signum, frame):
    raise KeyboardInterrupt


def _catch_stops():
    """Whatever stops the bridge closes it like Ctrl+C, so that no recording stays in the temporary folder: SIGHUP is a
    window that is closed (nohup has it ignored: it stays so), SIGBREAK is Ctrl+Break."""
    for name in ("SIGTERM", "SIGHUP", "SIGBREAK"):
        signum = getattr(signal, name, None)
        if signum is not None and signal.getsignal(signum) != signal.SIG_IGN:
            with contextlib.suppress(ValueError, OSError):
                signal.signal(signum, _interrupt)


def _remove_old_recordings():
    """What a bridge that was killed in the middle of a request could not remove (Windows closes a window that way)."""
    for folder in Path(tempfile.gettempdir()).glob("kenobi-voix-*"):
        with contextlib.suppress(OSError):
            if time.time() - folder.stat().st_mtime > 3600:  # not those of another bridge, which last a few seconds
                shutil.rmtree(folder, ignore_errors=True)


def _parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="kenobi-voice",
        description="Voix locale de Kenobi : Whisper pour entendre, Piper pour parler, sur cet ordinateur.",
    )
    parser.add_argument("--installer", action="store_true", help="installer la voix, ou compléter et réparer son "
                        "installation")
    parser.add_argument("--oui", "--yes", dest="oui", action="store_true", help="installer sans poser de question")
    parser.add_argument("--whisper", choices=WHISPER_MODELS, help="modèle de transcription : base (léger), small "
                        "(défaut), medium ou large-v3-turbo (plus justes, plus lents)")
    parser.add_argument("--dossier", metavar="DOSSIER",
                        help=f"dossier de la voix ({pretty_path(voice_dir())} par défaut)")
    parser.add_argument("--port", type=int, help=f"port local ({DEFAULT_PORT} par défaut, sinon le suivant libre "
                        f"jusqu'à {SPARE_PORTS[-1]}) ; imposé, il n'est pas remplacé")
    parser.add_argument("--kenobi", metavar="ADRESSE", help="adresse de Kenobi, par exemple "
                        "https://exemple.github.io/kenobi/")
    parser.add_argument("--sans-navigateur", action="store_true", help="ne pas ouvrir Kenobi")
    parser.add_argument("--brancher", action="store_true", help="ouvrir Kenobi pour brancher ce navigateur")
    parser.add_argument("--nouveau-jeton", action="store_true", help="débrancher les navigateurs déjà "
                        "branchés : chacun devra coller un nouveau code")
    parser.add_argument("--version", action="version", version=f"{APP} {VERSION}")
    return parser.parse_args(argv)


def main(argv=None):
    argv = sys.argv[1:] if argv is None else list(argv)
    if "--worker" in argv:
        argv.remove("--worker")
        return worker_main(argv)
    if sys.version_info < (3, 8):
        print("La voix de Kenobi demande Python 3.8 ou plus récent.")
        return 1
    _replace_unprintable()
    args = _parse_args(argv)
    if args.port is not None and not 0 <= args.port <= 65535:
        print(f"Port invalide : {args.port}.")
        return 2
    kenobi = kenobi_page(args.kenobi) if args.kenobi else kenobi_page(EMBEDDED_KENOBI_URL)
    if args.kenobi and not kenobi:
        print(f"Adresse de Kenobi illisible : {args.kenobi} (il faut une adresse http ou https, sans ? ni #).")
        return 2
    if EMBEDDED_KENOBI_URL and not kenobi_page(EMBEDDED_KENOBI_URL):
        print(f"Adresse de Kenobi inscrite dans ce fichier illisible, ignorée : {EMBEDDED_KENOBI_URL!r}")
    root = Path(os.path.abspath(os.path.expanduser(args.dossier))) if args.dossier else voice_dir()

    manifest, problem = load_manifest(root)
    current = manifest["_model"] if manifest else installed_model(root)
    model = args.whisper or current or DEFAULT_WHISPER
    if args.installer or not manifest or model != current:
        if not manifest:
            reason = problem
        elif model != current:
            reason = f"Changement du modèle de transcription : « {current} » devient « {model} »."
        else:
            reason = "Vérification et réparation de la voix locale."
        if not offer_install(root, model, reason, args.oui):
            _pause_on_windows()
            return 1
        manifest, problem = load_manifest(root)
        if not manifest:
            _print(problem)
            _pause_on_windows()
            return 1
        _print()

    engine = LocalEngine(root, say=_print)
    bridge = VoiceBridge(engine, port=DEFAULT_PORT if args.port is None else args.port,
                         origins=allowed_origins(args.kenobi), spare_ports=args.port is None, announce=True)
    try:
        bridge.load_or_create_token(renew=args.nouveau_jeton)
    except OSError as error:
        _print(f"Le pont n'a pas pu enregistrer son code dans {pretty_path(bridge.token_file)} : {error}")
        _pause_on_windows()
        return 1
    _catch_stops()
    _remove_old_recordings()
    try:
        try:
            bridge.start()
        except OSError as error:
            _print(f"Le pont de la voix n'a pas pu démarrer : {error.strerror or error}.")
            _print("Un pont de la voix tourne sans doute déjà dans une autre fenêtre : utilise-la, ou ferme-la puis "
                   "relance celui-ci.")
            _pause_on_windows()
            return 1
        # Already open: a Ctrl+C while this is being written closes the bridge too.
        _announce(bridge, manifest, root, kenobi, args)
        while True:
            time.sleep(0.5)
    except KeyboardInterrupt:
        pass
    finally:
        bridge.close()
    _print("Pont de la voix arrêté : Whisper et Piper sont fermés.")
    return 0


def _announce(bridge, manifest, root, kenobi, args):
    system = platform.system()
    _print(f"Kenobi · voix locale {VERSION}")
    _print(f"  Ordinateur : {socket.gethostname()} ({OS_LABELS.get(system, system)}) · "
           f"Python {platform.python_version()}")
    _print(f"  Voix : {pretty_path(root)} · Piper {manifest['piper'].get('voice') or VOICE} (Pierre, Jessica) · "
           f"Whisper {manifest['_model']}")
    if kenobi:
        _print(f"  Kenobi : {kenobi[1]}")
    for port in bridge.busy_ports:
        other = _bridge_on(port)
        if other and other.get("app") == APP:
            _print(f"  Un autre pont de la voix ({other.get('version', '?')}) tourne déjà sur le port {port} : "
                   f"celui-ci prend le port {bridge.port}.")
        else:
            _print(f"  Le port {port} est pris par un autre programme : celui-ci prend le port {bridge.port}.")
    _print()
    _print(f"Pont de la voix prêt sur {bridge.host}:{bridge.port} : il n'écoute que cet ordinateur.")
    _print("Garde cette fenêtre ouverte pendant les appels ; ferme-la (ou Ctrl+C) pour arrêter la voix.")
    _print("Whisper et Piper démarrent à la première phrase, puis se reposent après 15 minutes sans appel.")
    link = f"{kenobi[1]}#voix={bridge.link_code()}" if kenobi else ""
    wanted = bool(link) and (bridge.token_created or args.brancher) and not args.sans_navigateur
    if wanted and _can_open_browser() and _open_browser(link):
        _print("Kenobi s'ouvre dans ton navigateur, déjà branché.")
    elif link:
        _print(f"Lien qui ouvre Kenobi déjà branché (une seule fois, dans les {LINK_SECONDS // 60} minutes) : {link}")
    _print()
    _print("Code à coller dans Kenobi (réglages de la voix), si la page le demande ; il sert une seule fois :")
    _print(f"  {bridge.window_code()}")


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception:  # noqa: BLE001 - last resort: the message must stay readable
        traceback.print_exc()
        _pause_on_windows()
        sys.exit(1)
