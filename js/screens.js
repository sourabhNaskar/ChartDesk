import { storeHeaders, unlock, isLocked, LOCKED_TEXT } from "./access.js";
import { BUILTIN, FIELDS, series, matches, validFilter, label, backtest, summary, diagnose, barsOf, parseSymbols, usesMonthly } from "./screen-core.js";

const $ = id => document.getElementById(id);
const SAMPLE = "ADANIENT, ADANIPORTS, APOLLOHOSP, ASIANPAINT, AXISBANK, BAJAJ-AUTO, BAJFINANCE, BAJAJFINSV, BEL, BHARTIARTL, CIPLA, COALINDIA, DRREDDY, EICHERMOT, ETERNAL, GRASIM, HCLTECH, HDFCBANK, HDFCLIFE, HINDALCO, HINDUNILVR, ICICIBANK, ITC, INFY, INDIGO, JSWSTEEL, JIOFIN, KOTAKBANK, LT, M&M, MARUTI, MAXHEALTH, NTPC, NESTLEIND, ONGC, POWERGRID, RELIANCE, SBILIFE, SHRIRAMFIN, SBIN, SUNPHARMA, TCS, TATACONSUM, TMPV, TATASTEEL, TECHM, TITAN, TRENT, ULTRACEMCO, WIPRO";
let report = "", saved = [], current = 0, draft = [], stopped = false, loaded = false;
const all = () => BUILTIN.concat(saved);
const say = (m = "") => { $("msg").textContent = m; };
const el = (tag, text, cls) => { const e = document.createElement(tag); if(text !== undefined) e.textContent = text; if(cls) e.className = cls; return e; };

