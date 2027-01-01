# Added for this copy: Kotak Neo live prices, READ ONLY. It uses only the access token from the Neo
# app (More > Trade API). No login, TOTP or MPIN is asked for, so there is no trading session and
# nothing here can place an order. The only requests are GETs: price quotes and the scrip list.
# The token is kept in userdata/kotak.json, never sent back to the page and never put in a backup.
import csv
import http.client
import io
import json
import os
import re
import threading
import time
import urllib.parse
import urllib.request

from .secret import read_secret, urlopen, write_secret
from .storage import StoreError, parse_json_object

BASE = "https://mis.kotaksecurities.com/script-details/1.0/"
INDICES = {"^NSEI": ("nse_cm", "Nifty 50"), "^NSEBANK": ("nse_cm", "Nifty Bank"), "^BSESN": ("bse_cm", "SENSEX")}


def _get(url, headers, limit):
    with urlopen(urllib.request.Request(url, headers=headers), timeout=8) as r:
        return r.read(limit)


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def put_live(body, quotes):
    """`quotes(symbols)` -> {symbol: (price, change, percent, time)}, written into a Yahoo /quote
    answer. -> (new body, symbols priced, symbols asked)."""
    data = json.loads(body)
    rows = data["quoteResponse"]["result"]
    live = quotes([r["symbol"] for r in rows])
    for r in rows:
        price, change, pct, when = live.get(r["symbol"]) or (None, None, None, None)
        if not price or price <= 0:
            continue
        r["regularMarketPrice"] = price
        if change is not None:
            r["regularMarketChange"] = change
        if pct is not None:
            r["regularMarketChangePercent"] = pct
        if when and when > (r.get("regularMarketTime") or 0):
            r["regularMarketTime"] = int(when)
    return json.dumps(data).encode("utf-8"), len(live), len(rows)


class Kotak:
    def __init__(self, directory, get=_get, clock=time.time):
        self.dir, self.path = directory, os.path.join(directory, "kotak.json")
        self.get, self.clock = get, clock
        self.lock = threading.Lock()
        self.tokens, self.tokens_at, self.retry_at = {}, 0, 0
        self.note = ""

    def _saved(self):
        return read_secret(self.path)

    def _token(self):
        return self._saved().get("token") or ""

    def _source(self):
        source = self._saved().get("source")
        return source if source in ("yahoo", "fyers") else "kotak"

    def _write(self, **change):
        os.makedirs(self.dir, exist_ok=True)
        saved = {"token": self._token(), "source": self._source(), **change}
        write_secret(self.path, saved)

    def status(self):
        return {"ok": True, "set": bool(self._token()), "source": self._source(), "note": self.note}

    def set_token(self, body):
        obj = parse_json_object(body)
        if "source" in obj:                                  # the Yahoo / Kotak switch
            if obj["source"] not in ("yahoo", "kotak", "fyers"):
                raise StoreError(400, "bad_request", "choose yahoo, kotak or fyers")
            self._write(source=obj["source"])
            self.note, self.retry_at = "", 0
            return self.status()
        token = obj.get("token")
        if not isinstance(token, str) or (token.strip() and not re.fullmatch(r"[A-Za-z0-9_.\-=+/]{10,300}", token.strip())):
            raise StoreError(400, "bad_request", "that does not look like a Kotak access token")
        self._write(token=token.strip(), source="kotak")     # saving a token selects Kotak
        self.note, self.retry_at = "", 0
        if token.strip():
            try:
                got = self.quotes(["RELIANCE.NS"])
                self.note = "Working: live price received." if got else "Kotak sent no price."
            except Exception as e:  # noqa: BLE001 - tell the user, keep the token
                self.note = "Test failed: " + self._why(e)
        return self.status()

    @staticmethod
    def _why(e):
        code = getattr(e, "code", None)
        if code in (401, 403):
            return "Kotak refused the token."
        if code == 429:
            return "too many requests, wait a little."
        return f"Kotak error {code}." if code else "could not reach Kotak or read its answer."

    def _headers(self):
        return {"Authorization": self._token(), "Accept": "application/json"}

    def _scrips(self):
        """NSE symbol -> instrument token, from Kotak's scrip list, once a day."""
        with self.lock:
            if self.tokens and self.clock() - self.tokens_at < 12 * 3600:
                return self.tokens
            answer = json.loads(self.get(BASE + "masterscrip/file-paths", self._headers(), 1 << 20))
            paths = (answer.get("data") or answer)["filesPaths"]
            url = next(p for p in paths if "nse_cm" in p)
            parts = urllib.parse.urlsplit(url)
            if parts.scheme != "https" or not (parts.hostname or "").endswith(".kotaksecurities.com"):
                raise ValueError("unexpected scrip list address")
            text = self.get(url, {}, 32 << 20).decode("utf-8", "replace")     # a public file: no token
            found = {}
            for row in csv.DictReader(io.StringIO(text)):
                row = {(k or "").strip().rstrip(";"): (v or "").strip() for k, v in row.items() if isinstance(v, str)}
                name, _, series = row.get("pTrdSymbol", "").rpartition("-")
                if series in ("EQ", "BE") and row.get("pSymbol") and (series == "EQ" or name not in found):
                    found[name] = row["pSymbol"]
            if not found:
                raise ValueError("no symbols in the scrip list")
            self.tokens, self.tokens_at = found, self.clock()
            return found

    def quotes(self, symbols):
        """{Yahoo symbol: Kotak quote} for the NSE shares and the three indices in `symbols`."""
        want = {s: INDICES[s] for s in symbols if s in INDICES}
        shares = [s for s in symbols if s.endswith(".NS")]
        if shares:
            table = self._scrips()
            want.update({s: ("nse_cm", table[s[:-3]]) for s in shares if s[:-3] in table})
        out, items = {}, list(want.items())
        for i in range(0, len(items), 50):
            part = items[i:i + 50]
            names = ",".join(f"{seg}|{tok}" for _, (seg, tok) in part)
            url = BASE + "quotes/neosymbol/" + urllib.parse.quote(names, safe="|,") + "/all"
            rows = json.loads(self.get(url, self._headers(), 1 << 21))
            if not isinstance(rows, list):
                raise ValueError("unexpected quote answer")
            for q in rows:
                if not isinstance(q, dict):
                    continue
                for sym, (seg, tok) in part:
                    if q.get("exchange") == seg and str(tok).lower() in (
                            str(q.get("exchange_token", "")).lower(), str(q.get("display_symbol", "")).lower()):
                        out[sym] = q
        return out

    def patch(self, body):
        """Put Kotak's live price into a Yahoo /quote answer. On any trouble the answer is unchanged."""
        if not self._token() or self._source() != "kotak" or self.clock() < self.retry_at:
            return body

        def live(symbols):
            return {s: (_num(q.get("ltp")), _num(q.get("change")), _num(q.get("per_change")),
                        _num(q.get("lstup_time"))) for s, q in self.quotes(symbols).items()}

        try:
            body, count, total = put_live(body, live)
            self.note = f"Live prices on ({count} of {total})."
        except Exception as e:  # noqa: BLE001 - live prices are an extra; never break the quotes
            self.note, self.retry_at = "Live prices paused: " + self._why(e), self.clock() + 60
        return body
