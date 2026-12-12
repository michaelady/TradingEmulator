# Trading Emulator

Paper-trading desk for a Yahoo Finance portfolio. The browser app replays four emulated strategies against buy & hold and a few market benchmarks. A Python CLI does the same job on a machine that can reach Yahoo, then writes a state file the desk imports with no extra network calls.

Nothing in this repository places a live order or connects to a brokerage. The built-in book is a **synthetic example** (`MSFT`, `NVDA`, `AAPL`, `VWCE.DE`, `SPY`, and a locked `NESN.SW` line). Your own CSV stays in `localStorage` in the browser that imported it. Do not commit a real portfolio.

The deployed desk is [https://michaelady.github.io/TradingEmulator/](https://michaelady.github.io/TradingEmulator/). In the repository settings, set Pages to **GitHub Actions** so `.github/workflows/pages.yml` can publish `web/dist` on every push to `main`.

## Web desk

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

What you can do:

- Load the synthetic demo, or drop one or more Yahoo Finance portfolio CSVs. The full export schema and a short `Symbol,Quantity,Purchase Price` file both work. Several files are combined as separate lots. `BUY` and `SELL` rows, `YYYYMMDD` trade dates, commissions, and blank cells are aggregated into net shares, average cost, and realized P&L.
- Mark a line **Locked** when it should stay on the books (for example a fictional unvested RSU) but must not be traded. It still counts in portfolio value.
- Switch the base currency between **CHF** (default), **USD**, and **EUR**. Symbol currency comes from the exchange suffix (`.SW` CHF, `.DE` / `.AS` / `.F` / `.PA` EUR, `.L` GBP, otherwise USD). FX rates are editable CHF-per-unit quotes.
- Run **Adaptive Multi-Factor Alpha**, **Momentum Rotation**, **Mean Reversion (RSI + Bollinger)**, or **Trend Following (EMA + ATR)**, or place a **manual paper order**. Edit commission (flat + bps), slippage, max weight, cash reserve, trailing stop, rebalance cadence, and starting extra cash.
- Pick 3M, 6M, 1Y, or 2Y, run the whole window, or step one session at a time. Compare all four strategies with buy & hold, S&P 500, global equities, Nasdaq-100, and the Swiss Market Index.
- Export the emulated trade log as CSV, or export `simulation-state.json` for the CLI.

The price badge is one of **Live Yahoo Data**, **Imported Bot Data**, or **Synthetic Market Simulation**. If the public Yahoo chart endpoint is blocked in the browser, the desk keeps the synthetic book and says so. It does not present generated prices as live quotes.

## Python engine

```bash
cd engine
pip install -r requirements.txt
python -m pytest -q
```

Backtest the synthetic demo and write a file the web desk can import:

```bash
python emulator.py --demo --synthetic --mode backtest --strategy all --timeframe 1Y --output simulation-state.json
```

A real Yahoo history run (needs network access; `yfinance` downloads adjusted daily bars and `USDCHF=X`, `EURCHF=X`, `GBPCHF=X`):

```bash
python emulator.py \
  --portfolio examples/synthetic-demo.csv \
  --mode backtest \
  --strategy adaptive \
  --base-currency CHF \
  --cash 25000 \
  --output simulation-state.json
```

If Yahoo cannot be reached, the CLI falls back to the synthetic market and labels the file `marketDataMode: synthetic`.

Step mode appends sessions after the ledger's last date and leaves the earlier fills in place:

```bash
python emulator.py --state simulation-state.json --mode step --strategy adaptive --output simulation-state.json
```

Useful flags: `--timeframe 3M|6M|1Y|2Y`, `--cadence daily|weekly|monthly`, `--commission-flat`, `--commission-bps`, `--slippage-bps`, `--max-weight` (percent), `--cash-reserve` (percent), `--trail-stop` (percent). `--output -` prints the JSON.

Import that file with the desk's drop zone. The browser then replays the embedded bars locally.

## Tests

- `web/`: Vitest covers the Yahoo CSV aggregation, the simulation (costs, stops, locked lines, weight caps, benchmarks), and the performance metrics.
- `engine/`: pytest covers the same accounting and a CLI round trip that writes `simulation-state.json`.
