# Naiwa bot — predicted-crypto-week-02

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/mma0627/predicted-crypto-week-02/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/mma0627/predicted-crypto-week-02/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

Conservative paper-trading bot for the make.fun / predicted.gg race
`predicted-crypto-week-02`, scored by annualized MPPM(gamma=10). Spot
only (BTC-USD, ETH-USD, SOL-USD), long/flat, no leverage, no funding,
no liquidation path.

## Strategy
- EMA trend on 15-minute Coinbase candles: fast 12 vs slow 48, with a
  dead-band so flat/choppy tape produces no trades at all. Signal
  strength scales with how far the EMA gap clears the dead-band.
- Inverse-volatility sizing: each coin targets a small fixed daily
  volatility budget, capped at 8% of equity per coin and 18% gross.
- Rebalance band of 0.4% of equity and at most 3 changes per coin per
  UTC day keep turnover and fees low.
- Kill switches anchored to UTC days: halve size at -0.5% day PnL,
  flatten at -0.8%, halt at -2% from peak; per-coin -4% hard stop.
- Every race order is tagged `client_order_id = mf1.<commit8>.<n>` with
  a persistent counter in state (gitignored).

## Run
- `node test.mjs` — offline unit tests for the strategy helpers.
- `node bot.mjs` — dry-run by default (prints intended orders).
- Live paper trading: set `CT_API_KEY`, `RACE_COMMIT8` (the submitted
  commit's first 8 hex chars) and `DRY_RUN=0`; `run.sh` loads these
  from an env file outside the repo and runs one cycle.
- `node bind.mjs` — one-time bind-by-receipt that writes
  `PREDICTED.json` (see the race rules for the required env vars).

## License
MIT — see `LICENSE`.
