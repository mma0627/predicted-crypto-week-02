// Naiwa Crypto — spot EMA trend follower for the predicted.gg crypto
// week-02 race (spot or perps both count; this bot trades spot only, so
// there is no funding, no margin and no liquidation path at all).
//
// Idea: MPPM(gamma=10) punishes variance hard, so the book stays small and
// only leans long when a coin's fast EMA sits clearly above its slow EMA
// on 15-minute candles. Position size targets a fixed daily volatility
// budget per coin (inverse realised vol), total exposure is capped, and
// a rebalance band keeps turnover — and therefore fees — low. UTC-day
// kill switches halve size at -0.5% day PnL, flatten at -0.8%, and halt
// for the race at -2% from peak equity. Every race order carries
// client_order_id "mf1.<commit8>.<n>" from a persistent counter; the API
// key comes from CT_API_KEY in the environment only. Dry-run by default:
// live paper trading needs DRY_RUN=0 explicitly.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const CFG = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const LIVE = process.env.DRY_RUN === '0';
const SINGLE = process.env.ONCE === '1';
const HOST = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const STATE_PATH = process.env.STATE_FILE || join(ROOT, '.state.json');
const CADENCE_MS = Math.max(60, Number(process.env.POLL_INTERVAL_SEC) || CFG.poll_sec || 300) * 1000;

const note = (...parts) => console.log(`[${new Date().toISOString()}]`, ...parts);
const todayUtc = () => new Date().toISOString().slice(0, 10);

// --- pure strategy helpers (unit-tested in test.mjs) ---

// Exponential moving average of a close series, seeded with the first
// value; returns the final EMA.
export function ema(values, period) {
  if (!values.length) return NaN;
  const k = 2 / (period + 1);
  let acc = values[0];
  for (let i = 1; i < values.length; i++) acc = values[i] * k + acc * (1 - k);
  return acc;
}

// Realised volatility per candle from log returns (population stdev).
export function realisedVol(closes) {
  if (closes.length < 3) return NaN;
  const rets = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i] > 0 && closes[i - 1] > 0) rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  if (rets.length < 2) return NaN;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length;
  return Math.sqrt(variance);
}

// Clean raw Coinbase candle rows ([time, low, high, open, close, volume],
// time = bucket start in epoch seconds) into oldest-first closes. Rows
// with a non-finite or non-positive close are dropped, duplicate buckets
// keep the last row, and the still-forming current bucket is excluded so
// the signal never trades on a partial candle. A feed whose newest
// complete candle is over two buckets old is stale and rejected, which
// makes the caller skip the symbol for this cycle instead of sizing off
// old prices.
export function cleanCloses(rows, nowMs = Date.now()) {
  if (!Array.isArray(rows)) throw new Error('candle feed is not a list');
  const nowSec = Math.floor(nowMs / 1000);
  const byTime = new Map();
  for (const row of rows) {
    const time = Number(row?.[0]);
    const close = Number(row?.[4]);
    if (!Number.isFinite(time) || !(close > 0)) continue;
    if (time + 900 > nowSec) continue; // bucket not complete yet
    byTime.set(time, close);
  }
  const times = [...byTime.keys()].sort((a, b) => a - b);
  if (!times.length) throw new Error('no complete candles in feed');
  const newest = times[times.length - 1];
  if (nowSec - (newest + 900) > 1800) throw new Error('candle feed is stale');
  return times.map(t => byTime.get(t));
}

// Trend strength in [-1, 1]: fast/slow EMA gap scaled by the dead-band.
// Inside the dead-band the signal is exactly zero (flat), so chop around
// a flat trend never churns the book.
export function trendSignal(closes, fastPeriod, slowPeriod, deadBand) {
  if (closes.length < slowPeriod) return 0;
  const fast = ema(closes, fastPeriod);
  const slow = ema(closes, slowPeriod);
  if (!(slow > 0)) return 0;
  const gap = fast / slow - 1;
  if (Math.abs(gap) <= deadBand) return 0;
  const scaled = (Math.abs(gap) - deadBand) / (deadBand * 4);
  return Math.sign(gap) * Math.min(1, scaled);
}

