import { storeHeaders, unlock } from "./access.js";
import { barsOf, parseSymbols, summary } from "./screen-core.js";
import { INDICATORS, backtestSignals } from "./ai-core.js";

const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if(text !== undefined) e.textContent = text; if(cls) e.className = cls; return e; };
const say = (m = "") => { $("msg").textContent = m; };
const fix = v => v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const day = t => new Date(t * 1000).toISOString().slice(0, $("tf").value.startsWith("1d") ? 10 : 16).replace("T", " ");
const opts = () => Object.fromEntries(["stop", "target", "hold", "cost"].map(id => [id, Number($(id).value) || 0]));
const cache = new Map();
let current = 0;

async function history(symbol){
  const [interval, range] = $("tf").value.split("|"), key = `${symbol}|${interval}`;
  if(!cache.has(key)){
    const res = await fetch(`/api/chart?symbol=${encodeURIComponent(symbol)}&interval=${interval}&range=${range}`);
    if(!res.ok) throw new Error(`Could not get data for ${symbol} (error ${res.status}).`);
    const bars = barsOf(await res.json());
    if(bars.length < 250) throw new Error(`${symbol}: too little history (${bars.length} candles).`);
    cache.set(key, bars);
  }
  return cache.get(key);
}
const oneSymbol = () => { const s = parseSymbols($("symbol").value)[0]; if(!s) throw new Error("Type a stock symbol, such as RELIANCE."); return s; };

function table(head, rows){
  const t = el("table"), row = (cells, tag) => { const r = el("tr"); r.append(...cells.map(c => el(tag, c))); return r; };
  t.append(row(head, "th"), ...rows.map(r => row(r, "td")));
  $("table").replaceChildren(rows.length ? t : "");
}
const winPct = (w, n) => (n ? `${fix(w / n * 100)}% of ${n}` : "–");
const resultRow = (name, trades) => {
  const m = summary(trades);
  return [name, String(m.trades), m.trades ? `${fix(m.winRate)}%` : "–", m.trades ? `${fix(m.average)}%` : "–", m.trades ? `${fix(m.total)}%` : "–", m.trades ? `${fix(m.drop)}%` : "–"];
};
const HEAD = ["Test", "Trades", "Win rate", "Average", "Sum of results", "Biggest fall"];
const hold = b => `Buy and hold over the same candles: ${fix((b.at(-1).c / b[0].o - 1) * 100)}%.`;

function chart(b, r){
  const cv = $("cv"), g = cv.getContext("2d"), W = cv.width, H = cv.height, n = Math.min(150, b.length), from = b.length - n;
  const main = r.pane ? 280 : H - 20, dx = (W - 60) / n, x = i => (i - from) * dx + dx / 2;
  g.clearRect(0, 0, W, H); g.font = "11px system-ui";
  const view = b.slice(from), lo = Math.min(...view.map(k => k.l)), hi = Math.max(...view.map(k => k.h)), y = v => 14 + (hi - v) / (hi - lo || 1) * (main - 28);
  view.forEach((k, j) => {
    const i = from + j; g.strokeStyle = g.fillStyle = k.c >= k.o ? "#3ddc97" : "#ff6b6b";
    g.beginPath(); g.moveTo(x(i), y(k.h)); g.lineTo(x(i), y(k.l)); g.stroke();
    g.fillRect(x(i) - dx * 0.35, y(Math.max(k.o, k.c)), dx * 0.7, Math.max(1, Math.abs(y(k.o) - y(k.c))));
  });
  g.fillStyle = "#8b95a9"; g.fillText(fix(hi), W - 56, 18); g.fillText(fix(lo), W - 56, main - 12);
  for(let i = from; i < b.length; i++){
    const v = r.line?.[i];
    if(v !== null && v !== undefined && v >= lo && v <= hi){ const up = r.side ? r.side[i] === 1 : b[i].c > v; g.fillStyle = up ? "#3ddc97" : "#ff6b6b"; g.fillRect(x(i) - 2, y(v) - 1.5, 4, 3); }
    if(r.sig[i]){
      const buy = r.sig[i] === 1, at = buy ? y(b[i].l) + 14 : y(b[i].h) - 6;
      g.fillStyle = buy ? "#4f8cff" : "#ffb347"; g.font = "bold 12px system-ui"; g.fillText(buy ? "▲B" : "▼S", x(i) - 7, at);
    }
  }
  if(!r.pane) return;
  const vals = r.pane.slice(from).filter(v => v !== null), bands = r.bands ? r.bands.flatMap(a => a.slice(from).filter(v => v !== null)) : [0];
  const pl = Math.min(...vals, ...bands), ph = Math.max(...vals, ...bands), py = v => main + 10 + (ph - v) / (ph - pl || 1) * (H - main - 20);
  const path = (a, color) => { g.strokeStyle = color; g.beginPath(); let on = false; for(let i = from; i < b.length; i++){ if(a[i] === null) continue; on ? g.lineTo(x(i), py(a[i])) : g.moveTo(x(i), py(a[i])); on = true; } g.stroke(); };
  if(r.bands){ path(r.bands[0], "#ff6b6b"); path(r.bands[1], "#3ddc97"); path(r.pane, "#4f8cff"); return; }
  for(let i = from; i < b.length; i++){
    if(r.pane[i] === null) continue;
    g.fillStyle = r.pane[i] > 0 ? "#3ddc97" : "#ff6b6b"; g.fillRect(x(i) - dx * 0.35, Math.min(py(0), py(r.pane[i])), dx * 0.7, Math.abs(py(r.pane[i]) - py(0)));
    g.fillStyle = r.marks[i] ? "#ffb347" : "#556"; g.fillRect(x(i) - 1.5, py(0) - 1.5, 3, 3);
  }
}

