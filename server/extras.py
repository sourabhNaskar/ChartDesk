# Added for this copy: saved screens (userdata/screens.json) and automatic backup to a second
# folder with restore. Backups never contain keys (keys.json is not read here).
import http.client
import json
import os
import re
import time
import urllib.request

from .storage import StoreError, FolderLock, atomic_write, parse_json_object, read_json_file, \
    serialize, validate_doc
from .upstream import UA

MAX_SCREENS_BYTES = 512 * 1024
KEEP = 30
AUTO_RE = re.compile(r"^chartdesk-auto-\d{4}-\d{2}-\d{2}\.json$")
CLOSE_RE = re.compile(r"^chartdesk-close-\d{8}-\d{6}\.json$")
ANY_RE = re.compile(r"^chartdesk-(auto-\d{4}-\d{2}-\d{2}|close-\d{8}-\d{6}|before-restore-\d{8}-\d{6}(-\d+)?)\.json$")
APP_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


NIFTY_DIRS = ("https://niftyindices.com/IndexConstituent/",
              "https://nsearchives.nseindia.com/content/indices/")
NIFTY_URLS = tuple(d + "ind_nifty500list.csv" for d in NIFTY_DIRS)


def nifty_list(name, at_least):
    return nifty500(tuple(d + name for d in NIFTY_DIRS), at_least)


