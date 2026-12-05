// Sage paper-bet logger. SIMULATION ONLY: no Kalshi account, no keys, no orders, no money.
// Reads only public data: Coinbase 1-minute candles (the feed Pulse Board 4 uses) and Kalshi's public,
// unauthenticated market-data endpoints. Sage's call is computed by Pulse Board 4's own unchanged code
// (vendor/minstrip.js + vendor/indicators.js, copied from ryDawg2026/bitcoin-pulse-board-4).
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm'; import { execFileSync } from 'node:child_process';
const HERE = path.dirname(new URL(import.meta.url).pathname), ROOT = path.resolve(HERE, '..');
const LEDGER_DIR = process.env.LEDGER_DIR || path.resolve(ROOT, '../sage-paper-bets-ledger');
const LEDGER = path.join(LEDGER_DIR, 'ledger.json');
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2', SERIES = 'KXBTC15M';
const Q = 900, CALL_SEC = 600, LATEST_OK = 780, START_BANK = 50, STAKE = 5, TAKER = 0.07;
const PUSH = !process.argv.includes('--no-push');

// ---------- Pulse Board 4 logic, loaded unchanged ----------
const ctx = { console, setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, JSON, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
ctx.window = ctx; vm.createContext(ctx);
const MS_SRC = fs.readFileSync(path.join(ROOT, 'vendor/minstrip.js'), 'utf8');
vm.runInContext(fs.readFileSync(path.join(ROOT, 'vendor/indicators.js'), 'utf8'), ctx);
vm.runInContext(MS_SRC, ctx);
const SAGE_W = vm.runInNewContext('(' + /SAGE_W=(\{[^}]*\})/.exec(MS_SRC)[1] + ')');
const SAGE_AT = vm.runInNewContext(/SAGE_AT=(\[[^\]]*\])/.exec(MS_SRC)[1]);
if (SAGE_AT[1] !== CALL_SEC) throw new Error('Pulse Board 4 Sage 10-minute mark changed: ' + SAGE_AT);
const MS = ctx.MinStrip, C = MS._C;

// ---------- helpers ----------
const now = () => Math.floor(Date.now() / 1000);
const r4 = x => Math.round(x * 10000) / 10000, r2 = x => Math.round(x * 100) / 100;
const log = (...a) => console.log(new Date().toISOString(), ...a);
async function J(url, ms = 12000) {
  const c = new AbortController(), to = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': 'sage-paper-bets (simulation; public data only)', Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' from ' + new URL(url).host); return await r.json(); } finally { clearTimeout(to); }
}
async function pullCandles() { const d = await J('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60');
  for (const k of d) { const t = k[0]; if (t % 60 === 0) C[t] = { t, o: k[3], h: k[2], l: k[1], c: k[4], v: k[5] }; }
  const old = now() - 600 * 60; for (const t of Object.keys(C)) if (+t < old) delete C[t]; }
const feeFor = (n, p, m) => Math.ceil(m * TAKER * n * p * (1 - p) * 10000 - 1e-7) / 10000; // Kalshi taker fee, rounded up to a centicent
const num = x => { const v = parseFloat(x); return Number.isFinite(v) ? v : NaN; };
const iso = t => new Date(t * 1000).toISOString();

// ---------- ledger ----------
function freshLedger() { const t = now(); return { version: 1, simulation_only: true, started_at: iso(t), started_ts: t,
  bankroll_start: START_BANK, balance: START_BANK,
  stake_rule: `Flat $${STAKE} per bet (or the whole balance if under $${STAKE}), whole contracts only, bought at Kalshi's real ask at Sage's 10-minute call; the stake covers price + taker fee.`,
  fee_model: "Kalshi taker fee from the July 7, 2026 fee schedule: round up(M x 0.07 x C x P x (1-P)) to $0.0001, M = series fee_multiplier from Kalshi's public series data. No settlement fee.",
  bets: [], latest_read: null, fee_multiplier: null, runner: {}, updated_at: iso(t) }; }
