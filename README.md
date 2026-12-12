# Trading Emulator

Simulated paper-trading dashboard for a CHF book, served on GitHub Pages at [https://michaelady.github.io/TradingEmulator/](https://michaelady.github.io/TradingEmulator/).

Every balance, chart, metric, and trade on the page is **simulated**. Base currency **CHF**. Clock **Europe/Zurich**. No brokerage is connected and no real orders are placed.

## Preview locally

```bash
python3 -m http.server 4173
```

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/). The page loads `./data/dashboard.json` with `fetch`, so it needs HTTP. Opening `index.html` as a file will not show the book.

## GitHub Pages

The site is static and lives at the repository root: `index.html`, `css/`, `js/`, `data/`, `vendor/`. There is no build step. Asset paths are relative (`./...`) so the app works under `/TradingEmulator/`.

`.nojekyll` is included so Pages serves those folders as files. Publish the default branch from `/` (root). No Actions workflow and no custom base path are required.

## Daily refresh

Replace `data/dashboard.json` with the engine's latest dashboard payload. Reload the page. Nothing else has to be rebuilt.

## Views

- **Overview & Benchmarks.** Snapshot cards (tradable, locked RSUs, total, cash) and performance cards (total return, CAGR, max drawdown, Sharpe, volatility, win rate). Switch **Live book** and **Pro-forma backcast**, and **CHF** and **% return**. The equity curve toggles Buy & Hold, S&P 500 (`^GSPC`), FTSE All-World (`VWCE.DE`), Nasdaq-100 (`^NDX`), and SMI (`^SSMI`).
- **Portfolio & Books.** Holdings filterable by Degiro, ETFs, Semtech, and True Wealth 3a. Columns cover symbol, shares, price, currency, CHF value, weight, cost basis, and unrealized simulated P&L. Unvested `SMTC#RSU` is badged **LOCKED RSU**. True Wealth 3a is badged **READ-ONLY BOOK**. When `config_summary.risk.guardrails_enabled` is false, the page says guardrails are off and does not mark concentration breaches. Locked RSUs and the read-only book stay visible. When guardrails are on, book and sector charts sit next to the single-position, sector, and book gauges.
- **Simulated Trade Log.** Filter by book, symbol, and side. Export the current filter as CSV or JSON. With an empty `trades` array the page says **No simulated trades logged yet**.
- **Backtest & Strategy Lab.** In-browser comparison on the pro-forma path: Buy & Hold, SMTC trim into global ETFs, equal-weight rebalance, and a trend/volatility filter. Knobs are the single-position cap, rebalance cadence, commission (CHF), and slippage (bps), plus the trend windows. Results are simulated CHF curves with return, max drawdown, Sharpe, volatility, and alpha versus the benchmarks. With guardrails off, the cap is an illustration, not a live limit.
- **Alternative Strategies.** Driven by `alternative_strategies`. The current payload has three Degiro-only paper strategies (S1 Momentum Leaders, S2 Leveraged Trend ETPs, S3 Breakout + Leveraged Core) beside S&P 500, Nasdaq-100, and SMI in CHF: a 10-year monthly equity curve, a comparison table, the live book from the payload's `live_start_date` (Monday 14 Dec 2026 in this file), Monday target signals, last-close regime marks, per-strategy trade logs, plus `caveats` and `sensitivity`.

The live book in the current file has one session (11 Dec 2026), so live CAGR, drawdown, Sharpe, volatility, and win rate are not a track record. The pro-forma window (12 Jun 2026–11 Dec 2026) is a static-holdings backcast, not the trade log. The page says so on the cards and on the chart.

## `data/dashboard.json`

Fields the page reads:

| Area | Fields |
| --- | --- |
| Identity | `simulated`, `disclaimer`, `base_currency`, `timezone`, `generated_at`, `as_of`, `inception_date` |
| Snapshot | `totals.tradable_chf`, `locked_chf`, `cash_chf`, `total_nav_chf`, `totals.by_book` |
| FX | `fx_rates_to_chf.USD` and `.EUR` as `{ rate, date }` in CHF per 1 unit of foreign currency |
| Holdings | `positions[]`: `book`, `id`, `symbol`, `name`, `currency`, `sector`, `shares`, `locked`, `tradable`, `lot_type`, `last_price`, `last_price_date`, `market_value_chf`, `cost_basis_chf`, `cost_basis_method`, `unrealized_chf`, `unrealized_pct`, `weight_of_tradable_pct`, `weight_of_total_pct` |
| Benchmarks | `benchmarks.*` labels, tickers, and CHF levels |
| Live curve | `equity_curve[]`: `date`, `strategy_tradable_chf`, `buy_and_hold_chf`, `sp500`, `global_equities`, `nasdaq100`, `smi` |
| Live stats | `metrics.strategy_tradable`, `metrics.buy_and_hold_tradable`, `metrics.benchmarks` / per-key blocks, `metrics.alpha_vs` |
| Pro-forma | `pro_forma_trailing.dates`, `tradable_chf`, `total_chf`, `benchmarks_chf`, `metrics`, `alpha_vs`, `note` |
| Trades | `trades[]`, optional. See below |
| Rules | `config_summary.risk.guardrails_enabled`, the limit fields, `concentration_rule`, `config_summary.books.*.trading_enabled`, `config_summary.costs` |
| Alternatives | `alternative_strategies`: `strategies`, `backtest_benchmarks`, `caveats`, `sensitivity`, `live_start_date`, `indicators_last_close`, and each strategy's `backtest_metrics`, `backtest_equity_curve_monthly`, `live`, and `next_signal` |

Performance figures follow the engine: total return is end/start − 1, CAGR uses a 365.25-day year, volatility is the sample standard deviation of daily simple returns × √252, Sharpe uses a risk-free rate of 0, max drawdown is the worst peak-to-trough on the level series, and alpha is the annualized Jensen alpha (×252) with beta from sample covariance.

### Trade objects

A fill is shown when `trades` contains objects. These names are read, plus a few aliases (`qty`, `price`, `fx`, `fees`, `reason`):

`timestamp`, `book`, `symbol`, `side` (`buy` or `sell`), `quantity`, `fill_price`, `currency`, `fx_rate`, `fees_chf`, `slippage_bps`, `rationale`.

CSV and JSON exports are marked simulated and use the rows that match the current filters.

## Strategy lab model

Buy & Hold replays `pro_forma_trailing.tradable_chf` with no extra costs.

The payload has a portfolio path and four benchmark paths, not a daily close per symbol. The lab maps `VWCE.DE` to FTSE All-World, `NQSE.DE` to Nasdaq-100, and `XD9C.SW` to the S&P 500. Every other single name uses the selected proxy (Nasdaq-100, S&P 500, or a 50/50 blend). SMTC is the residual that makes those latest tradable weights add back to the portfolio return. That residual is an attribution identity on end-period weights, not a stored SMTC print. Equal-weight uses the same map. The trend filter reads the actual portfolio path, stays invested only when price is above its SMA and trailing volatility is under the cap, and otherwise earns 0 in simulated cash.

Costs are a flat CHF commission per traded leg plus slippage on the gross traded notional. FX conversion and whole-share rounding are not applied. A rebalance whose largest leg is under `min_order_chf` is skipped. The page states this next to the results.

## Chart library

[Chart.js](https://www.chartjs.org/) 4.4.7 (MIT) is vendored at `vendor/chart.umd.min.js`, so the page does not call a CDN at runtime.

## Disclaimer

Simulation only. Paper trading emulator. No real orders are ever placed and no brokerage is connected. All balances, trades, and P&L are simulated.