function pick(i){
  current = i; const ind = INDICATORS[i];
  $("pick").replaceChildren(...INDICATORS.map((x, n) => { const btn = el("button", x.name, n === i ? "on" : ""); btn.onclick = () => pick(n); return btn; }));
  $("gname").textContent = ind.name;
  $("guide").replaceChildren(...ind.guide.map(t => el("li", t)));
}

const act = fn => async () => {
  say(); const buttons = ["one", "five", "list"].map($); buttons.forEach(b => { b.disabled = true; });
  try{ await fn(); }catch(e){ say(e.message); }
  finally{ buttons.forEach(b => { b.disabled = false; }); }
};
$("one").onclick = act(async () => {
  const symbol = oneSymbol(), bars = await history(symbol), ind = INDICATORS[current], r = ind.run(bars), trades = backtestSignals(bars, r.sig, opts());
  chart(bars, r);
  const s = r.stats, last = r.sig.map((v, i) => [v, i]).filter(a => a[0]).at(-1);
  $("note").textContent = [r.note, s && (ind.id === "osc" ? `Signal win rate after 10 candles: ${winPct(s.allWin, s.all)}` : `Learning record: All ${winPct(s.allWin, s.all)} • AI passed ${winPct(s.aiWin, s.ai)}`),
    last ? `Last signal: ${last[0] === 1 ? "BUY" : "SELL"} on ${day(bars[last[1]].t)}` : "No signal in this history."].filter(Boolean).join(" • ");
  const m = summary(trades);
  $("summary").textContent = `${symbol}: ${m.trades} finished trades. ${m.trades && m.trades < 30 ? "Under 30 trades: too few to trust. " : ""}${hold(bars)}`;
  table(["Bought", "At ₹", "Sold", "At ₹", "Exit", "Result %"], [...trades].reverse().slice(0, 500).map(t => [day(t.entry), fix(t.buy), day(t.exit), fix(t.sell), t.why, fix(t.ret)]));
  if(m.trades){ const t = el("table"), a = el("tr"), c = el("tr"); a.append(...HEAD.map(h => el("th", h))); c.append(...resultRow(ind.name, trades).map(v => el("td", v))); t.append(a, c); $("table").prepend(t); }
});
$("five").onclick = act(async () => {
  const symbol = oneSymbol(), bars = await history(symbol);
  table(HEAD, INDICATORS.map(ind => resultRow(ind.name, backtestSignals(bars, ind.run(bars).sig, opts()))));
  $("summary").textContent = `${symbol}. ${hold(bars)} The best row on past data may not be best later.`;
});
$("list").onclick = act(async () => {
  const saved = await (await fetch("/api/screens", { cache: "no-store", headers: storeHeaders })).json();
  const symbols = parseSymbols(saved.symbols || ""), ind = INDICATORS[current], all = [], rows = [], failed = [];
  if(!symbols.length) throw new Error("Your stock list is empty. Add it on the Screens page (Load Nifty 500 or type symbols).");
  for(const [n, s] of symbols.entries()){
    $("summary").textContent = `Testing ${n + 1} of ${symbols.length}…`;
    try{ const bars = await history(s), trades = backtestSignals(bars, ind.run(bars).sig, opts()); all.push(...trades); rows.push(resultRow(s, trades)); }catch{ failed.push(s); }
    await new Promise(r => setTimeout(r, 120));
  }
  table(HEAD, [resultRow("ALL STOCKS", all), ...rows]);
  $("summary").textContent = `${ind.name} on ${rows.length} stocks.${failed.length ? ` No data: ${failed.length}.` : ""} "Sum of results" adds every trade; it is not a portfolio return.`;
});
pick(0);
await unlock({ storage: localStorage, hash: location.hash, clearHash: () => history_clear(), fetch: (u, o) => fetch(u, o) });
function history_clear(){ window.history.replaceState(null, "", location.pathname); }
