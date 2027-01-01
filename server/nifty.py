# Added for this copy: a "Nifty 50" watchlist that is kept up to date from the official list.
import json
import os
import threading
import time

from .extras import nifty_list
from .storage import StoreError, atomic_write, read_json_file

# used when the official list cannot be downloaded (first start, no internet)
NIFTY50 = """ADANIENT ADANIPORTS APOLLOHOSP ASIANPAINT AXISBANK BAJAJ-AUTO BAJFINANCE BAJAJFINSV BEL BHARTIARTL
CIPLA COALINDIA DRREDDY EICHERMOT ETERNAL GRASIM HCLTECH HDFCBANK HDFCLIFE HINDALCO HINDUNILVR ICICIBANK ITC INFY
INDIGO JSWSTEEL JIOFIN KOTAKBANK LT M&M MARUTI MAXHEALTH NTPC NESTLEIND ONGC POWERGRID RELIANCE SBILIFE SHRIRAMFIN
SBIN SUNPHARMA TCS TATACONSUM TMPV TATASTEEL TECHM TITAN TRENT ULTRACEMCO WIPRO""".split()
LIST_ID = "nifty50"
CHECK_EVERY_S = 6 * 3600


def symbols_of(csv_text):
    lines = [line.split(",") for line in csv_text.splitlines() if line.strip()]
    col = lines[0].index("Symbol")
    out = [row[col].strip() + ".NS" for row in lines[1:] if len(row) > col and row[col].strip()
           and not row[col].strip().upper().startswith("DUMMY")]
    return out if 45 <= len(out) <= 55 else None


def apply(userdata, symbols, fresh, clock=time.time):
    """Put `symbols` into the "Nifty 50" list of the saved data. The list is added (and shown) the
    first time; after that only its symbols change, and only from a fresh download (`fresh`). A list
    the user removed stays removed. False when nothing is saved yet."""
    marker = os.path.join(userdata.dir, "nifty50.json")
    added = bool(read_json_file(marker))
    seen = [False]

    def change(doc):
        if doc is None:
            return None
        seen[0] = True
        lists = doc.get("watchlists")
        if not isinstance(lists, list):
            return None
        mine = next((w for w in lists if w.get("id") == LIST_ID), None)
        if mine is None:
            if added:
                return None
            mine = {"id": LIST_ID, "name": "Nifty 50", "sections": [], "sort": None, "flags": {}, "column": None}
            lists.append(mine)
            doc["activeWatchlist"] = LIST_ID
        else:
            have = [s for sec in mine.get("sections", []) for s in sec.get("symbols", [])]
            if not fresh or set(have) == set(symbols):
                return None
        mine["sections"] = [{"id": "n50", "name": "", "symbols": list(symbols), "collapsed": False}]
        doc["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(clock()))
        return doc

    userdata.update(change)
    if seen[0] and not added:
        atomic_write(marker, json.dumps({"added": True}).encode("utf-8"))
    return seen[0]


def refresh(userdata, fetch=nifty_list):
    try:
        symbols = symbols_of(fetch("ind_nifty50list.csv", 45)["csv"])
    except (StoreError, ValueError, IndexError):
        symbols = None
    return apply(userdata, symbols or list(NIFTY50), symbols is not None)


def start_updater(userdata):
    def run():
        while True:
            try:
                saved = refresh(userdata)
            except Exception as e:  # noqa: BLE001 - a failed update must never stop the app
                print(f"Nifty 50 update skipped: {type(e).__name__}")
                saved = True
            time.sleep(CHECK_EVERY_S if saved else 30)
    threading.Thread(target=run, daemon=True).start()
