// Screener and backtest maths (no page code here, so it can be tested with node).
export const FIELDS = {
  price: "Price ₹", vol: "Volume", vol1d: "Volume 1 day ago", vol2w: "Weekly volume 2 weeks ago",
  volx: "Volume ÷ 20-day average", nearhigh: "% of 20-day high", rsi: "RSI 14", adx: "ADX 14",
  ema20: "EMA 20", ema50: "EMA 50", ema100: "EMA 100", ema200: "EMA 200", sma50: "SMA 50", sma200: "SMA 200",
  wclose: "Weekly close", wema100: "Weekly EMA 100", wema200: "Weekly EMA 200",
  mclose: "Monthly close", mema100: "Monthly EMA 100", mema200: "Monthly EMA 200",
};
const f = (field, op, ref) => (typeof ref === "number" ? { field, op, value: ref } : { field, op, ref });
export const BUILTIN = [
  { name: "EMA + Volume Breakout", filters: [f("ema100", ">=", "ema200"), f("vol", ">", "vol1d"), f("vol", ">", "vol2w"), f("price", ">", 100)] },
  { name: "Weekly EMA Pullback", filters: [f("wclose", "<", "wema100"), f("wclose", ">=", "wema200")] },
  { name: "Monthly EMA Pullback", filters: [f("mclose", "<", "mema100"), f("mclose", ">=", "mema200")] },
  { name: "EMA 50 Support Zone", filters: [f("price", "<=", "ema200"), f("price", "<=", "ema100"), f("vol", ">", 20000), f("price", ">", 100), f("price", ">=", "ema50")] },
  { name: "RSI + ADX Breakout", filters: [f("price", ">", "sma50"), f("sma50", ">", "sma200"), f("price", ">", "sma200"), f("rsi", ">", 55), f("rsi", "<", 70),
    f("volx", ">", 1.5), f("nearhigh", ">", 97), f("adx", ">", 20), f("price", ">", 50)] },
];

const blank = n => new Array(n).fill(null);

export function sma(a, n){
  const out = blank(a.length); let sum = 0;
  for(let i = 0; i < a.length; i++){ sum += a[i]; if(i >= n) sum -= a[i - n]; if(i >= n - 1) out[i] = sum / n; }
  return out;
}
export function ema(a, n){
  const out = blank(a.length), k = 2 / (n + 1); let sum = 0, v = null;
  for(let i = 0; i < a.length; i++){
    if(i < n){ sum += a[i]; if(i === n - 1) v = sum / n; } else v += k * (a[i] - v);
    out[i] = v;
  }
  return out;
}
export function rsi(c, n = 14){
  const out = blank(c.length); let g = 0, l = 0;
  for(let i = 1; i < c.length; i++){
    const d = c[i] - c[i - 1], up = Math.max(d, 0), down = Math.max(-d, 0);
    if(i <= n){ g += up / n; l += down / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + down) / n; }
    if(i >= n) out[i] = l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l);
  }
  return out;
}
export function adx(bars, n = 14){
  const out = blank(bars.length); let tr = 0, p = 0, m = 0, dxSum = 0, v = null;
  for(let i = 1; i < bars.length; i++){
    const b = bars[i], a = bars[i - 1], up = b.h - a.h, down = a.l - b.l;
    const t = Math.max(b.h - b.l, Math.abs(b.h - a.c), Math.abs(b.l - a.c));
    const pd = up > down && up > 0 ? up : 0, md = down > up && down > 0 ? down : 0;
    if(i <= n){ tr += t; p += pd; m += md; } else { tr += t - tr / n; p += pd - p / n; m += md - m / n; }
    if(i < n) continue;
    const pi = tr ? 100 * p / tr : 0, mi = tr ? 100 * m / tr : 0, dx = pi + mi ? 100 * Math.abs(pi - mi) / (pi + mi) : 0;
    if(i < 2 * n - 1) dxSum += dx;
    else if(i === 2 * n - 1) v = (dxSum + dx) / n;
    else v = (v * (n - 1) + dx) / n;
    out[i] = v;
  }
  return out;
}