// Desired USD exposure for one coin: long/flat only. Size is the smaller
// of the per-coin cap and the vol-target size, scaled by trend strength
// and by the kill-switch caution factor.
export function desiredExposure({ equity, signal, volPerCandle, cfg, cautious }) {
  if (!(equity > 0) || signal <= 0 || !(volPerCandle > 0)) return 0;
  const candlesPerDay = 96; // 15-minute candles
  const dailyVol = volPerCandle * Math.sqrt(candlesPerDay);
  const volTargetSize = equity * cfg.daily_vol_budget / Math.max(dailyVol, 1e-6);
  const capped = Math.min(equity * cfg.per_symbol_frac, volTargetSize);
  return capped * signal * (cautious ? 0.5 : 1);
}

// --- state ---

function freshState() {
  return { seq: 0, entryAt: {}, bannedDay: {}, editsToday: {},
           dayKey: null, dayOpenEquity: null, peakEquity: null, halted: false };
}

function readState() {
  if (!existsSync(STATE_PATH)) return freshState();
  try { return { ...freshState(), ...JSON.parse(readFileSync(STATE_PATH, 'utf8')) }; }
  catch { return freshState(); }
}

const persist = state => writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));

// --- network ---

async function getJson(url, init = {}, budgetMs = 20000) {
  const reply = await fetch(url, { ...init, signal: AbortSignal.timeout(budgetMs),
    headers: { accept: 'application/json', 'content-type': 'application/json', ...(init.headers || {}) } });
  const body = await reply.text();
  if (!reply.ok) throw new Error(`HTTP ${reply.status} from ${new URL(url).host}: ${body.slice(0, 180)}`);
  return JSON.parse(body);
}

function authed(path, init = {}) {
  const key = process.env.CT_API_KEY;
  if (!key) throw new Error('CT_API_KEY is not set');
  return getJson(HOST + path, { ...init, headers: { authorization: `Bearer ${key}` } }, 30000);
}

// 15-minute closes from Coinbase's public candle endpoint (oldest first).
async function closes15m(symbol, count) {
  const end = new Date();
  const start = new Date(end.getTime() - count * 900e3);
  const url = `https://api.exchange.coinbase.com/products/${symbol}/candles`
    + `?granularity=900&start=${start.toISOString()}&end=${end.toISOString()}`;
  const rows = await getJson(url);
  if (!Array.isArray(rows) || !rows.length) throw new Error(`no candles for ${symbol}`);
  return cleanCloses(rows);
}

async function submit(state, fields) {
  state.seq += 1;
  const tag = `mf1.${(process.env.RACE_COMMIT8 || 'dryrun00').toLowerCase()}.${state.seq}`;
  const payload = { client_order_id: tag, asset_class: 'crypto',
                    time_in_force: CFG.time_in_force, ...fields };
  if (!LIVE) { note('dry-run order', JSON.stringify(payload)); return { dry: true }; }
  const ack = await authed('/v1/orders', { method: 'POST', body: JSON.stringify(payload) });
  note('order', payload.side, payload.symbol, payload.notional || payload.qty,
       'tag=' + tag, 'status=' + (ack.order?.status || 'accepted'));
  return ack;
}

// --- one trading cycle ---

