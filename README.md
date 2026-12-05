# Sage's Paper Bets 🧪 (simulation only)

A live watch page for **hypothetical** Kalshi bets made by Sage, the careful caller from
[Pulse Board 4](https://rydawg2026.github.io/bitcoin-pulse-board-4/).
**No real trades, no Kalshi account, no API keys, no money.** Everything is public data.

- **Market:** Kalshi `KXBTC15M` ("BTC price up in next 15 mins?"). Kalshi has no 10-minute BTC market; the BTC up/down series is 15-minute windows (confirmed from Kalshi's public series list).
- **Signal:** Sage's minute-10 call, computed by Pulse Board 4's own unchanged code (`vendor/minstrip.js`, `vendor/indicators.js`, copied from that repo) on Coinbase 1-minute candles.
- **Bet:** at the 10-minute mark of each window, buy YES (Sage says UP) or NO (DOWN) on that window's contract at Kalshi's real public ask at that moment.
- **Stake:** flat $5 per bet (or the whole balance if under $5), whole contracts, stake covers price + fee. Starts at $50, fresh from launch; no backfill.
- **Fee:** Kalshi taker fee `round up(M × 0.07 × C × P × (1−P))` to $0.0001 (fee schedule effective July 7, 2026), M = the series `fee_multiplier` from Kalshi's public data.
- **Settlement:** after the window closes, the logger reads Kalshi's own `result` and `expiration_value` for that exact ticker. Nothing is guessed: no data → pending or skipped, with the reason.

## How it updates
`logger/sage-logger.mjs` runs as a long-running process on Ryann's box and commits `ledger.json` to the **`ledger`** branch (so GitHub Pages doesn't rebuild on every bet). The page on `main` reads that file from raw.githubusercontent.com.
GitHub Actions wasn't used because the box's GitHub token lacks the `workflow` scope needed to add a workflow file; Kalshi's public API is reachable from the box (HTTP 200), but it sends no CORS headers and returns 403 to browser requests with an Origin header, so the page cannot call Kalshi directly.

Run: `logger/run-forever.sh` (restarts on crash) or `node logger/sage-logger.mjs` (needs a `../sage-paper-bets-ledger` worktree of the `ledger` branch).
Check grading on a real settled market: `node logger/sage-logger.mjs --no-push --verify-settle <TICKER>`.

Not financial advice. Independent hobby project, not affiliated with Kalshi or any exchange.
