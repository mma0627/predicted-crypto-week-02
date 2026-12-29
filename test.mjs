// Offline unit tests for the pure strategy helpers in bot.mjs.
// Run: node test.mjs   (no network, no API key needed)
import assert from 'node:assert/strict';
import { ema, realisedVol, trendSignal, desiredExposure, cleanCloses } from './bot.mjs';

// EMA of a constant series is the constant.
assert.ok(Math.abs(ema([5, 5, 5, 5], 3) - 5) < 1e-12);
// EMA leans toward recent values on a rising series.
assert.ok(ema([1, 2, 3, 4, 5], 2) > ema([1, 2, 3, 4, 5], 5));

// Flat series has zero realised vol; a jumping series has more.
assert.equal(realisedVol([10, 10, 10, 10]), 0);
assert.ok(realisedVol([10, 11, 9, 12, 8]) > realisedVol([10, 10.1, 9.9, 10.05, 9.95]));

// Not enough history -> no signal.
assert.equal(trendSignal([1, 2, 3], 2, 48, 0.0015), 0);
// Flat tape sits inside the dead-band -> flat.
assert.equal(trendSignal(Array(80).fill(100), 12, 48, 0.0015), 0);
// Steady uptrend -> positive signal; steady downtrend -> negative.
const up = Array.from({ length: 120 }, (_, i) => 100 * (1.002 ** i));
const down = Array.from({ length: 120 }, (_, i) => 100 * (0.998 ** i));
assert.ok(trendSignal(up, 12, 48, 0.0015) > 0.5);
assert.ok(trendSignal(down, 12, 48, 0.0015) < -0.5);

const cfg = { daily_vol_budget: 0.0012, per_symbol_frac: 0.08 };
// No signal or negative signal -> flat (long/flat only).
assert.equal(desiredExposure({ equity: 100000, signal: 0, volPerCandle: 0.002, cfg, cautious: false }), 0);
assert.equal(desiredExposure({ equity: 100000, signal: -1, volPerCandle: 0.002, cfg, cautious: false }), 0);
// Full signal in calm tape is capped by the per-symbol fraction.
assert.equal(desiredExposure({ equity: 100000, signal: 1, volPerCandle: 0.0001, cfg, cautious: false }), 8000);
// Storm tape shrinks size below the cap; caution halves whatever remains.
const storm = desiredExposure({ equity: 100000, signal: 1, volPerCandle: 0.01, cfg, cautious: false });
assert.ok(storm > 0 && storm < 8000);
assert.equal(
  desiredExposure({ equity: 100000, signal: 1, volPerCandle: 0.01, cfg, cautious: true }),
  storm / 2);

// Candle cleaning: partial bucket excluded, bad rows dropped, duplicates
// keep the last row, output oldest first; stale feeds are rejected.
const t0 = 1_800_000_000; // a 15-minute bucket boundary
const rows = [
  [t0 - 900, 0, 0, 0, 101, 1],          // complete
  [t0 - 1800, 0, 0, 0, 100, 1],         // complete, out of order
  [t0 - 900, 0, 0, 0, 102, 1],          // duplicate bucket: last wins
  [t0, 0, 0, 0, 999, 1],                // still forming at t0 + 60
  [t0 - 2700, 0, 0, 0, 0, 1],           // non-positive close: dropped
  [t0 - 3600, 0, 0, 0, 'x', 1],         // non-finite close: dropped
];
assert.deepEqual(cleanCloses(rows, (t0 + 60) * 1000), [100, 102]);
assert.throws(() => cleanCloses(rows, (t0 + 7200) * 1000), /stale/);
assert.throws(() => cleanCloses([], t0 * 1000), /no complete/);

console.log('all tests passed');
