// "Ask AI" on every main page. It collects app data (the stock's figures, indicator signals and
// backtests, watchlist prices, saved screens, what this page shows) and sends it with the question
// to Gemini through the local server. It reads only: it changes nothing and cannot trade.
// API keys and the portfolio are never collected.
import { storeHeaders } from "./access.js";
import { BUILTIN, series, barsOf, parseSymbols, label, summary } from "./screen-core.js";
import { INDICATORS, backtestSignals } from "./ai-core.js";
import { DEFAULT_WATCH } from "./state.js";

const make = (tag, css = "", text = "") => { const e = document.createElement(tag); e.style.cssText = css; e.textContent = text; return e; };
const BOX = "font:14px system-ui,sans-serif;color:#e8ecf3;background:#0e121b;border:1px solid #2f3a52;border-radius:8px;padding:8px 10px";
const open = make("button", BOX + ";position:fixed;right:14px;bottom:44px;z-index:9999;background:#4f8cff;cursor:pointer", "Ask AI");
const panel = make("div", BOX + ";position:fixed;right:14px;bottom:92px;z-index:9999;width:min(380px,calc(100vw - 28px));max-height:70vh;display:none;flex-direction:column;gap:8px;background:#131823");
const log = make("div", "overflow:auto;white-space:pre-wrap;line-height:1.45;min-height:90px;flex:1");
const stock = make("input", BOX), input = make("textarea", BOX + ";resize:vertical"), send = make("button", BOX + ";cursor:pointer;background:#4f8cff", "Ask");
stock.placeholder = "Stock (blank = the one on screen)"; input.placeholder = "Ask in English, Bengali or Hindi"; input.rows = 2;
const note = make("div", "color:#8b95a9;font-size:11px", "Your question and this app's stock data (also Market Lab's, if it is running) go to Google Gemini. Free keys may be used by Google to improve its models, so type nothing private. Not investment advice.");
panel.append(stock, log, input, send, note);
panel.addEventListener("keydown", e => e.stopPropagation());       // keep chart shortcuts quiet
document.body.append(open, panel);
open.onclick = () => { const show = panel.style.display === "none"; panel.style.display = show ? "flex" : "none"; if(show) input.focus(); };

const get = async url => { const r = await fetch(url, { cache: "no-store", headers: storeHeaders }); if(!r.ok) throw new Error(r.status); return r.json(); };
const safe = async fn => { try{ return await fn(); }catch{ return ""; } };
const f = v => (v === null || v === undefined ? "?" : Number(v).toFixed(2));

async function stockFacts(symbol){
  const bars = barsOf(await get(`/api/chart?symbol=${encodeURIComponent(symbol)}&interval=1d&range=10y`));
  if(bars.length < 250) return `${symbol}: not enough history.`;
  const s = series(bars), i = bars.length - 1, date = t => new Date(t * 1000).toISOString().slice(0, 10);
  const lines = [`STOCK ${symbol}, daily candle ${date(bars[i].t)}: close ${f(s.price[i])}, RSI ${f(s.rsi[i])}, ADX ${f(s.adx[i])}, EMA20 ${f(s.ema20[i])}, EMA50 ${f(s.ema50[i])}, EMA200 ${f(s.ema200[i])}, volume/20-day ${f(s.volx[i])}`,
    `Buy and hold over this history: ${f((bars[i].c / bars[0].o - 1) * 100)}%`,
    "Indicators (backtest: buy only, 5% stop, 0.2% cost):"];
  for(const ind of INDICATORS){
    const r = ind.run(bars), last = r.sig.map((v, n) => [v, n]).filter(a => a[0]).at(-1), m = summary(backtestSignals(bars, r.sig));
    lines.push(`- ${ind.name}: last signal ${last ? `${last[0] === 1 ? "BUY" : "SELL"} ${date(bars[last[1]].t)}` : "none"}; ${m.trades} trades${m.trades ? `, win ${f(m.winRate)}%, average ${f(m.average)}%` : ""}`);
  }
  return lines.join("\n");
}

let asked = "";                      // the stock of the last question, for Market Lab
async function collect(){
  const saved = (await safe(() => get("/api/userdata"))) || {};
  const doc = saved.data || saved.doc || saved;
  const typed = parseSymbols(stock.value)[0], onPage = parseSymbols(document.getElementById("aiLink") ? "" : document.getElementById("symbol")?.value || "")[0];
  const symbol = typed || onPage || doc.view?.symbol || "^NSEI";
  asked = symbol;
  const parts = [await safe(() => stockFacts(symbol)) || `No price data for ${symbol}.`];
  parts.push(await safe(async () => {
    const list = doc.watchlists ? doc.watchlists.flatMap(w => (w.sections || []).flatMap(x => x.symbols || [])) : DEFAULT_WATCH;
    const names = [...new Set(list)].filter(x => /^[A-Za-z0-9^.=&\-]{1,20}$/.test(x)).slice(0, 50);
    if(!names.length) return "";
    const q = await get(`/api/quote?symbols=${encodeURIComponent(names.join(","))}`);
    return "WATCHLIST (price, day change %): " + q.quoteResponse.result.map(r => `${r.symbol} ${f(r.regularMarketPrice)} ${f(r.regularMarketChangePercent)}`).join("; ");
  }));
  parts.push(await safe(async () => {
    const d = await get("/api/screens");
    return "SCREENS:\n" + BUILTIN.concat(d.screens || []).map(s => `${s.name}: ${s.filters.map(label).join(", ")}`).join("\n");
  }));
  const shown = ["summary", "why", "note", "table"].map(id => document.getElementById(id)?.innerText || "").filter(Boolean).join("\n");
  if(shown) parts.push("SHOWN ON THIS PAGE:\n" + shown.slice(0, 4000));
  return parts.filter(Boolean).join("\n\n").slice(0, 13900);
}

async function ask(){
  const question = input.value.trim(); if(!question || send.disabled) return;
  send.disabled = true; input.value = "";
  log.append(make("div", "color:#8fb7ff;margin-top:8px", "You: " + question));
  const out = make("div", "", "Reading the app data…"); log.append(out);
  try{
    const res = await fetch("/api/ai/ask", { method: "POST", headers: { ...storeHeaders, "Content-Type": "application/json" }, body: JSON.stringify(await collect().then(context => ({ question, context, symbol: asked }))) });
    const data = await res.json().catch(() => null);
    out.textContent = res.ok ? data.answer + `\n\n(Market Lab data: ${data.lab ? "included" : "none. Start Market Lab, or wait until it has loaded"})` : data?.detail || data?.error || `Error ${res.status}`;
  }catch{ out.textContent = "Could not reach the app. Is it still running?"; }
  send.disabled = false; log.scrollTop = log.scrollHeight;
}
send.onclick = ask;
input.addEventListener("keydown", e => { if(e.key === "Enter" && !e.shiftKey){ e.preventDefault(); ask(); } });