let L = fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER, 'utf8')) : freshLedger();
let dirty = !fs.existsSync(LEDGER), lastPush = 0;
function save(reason) { L.updated_at = iso(now()); L.runner = { where: 'box long-running process (GitHub Actions not used: see README)', heartbeat: iso(now()), pid: process.pid };
  fs.writeFileSync(LEDGER + '.tmp', JSON.stringify(L, null, 1)); fs.renameSync(LEDGER + '.tmp', LEDGER);
  if (!PUSH) return; try {
    const g = (...a) => execFileSync('git', ['-C', LEDGER_DIR, ...a], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    g('add', 'ledger.json'); if (!g('status', '--porcelain').trim()) return;
    g('commit', '-q', '-m', 'ledger: ' + reason); g('push', '-q', 'origin', 'ledger'); lastPush = now(); log('pushed:', reason);
  } catch (e) { log('push failed (will retry next change):', String(e.stderr || e.message).split('\n')[0]); }
}
const findBet = W => L.bets.find(b => b.window_open_ts === W);

// ---------- Kalshi public market data ----------
async function feeMultiplier() { if (L.fee_multiplier != null) return L.fee_multiplier;
  const s = await J(`${KALSHI}/series/${SERIES}`); const m = num(s.series && s.series.fee_multiplier); L.fee_multiplier = Number.isFinite(m) ? m : 1;
  L.series_info = { ticker: SERIES, title: s.series && s.series.title, frequency: s.series && s.series.frequency, fee_type: s.series && s.series.fee_type, settlement: 'CF Benchmarks BRTI (60-second average)' }; return L.fee_multiplier; }
async function marketForWindow(W) {
  const d = await J(`${KALSHI}/markets?series_ticker=${SERIES}&status=open&limit=50`);
  const m = (d.markets || []).find(x => Date.parse(x.close_time) / 1000 === W + Q && Date.parse(x.open_time) / 1000 === W);
  if (!m) throw new Error('no open KXBTC15M market found for this 15-minute window');
  return (await J(`${KALSHI}/markets/${m.ticker}`)).market || m; // freshest single-market quote
}

// ---------- place one paper bet at the 10-minute mark ----------
async function tryBet(W) {
  await pullCandles();
  if (!C[W] || !C[W + CALL_SEC - 60]) throw new Error('Coinbase candles for this window are not complete yet');
  const call = MS.callAt(W, W + CALL_SEC, SAGE_W);
  if (!call) throw new Error("Sage's read could not be computed (not enough candle history)");
  const read = { window_open_ts: W, call_at: iso(W + CALL_SEC), dir: call.dir, lean_score: call.sc, lean_word: call.word, why: call.why, against: call.against,
    btc_at_call: call.px, sage_open_ref: call.strike, price_source: 'Coinbase BTC-USD 1-minute candles (same feed as Pulse Board 4)' };
  // Sage's own probability estimate, if his strike reading produced one (the board's "roughly an N% chance" text). Never invented.
  // the board's strike reading, from the same compute() inputs callAt uses (closedSlice copied verbatim from minstrip.js)
  const at = W + CALL_SEC, cb = []; for (let x = Math.floor(at / 60) * 60 - 60, k = 0; k < 260 && x > at - 60 * 400; x -= 60) if (C[x]) { cb.unshift(C[x]); k++; }
  const v = ctx.PulseIndicators.compute({ now: at, W, strike: C[W].o, kmid: NaN, cb, bn: [], g: null, ctx: { book: NaN }, fut: null });
  const ss = v && v.signals && v.signals.find(s => s.k === 'strike' && !s.na);
  const pm = ss && /roughly a (\d+)% chance of finishing (above|below)/.exec(ss.desc);
  read.strike_reading = ss ? ss.desc : null;
  read.strike_chance_for_call = pm ? ((pm[2] === 'above') === (call.dir === 'UP') ? +pm[1] / 100 : 1 - pm[1] / 100) : null;
  L.latest_read = read;
  const M = await feeMultiplier(), m = await marketForWindow(W), t = now();
  const side = call.dir === 'UP' ? 'YES' : 'NO';
  const ask = side === 'YES' ? num(m.yes_ask_dollars) : num(m.no_ask_dollars);
  const avail = side === 'YES' ? num(m.yes_ask_size_fp) : num(m.yes_bid_size_fp); // NO ask is the other side of the YES bid
  const base = { window_open_ts: W, ticker: m.ticker, title: m.title, side, dir: call.dir, call_at: read.call_at, placed_at: iso(t), lag_after_call_s: t - (W + CALL_SEC),
    read, kalshi_open_ref: num(m.floor_strike), quote: { yes_bid: num(m.yes_bid_dollars), yes_ask: num(m.yes_ask_dollars), no_bid: num(m.no_bid_dollars), no_ask: num(m.no_ask_dollars), side_ask_size: avail } };
  if (m.status !== 'active') return { ...base, status: 'skipped', reason: `market status is ${m.status}, not active` };
  if (!(ask > 0 && ask < 1)) return { ...base, status: 'skipped', reason: `no usable ${side} ask (${m[side === 'YES' ? 'yes_ask_dollars' : 'no_ask_dollars']})` };
  const stake = Math.min(STAKE, L.balance); let n = Math.floor(stake / ask);
  while (n > 0 && n * ask + feeFor(n, ask, M) > stake + 1e-9) n--;
  if (Number.isFinite(avail) && avail > 0) n = Math.min(n, Math.floor(avail));
  if (n < 1) return { ...base, status: 'skipped', reason: `stake $${stake.toFixed(2)} cannot buy one contract at $${ask}` };
  const cost = r4(n * ask), fee = feeFor(n, ask, M), total = r4(cost + fee);
  L.balance = r4(L.balance - total);
  return { ...base, status: 'pending', contracts: n, entry_price: ask, cost, fee, amount_bet: total,
    payout_if_win: n, multiplier_gross: r4(1 / ask), multiplier_net: r4(n / total), balance_after_entry: L.balance };
}

// ---------- settle with Kalshi's own result ----------
async function settle(b) {
  const m = (await J(`${KALSHI}/markets/${b.ticker}`)).market;
  if (!m) return false; b.last_checked = iso(now());
  const res = m.result, done = ['finalized', 'settled'].includes(m.status);
  if (!done || !res) { b.settle_note = `waiting for Kalshi: status ${m.status}${res ? ', result ' + res : ''}`; return false; }
  delete b.settle_note; b.result = res; b.kalshi_status = m.status; b.settled_at = iso(now());
  b.expiration_value = num(m.expiration_value); b.kalshi_open_ref = num(m.floor_strike);
  if (res !== 'yes' && res !== 'no') { L.balance = r4(L.balance + b.amount_bet); b.status = 'void'; b.pnl = 0; b.reason = 'Kalshi result ' + res + ': stake returned'; }
  else { const won = (res === 'yes') === (b.side === 'YES'); b.status = won ? 'won' : 'lost'; b.payout = won ? b.contracts : 0;
    L.balance = r4(L.balance + b.payout); b.pnl = r4(b.payout - b.amount_bet); }
  b.balance_after = L.balance;
  // accuracy: Sage's direction vs Kalshi's official outcome, and how far price moved from his call to Kalshi's settlement value
  const ev = b.expiration_value, px = b.read.btc_at_call, hit = b.status === 'won' ? 1 : 0;
  b.accuracy = { direction_right: b.status === 'void' ? null : hit === 1,
    move_from_call_usd: Number.isFinite(ev) && Number.isFinite(px) ? r2(ev - px) : null,
    move_from_call_pct: Number.isFinite(ev) && Number.isFinite(px) ? r4((ev - px) / px * 100) : null,
    move_note: 'Coinbase price at the call -> Kalshi settlement value (CF Benchmarks BRTI 60-second average); mixed sources',
    official_window_move_usd: Number.isFinite(ev) && Number.isFinite(b.kalshi_open_ref) ? r2(ev - b.kalshi_open_ref) : null,
    confidence_error: b.read.strike_chance_for_call != null && b.status !== 'void' ? r4((b.read.strike_chance_for_call - hit) ** 2) : null,
    confidence_note: "Brier score of Sage's own 'roughly N% chance' estimate (0 = perfect, 1 = worst); null when his read gave no number. He gives no price-size forecast, so none is scored." };
  // board's own yardstick too (Coinbase close of minute 15 vs open of minute 1), labeled
  const a = C[b.window_open_ts], z = C[b.window_open_ts + Q - 60];
  b.accuracy.coinbase_direction = a && z ? (z.c > a.o ? 'UP' : z.c < a.o ? 'DOWN' : 'FLAT') : null;
  return true;
}

// ---------- main loop ----------
const attempts = {}; let busy = false, lastSettle = 0;
async function tick() { if (busy) return; busy = true; try {
  const t = now(), W = Math.floor(t / Q) * Q, mark = W + CALL_SEC;
  if (t >= mark + 6 && !findBet(W) && mark >= L.started_ts) {
    if (t <= W + LATEST_OK) {
      try { const b = await tryBet(W); L.bets.push(b); save(`${b.status} ${b.ticker} ${b.side}`); log('bet', b.status, b.ticker, b.side, b.contracts || '', b.entry_price || b.reason); }
      catch (e) { attempts[W] = String(e.message || e); log('bet attempt failed, retrying:', attempts[W]); }
    } else { L.bets.push({ window_open_ts: W, call_at: iso(mark), status: 'skipped', reason: 'no bet by minute 13: ' + (attempts[W] || 'logger was not running at the 10-minute mark') }); save('skipped window'); }
  }
  if (t - lastSettle >= 30) { lastSettle = t; let ch = false;
    if (L.bets.some(b => b.status === 'pending' && now() >= b.window_open_ts + Q)) await pullCandles().catch(() => {});
    for (const b of L.bets) if (b.status === 'pending' && now() >= b.window_open_ts + Q) { try { if (await settle(b)) { ch = true; log('settled', b.ticker, b.status, b.pnl); } } catch (e) { b.settle_note = 'Kalshi check failed: ' + e.message; } }
    if (ch) save('settled'); else if (t - lastPush > 900) save('heartbeat'); }
} finally { busy = false; } }
const vi = process.argv.indexOf('--verify-settle');
if (vi > 0) { // grade a hypothetical bet on a real, already-settled market; prints only, never saves
  const tk = process.argv[vi + 1], m = (await J(`${KALSHI}/markets/${tk}`)).market, W = Date.parse(m.open_time) / 1000;
  await pullCandles().catch(() => {}); const bal0 = L.balance;
  for (const side of ['YES', 'NO']) { const b = { window_open_ts: W, ticker: tk, side, contracts: 10, amount_bet: 5, read: { btc_at_call: NaN, strike_chance_for_call: 0.7 } };
    L.balance = bal0; await settle(b); console.log(JSON.stringify({ side, status: b.status, result: b.result, pnl: b.pnl, expiration_value: b.expiration_value, open_ref: b.kalshi_open_ref, accuracy: b.accuracy })); }
  process.exit(0); }
if (process.argv.includes('--dry-bet')) { const W = Math.floor(now() / Q) * Q; const b = await tryBet(W); console.log(JSON.stringify(b, null, 1)); process.exit(0); }
if (process.argv.includes('--once')) { await tick(); } else { if (dirty) save('fresh $50 ledger'); log('Sage paper logger running; started', L.started_at); setInterval(tick, 5000); tick(); }
