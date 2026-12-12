import { benchmarkCurve, benchmarkReturn } from './engine';
import { computeMetrics, totalReturn } from './metrics';
import type { Currency, FxTable, MarketBook, NavPoint, SimResult, StrategyId } from '../types';
import { BENCHMARKS } from '../types';

export interface BenchView {
  id: string;
  label: string;
  symbol: string;
  nav: NavPoint[];
  metrics: SimResult['metrics'];
}

export function sliceSim(
  result: SimResult,
  index: number,
  extras?: { buyHoldReturn?: number | null; spxReturn?: number | null },
): SimResult {
  const last = Math.max(0, Math.min(index, result.nav.length - 1));
  const nav = result.nav.slice(0, last + 1);
  const days = result.days.slice(0, last + 1);
  const endDate = nav[nav.length - 1]?.date ?? '';
  const trades = result.trades.filter((trade) => trade.date <= endDate);
  return {
    ...result,
    nav,
    days,
    trades,
    metrics: computeMetrics(nav, result.initialCapital, trades, extras),
  };
}

export function buildBenchmarks(
  market: MarketBook,
  dates: string[],
  initial: number,
  fx: FxTable,
  base: Currency,
  buyHoldReturn: number | null,
): { benches: BenchView[]; spxReturn: number | null } {
  const curves: { id: string; label: string; symbol: string; nav: NavPoint[] }[] = [];
  for (const bench of BENCHMARKS) {
    const nav = benchmarkCurve(market, bench.symbols, dates, initial, fx, base);
    if (!nav) continue;
    const symbol = bench.symbols.find((candidate) => market.series[candidate]) ?? bench.symbols[0];
    curves.push({ id: bench.id, label: bench.label, symbol, nav });
  }

  const spx = curves.find((row) => row.id === 'spx');
  const spxReturn = spx ? totalReturn(initial, spx.nav[spx.nav.length - 1]?.value ?? initial) : benchmarkReturn(market, ['^GSPC', 'SPY'], dates, fx, base);

  const benches: BenchView[] = curves.map((row) => {
    const own = totalReturn(initial, row.nav[row.nav.length - 1]?.value ?? initial);
    return {
      id: row.id,
      label: row.label,
      symbol: row.symbol,
      nav: row.nav,
      metrics: computeMetrics(row.nav, initial, [], {
        buyHoldReturn,
        spxReturn: row.id === 'spx' ? own : spxReturn,
      }),
    };
  });
  return { benches, spxReturn };
}

export const STRATEGY_ORDER: StrategyId[] = ['adaptive', 'momentum', 'meanrev', 'trend', 'buyhold', 'manual'];

export const SERIES_COLOR: Record<string, string> = {
  adaptive: '#e3b341',
  momentum: '#7eb6ff',
  meanrev: '#3ddc97',
  trend: '#ff9f6b',
  buyhold: '#c3cdd6',
  manual: '#d38bff',
  spx: '#8aa0b4',
  world: '#5dcaa5',
  ndx: '#f08bd6',
  smi: '#ff7b72',
};
