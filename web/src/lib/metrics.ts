import type { Metrics, NavPoint, Trade } from '../types';

const TRADING_DAYS = 252;

export function totalReturn(initial: number, finalValue: number): number | null {
  if (!(initial > 0) || !Number.isFinite(finalValue)) return null;
  return finalValue / initial - 1;
}

export function cagr(initial: number, finalValue: number, sessions: number): number | null {
  if (!(initial > 0) || !(finalValue > 0) || sessions <= 0) return null;
  const years = sessions / TRADING_DAYS;
  if (years <= 0) return null;
  return (finalValue / initial) ** (1 / years) - 1;
}

export function maxDrawdown(values: number[]): number | null {
  if (values.length === 0) return null;
  let peak = values[0];
  let worst = 0;
  for (const value of values) {
    if (value > peak) peak = value;
    if (peak > 0) worst = Math.min(worst, value / peak - 1);
  }
  return worst;
}

export function dailyReturns(values: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < values.length; i++) {
    const prev = values[i - 1];
    out.push(prev !== 0 ? values[i] / prev - 1 : 0);
  }
  return out;
}

export function sampleStdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

export function sharpeRatio(values: number[]): number | null {
  const rets = dailyReturns(values);
  if (rets.length < 2) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = sampleStdev(rets);
  if (sd === 0) return null;
  return (mean / sd) * Math.sqrt(TRADING_DAYS);
}

export function sortinoRatio(values: number[]): number | null {
  const rets = dailyReturns(values);
  if (rets.length < 2) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const downside = Math.sqrt(rets.reduce((acc, ret) => acc + Math.min(ret, 0) ** 2, 0) / rets.length);
  if (downside === 0) return null;
  return (mean / downside) * Math.sqrt(TRADING_DAYS);
}

export function annualizedVol(values: number[]): number | null {
  const rets = dailyReturns(values);
  if (rets.length < 2) return null;
  return sampleStdev(rets) * Math.sqrt(TRADING_DAYS);
}

export function tradeStats(trades: Trade[]): {
  winRate: number | null;
  profitFactor: number | null;
  fees: number;
  trades: number;
} {
  const closed = trades.filter((trade) => trade.side === 'SELL');
  const wins = closed.filter((trade) => trade.realizedPnl > 1e-8);
  const losses = closed.filter((trade) => trade.realizedPnl < -1e-8);
  const decided = wins.length + losses.length;
  const grossProfit = wins.reduce((acc, trade) => acc + trade.realizedPnl, 0);
  const grossLoss = Math.abs(losses.reduce((acc, trade) => acc + trade.realizedPnl, 0));
  let profitFactor: number | null = null;
  if (grossLoss > 1e-8) profitFactor = grossProfit / grossLoss;
  else if (grossProfit > 1e-8) profitFactor = Number.POSITIVE_INFINITY;
  const fees = trades.reduce((acc, trade) => acc + trade.commission + trade.slippageCost, 0);
  return {
    winRate: decided > 0 ? wins.length / decided : null,
    profitFactor,
    fees,
    trades: trades.length,
  };
}

/**
 * Buy-and-hold a price series. `fxToBase` is the base-currency value of one
 * native currency unit on that session (constant FX cancels out of the return).
 */
export function benchmarkNav(
  points: { close: number; fxToBase: number }[],
  initial: number,
): number[] {
  if (points.length === 0 || !(initial > 0)) return [];
  const unit0 = points[0].close * points[0].fxToBase;
  if (!(unit0 > 0)) return points.map(() => initial);
  return points.map((point) => initial * ((point.close * point.fxToBase) / unit0));
}

export function computeMetrics(
  nav: NavPoint[],
  initialCapital: number,
  trades: Trade[],
  extras?: { buyHoldReturn?: number | null; spxReturn?: number | null },
): Metrics {
  const end = nav.length > 0 ? nav[nav.length - 1].value : initialCapital;
  const series = [initialCapital, ...nav.map((point) => point.value)];
  const deduped =
    series.length > 1 && Math.abs(series[0] - series[1]) < 1e-8 ? series.slice(1) : series;
  const sessions = Math.max(0, nav.length - 1);
  const ret = totalReturn(initialCapital, end);
  const stats = tradeStats(trades);
  const bh = extras?.buyHoldReturn;
  const spx = extras?.spxReturn;
  return {
    totalReturn: ret,
    alphaVsBuyHold: ret != null && bh != null ? ret - bh : null,
    alphaVsSpx: ret != null && spx != null ? ret - spx : null,
    cagr: cagr(initialCapital, end, sessions),
    maxDrawdown: maxDrawdown(deduped),
    sharpe: sharpeRatio(deduped),
    sortino: sortinoRatio(deduped),
    volatility: annualizedVol(deduped),
    winRate: stats.winRate,
    profitFactor: stats.profitFactor,
    trades: stats.trades,
    fees: stats.fees,
  };
}

export function drawdownSeries(initial: number, nav: NavPoint[]): { date: string; drawdown: number }[] {
  let peak = initial;
  return nav.map((point) => {
    peak = Math.max(peak, point.value);
    const drawdown = peak > 0 ? point.value / peak - 1 : 0;
    return { date: point.date, drawdown };
  });
}
