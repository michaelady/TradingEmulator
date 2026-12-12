import { useEffect, useMemo, useState } from 'react';
import { DrawdownChart, EquityChart, type ChartSeries } from './components/Charts';
import { HoldingsView } from './components/Holdings';
import { Leaderboard, type BoardRow } from './components/Leaderboard';
import { PortfolioPanel } from './components/Portfolio';
import { TradeLog } from './components/Trades';
import { sanitizeFx } from './lib/currency';
import { demoHoldings } from './lib/demo';
import { simulate } from './lib/engine';
import { downloadText, formatMoney, formatPct, signedClass } from './lib/format';
import { computeMetrics, totalReturn } from './lib/metrics';
import { parsePortfolioCsv, type ClosedSymbol } from './lib/csv';
import { SERIES_COLOR, STRATEGY_ORDER, buildBenchmarks, sliceSim } from './lib/present';
import { buildSyntheticBook } from './lib/synthetic';
import { bookFromBotState, parseBotState, toBotState } from './lib/state';
import { loadDesk, saveDesk } from './lib/storage';
import { loadYahooBook } from './lib/yahoo';
import {
  BENCHMARKS,
  DEFAULT_FX,
  DEFAULT_PARAMS,
  STRATEGY_LABEL,
  type Currency,
  type ExecutionParams,
  type FxTable,
  type Holding,
  type ManualOrder,
  type MarketBook,
  type Side,
  type StrategyId,
  type Timeframe,
} from './types';

type View = 'dashboard' | 'compare' | 'holdings' | 'trades' | 'portfolio';

const VIEWS: { id: View; label: string }[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'compare', label: 'Compare' },
  { id: 'holdings', label: 'Holdings' },
  { id: 'trades', label: 'Trades' },
  { id: 'portfolio', label: 'Portfolio' },
];

interface Desk {
  holdings: Holding[];
  params: ExecutionParams;
  fx: FxTable;
  base: Currency;
  manualOrders: ManualOrder[];
  demo: boolean;
  market: MarketBook;
}

function readInitial(): Desk {
  const saved = loadDesk();
  if (saved && saved.holdings.length > 0) {
    const holdings = saved.holdings.map((row) => ({
      ...row,
      symbol: row.symbol.toUpperCase(),
      locked: Boolean(row.locked),
      realizedPnl: Number(row.realizedPnl) || 0,
    }));
    const market =
      saved.market && saved.market.series && Object.keys(saved.market.series).length > 0
        ? saved.market
        : buildSyntheticBook(holdings.map((row) => row.symbol));
    return {
      holdings,
      params: { ...DEFAULT_PARAMS, ...saved.params },
      fx: sanitizeFx({ ...DEFAULT_FX, ...saved.fx }),
      base: saved.base === 'USD' || saved.base === 'EUR' || saved.base === 'CHF' ? saved.base : 'CHF',
      manualOrders: saved.manualOrders ?? [],
      demo: Boolean(saved.demo),
      market,
    };
  }
  const holdings = demoHoldings();
  return {
    holdings,
    params: DEFAULT_PARAMS,
    fx: DEFAULT_FX,
    base: 'CHF',
    manualOrders: [],
    demo: true,
    market: buildSyntheticBook(holdings.map((row) => row.symbol)),
  };
}

