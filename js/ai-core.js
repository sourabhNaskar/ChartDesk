// The five "AI" indicators (same logic as the TradingView scripts) and their backtest. No page code.
// Every value at bar i uses only bars 0..i, so a signal never sees the future.
const nil = n => new Array(n).fill(null);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function smooth(a, alpha, seedLen){            // EMA / Wilder average; nulls before the first value
  const out = nil(a.length); let v = null, sum = 0, n = 0;
  for(let i = 0; i < a.length; i++){
    if(a[i] === null) continue;
    if(v === null){ sum += a[i]; if(++n === seedLen) v = sum / n; } else v += alpha * (a[i] - v);
    out[i] = v;
  }
  return out;
}
const ema = (a, n) => smooth(a, 2 / (n + 1), 1);
const rma = (a, n) => smooth(a, 1 / n, n);
function roll(a, n, fn){
  return a.map((_, i) => { if(i < n - 1) return null; const w = a.slice(i - n + 1, i + 1); return w.includes(null) ? null : fn(w); });
}
const mean = w => w.reduce((s, x) => s + x, 0) / w.length;
const sma = (a, n) => roll(a, n, mean);
function rank(a, n){                           // share of the previous n values at or below this one, 0..1
  return a.map((x, i) => {
    if(i < n || x === null) return null;
    let c = 0; for(let j = i - n; j < i; j++){ if(a[j] === null) return null; if(a[j] <= x) c++; }
    return c / n;
  });
}
function rsi(c, n){
  const up = c.map((x, i) => (i ? Math.max(x - c[i - 1], 0) : null)), dn = c.map((x, i) => (i ? Math.max(c[i - 1] - x, 0) : null));
  const u = rma(up, n), d = rma(dn, n);
  return c.map((_, i) => (u[i] === null ? null : d[i] === 0 ? (u[i] === 0 ? 50 : 100) : 100 - 100 / (1 + u[i] / d[i])));
}
const trueRange = b => b.map((x, i) => (i ? Math.max(x.h - x.l, Math.abs(x.h - b[i - 1].c), Math.abs(x.l - b[i - 1].c)) : x.h - x.l));

export function psar(b, start = 0.02, inc = 0.02, max = 0.2){
  const out = nil(b.length); if(b.length < 2) return out;
  let up = b[1].c >= b[0].c, sar = up ? b[0].l : b[0].h, ep = up ? b[1].h : b[1].l, af = start;
  out[1] = sar;
  for(let i = 2; i < b.length; i++){
    sar += af * (ep - sar);
    sar = up ? Math.min(sar, b[i - 1].l, b[i - 2].l) : Math.max(sar, b[i - 1].h, b[i - 2].h);
    if(up ? b[i].l < sar : b[i].h > sar){ up = !up; sar = ep; ep = up ? b[i].h : b[i].l; af = start; }
    else if(up ? b[i].h > ep : b[i].l < ep){ ep = up ? b[i].h : b[i].l; af = Math.min(af + inc, max); }
    out[i] = sar;
  }
  return out;
}

const dist = (a, b) => a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0);
function knn(past, x, k){                      // share of wins among the k most similar past cases
  if(past.length < k) return null;
  return past.map(p => [dist(p.x, x), p.win]).sort((a, b) => a[0] - b[0]).slice(0, k).reduce((s, p) => s + p[1], 0) / k;
}
const counter = () => ({ all: 0, allWin: 0, ai: 0, aiWin: 0 });
function count(c, win, passed){ c.all++; c.allWin += win; if(passed){ c.ai++; c.aiWin += win; } }
const common = b => {
  const c = b.map(x => x.c), v = b.map(x => x.v), atr = rma(trueRange(b), 14), vr = rank(v, 100).map(x => x ?? 0.5);
  return { c, v, atr, vr };
};

