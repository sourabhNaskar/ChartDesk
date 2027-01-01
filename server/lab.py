# Added for this copy: read-only data from Market Lab (a separate app) for "Ask AI", if it is running
# on this computer. Only GETs to fixed addresses; never its broker or key routes (/api/rt/*).
# The Gemini key stays here in ChartDesk: nothing is ever sent to Market Lab except the stock's name.
import http.client
import json
import re
import time
import urllib.parse

PORT = 8810
MAX_BYTES = 2 * 1024 * 1024


def _get(path, port, timeout):
    # http.client: straight to this computer, no proxy, and a redirect is never followed
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        c.request("GET", path)
        r = c.getresponse()
        data = json.loads(r.read(MAX_BYTES).decode("utf-8")) if r.status == 200 else None
        return None if isinstance(data, dict) and data.get("error") else data
    except ValueError:
        return None
    finally:
        c.close()


def _small(v, depth=0):
    """Keep the answer short: a few items of each list, no chart paths."""
    if isinstance(v, dict):
        return {k: _small(x, depth + 1) for k, x in list(v.items())[:30]
                if k not in ("path", "candles", "spark", "hist") and x not in (None, [], {}, "")} if depth < 4 else "..."
    if isinstance(v, list):
        return [_small(x, depth + 1) for x in v[:12]] if depth < 4 else "..."
    if isinstance(v, float):
        return round(v, 2)
    return v[:120] if isinstance(v, str) else v


def _real(data):
    """Market Lab answers with empty rows while it is still loading or cannot reach NSE."""
    if not isinstance(data, dict):
        return bool(data)
    if "row" in data:
        return (data["row"] or {}).get("ltp") is not None
    if "sectors" in data:
        return any(x.get("v") is not None for x in data["sectors"])
    if "trades" in data:
        return bool(data["trades"])
    return True


def facts(symbol, port=PORT):
    """Text for the AI, or "" when Market Lab is not running."""
    parts = [("SECTORS TODAY", "/api/horizon?range=today", 2000)]
    name = symbol[:-3] if symbol.endswith(".NS") else ""
    if name and re.fullmatch(r"[A-Z0-9&\-]{1,20}", name):
        parts.insert(0, ("THIS STOCK", "/api/stock?sym=" + urllib.parse.quote(name, safe=""), 2000))
    parts += [("SWING STRATEGY SUMMARY", "/api/lab/swing", 1200), ("PAPER JOURNAL", "/api/lab/journal", 800)]
    out, end = [], time.monotonic() + 12
    for title, path, size in parts:
        if time.monotonic() > end:
            break
        try:
            data = _get(path, port, 5)
        except TimeoutError:
            continue
        except (OSError, http.client.HTTPException):
            break                                   # not running
        if data and _real(data):
            out.append(title + ": " + json.dumps(_small(data), ensure_ascii=False, separators=(",", ":"))[:size])
    return "\n".join(out)