export default function App() {
  const initial = useMemo(readInitial, []);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  );
  const [view, setView] = useState<View>('dashboard');
  const [holdings, setHoldings] = useState(initial.holdings);
  const [params, setParams] = useState(initial.params);
  const [fx, setFx] = useState(initial.fx);
  const [base, setBase] = useState<Currency>(initial.base);
  const [manualOrders, setManualOrders] = useState(initial.manualOrders);
  const [demo, setDemo] = useState(initial.demo);
  const [market, setMarket] = useState(initial.market);
  const [strategy, setStrategy] = useState<StrategyId>('adaptive');
  const [timeframe, setTimeframe] = useState<Timeframe>('1Y');
  const [playback, setPlayback] = useState(100_000);
  const [chartMode, setChartMode] = useState<'pct' | 'value'>('pct');
  const [benchOn, setBenchOn] = useState<Record<string, boolean>>({ spx: true, world: false, ndx: false, smi: false });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [closed, setClosed] = useState<ClosedSymbol[]>([]);
  const [ticket, setTicket] = useState({ symbol: 'MSFT', side: 'BUY' as Side, quantity: '1' });

  useEffect(() => {
    saveDesk({ version: 1, holdings, params, fx, base, manualOrders, demo, market: market.mode === 'synthetic' ? undefined : market });
  }, [holdings, params, fx, base, manualOrders, demo, market]);

  const model = useMemo(() => {
    if (holdings.length === 0) return null;
    const full = Object.fromEntries(
      STRATEGY_ORDER.map((id) => [
        id,
        simulate({ holdings, market, params, fx, base, timeframe, strategyId: id, manualOrders }),
      ]),
    ) as Record<StrategyId, ReturnType<typeof simulate>>;
    const dates = full.buyhold.nav.map((point) => point.date);
    if (dates.length === 0) return null;
    const initialCapital = full.buyhold.initialCapital;
    const { benches, spxReturn } = buildBenchmarks(market, dates, initialCapital, fx, base, full.buyhold.metrics.totalReturn);
    return { full, benches, dates, initialCapital, spxReturn };
  }, [holdings, market, params, fx, base, timeframe, manualOrders]);

  const count = model?.dates.length ?? 0;
  const safeIndex = count === 0 ? 0 : Math.max(0, Math.min(playback, count - 1));

  useEffect(() => {
    if (count > 0) setPlayback(count - 1);
  }, [count, model?.dates[0], model?.dates[count - 1]]);

  const viewed = useMemo(() => {
    if (!model || count === 0) return null;
    const bhNav = model.full.buyhold.nav.slice(0, safeIndex + 1);
    const bhRet = totalReturn(model.initialCapital, bhNav[bhNav.length - 1]?.value ?? model.initialCapital);
    const spxFull = model.benches.find((bench) => bench.id === 'spx');
    const spxSlice = spxFull?.nav.slice(0, safeIndex + 1);
    const spxRet = spxSlice ? totalReturn(model.initialCapital, spxSlice[spxSlice.length - 1]?.value ?? model.initialCapital) : null;
    const strategies = Object.fromEntries(
      STRATEGY_ORDER.map((id) => [
        id,
        sliceSim(model.full[id], safeIndex, { buyHoldReturn: bhRet, spxReturn: spxRet }),
      ]),
    ) as Record<StrategyId, ReturnType<typeof simulate>>;
    strategies.buyhold = { ...strategies.buyhold, metrics: { ...strategies.buyhold.metrics, alphaVsBuyHold: 0 } };
    const benches = model.benches.map((bench) => {
      const nav = bench.nav.slice(0, safeIndex + 1);
      const own = totalReturn(model.initialCapital, nav[nav.length - 1]?.value ?? model.initialCapital);
      return {
        ...bench,
        nav,
        metrics: computeMetrics(nav, model.initialCapital, [], { buyHoldReturn: bhRet, spxReturn: bench.id === 'spx' ? own : spxRet }),
      };
    });
    return { strategies, benches, date: model.dates[safeIndex] };
  }, [model, safeIndex, count]);

  const active = viewed?.strategies[strategy];

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.classList.toggle('dark', next === 'dark');
    localStorage.setItem('te-theme', next);
  }

  function loadDemo() {
    const next = demoHoldings();
    setHoldings(next);
    setDemo(true);
    setManualOrders([]);
    setWarnings([]);
    setClosed([]);
    setError(null);
    setNote('Loaded the synthetic demo portfolio. Prices are a market simulation, not live quotes.');
    setMarket(buildSyntheticBook(next.map((row) => row.symbol)));
    setStrategy('adaptive');
    setView('dashboard');
    setTicket((current) => ({ ...current, symbol: 'MSFT' }));
  }

  async function fetchYahoo() {
    setBusy('Fetching Yahoo…');
    setError(null);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    try {
      const required = holdings.map((row) => row.symbol);
      const optional = BENCHMARKS.flatMap((bench) => bench.symbols);
      const loaded = await loadYahooBook(required, optional, controller.signal);
      if (!loaded) {
        setNote('Live Yahoo data is unavailable from this browser, usually because the chart endpoint blocks cross-origin requests. The book stays on its current prices. Synthetic mode is labeled and is not live data.');
        if (market.mode !== 'imported' && market.mode !== 'yahoo-live') {
          setMarket(buildSyntheticBook(required));
        }
        return;
      }
      setMarket(loaded.book);
      if (loaded.fx) setFx((current) => sanitizeFx({ ...current, ...loaded.fx, CHF: 1 }));
      const missing = loaded.missingBenchmarks.length ? ` Unavailable benchmarks: ${loaded.missingBenchmarks.join(', ')}.` : '';
      setNote(`Live Yahoo daily bars through ${loaded.book.asOf}.${missing}`);
      setDemo(false);
    } finally {
      window.clearTimeout(timer);
      setBusy(null);
    }
  }

  async function onFiles(files: File[]) {
    setError(null);
    try {
      const texts = await Promise.all(files.map((file) => file.text()));
      const jsons: string[] = [];
      const csvs: string[] = [];
      texts.forEach((text, index) => {
        const name = files[index].name.toLowerCase();
        if (name.endsWith('.json') || text.trim().startsWith('{')) jsons.push(text);
        else csvs.push(text);
      });
      if (jsons.length > 0 && csvs.length > 0) throw new Error('Import CSV files or one bot-state JSON, not both together.');
      if (jsons.length > 1) throw new Error('Import one bot-state JSON at a time.');
      if (jsons.length === 1) {
        const state = parseBotState(jsons[0]);
        setHoldings(state.holdings);
        setParams(state.params);
        setFx(state.fxRates);
        setBase(state.baseCurrency === 'GBP' ? 'CHF' : state.baseCurrency);
        setManualOrders(state.manualOrders ?? []);
        setMarket(bookFromBotState(state));
        setDemo(false);
        setWarnings([]);
        setClosed([]);
        setNote(state.marketDataMode === 'synthetic'
          ? 'Imported bot state. Embedded prices are a synthetic market simulation, not live quotes.'
          : 'Imported bot state. Prices came from the file, so the browser did not call Yahoo.');
        setView('dashboard');
        return;
      }
      const parsed = parsePortfolioCsv(csvs);
      setHoldings(parsed.holdings);
      setDemo(false);
      setManualOrders([]);
      setWarnings(parsed.warnings);
      setClosed(parsed.closed);
      setMarket(
        buildSyntheticBook(parsed.holdings.map((row) => row.symbol), {
          note: 'Synthetic market simulation for the imported symbols. These prices are not live quotes.',
        }),
      );
      setNote(`Combined ${parsed.lots} lots into ${parsed.holdings.length} open symbols. Prices are simulated until you fetch Yahoo data or import a bot state.`);
      setView('dashboard');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read that file.');
    }
  }

  function exportState() {
    const payload = toBotState({ market, holdings, params, fx, base, manualOrders });
    downloadText('simulation-state.json', JSON.stringify(payload, null, 2), 'application/json');
  }

  function placeOrder() {
    const symbol = ticket.symbol.trim().toUpperCase();
    const quantity = Number(ticket.quantity);
    if (!symbol || !Number.isFinite(quantity) || quantity <= 0) {
      setError('Enter a symbol and a positive quantity for the emulated order.');
      return;
    }
    const holding = holdings.find((row) => row.symbol === symbol);
    if (holding?.locked) {
      setError(`${symbol} is locked and non-tradable. The emulator will not sell or buy it.`);
      return;
    }
    if (!market.series[symbol]) {
      setError(`No price history is loaded for ${symbol}.`);
      return;
    }
    const date = viewed?.date ?? market.asOf;
    setManualOrders((orders) => [...orders, { id: `${date}-${symbol}-${orders.length + 1}`, date, symbol, side: ticket.side, quantity }]);
    setStrategy('manual');
    setError(null);
    setNote(`Placed an emulated ${ticket.side} of ${quantity} ${symbol} on ${date}.`);
  }

  const board: BoardRow[] = viewed
    ? [
        ...STRATEGY_ORDER.map((id) => ({
          id,
          name: STRATEGY_LABEL[id],
          kind: 'strategy' as const,
          strategyId: id,
          metrics: viewed.strategies[id].metrics,
        })),
        ...viewed.benches.map((bench) => ({
          id: bench.id,
          name: `${bench.label}`,
          kind: 'benchmark' as const,
          metrics: bench.metrics,
        })),
      ]
    : [];

  function chartSeries(ids: string[]): ChartSeries[] {
    if (!viewed || !model) return [];
    const out: ChartSeries[] = [];
    for (const id of ids) {
      if ((STRATEGY_ORDER as string[]).includes(id)) {
        const result = viewed.strategies[id as StrategyId];
        out.push({
          id,
          name: STRATEGY_LABEL[id as StrategyId],
          color: SERIES_COLOR[id],
          nav: result.nav,
          initial: result.initialCapital,
        });
        continue;
      }
      const bench = viewed.benches.find((item) => item.id === id);
      if (!bench) continue;
      out.push({ id, name: bench.label, color: SERIES_COLOR[id] ?? '#8aa0b4', nav: bench.nav, initial: model.initialCapital });
    }
    return out;
  }

  const benchIds = BENCHMARKS.filter((bench) => benchOn[bench.id]).map((bench) => bench.id);
  const dashboardSeries = chartSeries([...new Set([strategy, 'buyhold', ...benchIds])]);
  const compareSeries = chartSeries([...new Set(['adaptive', 'momentum', 'meanrev', 'trend', 'buyhold', ...benchIds])]);
  const drawdownSeries = chartSeries([...new Set([strategy, 'buyhold'])]);

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-line bg-bg/85 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-3 px-4 py-3">
          <div className="mr-2 flex items-center gap-3">
            <span className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-panel text-accent" aria-hidden>
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                <path d="M2 13 L6 8 L9 11 L16 3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M2 15.5 H16" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
              </svg>
            </span>
            <div>
              <div className="text-sm font-semibold tracking-[0.16em]">TRADING EMULATOR</div>
              <div className="text-[11px] text-muted">Paper desk</div>
            </div>
          </div>
          <p data-testid="paper-badge" className="inline-flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1 text-[11px] uppercase tracking-wider text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
            Paper Trading Simulator — Emulated Orders Only
          </p>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <p data-testid="data-badge" className="inline-flex items-center gap-2 rounded-full border border-line px-3 py-1 text-[11px] uppercase tracking-wider">
              <span className={`h-1.5 w-1.5 rounded-full ${market.mode === 'yahoo-live' ? 'bg-up' : market.mode === 'imported' ? 'bg-[#7eb6ff]' : 'bg-accent'}`} />
              {market.mode === 'yahoo-live' ? 'Live Yahoo Data' : market.mode === 'imported' ? 'Imported Bot Data' : 'Synthetic Market Simulation'}
            </p>
            <label className="text-[11px] uppercase tracking-wider text-muted">
              Base
              <select
                aria-label="Base currency"
                value={base}
                onChange={(event) => setBase(event.target.value as Currency)}
                className="ml-2 rounded-md border border-line bg-panel px-2 py-1 text-sm normal-case tracking-normal text-ink"
              >
                <option value="CHF">CHF</option>
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
              </select>
            </label>
            <button type="button" data-testid="theme-toggle" onClick={toggleTheme} className="rounded-md border border-line bg-panel px-3 py-1.5 text-sm">
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-[1440px]">
        <nav className="sticky top-[4.6rem] hidden h-[calc(100vh-4.6rem)] w-48 shrink-0 flex-col gap-1 border-r border-line p-3 md:flex">
          {VIEWS.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`nav-${item.id}`}
              onClick={() => setView(item.id)}
              className={`rounded-lg px-3 py-2 text-left text-sm ${view === item.id ? 'bg-panel text-ink shadow-panel' : 'text-muted hover:text-ink'}`}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <main className="min-w-0 flex-1 px-4 py-4">
          <div className="mb-3 flex flex-wrap gap-2 md:hidden">
            {VIEWS.map((item) => (
              <button key={item.id} type="button" onClick={() => setView(item.id)} className={`shrink-0 rounded-full border px-3 py-1 text-sm ${view === item.id ? 'border-accent text-accent' : 'border-line text-muted'}`}>
                {item.label}
              </button>
            ))}
          </div>

          <section className="panel mb-4 flex flex-wrap items-center gap-3 px-3 py-3">
            <label className="text-[11px] uppercase tracking-wider text-muted">
              Strategy
              <select aria-label="Strategy" value={strategy} onChange={(event) => setStrategy(event.target.value as StrategyId)} className="ml-2 rounded-md border border-line bg-bg px-2 py-1.5 text-sm normal-case tracking-normal text-ink">
                {STRATEGY_ORDER.map((id) => (
                  <option key={id} value={id}>{STRATEGY_LABEL[id]}</option>
                ))}
              </select>
            </label>
            <div className="flex rounded-lg border border-line p-0.5" role="group" aria-label="Timeframe">
              {(['3M', '6M', '1Y', '2Y'] as Timeframe[]).map((item) => (
                <button key={item} type="button" onClick={() => setTimeframe(item)} className={`rounded-md px-2.5 py-1 text-sm ${timeframe === item ? 'bg-accent text-accent-ink' : 'text-muted'}`}>
                  {item}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <button type="button" className="rounded-md border border-line px-2 py-1 text-sm disabled:opacity-40" disabled={safeIndex <= 0} onClick={() => setPlayback(0)}>Start</button>
              <button type="button" className="rounded-md border border-line px-2 py-1 text-sm disabled:opacity-40" disabled={safeIndex <= 0} onClick={() => setPlayback(safeIndex - 1)} aria-label="Previous day">Prev</button>
              <button type="button" className="rounded-md border border-line px-2 py-1 text-sm disabled:opacity-40" disabled={count === 0 || safeIndex >= count - 1} onClick={() => setPlayback(safeIndex + 1)} aria-label="Next day">Next</button>
              <button type="button" data-testid="run-backtest" className="rounded-md bg-accent px-3 py-1 text-sm font-medium text-accent-ink" onClick={() => setPlayback(Math.max(0, count - 1))}>Run backtest</button>
            </div>
            <label className="flex min-w-[140px] flex-1 items-center gap-2 text-xs text-muted">
              <span className="num text-ink">{viewed?.date ?? '—'}</span>
              <input
                aria-label="Playback date"
                type="range"
                min={0}
                max={Math.max(0, count - 1)}
                value={safeIndex}
                onChange={(event) => setPlayback(Number(event.target.value))}
                className="w-full accent-[var(--accent)]"
              />
            </label>
            <button type="button" className="rounded-md border border-line px-3 py-1 text-sm" onClick={() => setView('compare')}>
              Compare all 4
            </button>
          </section>

          {error ? <p className="mb-3 rounded-lg border border-down/40 bg-down/10 px-3 py-2 text-sm text-down" role="alert">{error}</p> : null}
          {market.mode === 'synthetic' ? (
            <p className="mb-3 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-sm">
              Synthetic market simulation. Prices on this screen are generated for the paper desk and are not live quotes.
              {demo ? ' Positions are a fictional demo book.' : ''}
            </p>
          ) : null}
          {note ? <p className="mb-3 text-xs text-muted">{note}</p> : null}

          {view === 'dashboard' && active && viewed ? (
            <div className="grid gap-4">
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <Metric label="Total return" value={formatPct(active.metrics.totalReturn)} tone={active.metrics.totalReturn} />
                <Metric label="Alpha vs buy & hold" value={formatPct(active.metrics.alphaVsBuyHold)} tone={active.metrics.alphaVsBuyHold} />
                <Metric label="Alpha vs S&P 500" value={formatPct(active.metrics.alphaVsSpx)} tone={active.metrics.alphaVsSpx} />
                <Metric label="Max drawdown" value={formatPct(active.metrics.maxDrawdown)} tone={active.metrics.maxDrawdown} />
                <Metric label="Sharpe" value={active.metrics.sharpe == null ? '—' : active.metrics.sharpe.toFixed(2)} tone={active.metrics.sharpe} />
                <Metric label="Emulated fees" value={formatMoney(active.metrics.fees, base)} />
              </div>
              <section className="panel p-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold tracking-wide">Equity curve</h2>
                  <div className="flex items-center gap-2">
                    <div className="flex rounded-lg border border-line p-0.5 text-xs">
                      <button type="button" className={`rounded-md px-2 py-1 ${chartMode === 'pct' ? 'bg-accent text-accent-ink' : 'text-muted'}`} onClick={() => setChartMode('pct')}>% return</button>
                      <button type="button" className={`rounded-md px-2 py-1 ${chartMode === 'value' ? 'bg-accent text-accent-ink' : 'text-muted'}`} onClick={() => setChartMode('value')}>{base} value</button>
                    </div>
                  </div>
                </div>
                <BenchmarkToggles benchOn={benchOn} onToggle={(id) => setBenchOn((current) => ({ ...current, [id]: !current[id] }))} />
                <EquityChart series={dashboardSeries} mode={chartMode} theme={theme} />
              </section>
              <div className="grid gap-4 xl:grid-cols-[1.4fr_0.8fr]">
                <section className="panel p-4">
                  <h2 className="mb-2 text-sm font-semibold tracking-wide">Drawdown</h2>
                  <DrawdownChart series={drawdownSeries} theme={theme} />
                </section>
                <section className="panel p-4">
                  <h2 className="text-sm font-semibold tracking-wide">Manual paper trade</h2>
                  <p className="mt-1 text-xs text-muted">Fills at the playback close, with the same commission and slippage as the bots.</p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <label className="text-[11px] uppercase tracking-wider text-muted">
                      Symbol
                      <input list="symbols" value={ticket.symbol} onChange={(event) => setTicket({ ...ticket, symbol: event.target.value })} className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-sm uppercase text-ink" />
                      <datalist id="symbols">
                        {holdings.map((row) => <option key={row.symbol} value={row.symbol} />)}
                      </datalist>
                    </label>
                    <label className="text-[11px] uppercase tracking-wider text-muted">
                      Side
                      <select value={ticket.side} onChange={(event) => setTicket({ ...ticket, side: event.target.value as Side })} className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-sm text-ink">
                        <option value="BUY">Buy</option>
                        <option value="SELL">Sell</option>
                      </select>
                    </label>
                    <label className="col-span-2 text-[11px] uppercase tracking-wider text-muted">
                      Quantity
                      <input type="number" min={0} step="any" value={ticket.quantity} onChange={(event) => setTicket({ ...ticket, quantity: event.target.value })} className="num mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-sm text-ink" />
                    </label>
                  </div>
                  <button type="button" onClick={placeOrder} className="mt-3 w-full rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-ink">
                    Place emulated order
                  </button>
                  {manualOrders.length > 0 ? (
                    <button type="button" onClick={() => setManualOrders([])} className="mt-2 w-full rounded-md border border-line px-3 py-1.5 text-xs text-muted">
                      Clear {manualOrders.length} manual orders
                    </button>
                  ) : null}
                  <p className="mt-3 text-[11px] leading-relaxed text-muted">
                    {params.cadence} rebalance · stop {(params.trailingStop * 100).toFixed(0)}% · max weight {(params.maxPositionWeight * 100).toFixed(0)}% · cash reserve {(params.cashReserve * 100).toFixed(0)}%. Adjust these under Portfolio.
                  </p>
                </section>
              </div>
            </div>
          ) : null}

          {view === 'compare' && viewed ? (
            <div className="grid gap-4">
              <section className="panel overflow-hidden">
                <header className="border-b border-line px-4 py-3">
                  <h2 className="text-sm font-semibold tracking-wide">Strategy leaderboard</h2>
                  <p className="text-xs text-muted">All four emulators, buy & hold, and the benchmarks that have price history, through {viewed.date}.</p>
                </header>
                <Leaderboard
                  rows={board}
                  currency={base}
                  activeId={strategy}
                  onPick={(row) => {
                    if (row.strategyId) setStrategy(row.strategyId);
                    else setBenchOn((current) => ({ ...current, [row.id]: true }));
                  }}
                />
              </section>
              <section className="panel p-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold tracking-wide">Side by side</h2>
                  <div className="flex rounded-lg border border-line p-0.5 text-xs">
                    <button type="button" className={`rounded-md px-2 py-1 ${chartMode === 'pct' ? 'bg-accent text-accent-ink' : 'text-muted'}`} onClick={() => setChartMode('pct')}>% return</button>
                    <button type="button" className={`rounded-md px-2 py-1 ${chartMode === 'value' ? 'bg-accent text-accent-ink' : 'text-muted'}`} onClick={() => setChartMode('value')}>{base}</button>
                  </div>
                </div>
                <BenchmarkToggles benchOn={benchOn} onToggle={(id) => setBenchOn((current) => ({ ...current, [id]: !current[id] }))} />
                <EquityChart series={compareSeries} mode={chartMode} theme={theme} />
              </section>
            </div>
          ) : null}

          {view === 'holdings' && viewed ? (
            <HoldingsView
              holdings={holdings}
              day={viewed.strategies[strategy].days.at(-1) ?? null}
              market={market}
              fx={fx}
              base={base}
              startingCash={params.startingCash}
              onToggleLock={(symbol) => setHoldings((rows) => rows.map((row) => (row.symbol === symbol ? { ...row, locked: !row.locked } : row)))}
            />
          ) : null}

          {view === 'trades' && viewed ? <TradeLog trades={viewed.strategies[strategy].trades} currency={base} /> : null}

          {view === 'portfolio' ? (
            <PortfolioPanel
              params={params}
              fx={fx}
              base={base}
              demo={demo}
              note={note}
              warnings={warnings}
              closed={closed}
              busy={busy}
              onParams={setParams}
              onFx={(next) => setFx(sanitizeFx(next))}
              onLoadDemo={loadDemo}
              onFetchYahoo={() => void fetchYahoo()}
              onExportState={exportState}
              onFiles={(files) => void onFiles(files)}
            />
          ) : null}
        </main>
      </div>
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: number | null }) {
  return (
    <article className="panel px-4 py-3">
      <div className="text-[11px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`num mt-1 text-2xl ${tone == null ? '' : signedClass(tone)}`}>{value}</div>
    </article>
  );
}

function BenchmarkToggles({ benchOn, onToggle }: { benchOn: Record<string, boolean>; onToggle: (id: string) => void }) {
  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {BENCHMARKS.map((bench) => (
        <label key={bench.id} className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-1 text-xs text-muted">
          <input type="checkbox" checked={Boolean(benchOn[bench.id])} onChange={() => onToggle(bench.id)} />
          {bench.label}
        </label>
      ))}
    </div>
  );
}