async function cycle() {
  const state = readState();
  const day = todayUtc();
  if (state.dayKey !== day) {
    state.dayKey = day;
    state.editsToday = {};
    state.dayOpenEquity = null;
  }
  if (state.halted) { note('halted after -2% peak drawdown; staying flat'); persist(state); return; }

  const account = await authed('/v1/account');
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error('account equity unavailable');
  if (state.dayOpenEquity == null) state.dayOpenEquity = equity;
  state.peakEquity = Math.max(state.peakEquity || equity, equity);

  const dayPnl = equity / state.dayOpenEquity - 1;
  const peakDd = equity / state.peakEquity - 1;
  let cautious = false;
  let flatten = false;
  if (peakDd <= -0.02) { state.halted = true; flatten = true; note('peak drawdown -2%: halt'); }
  else if (dayPnl <= -0.008) { flatten = true; note('day PnL -0.8%: flatten'); }
  else if (dayPnl <= -0.005) { cautious = true; note('day PnL -0.5%: halve size'); }

  const book = await authed('/v1/positions');
  const held = new Map((book.items || book.positions || [])
    .filter(p => Number(p.qty) > 0)
    .map(p => [p.symbol, { qty: Number(p.qty), qtyText: String(p.qty),
                            value: Number(p.market_value) }]));
  let gross = [...held.values()].reduce((a, p) => a + (p.value || 0), 0);

  note(`Naiwa Crypto spot EMA trend live=${LIVE} equity=${equity.toFixed(2)} gross=${gross.toFixed(0)}`);
  for (const symbol of CFG.symbols) {
    let closes;
    try { closes = await closes15m(symbol, CFG.slow_period + 40); }
    catch (err) { note(symbol, 'price feed failed:', err.message); continue; }
    const px = closes[closes.length - 1];
    const signal = trendSignal(closes, CFG.fast_period, CFG.slow_period, CFG.dead_band);
    const vol = realisedVol(closes.slice(-CFG.vol_window));
    const pos = held.get(symbol) || { qty: 0, qtyText: '0', value: 0 };
    const current = Number.isFinite(pos.value) ? pos.value : pos.qty * px;

    let desired = (flatten || state.bannedDay[symbol] === day)
      ? 0
      : desiredExposure({ equity, signal, volPerCandle: vol, cfg: CFG, cautious });
    // Total-exposure cap: never let one coin push the book past the cap.
    const room = equity * CFG.total_frac - (gross - current);
    if (desired > room) desired = Math.max(current, room);
    // Per-coin hard stop from entry price.
    const entry = state.entryAt[symbol];
    if (pos.qty > 0 && entry && px / entry - 1 <= -CFG.hard_stop) {
      desired = 0;
      state.bannedDay[symbol] = day;
      note(symbol, `hard stop at -${(CFG.hard_stop * 100).toFixed(0)}% from entry`);
    }

    note(symbol, `px=${px} signal=${signal.toFixed(2)} vol15m=${(vol * 100).toFixed(3)}%`,
         `desired=${desired.toFixed(0)} held=${current.toFixed(0)}`);
    const delta = desired - current;
    if (Math.abs(delta) < equity * CFG.rebalance_band) continue;
    if (desired > 0 && (state.editsToday[symbol] || 0) >= CFG.max_changes_per_day) continue;
    try {
      if (delta > 0) {
        await submit(state, { symbol, side: 'buy', type: 'market',
                              notional: delta.toFixed(2) });
        if (!entry) state.entryAt[symbol] = px;
      } else {
        const qty = desired === 0 ? pos.qtyText
          : String(Math.min(pos.qty, Math.abs(delta) / px));
        if (!(Number(qty) > 0)) continue;
        await submit(state, { symbol, side: 'sell', type: 'market', qty });
        if (desired === 0) delete state.entryAt[symbol];
      }
      state.editsToday[symbol] = (state.editsToday[symbol] || 0) + 1;
      gross += delta;
    } catch (err) { note(symbol, 'order refused:', err.message); }
  }
  persist(state);
}

async function run() {
  if (LIVE && !/^[0-9a-f]{8}$/i.test(process.env.RACE_COMMIT8 || '')) {
    throw new Error('RACE_COMMIT8 must be the submitted commit8 in live mode');
  }
  for (;;) {
    try { await cycle(); }
    catch (err) { note('cycle failed:', err.message); }
    if (SINGLE) break;
    await new Promise(r => setTimeout(r, CADENCE_MS));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run().catch(err => { console.error(err); process.exit(1); });
}
