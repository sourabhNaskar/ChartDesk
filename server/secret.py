# Added for this copy: how the API keys and tokens are stored and sent.
# On Windows each secret file is encrypted with Windows' own data protection (DPAPI): a copied or
# shared userdata folder cannot be opened by another Windows user or on another computer. Programs
# running as you can still ask Windows to open it. Elsewhere the file is owner-only (0600).
# urlopen() here never follows a redirect, so a key is only ever sent to the address it is meant for.
import base64
import json
import os
import urllib.request

from .storage import atomic_write, read_json_file


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


urlopen = urllib.request.build_opener(_NoRedirect).open


def _dpapi(data, protect):
    import ctypes

    class Blob(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.c_void_p)]

    crypt32, kernel32 = ctypes.WinDLL("crypt32", use_last_error=True), ctypes.WinDLL("kernel32")
    kernel32.LocalFree.argtypes, kernel32.LocalFree.restype = [ctypes.c_void_p], ctypes.c_void_p
    buf = ctypes.create_string_buffer(data, len(data))
    source, out = Blob(len(data), ctypes.cast(buf, ctypes.c_void_p)), Blob()
    fn = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    fn.argtypes = [ctypes.c_void_p] * 5 + [ctypes.c_uint32, ctypes.c_void_p]
    if not fn(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(out)):
        raise OSError("Windows could not protect the secret")
    try:
        return ctypes.string_at(out.data, out.size)
    finally:
        kernel32.LocalFree(out.data)


CRYPT = _dpapi if os.name == "nt" else None


def write_secret(path, obj):
    raw = json.dumps(obj).encode("utf-8")
    if CRYPT:
        try:
            raw = json.dumps({"dpapi": base64.b64encode(CRYPT(raw, True)).decode("ascii")}).encode("utf-8")
        except Exception as e:  # noqa: BLE001 - keep working, but say so
            print(f"Key saved without encryption: {type(e).__name__}")
    atomic_write(path, raw)


def read_secret(path):
    """The saved values, or {} (also when the file was made on another computer). A file saved
    before encryption is encrypted now."""
    obj = read_json_file(path) or {}
    if "dpapi" not in obj:
        if obj and CRYPT:
            try:
                write_secret(path, obj)
            except OSError:
                pass
        return obj
    try:
        return json.loads(CRYPT(base64.b64decode(obj["dpapi"]), False).decode("utf-8"))
    except Exception:  # noqa: BLE001 - not ours to open: treated as not set
        return {}