export const weekKey = t => Math.floor((t + 3 * 86400) / 604800);          // Monday to Sunday
export const monthKey = t => { const d = new Date(t * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };

// Weekly / monthly figures AS THEY STOOD on each day: finished periods plus the one in progress,
// whose close is that day's close. So a backtest never sees a later day.
function periodSeries(bars, key, lengths){
  const n = bars.length, close = blank(n), twoAgo = blank(n);
  const emas = lengths.map(len => ({ len, k: 2 / (len + 1), count: 0, sum: 0, v: null, out: blank(n) }));
  const vols = []; let cur = null, vol = 0, last = null;
  for(let i = 0; i < n; i++){
    const k = key(bars[i].t);
    if(cur !== null && k !== cur){                      // the previous period is finished
      vols.push(vol); vol = 0;
      for(const e of emas){ e.count++; if(e.count <= e.len){ e.sum += last; if(e.count === e.len) e.v = e.sum / e.len; } else e.v += e.k * (last - e.v); }
    }
    cur = k; vol += bars[i].v; last = bars[i].c; close[i] = last;
    twoAgo[i] = vols.length >= 2 ? vols[vols.length - 2] : null;
    for(const e of emas){
      if(e.count >= e.len) e.out[i] = e.v + e.k * (last - e.v);
      else if(e.count === e.len - 1) e.out[i] = (e.sum + last) / e.len;
    }
  }
  return { close, twoAgo, emas: emas.map(e => e.out) };
}

/** All fields as arrays, one value per daily bar. bars: [{t,o,h,l,c,v}] oldest first. */
export function series(bars){
  const c = bars.map(b => b.c), v = bars.map(b => b.v), n = bars.length;
  const w = periodSeries(bars, weekKey, [100, 200]), m = periodSeries(bars, monthKey, [100, 200]);
  const volx = blank(n), nearhigh = blank(n), vol1d = blank(n); let sum = 0;
  for(let i = 0; i < n; i++){
    if(i) vol1d[i] = v[i - 1];
    if(i >= 20){ if(sum > 0) volx[i] = v[i] / (sum / 20); sum -= v[i - 20]; }
    sum += v[i];
    if(i >= 19){ let hi = 0; for(let j = i - 19; j <= i; j++) hi = Math.max(hi, bars[j].h); nearhigh[i] = c[i] / hi * 100; }
  }
  return { price: c, vol: v, vol1d, volx, nearhigh, vol2w: w.twoAgo, rsi: rsi(c), adx: adx(bars),
    ema20: ema(c, 20), ema50: ema(c, 50), ema100: ema(c, 100), ema200: ema(c, 200), sma50: sma(c, 50), sma200: sma(c, 200),
    wclose: w.close, wema100: w.emas[0], wema200: w.emas[1], mclose: m.close, mema100: m.emas[0], mema200: m.emas[1] };
}

const OPS = { ">": (a, b) => a > b, "<": (a, b) => a < b, ">=": (a, b) => a >= b, "<=": (a, b) => a <= b };
export const validFilter = x => !!x && x.field in FIELDS && x.op in OPS && (x.ref ? x.ref in FIELDS : Number.isFinite(x.value));
export function matches(s, filters, i){
  return filters.length > 0 && filters.every(x => {
    if(!validFilter(x)) return false;
    const a = s[x.field][i], b = x.ref ? s[x.ref][i] : x.value;
    return a !== null && b !== null && OPS[x.op](a, b);
  });
}
export const usesMonthly = filters => filters.some(x => /^m(close|ema)/.test(x.field) || /^m(close|ema)/.test(x.ref || ""));
export const label = x => `${FIELDS[x.field]} ${x.op} ${x.ref ? FIELDS[x.ref] : x.value}`;

/** One stock. Signal = first day the rules become true; buy at the next day's open.
    Exit at stop, target (both on the same day counts as stop) or the close after `days` days.
    stop/target/cost in percent. A trade still running at the end is returned with open:true. */
export function backtest(bars, filters, { stop = 5, target = 10, days = 20, cost = 0.2, from = 0 } = {}){
  const s = series(bars), trades = [];
  let was = bars.length ? matches(s, filters, 0) : false;
  for(let i = 1; i < bars.length - 1; i++){
    const now = matches(s, filters, i), fresh = now && !was;
    was = now;
    if(!fresh || bars[i + 1].t < from) continue;
    const start = i + 1, buy = bars[start].o, sl = stop > 0 ? buy * (1 - stop / 100) : -Infinity, tg = target > 0 ? buy * (1 + target / 100) : Infinity;
    let j = start, sell = null, why = "";
    for(; j < bars.length; j++){
      const b = bars[j];
      if(b.l <= sl){ sell = j === start ? sl : Math.min(b.o, sl); why = "stop-loss"; break; }
      if(b.h >= tg){ sell = j === start ? tg : Math.max(b.o, tg); why = "target"; break; }
      if(j - start + 1 >= days){ sell = b.c; why = "time"; break; }
    }
    const open = sell === null;
    if(open){ j = bars.length - 1; sell = bars[j].c; why = "still open"; }
    trades.push({ entry: bars[start].t, exit: bars[j].t, buy, sell, why, open, ret: (sell / buy - 1) * 100 - cost });
    // one position per stock: look again only after this one has closed
    for(let k = i + 1; k <= j && k < bars.length; k++) was = matches(s, filters, k);
    i = j;
    if(open) break;
  }
  return trades;
}

/** Figures for finished trades. "drop" is the biggest fall of the running total of trade results,
    in percent of ONE position, trades taken in order of their exit. */
export function summary(trades){
  const done = trades.filter(t => !t.open).sort((a, b) => a.exit - b.exit);
  if(!done.length) return { trades: 0 };
  let total = 0, peak = 0, drop = 0;
  for(const t of done){ total += t.ret; peak = Math.max(peak, total); drop = Math.max(drop, peak - total); }
  const r = done.map(t => t.ret);
  return { trades: done.length, winRate: r.filter(x => x > 0).length / r.length * 100, average: total / r.length,
    best: Math.max(...r), worst: Math.min(...r), total, drop };
}

/** Why results look as they do: how trades ended, and the win rate needed just to break even. */
export function diagnose(trades){
  const done = trades.filter(t => !t.open);
  const mean = a => a.length ? a.reduce((x, t) => x + t.ret, 0) / a.length : 0;
  const exits = {};
  for(const why of ["stop-loss", "target", "time"]){ const a = done.filter(t => t.why === why); exits[why] = { count: a.length, average: mean(a) }; }
  const win = mean(done.filter(t => t.ret > 0)), loss = -mean(done.filter(t => t.ret <= 0));
  return { exits, avgWin: win, avgLoss: loss, needed: win + loss > 0 ? loss / (win + loss) * 100 : null };
}

/** Yahoo chart answer -> daily bars (date in the exchange's own time). */
export function barsOf(json){
  const r = json?.chart?.result?.[0], q = r?.indicators?.quote?.[0];
  if(!r?.timestamp || !q) return [];
  const off = r.meta?.gmtoffset || 0, out = [];
  r.timestamp.forEach((t, i) => {
    const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
    if([o, h, l, c].every(x => x > 0)) out.push({ t: t + off, o, h, l, c, v: q.volume?.[i] || 0 });
  });
  return out;
}

/** Symbols from a pasted list or a CSV with a "Symbol" column (the NSE index files have one).
    A bare name gets ".NS". */
export function parseSymbols(text){
  const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim());
  if(!lines.length) return [];
  const cells = l => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map(x => x.replace(/,$/, "").replace(/^"|"$/g, "").trim());
  const col = cells(lines[0]).findIndex(h => h.toLowerCase() === "symbol");
  const raw = col >= 0 ? lines.slice(1).map(l => cells(l)[col] || "") : lines.join(",").split(/[,;\s]+/);
  const seen = new Set();
  for(let s of raw){
    s = s.trim().toUpperCase();
    if(!/^[A-Z0-9^.=&-]{1,20}$/.test(s)) continue;
    if(!/[.^=]/.test(s)) s += ".NS";
    seen.add(s);
  }
  return [...seen];
}
