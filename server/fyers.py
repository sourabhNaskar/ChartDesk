# Added for this copy: Fyers live prices. It only logs in and reads quotes; there is no order code.
# Create the Fyers app with the "Market Data" permission, so its token cannot place orders at all.
# App ID, Secret ID and the day's token are kept in userdata/fyers.json, never sent back to the
# page and never put in a backup.
import hashlib
import json
import os
import re
import time
import urllib.parse
import urllib.request

from .kotak import _num, put_live
from .secret import read_secret, urlopen, write_secret
from .storage import StoreError, parse_json_object

API = "https://api-t1.fyers.in/api/v3/"
QUOTES = "https://api-t1.fyers.in/data/quotes?symbols="
REDIRECT = "https://127.0.0.1"
INDICES = {"^NSEI": "NSE:NIFTY50-INDEX", "^NSEBANK": "NSE:NIFTYBANK-INDEX", "^BSESN": "BSE:SENSEX-INDEX"}


def _call(url, headers, body=None):
    with urlopen(urllib.request.Request(url, data=body, headers=headers), timeout=8) as r:
        return json.loads(r.read(1 << 21))


class Fyers:
    def __init__(self, directory, call=_call, clock=time.time):
        self.dir, self.path = directory, os.path.join(directory, "fyers.json")
        self.call, self.clock = call, clock
        self.retry_at, self.note = 0, ""

    def _saved(self):
        return read_secret(self.path)

    def _write(self, saved):
        os.makedirs(self.dir, exist_ok=True)
        write_secret(self.path, saved)

    def status(self):
        s = self._saved()
        login = ""
        if s.get("app"):
            login = API + "generate-authcode?" + urllib.parse.urlencode(
                {"client_id": s["app"], "redirect_uri": s["redirect"], "response_type": "code", "state": "chartdesk"})
        return {"ok": True, "set": bool(s.get("app")), "logged": bool(s.get("token")), "login": login, "note": self.note}

    def save(self, body):
        """{app, secret, redirect} to set up, {code} to finish a login, {app: ""} to remove."""
        obj = parse_json_object(body)
        if not all(isinstance(v, str) and len(v) <= 4000 for v in obj.values()):
            raise StoreError(400, "bad_request", "type the values as text")
        self.note, self.retry_at = "", 0
        if "code" in obj:
            return self._login(obj["code"].strip())
        app, secret = obj.get("app", "").strip(), obj.get("secret", "").strip()
        redirect = obj.get("redirect", "").strip() or REDIRECT
        if app:
            if not (re.fullmatch(r"[A-Za-z0-9\-]{5,60}", app) and re.fullmatch(r"[A-Za-z0-9]{5,80}", secret)
                    and re.fullmatch(r"https?://[^\s]{3,200}", redirect)):
                raise StoreError(400, "bad_request", "check the App ID, Secret ID and redirect URL")
            self._write({"app": app, "secret": secret, "redirect": redirect})
        else:
            self._write({})
        return self.status()

    def _login(self, pasted):
        s = self._saved()
        if not s.get("app"):
            raise StoreError(400, "bad_request", "save the App ID and Secret ID first")
        code = urllib.parse.parse_qs(urllib.parse.urlsplit(pasted).query).get("auth_code", [pasted])[0]
        if not re.fullmatch(r"[A-Za-z0-9_.\-]{20,3000}", code):
            raise StoreError(400, "bad_request", "paste the whole address of the page Fyers opened")
        body = {"grant_type": "authorization_code", "code": code,
                "appIdHash": hashlib.sha256(f"{s['app']}:{s['secret']}".encode()).hexdigest()}
        try:
            token = self.call(API + "validate-authcode", {"Content-Type": "application/json"},
                              json.dumps(body).encode("utf-8"))["access_token"]
        except (OSError, ValueError, KeyError, TypeError):
            raise StoreError(502, "fyers_failed", "Fyers did not accept the login. Log in again and paste the new address.")
        self._write({**s, "token": token})
        try:
            got = self.quotes(["RELIANCE.NS"])
            self.note = "Working: live price received." if got else "Logged in, but Fyers sent no price."
        except Exception:  # noqa: BLE001 - the login stays, the user is told
            self.note = "Logged in, but the price test failed. Check the app has the Market Data permission."
        return self.status()

    def quotes(self, symbols):
        """{Yahoo symbol: (price, change, percent, time)} for NSE shares and the three indices."""
        s = self._saved()
        want = {INDICES[x]: x for x in symbols if x in INDICES}
        want.update({f"NSE:{x[:-3]}-EQ": x for x in symbols if x.endswith(".NS")})
        out, names = {}, list(want)
        headers = {"Authorization": f"{s.get('app')}:{s.get('token')}"}
        for i in range(0, len(names), 50):
            answer = self.call(QUOTES + urllib.parse.quote(",".join(names[i:i + 50]), safe=",:"), headers)
            if answer.get("s") != "ok":
                raise ValueError("Fyers answered with an error")
            for item in answer.get("d") or []:
                v = item.get("v") or {}
                if item.get("n") in want and item.get("s") == "ok":
                    out[want[item["n"]]] = (_num(v.get("lp")), _num(v.get("ch")), _num(v.get("chp")), _num(v.get("tt")))
        return out

    def patch(self, body):
        """Put Fyers' live price into a Yahoo /quote answer. On any trouble the answer is unchanged."""
        if not self._saved().get("token") or self.clock() < self.retry_at:
            return body
        try:
            body, count, total = put_live(body, self.quotes)
            self.note = f"Live prices on ({count} of {total})."
        except Exception:  # noqa: BLE001 - live prices are an extra; never break the quotes
            self.note, self.retry_at = "Live prices paused. Log in to Fyers again (needed every day).", self.clock() + 60
        return body