function mlPsar(b){
  const { c, atr, vr } = common(b), sar = psar(b), r = rsi(c, 14), e = ema(c, 200), stats = counter(), past = [];
  const f2 = rank(atr.map((a, i) => (a === null ? null : a / c[i])), 100), f3 = rank(c.map((x, i) => x / e[i] - 1), 100);
  const sig = new Array(b.length).fill(0); let open = null, prevUp = null;
  for(let i = 1; i < b.length; i++){
    const up = c[i] > sar[i], flip = prevUp !== null && up !== prevUp; prevUp = up;
    if(!flip || r[i] === null || f2[i] === null || f3[i] === null) continue;
    if(open){ const win = (c[i] - open.price) * open.dir > 0 ? 1 : 0; count(stats, win, open.p >= 0.6); past.push({ x: open.x, dir: open.dir, win }); if(past.length > 300) past.shift(); }
    const dir = up ? 1 : -1, x = [r[i] / 100, f2[i], f3[i], vr[i]];
    const p = past.length >= 30 ? knn(past.filter(q => q.dir === dir), x, 7) : null;
    if(p !== null && p >= 0.6) sig[i] = dir;
    open = { x, dir, price: c[i], p: p ?? 0 };
  }
  return { sig, line: sar, stats };
}

function trail(b){
  const { c, atr } = common(b), widths = [1.5, 2, 2.5, 3, 4], stops = widths.map(() => null), dirs = widths.map(() => 1), score = widths.map(() => 0);
  const alpha = 2 / 101, cost = 0.001, sig = new Array(b.length).fill(0), line = nil(b.length), side = nil(b.length);
  let stop = null, dir = 1, best = 3;
  for(let i = 0; i < b.length; i++){
    if(atr[i] === null) continue;
    const ret = i ? c[i] / c[i - 1] - 1 : 0;
    widths.forEach((m, k) => {
      let s = stops[k], d = dirs[k], r = s === null ? 0 : d * ret;
      if(s === null) s = c[i] - m * atr[i];
      else if(d === 1){ s = Math.max(s, c[i] - m * atr[i]); if(c[i] < s){ d = -1; s = c[i] + m * atr[i]; r -= cost; } }
      else { s = Math.min(s, c[i] + m * atr[i]); if(c[i] > s){ d = 1; s = c[i] - m * atr[i]; r -= cost; } }
      stops[k] = s; dirs[k] = d; score[k] = score[k] * (1 - alpha) + r * alpha;
    });
    best = widths[score.indexOf(Math.max(...score))];
    if(stop === null) stop = c[i] - best * atr[i];
    else if(dir === 1){ stop = Math.max(stop, c[i] - best * atr[i]); if(c[i] < stop){ dir = -1; stop = c[i] + best * atr[i]; sig[i] = -1; } }
    else { stop = Math.min(stop, c[i] + best * atr[i]); if(c[i] > stop){ dir = 1; stop = c[i] - best * atr[i]; sig[i] = 1; } }
    line[i] = stop; side[i] = dir;
  }
  return { sig, line, side, stats: null, note: `ATR width in use now: ${best}` };
}

function squeeze(b){
  const { c, vr } = common(b), len = 20, n = b.length, tr = trueRange(b);
  const basis = sma(c, len), sd = roll(c, len, w => { const m = mean(w); return Math.sqrt(mean(w.map(x => (x - m) ** 2))); }), rng = sma(tr, len);
  const atr = rma(tr, len), hi = roll(b.map(x => x.h), len, w => Math.max(...w)), lo = roll(b.map(x => x.l), len, w => Math.min(...w));
  const diff = c.map((x, i) => (basis[i] === null ? null : x - ((hi[i] + lo[i]) / 2 + basis[i]) / 2));
  const mom = roll(diff, len, w => {           // last point of the least-squares line
    const mx = (w.length - 1) / 2, my = mean(w); let num = 0, den = 0;
    w.forEach((y, x) => { num += (x - mx) * (y - my); den += (x - mx) ** 2; });
    return my + num / den * mx;
  });
  const sqz = c.map((_, i) => basis[i] !== null && atr[i] !== null && 2 * sd[i] < 1.5 * rng[i]);
  const f2 = rank(mom.map((m, i) => (m === null || !atr[i] ? null : Math.abs(m) / atr[i])), 100), r = rsi(c, 14);
  const stats = counter(), past = [], pending = [], sig = new Array(n).fill(0);
  let run = 0, prevRun = 0;
  for(let i = 0; i < n; i++){
    prevRun = run; run = sqz[i] ? run + 1 : 0;
    while(pending.length && i - pending[0].i >= 10){
      const p = pending.shift(), win = (c[i] - p.price) * p.dir > 0 ? 1 : 0;
      count(stats, win, p.p >= 0.6); past.push({ x: p.x, win });
    }
    if(!(i && !sqz[i] && sqz[i - 1]) || mom[i] === null || f2[i] === null || r[i] === null) continue;
    const dir = mom[i] > 0 ? 1 : -1, x = [Math.min(prevRun, 30) / 30, f2[i], r[i] / 100, vr[i]];
    const p = past.length >= 15 ? knn(past, x, 5) : null;
    if(p !== null && p >= 0.6) sig[i] = dir;
    pending.push({ i, x, dir, price: c[i], p: p ?? 0 });
  }
  return { sig, line: null, pane: mom, marks: sqz, stats };
}