def nifty500(urls=NIFTY_URLS, at_least=450):
    """An official index list, fetched fresh from fixed addresses (no input from the page)."""
    for url in urls:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/csv,*/*"})
            with urllib.request.urlopen(req, timeout=12) as r:
                text = r.read(512 * 1024).decode("utf-8-sig")
        except (OSError, ValueError, http.client.HTTPException):
            continue
        lines = text.splitlines()
        if len(lines) > at_least and "Symbol" in lines[0].split(","):
            return {"ok": True, "csv": text}
    raise StoreError(502, "unavailable", "Could not download the list. Download ind_nifty500list.csv "
                     "from niftyindices.com and load it with Choose File.")


class Extras:
    def __init__(self, userdata, clock=time.time):
        self.userdata = userdata                      # UserDataStore
        self.clock = clock
        self.screens_path = os.path.join(userdata.dir, "screens.json")
        self.config_path = os.path.join(userdata.dir, "backup.json")
        self.last_error = None

    # ---- folder -----------------------------------------------------------------------------
    def folder(self):
        cfg = read_json_file(self.config_path) or {}
        if isinstance(cfg.get("folder"), str):
            return cfg["folder"] or None
        # automatic from the start only for the app's own data folder (never for test folders)
        if os.path.abspath(self.userdata.dir) == os.path.join(APP_ROOT, "userdata"):
            return os.path.join(os.path.expanduser("~"), "ChartDesk-Backups")
        return None

    def set_folder(self, body):
        folder = parse_json_object(body).get("folder")
        if not isinstance(folder, str) or len(folder) > 500:
            raise StoreError(400, "bad_request", "folder: a full path, or empty to switch off")
        folder = folder.strip().strip('"')
        if folder:
            if not os.path.isabs(folder):
                raise StoreError(400, "bad_request", "give the full path, such as D:\\ChartDeskBackup")
            try:
                os.makedirs(folder, exist_ok=True)
            except OSError as e:
                raise StoreError(400, "bad_request", f"cannot use that folder: {e.strerror}")
        os.makedirs(self.userdata.dir, exist_ok=True)
        atomic_write(self.config_path, json.dumps({"folder": folder}).encode("utf-8"))
        self.mirror()
        return self.status()

    # ---- screens ----------------------------------------------------------------------------
    def read_screens(self):
        return read_json_file(self.screens_path) or {}

    def write_screens(self, body):
        obj = parse_json_object(body)
        self._check_screens(obj)
        os.makedirs(self.userdata.dir, exist_ok=True)
        with self.userdata.lock, FolderLock(self.userdata.dir):
            atomic_write(self.screens_path, serialize(obj))
        self.mirror()
        return {"ok": True}

    @staticmethod
    def _check_screens(obj):
        if not isinstance(obj, dict) or not isinstance(obj.get("screens", []), list) \
                or not isinstance(obj.get("symbols", ""), str):
            raise StoreError(400, "bad_request", "expected {screens: [...], symbols: text}")

    # ---- backup ------------------------------------------------------------------------------
    def _snapshot(self):
        out = {"app": "chartdesk-backup", "savedAt": int(self.clock() * 1000)}
        data, _, _ = self.userdata.read()
        if data is not None:
            doc = json.loads(data.decode("utf-8"))
            doc.pop("keys", None)
            out["userdata"] = doc
        screens = read_json_file(self.screens_path)
        if screens is not None:
            out["screens"] = screens
        return out

    def mirror(self):
        """Update today's copy. A failure is recorded, never raised: the normal save must succeed."""
        try:
            folder = self.folder()
            if not folder:
                return None
            snap = self._snapshot()
            if "userdata" not in snap and "screens" not in snap:
                return None
            os.makedirs(folder, exist_ok=True)
            name = "chartdesk-auto-%s.json" % time.strftime("%Y-%m-%d", time.localtime(self.clock()))
            path = os.path.join(folder, name)
            old = read_json_file(path) or {}
            for part in ("userdata", "screens"):        # never drop a part that was already saved
                if part not in snap and part in old:
                    snap[part] = old[part]
            atomic_write(path, serialize(snap))
            for extra in sorted(n for n in os.listdir(folder) if AUTO_RE.match(n))[:-KEEP]:
                os.remove(os.path.join(folder, extra))
            self.last_error = None
            return name
        except (OSError, ValueError, StoreError) as e:
            self.last_error = str(e)[:200]
            return None

    def on_close(self):
        """A separate dated-and-timed copy when the app is closed; skipped when nothing changed
        since the last one. The newest KEEP are kept. Never raises."""
        try:
            self.mirror()
            folder = self.folder()
            if not folder or not os.path.isdir(folder):
                return None
            snap = self._snapshot()
            if "userdata" not in snap and "screens" not in snap:
                return None
            old = sorted(n for n in os.listdir(folder) if CLOSE_RE.match(n))
            last = read_json_file(os.path.join(folder, old[-1])) if old else None
            if last and all(last.get(k) == snap.get(k) for k in ("userdata", "screens")):
                return None
            name = "chartdesk-close-%s.json" % time.strftime("%Y%m%d-%H%M%S", time.localtime(self.clock()))
            atomic_write(os.path.join(folder, name), serialize(snap))
            for extra in sorted(set(old) | {name})[:-KEEP]:
                os.remove(os.path.join(folder, extra))
            return name
        except (OSError, ValueError, StoreError) as e:
            self.last_error = str(e)[:200]
            return None

    def status(self):
        folder, files = self.folder(), []
        if folder and os.path.isdir(folder):
            for name in os.listdir(folder):
                if ANY_RE.match(name):
                    st = os.stat(os.path.join(folder, name))
                    files.append({"name": name, "bytes": st.st_size, "modified": int(st.st_mtime)})
        files.sort(key=lambda f: (f["modified"], f["name"]), reverse=True)
        return {"ok": True, "folder": folder or "", "files": files, "error": self.last_error}

    def backup_now(self):
        name = self.mirror()
        if not name:
            raise StoreError(400, "no_backup", self.last_error or "set a folder and save something first")
        return self.status()

    def restore(self, body):
        name = parse_json_object(body).get("name")
        folder = self.folder()
        if not folder or not isinstance(name, str) or not ANY_RE.match(name):
            raise StoreError(400, "bad_request", "unknown backup")
        snap = read_json_file(os.path.join(folder, name))
        if not isinstance(snap, dict) or snap.get("app") != "chartdesk-backup":
            raise StoreError(400, "bad_request", "that file is not a readable ChartDesk backup")
        doc, screens = snap.get("userdata"), snap.get("screens")
        if doc is not None:
            why = validate_doc(doc)
            if why:
                raise StoreError(400, "bad_request", why)
        if screens is not None:
            self._check_screens(screens)
        # safety copy of what is there now; if it cannot be written, nothing is restored
        stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(self.clock()))
        safety, n = f"chartdesk-before-restore-{stamp}.json", 1
        while os.path.exists(os.path.join(folder, safety)):
            n += 1
            safety = f"chartdesk-before-restore-{stamp}-{n}.json"
        atomic_write(os.path.join(folder, safety), serialize(self._snapshot()))
        os.makedirs(self.userdata.dir, exist_ok=True)
        if screens is not None:
            with self.userdata.lock, FolderLock(self.userdata.dir):
                atomic_write(self.screens_path, serialize(screens))
        if doc is not None:
            _, tag, _ = self.userdata.read()
            self.userdata.write(serialize(doc), tag, "before-import")
        return {"ok": True, "safety": safety}
