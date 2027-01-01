"""Keep the tests on this computer. Importing this module is enough; every `test_*.py` does it before Kenobi's code.

Whoever runs the tests may have real provider keys in the environment: a request meant for nobody would then reach a
real service with a real key, and could cost money. So the inherited keys and settings are forgotten for the whole run
(a test that needs one sets a fake one), and a connection that would leave the computer fails loudly.
"""
import ipaddress
import os
import socket


class RealNetworkError(AssertionError):
    """A test tried to reach something else than this computer."""


def _inherited(name):
    return name.endswith("_API_KEY") or name.startswith("KENOBI_") or name.lower() in (
        "http_proxy", "https_proxy", "all_proxy")


for _name in [name for name in os.environ if _inherited(name)]:
    del os.environ[_name]


def _stays_here(address):
    host = address[0]
    if host in ("", "localhost"):
        return True
    try:
        ip = ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        return False
    return ip.is_loopback or ip.is_unspecified


def _guarded(method):
    def connect(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6) and not _stays_here(address):
            raise RealNetworkError(f"the tests must stay on this computer, not reach {address[0]}:{address[1]}")
        return method(self, address)
    return connect


if not getattr(socket.socket, "kenobi_hermetic", False):  # once, even when imported under two names
    socket.socket.connect = _guarded(socket.socket.connect)
    socket.socket.connect_ex = _guarded(socket.socket.connect_ex)
    socket.socket.kenobi_hermetic = True