function mss(b){
  const { c, atr, vr } = common(b), len = 5, e = ema(c, 200), stats = counter(), w = [0, 0, 0, 0, 0], sig = new Array(b.length).fill(0);
  let sh = null, sl = null, trend = 0, t = null;
  const pivot = (i, key, better) => {
    const m = i - len; if(m < len) return null;
    for(let j = m - len; j <= i; j++) if(j !== m && !better(b[m][key], b[j][key])) return null;
    return b[m][key];
  };
  for(let i = 0; i < b.length; i++){
    const ph = pivot(i, "h", (x, y) => x > y), pl = pivot(i, "l", (x, y) => x < y);
    if(ph !== null) sh = ph; if(pl !== null) sl = pl;
    const up = sh !== null && c[i] > sh, dn = sl !== null && c[i] < sl, bull = up && trend === -1, bear = dn && trend === 1;
    if(t){
      const hitS = t.dir === 1 ? b[i].l <= t.stop : b[i].h >= t.stop, hitT = t.dir === 1 ? b[i].h >= t.tgt : b[i].l <= t.tgt;
      if(hitS || hitT || bull || bear || i - t.i >= 30){
        const win = hitS ? 0 : hitT ? 1 : (c[i] - t.price) * t.dir > 0 ? 1 : 0;
        count(stats, win, t.passed);
        const err = win - t.p; [1, ...t.x].forEach((x, k) => { w[k] += 0.1 * err * x; });
        t = null;
      }
    }
    if((bull || bear) && atr[i] !== null && i >= 199){
      const d = bull ? 1 : -1, bar = b[i], pos = bar.h > bar.l ? (bar.c - bar.l) / (bar.h - bar.l) : 0.5;
      const x = [clamp(Math.abs(bar.c - bar.o) / atr[i], 0, 3) / 3 - 0.5, vr[i] - 0.5, (d === 1 ? pos : 1 - pos) - 0.5, (c[i] - e[i]) * d > 0 ? 0.5 : -0.5];
      const p = 1 / (1 + Math.exp(-(w[0] + x.reduce((s, v, k) => s + v * w[k + 1], 0)))), passed = stats.all >= 20 && p >= 0.45;
      if(passed) sig[i] = d;
      t = { i, dir: d, x, p, passed, price: c[i], stop: c[i] - d * 1.5 * atr[i], tgt: c[i] + d * 3 * atr[i] };
    }
    if(up){ trend = 1; sh = null; }
    if(dn){ trend = -1; sl = null; }
  }
  return { sig, line: null, stats };
}

function oscillator(b){
  const c = b.map(x => x.c), ret = c.map((x, i) => (i ? x / c[i - 1] - 1 : 0));
  const sets = [7, 10, 14, 21, 28].map(n => {
    const r = rsi(c, n);
    const score = ema(ret.map((v, i) => (i && r[i - 1] !== null ? (50 - r[i - 1]) / 50 * v : 0)), 100);
    return { r, w: score.map(s => Math.max(s, 0)) };
  });
  const raw = c.map((_, i) => {
    if(sets.some(s => s.r[i] === null)) return null;
    const sw = sets.reduce((a, s) => a + s.w[i], 0);
    return sw > 0 ? sets.reduce((a, s) => a + s.r[i] * s.w[i], 0) / sw : mean(sets.map(s => s.r[i]));
  });
  const osc = ema(raw, 3);
  const pct = p => roll(osc, 200, w => { const a = [...w].sort((x, y) => x - y), k = clamp(p / 100 * a.length - 0.5, 0, a.length - 1), f = Math.floor(k); return a[f] + (a[Math.min(f + 1, a.length - 1)] - a[f]) * (k - f); });
  const hi = pct(90), lo = pct(10), stats = counter(), pending = [], sig = new Array(b.length).fill(0);
  for(let i = 0; i < b.length; i++){
    while(pending.length && i - pending[0].i >= 10){ const p = pending.shift(); count(stats, (c[i] - p.price) * p.dir > 0 ? 1 : 0, true); }
    if(!i || hi[i - 1] === null) continue;
    if(osc[i] > lo[i] && osc[i - 1] <= lo[i - 1]) sig[i] = 1;
    else if(osc[i] < hi[i] && osc[i - 1] >= hi[i - 1]) sig[i] = -1;
    if(sig[i]) pending.push({ i, dir: sig[i], price: c[i] });
  }
  return { sig, line: null, pane: osc, bands: [hi, lo], stats };
}