async function api(method, url, body){
  const res = await fetch(url, { method, cache: "no-store", headers: { ...storeHeaders, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if(!res.ok) throw new Error(isLocked({ status: res.status, data }) ? LOCKED_TEXT : data?.detail || data?.error || `Error ${res.status}`);
  return data;
}

async function persist(){
  if(!loaded) throw new Error("Your saved screens were not loaded, so nothing is saved. Reload this page.");
  await api("PUT", "/api/screens", { screens: saved, symbols: $("symbols").value });
  await backupStatus();
}

function draw(){
  $("screens").replaceChildren(...all().map((s, i) => {
    const b = el("button", s.name, i === current ? "on" : "");
    b.onclick = () => { current = i; draw(); };
    return b;
  }));
  $("rules").textContent = all()[current].filters.map(label).join("  •  ");
  $("del").hidden = current < BUILTIN.length;
}
function drawDraft(){
  $("draft").replaceChildren(...draft.map((x, i) => { const b = el("button", label(x) + "  ✕"); b.onclick = () => { draft.splice(i, 1); drawDraft(); }; return b; }));
}
const count = () => { $("count").textContent = `${parseSymbols($("symbols").value).length} stocks in the list`; };

/* ---- data ---- */
const cache = new Map();
async function history(symbol, full){
  const key = symbol + (full ? "|all" : "");
  if(cache.has(key)) return cache.get(key);
  const range = full ? `period1=0&period2=${Math.floor(Date.now() / 1000) + 86400}` : "range=10y";
  const res = await fetch(`/api/chart?symbol=${encodeURIComponent(symbol)}&interval=1d&${range}`);
  if(!res.ok) throw new Error(`Error ${res.status}`);
  const bars = barsOf(await res.json());
  if(!bars.length) throw new Error("No data");
  cache.set(key, bars);
  return bars;
}

async function each(symbols, full, fn){
  let next = 0, done = 0; const failed = [];
  stopped = false;
  const worker = async () => {
    while(!stopped && next < symbols.length){
      const s = symbols[next++];
      try{ fn(s, await history(s, full)); }catch{ failed.push(s); }
      $("progress").textContent = `${++done} of ${symbols.length} checked…`;
      await new Promise(r => setTimeout(r, 120));          // be gentle with Yahoo
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { done, failed };
}

function table(head, rows){
  if(!rows.length) return $("table").replaceChildren();
  const t = el("table"), tr = cells => { const r = el("tr"); r.append(...cells); return r; };
  t.append(tr(head.map(h => el("th", h))), ...rows.map(row => tr(row.map(c => el("td", c)))));
  $("table").replaceChildren(t);
}
const fix = v => v === null ? "–" : v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const day = t => new Date(t * 1000).toISOString().slice(0, 10);

async function work(kind){
  const symbols = parseSymbols($("symbols").value), screen = all()[current];
  if(!symbols.length) return say("Add at least one stock symbol first.");
  say(); $("summary").replaceChildren(); $("table").replaceChildren();
  for(const id of ["run", "bt"]) $(id).disabled = true;
  $("stopRun").disabled = false;
  report = ""; $("copyAI").hidden = true; $("why").replaceChildren();
  $("resTitle").textContent = `${kind === "run" ? "Screen" : "Backtest"}: ${screen.name}`;
  try{
    const years = +$("years").value, full = usesMonthly(screen.filters) || (kind === "bt" && years === 0);
    const opts = { stop: +$("stop").value, target: +$("target").value, days: Math.max(1, +$("days").value || 20), cost: +$("cost").value,
      from: years ? Date.now() / 1000 - years * 365.25 * 86400 : 0 };
    const hits = [], trades = []; let short = 0;
    const passed = screen.filters.map(() => 0);
    const info = await each(symbols, full, (s, bars) => {
      const sr = series(bars), last = bars.length - 1;
      // count stocks whose history is too short for a rule to be worked out at all
      if(screen.filters.some(x => [x.field, x.ref].some(k => k && sr[k][last] === null))) short++;
      if(kind === "run"){
        screen.filters.forEach((x, n) => { if(matches(sr, [x], last)) passed[n]++; });
        if(matches(sr, screen.filters, last)){
          // this screen's own past on this one stock, with the settings above
          const m = summary(backtest(bars, screen.filters, opts));
          const past = !m.trades ? "no past trades" : `${fix(m.winRate)}%${m.trades < 10 ? " (too few)" : ""}`;
          hits.push([s, fix(bars[last].c), fix(sr.rsi[last]), fix(sr.volx[last]), past, String(m.trades), day(bars[last].t)]);
        }
      }
      else for(const t of backtest(bars, screen.filters, opts)) trades.push({ ...t, symbol: s });
    });
    let note = `${info.done} of ${symbols.length} checked.`;
    if(info.failed.length) note += ` No data for ${info.failed.length}: ${info.failed.slice(0, 8).join(", ")}${info.failed.length > 8 ? "…" : ""}.`;
    if(short) note += ` ${short} have too little history for some rule.`;
    $("progress").textContent = note;
    if(kind === "run"){
      $("summary").textContent = `${hits.length} matches`;
      table(["Symbol", "Price ₹", "RSI", "Volume ×", "Past win %", "Past trades", "Data date"], hits.sort());
      const lines = screen.filters.map((x, n) => `${label(x)}: ${passed[n]} of ${info.done - info.failed.length} stocks pass`);
      explain(["How many stocks pass each rule on its own (the smallest number is the strictest rule):", ...lines]);
      report = [`Screen: ${screen.name}`, ...lines, `Matches (${hits.length}): symbol, price, RSI, volume x, past win %, past trades, date`, ...hits.slice(0, 40).map(r => r.join(", "))].join("\n");
    }else{
      const m = summary(trades), running = trades.filter(t => t.open).length;
      $("summary").textContent = m.trades
        ? `${m.trades} finished trades • win rate ${fix(m.winRate)}% • average ${fix(m.average)}% • best ${fix(m.best)}% • worst ${fix(m.worst)}% • biggest fall ${fix(m.drop)}% of one position${running ? ` • ${running} still open (not counted)` : ""}`
        : "No finished trades in this period.";
      if(m.trades){
        const d = diagnose(trades);
        const lines = Object.entries(d.exits).map(([k, v]) => `${k}: ${v.count} trades, average ${fix(v.average)}%`);
        lines.push(`Average winner +${fix(d.avgWin)}%, average loser -${fix(d.avgLoss)}%.`);
        if(d.needed !== null) lines.push(`Win rate needed to break even: ${fix(d.needed)}%. Yours: ${fix(m.winRate)}%.`);
        if(m.trades < 30) lines.push("Under 30 trades: too few to trust.");
        explain(["How the trades ended:", ...lines]);
        report = [`Backtest of screen: ${screen.name}`, `Rules: ${screen.filters.map(label).join("; ")}`,
          `Stop ${opts.stop}%, target ${opts.target}%, exit after ${opts.days} days, cost ${opts.cost}%, years ${years || "all"}, stocks ${info.done}`,
          $("summary").textContent, ...lines].join("\n");
      }
      table(["Symbol", "Bought", "At ₹", "Sold", "At ₹", "Exit", "Result %"],
        trades.sort((a, b) => b.entry - a.entry).slice(0, 1000).map(t => [t.symbol, day(t.entry), fix(t.buy), day(t.exit), fix(t.sell), t.why, fix(t.ret)]));
    }
    if(report) $("copyAI").hidden = false;
    persist().catch(e => say(e.message));
  }catch(e){ say(e.message); }
  finally{ for(const id of ["run", "bt"]) $(id).disabled = false; $("stopRun").disabled = true; }
}

function explain(lines){ $("why").replaceChildren(...lines.map(t => el("div", t))); }
const ASK = "You are checking my stock screen results. In simple words: what is weak, which rule or setting could be the cause, and what one change should I test next? Do not tell me what to buy and do not predict prices.\n\n";

/* ---- backup ---- */
async function backupStatus(){
  const s = await api("GET", "/api/backup");
  if(document.activeElement !== $("folder")) $("folder").value = s.folder;
  $("files").replaceChildren(...s.files.map(f => { const o = el("option", f.name); o.value = f.name; return o; }));
  $("restore").disabled = !s.files.length;
  $("bstat").textContent = s.error ? `Backup failed: ${s.error}` : !s.folder ? "Automatic backup is off: choose a folder." : `${s.files.length} backup files.`;
}
const act = fn => async () => { say(); try{ await fn(); }catch(e){ say(e.message); } };

async function load(){
  const d = await api("GET", "/api/screens");
  saved = (d.screens || []).filter(s => s?.name && Array.isArray(s.filters) && s.filters.every(validFilter));
  $("symbols").value = d.symbols || SAMPLE;
  loaded = true; draw(); count();
}

$("run").onclick = () => work("run");
$("bt").onclick = () => work("bt");
$("stopRun").onclick = () => { stopped = true; };
$("symbols").oninput = count;
$("symbols").onchange = act(persist);
$("csv").onchange = act(async () => {
  const file = $("csv").files[0]; if(!file) return;
  const list = parseSymbols(await file.text()); if(!list.length) throw new Error("No symbols found in that file.");
  $("symbols").value = list.join(", "); count(); await persist();
});
$("nifty").onclick = act(async () => {
  $("nifty").disabled = true; $("count").textContent = "Downloading the list…";
  try{
    const list = parseSymbols((await api("GET", "/api/nifty500")).csv);
    $("symbols").value = list.join(", "); await persist();
  }finally{ $("nifty").disabled = false; count(); }
});
$("copyAI").onclick = act(async () => { await navigator.clipboard.writeText(ASK + report); $("copyAI").textContent = "Copied. Paste it into any AI chat"; setTimeout(() => { $("copyAI").textContent = "Copy report for AI"; }, 3000); });
async function keyStatus(){
  const s = await api("GET", "/api/ai");
  $("aiKey").placeholder = s.set ? "Key saved (type a new one to replace)" : "Gemini API key";
}
$("saveKey").onclick = act(async () => { await api("PUT", "/api/ai", { key: $("aiKey").value }); $("aiKey").value = ""; await keyStatus(); });
function kotakShow(s){
  $("kToken").placeholder = s.set ? "Token saved (type a new one to replace)" : "Kotak access token";
  $("kSource").value = s.source === "fyers" || (s.set && s.source === "kotak") ? s.source : "yahoo";
  $("kNote").textContent = s.source === "fyers" ? "Using Fyers. See Fyers setup below." : s.source === "yahoo" ? "Using Yahoo Finance." : s.note || (s.set ? "Using Kotak Neo." : "Using Yahoo Finance. Save a token to use Kotak.");
}
async function kotakSave(token){
  $("kNote").textContent = "Checking…";
  kotakShow(await api("PUT", "/api/kotak", { token })); $("kToken").value = "";
}
$("kSource").onchange = act(async () => {
  const source = $("kSource").value, s = await api("PUT", "/api/kotak", { source });
  kotakShow(s);
  if(source === "kotak" && !s.set) $("kNote").textContent = "Paste your Kotak token and tap Save token first.";
});
$("kSave").onclick = act(async () => { if($("kToken").value.trim()) await kotakSave($("kToken").value); });
$("kOff").onclick = act(async () => kotakSave(""));
function fyersShow(s){
  $("fApp").placeholder = s.set ? "App ID saved" : "App ID";
  $("fSecret").placeholder = s.set ? "Secret ID saved" : "Secret ID";
  $("fLogin").hidden = !s.login; if(s.login) $("fLogin").href = s.login;
  $("fNote").textContent = s.note || (s.logged ? "Logged in. Choose Fyers as the source above." : s.set ? "Saved. Now log in to Fyers." : "Not set up.");
}
const fyersPut = async body => fyersShow(await api("PUT", "/api/fyers", body));
$("fSave").onclick = act(async () => {
  if(!$("fApp").value.trim() || !$("fSecret").value.trim()) throw new Error("Type both the App ID and the Secret ID.");
  await fyersPut({ app: $("fApp").value, secret: $("fSecret").value, redirect: $("fRedirect").value });
  $("fApp").value = $("fSecret").value = "";
});
$("fOff").onclick = act(async () => fyersPut({ app: "" }));
$("fDone").onclick = act(async () => {
  if(!$("fCode").value.trim()) return;
  $("fNote").textContent = "Checking…";
  try{
    await fyersPut({ code: $("fCode").value }); $("fCode").value = "";
    const note = $("fNote").textContent, s = await api("PUT", "/api/kotak", { source: "fyers" });
    kotakShow(s); $("fNote").textContent = note;
  }catch(e){ $("fNote").textContent = ""; throw e; }
});
$("make").onclick = act(async () => {
  const text = $("want").value.trim();
  if(!text) throw new Error("Write what stocks you want first.");
  $("make").disabled = true; $("aiNote").textContent = "AI is reading…";
  try{
    const r = await api("POST", "/api/ai/rules", { text, fields: FIELDS });
    const rules = (Array.isArray(r.rules) ? r.rules : []).filter(validFilter);
    draft = rules.map(x => (x.ref ? { field: x.field, op: x.op, ref: x.ref } : { field: x.field, op: x.op, value: x.value }));
    drawDraft();
    const notes = [];
    if(r.question) notes.push(`AI asks: ${r.question} (add the answer to your text and press the button again)`);
    if(r.notPossible?.length) notes.push(`Not included: ${r.notPossible.join(", ")}`);
    if(rules.length) notes.push(`${rules.length} rules made. Check them, give a name and tap Save screen.`);
    else if(!r.question) notes.push("No rules could be made. Try other words.");
    $("aiNote").textContent = notes.join(" • ");
  }catch(e){ $("aiNote").textContent = ""; throw e; }
  finally{ $("make").disabled = false; }
});
$("add").onclick = () => {
  const ref = $("br").value, x = { field: $("bf").value, op: $("bo").value, ...(ref ? { ref } : { value: parseFloat($("bv").value) }) };
  if(!validFilter(x)) return say("Enter a number, or choose a figure to compare with.");
  say(); draft.push(x); drawDraft();
};
$("br").onchange = () => { $("bv").hidden = !!$("br").value; };
$("save").onclick = act(async () => {
  const name = $("name").value.trim();
  if(!name || !draft.length) throw new Error("Add at least one rule and give the screen a name.");
  if(all().some(s => s.name === name)) throw new Error("That name is already used.");
  saved.push({ name, filters: draft.slice() }); await persist();
  draft = []; $("name").value = ""; current = all().length - 1; draw(); drawDraft();
});
$("del").onclick = act(async () => {
  if(!confirm(`Delete "${all()[current].name}"?`)) return;
  saved.splice(current - BUILTIN.length, 1); current = 0; draw(); await persist();
});
$("setFolder").onclick = act(async () => { await api("POST", "/api/backup/folder", { folder: $("folder").value }); await backupStatus(); });
$("now").onclick = act(async () => { await api("POST", "/api/backup/now"); await backupStatus(); });
$("restore").onclick = act(async () => {
  const name = $("files").value;
  if(!name || !confirm(`Restore ${name}? Close other ChartDesk windows first. Your current data is copied before it is replaced.`)) return;
  const r = await api("POST", "/api/backup/restore", { name });
  await load(); await backupStatus();
  $("bstat").textContent = `Restored. Your earlier data is in ${r.safety}.`;
});

$("bf").append(...Object.entries(FIELDS).map(([k, v]) => { const o = el("option", v); o.value = k; return o; }));
$("br").append(el("option", "a number"), ...Object.entries(FIELDS).map(([k, v]) => { const o = el("option", v); o.value = k; return o; }));
$("br").options[0].value = "";
draw();
await unlock({ storage: localStorage, hash: location.hash, clearHash: () => history.replaceState(null, "", location.pathname), fetch: (u, o) => fetch(u, o) });
await act(load)();
await act(backupStatus)();
await act(keyStatus)();
await act(async () => kotakShow(await api("GET", "/api/kotak")))();
await act(async () => fyersShow(await api("GET", "/api/fyers")))();
