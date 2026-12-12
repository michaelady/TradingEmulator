# Trading Emulator

Simulated paper-trading dashboard for a CHF book, served on GitHub Pages at [https://michaelady.github.io/TradingEmulator/](https://michaelady.github.io/TradingEmulator/).

Every balance, chart, metric, and trade on the static dashboard is **simulated**. Base currency **CHF**. Clock **Europe/Zurich**. No brokerage is connected and no real orders are placed.

The repository also contains a Python CLI (`engine/`) and a separate Vite desk (`web/`). Neither places a live order. The Pages site is the static dashboard at the repository root, not the Vite build.

## Static dashboard

```bash
python3 -m http.server 4173
```

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/). The page loads `./data/dashboard.json` with `fetch`, so it needs HTTP. Opening `index.html` as a file will not show the book.

### GitHub Pages

The site is static and lives at the repository root: `index.html`, `css/`, `js/`, `data/`, `vendor/`. There is no build step for that dashboard. Asset paths are relative (`./...`) so it works under `/TradingEmulator/`.

`.nojekyll` is included so Pages serves those folders as files. `.github/workflows/pages.yml` publishes that static root (and still runs the engine and Vite tests). It does not replace the dashboard with `web/dist`.

### Daily refresh

Replace `data/dashboard.json` with the engine's latest dashboard payload. Reload the page. Nothing else has to be rebuilt.

### Views

- **Overview & Benchmarks.** Snapshot cards (tradable, locked RSUs, total, cash) and performance cards (total return, CAGR, max drawdown, Sharpe, volatility, win rate). Switch **Live book** and **Pro-forma backcast**, and **CHF** and **% return**. The equity curve toggles Buy & Hold, S&P 500 (`^GSPC`), FTSE All-World (`VWCE.DE`), Nasdaq-100 (`^NDX`), and SMI (`^SSMI`).
- **Portfolio & Books.** Holdings filterable by Degiro, ETFs, Semtech, and True Wealth 3a. Unvested `SMTC#RSU` is badged **LOCKED RSU**. True Wealth 3a is badged **READ-ONLY BOOK**. When `config_summary.risk.guardrails_enabled` is false, the page says guardrails are off and does not mark concentration breaches. Locked RSUs and the read-only book stay visible. When guardrails are on, book and sector charts sit next to the single-position, sector, and book gauges.
- **Simulated Trade Log.** Filter by book, symbol, and side. Export the current filter as CSV or JSON. With an empty `trades` array the page says **No simulated trades logged yet**.
- **Backtest & Strategy Lab.** In-browser comparison on the pro-forma path: Buy & Hold, SMTC trim into global ETFs, equal-weight rebalance, and a trend/volatility filter. With guardrails off, the cap is an illustration, not a live limit.
- **Alternative Strategies.** Driven by `alternative_strategies`. The current payload has three Degiro-only paper strategies (S1 Momentum Leaders, S2 Leveraged Trend ETPs, S3 Breakout + Leveraged Core) beside S&P 500, Nasdaq-100, and SMI in CHF: a 10-year monthly equity curve, a comparison table, the live book from `live_start_date` (Monday 14 Dec 2026 in this file), Monday target signals, last-close regime marks, per-strategy trade logs, plus `caveats` and `sensitivity`.

The live book in the current file has one session (11 Dec 2026), so live CAGR, drawdown, Sharpe, volatility, and win rate are not a track record. The pro-forma window (12 Jun 2026–11 Dec 2026) is a static-holdings backcast, not the trade log.

### `data/dashboard.json`