export const INDICATORS = [
  { id: "psar", name: "ML PSAR", run: mlPsar, guide: [
    "The dotted line is Parabolic SAR. A dot under price means up, above price means down.",
    "On each flip it looks at the 7 most similar past flips. It shows BUY or SELL only if 60% or more of them worked.",
    "It needs 30 past flips first, so use a long history.",
    "Check that 'AI passed' wins more often than 'All'. If not, the filter is not helping on this stock."] },
  { id: "trail", name: "Adaptive trailing stop", run: trail, guide: [
    "Green line = uptrend, and the line is the stop for a buy. Red line = downtrend.",
    "It tries 5 ATR widths and uses the one that did best recently.",
    "Best in trending stocks. In sideways markets it flips often and loses on costs.",
    "For the backtest, try stop-loss 0: the trailing line itself gives the exit."] },
  { id: "squeeze", name: "Squeeze AI", run: squeeze, guide: [
    "Orange dots = price is in a tight range. Wait.",
    "When the range breaks, it checks the 5 most similar past breakouts. BUY or SELL shows at 60% or more.",
    "Green columns = upward momentum, red = downward.",
    "Breakouts are rare: very few signals is normal, and few results cannot be trusted."] },
  { id: "mss", name: "AI MSS Hunter", run: mss, guide: [
    "MSS = Market Structure Shift: a close beyond the last swing point against the trend.",
    "It learns from each past shift (target 2 times the risk) and shows only shifts it rates 45% or higher.",
    "It needs 20 past shifts first.",
    "For the backtest, try stop-loss 5 and target 10."] },
  { id: "osc", name: "AI Adaptive Oscillator", run: oscillator, guide: [
    "It blends 5 RSI lengths, giving more weight to the ones that called turns best.",
    "BUY when the line turns up from the lower band. SELL when it turns down from the upper band.",
    "Best in sideways markets. In a strong trend these reversal signals often fail.",
    "For the backtest, try a stop-loss so one falling stock cannot run on."] },
];

/** Long only. Buy at the next bar's open after a BUY. Exit at stop-loss or target (both in one bar
    counts as stop), at the next open after a SELL, or at the close after `hold` bars. 0 = off. */
export function backtestSignals(b, sig, { stop = 5, target = 0, hold = 0, cost = 0.2, from = 0 } = {}){
  const trades = [];
  for(let i = 0; i < b.length - 1; i++){
    if(sig[i] !== 1 || b[i + 1].t < from) continue;
    const start = i + 1, buy = b[start].o, sl = stop > 0 ? buy * (1 - stop / 100) : -Infinity, tg = target > 0 ? buy * (1 + target / 100) : Infinity;
    let j = start, sell = null, why = "";
    for(; j < b.length; j++){
      const x = b[j];
      if(j > start && sig[j - 1] === -1){ sell = x.o; why = "sell signal"; break; }
      if(x.l <= sl){ sell = j === start ? sl : Math.min(x.o, sl); why = "stop-loss"; break; }
      if(x.h >= tg){ sell = j === start ? tg : Math.max(x.o, tg); why = "target"; break; }
      if(hold > 0 && j - start + 1 >= hold){ sell = x.c; why = "time"; break; }
    }
    const open = sell === null;
    if(open){ j = b.length - 1; sell = b[j].c; why = "still open"; }
    trades.push({ entry: b[start].t, exit: b[j].t, buy, sell, why, open, ret: (sell / buy - 1) * 100 - cost });
    if(open) break;
    i = j - 1;                                  // flat again: this bar's own signal can be used
  }
  return trades;
}