| Area | Fields |
| --- | --- |
| Identity | `simulated`, `disclaimer`, `base_currency`, `timezone`, `generated_at`, `as_of`, `inception_date` |
| Snapshot | `totals.tradable_chf`, `locked_chf`, `cash_chf`, `total_nav_chf`, `totals.by_book` |
| FX | `fx_rates_to_chf.USD` and `.EUR` as `{ rate, date }` in CHF per 1 unit of foreign currency |
| Holdings | `positions[]`: `book`, `id`, `symbol`, `name`, `currency`, `sector`, `shares`, `locked`, `tradable`, `lot_type`, `last_price`, `market_value_chf`, `cost_basis_chf`, `unrealized_chf`, `unrealized_pct`, `weight_of_tradable_pct`, `weight_of_total_pct` |
| Benchmarks | `benchmarks.*` labels, tickers, and CHF levels |
| Live curve | `equity_curve[]`: `date`, `strategy_tradable_chf`, `buy_and_hold_chf`, `sp500`, `global_equities`, `nasdaq100`, `smi` |
| Live stats | `metrics.strategy_tradable`, `metrics.benchmarks` / per-key blocks, `metrics.alpha_vs` |
| Pro-forma | `pro_forma_trailing.dates`, `tradable_chf`, `total_chf`, `benchmarks_chf`, `metrics`, `alpha_vs`, `note` |
| Trades | `trades[]`, optional. See below |
| Rules | `config_summary.risk.guardrails_enabled`, the limit fields, `concentration_rule`, `config_summary.books.*.trading_enabled`, `config_summary.costs` |
| Alternatives | `alternative_strategies`: `strategies`, `backtest_benchmarks`, `caveats`, `sensitivity`, `live_start_date`, `indicators_last_close`, and each strategy's `backtest_metrics`, `backtest_equity_curve_monthly`, `live`, and `next_signal` |

Performance figures follow the engine: total return is end/start − 1, CAGR uses a 365.25-day year, volatility is the sample standard deviation of daily simple returns × √252, Sharpe uses a risk-free rate of 0, max drawdown is the worst peak-to-trough on the level series, and alpha is the annualized Jensen alpha (×252).

A fill is shown when `trades` contains objects. These names are read, plus a few aliases (`qty`, `price`, `fx`, `fees`, `reason`): `timestamp`, `book`, `symbol`, `side` (`buy` or `sell`), `quantity`, `fill_price`, `currency`, `fx_rate`, `fees_chf`, `slippage_bps`, `rationale`.

### Strategy lab model

Buy & Hold replays `pro_forma_trailing.tradable_chf`. The payload has a portfolio path and four benchmark paths, not a daily close per symbol. The lab maps `VWCE.DE` to FTSE All-World, `NQSE.DE` to Nasdaq-100, and `XD9C.SW` to the S&P 500. Every other single name uses the selected proxy. SMTC is the residual that makes those latest tradable weights add back to the portfolio return. The trend filter reads the actual portfolio path and can sit in simulated cash. Costs are a flat CHF commission per leg plus slippage. FX conversion and whole-share rounding are not applied.

[Chart.js](https://www.chartjs.org/) 4.4.7 (MIT) is vendored at `vendor/chart.umd.min.js`.

## Vite desk

A separate browser desk under `web/` replays four emulated strategies. Its built-in book is a **synthetic example**. Do not commit a real portfolio. Yahoo CSV imports stay in `localStorage`.

```bash
cd web
npm ci
npm test
npm run dev
```

Production build uses Vite `base: '/TradingEmulator/'`:

```bash
npm run build
npm run preview
```

Open the preview at `http://localhost:4173/TradingEmulator/`.

## Python engine

```bash
cd engine
pip install -r requirements.txt
python -m pytest -q
```

Backtest the synthetic demo and write a file the Vite desk can import:

```bash
python emulator.py --demo --synthetic --mode backtest --strategy all --timeframe 1Y --output simulation-state.json
```

`simulation-state.json` is gitignored. If Yahoo cannot be reached, the CLI falls back to the synthetic market and labels the file `marketDataMode: synthetic`.

## Disclaimer

Simulation only. Paper trading emulator. No real orders are ever placed and no brokerage is connected. All balances, trades, and P&L are simulated.
