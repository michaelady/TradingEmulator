import type { IndicatorKey } from './indicators';

export interface DecisionContext {
  date: string;
  symbols: string[];
  close(symbol: string): number | null;
  ind(symbol: string, key: IndicatorKey): number | null;
  peak(symbol: string): number | null;
  cooling(symbol: string): boolean;
}

export interface StrategyDecision {
  /** Fraction of the investable sleeve. Values should sum to at most 1. */
  sleeve: Record<string, number>;
  notes: Record<string, string>;
}

function proportional(scores: Record<string, number>): Record<string, number> {
  const entries = Object.entries(scores).filter(([, value]) => value > 0);
  const sum = entries.reduce((acc, [, value]) => acc + value, 0);
  if (sum <= 0) return {};
  const out: Record<string, number> = {};
  for (const [symbol, value] of entries) out[symbol] = value / sum;
  return out;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * 20/60-day momentum, RSI trim/boost, inverse-volatility scores.
 * A weak cross-sectional 60-day tape scales the sleeve down and parks the rest in cash.
 */
export function adaptiveDecision(ctx: DecisionContext): StrategyDecision {
  const scores: Record<string, number> = {};
  const rsi: Record<string, number> = {};
  const moms: number[] = [];
  for (const symbol of ctx.symbols) {
    if (ctx.cooling(symbol)) continue;
    const mom20 = ctx.ind(symbol, 'mom20');
    const mom60 = ctx.ind(symbol, 'mom60');
    const vol = ctx.ind(symbol, 'vol20');
    const rsi14 = ctx.ind(symbol, 'rsi14');
    const close = ctx.close(symbol);
    if (mom20 == null || mom60 == null || vol == null || rsi14 == null || close == null) continue;
    moms.push(mom60);
    const sma = ctx.ind(symbol, 'sma100') ?? ctx.ind(symbol, 'sma60');
    let score = 0.65 * mom60 + 0.35 * mom20 - 0.25 * vol;
    if (sma != null && close < sma && mom60 < 0) score = Math.min(score, 0);
    if (score <= 0 || vol <= 1e-8) continue;
    scores[symbol] = score / vol;
    rsi[symbol] = rsi14;
  }
  const sleeve = proportional(scores);
  const defensive = moms.length > 0 && mean(moms) < -0.08;
  const notes: Record<string, string> = {};
  for (const symbol of Object.keys(sleeve)) {
    const rsi14 = rsi[symbol];
    if (rsi14 > 74) sleeve[symbol] *= 0.45;
    else if (rsi14 < 30) sleeve[symbol] *= 1.1;
    notes[symbol] = `Adaptive multi-factor, inverse-vol size, RSI ${rsi14.toFixed(0)}${defensive ? ', defensive regime' : ', risk-on'}`;
  }
  let sum = Object.values(sleeve).reduce((a, b) => a + b, 0);
  if (sum > 1) {
    for (const symbol of Object.keys(sleeve)) sleeve[symbol] /= sum;
    sum = 1;
  }
  if (defensive) {
    for (const symbol of Object.keys(sleeve)) sleeve[symbol] *= 0.35;
  }
  return { sleeve, notes };
}

/** Rank by 6-month momentum over 20-day volatility and equal-weight the leaders. */
export function momentumDecision(ctx: DecisionContext): StrategyDecision {
  const ranked: { symbol: string; score: number }[] = [];
  for (const symbol of ctx.symbols) {
    if (ctx.cooling(symbol)) continue;
    const mom = ctx.ind(symbol, 'mom126') ?? ctx.ind(symbol, 'mom60');
    const vol = ctx.ind(symbol, 'vol20');
    if (mom == null || vol == null || mom <= 0 || vol <= 1e-8) continue;
    ranked.push({ symbol, score: mom / vol });
  }
  ranked.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  if (ranked.length === 0) return { sleeve: {}, notes: {} };
  const slots = Math.min(4, Math.max(1, Math.ceil(ranked.length / 3)));
  const picked = ranked.slice(0, slots);
  const weight = 1 / picked.length;
  const sleeve: Record<string, number> = {};
  const notes: Record<string, string> = {};
  picked.forEach((item, index) => {
    sleeve[item.symbol] = weight;
    notes[item.symbol] = `Momentum rotation rank ${index + 1} of ${ranked.length}, risk-adjusted 6-month momentum`;
  });
  return { sleeve, notes };
}

/** Buy oversold pullbacks while price holds above the 60-day average; trim extensions. */
export function meanReversionDecision(ctx: DecisionContext): StrategyDecision {
  const rows: { symbol: string; intensity: number; reason: string }[] = [];
  for (const symbol of ctx.symbols) {
    if (ctx.cooling(symbol)) continue;
    const close = ctx.close(symbol);
    const sma60 = ctx.ind(symbol, 'sma60');
    const rsi14 = ctx.ind(symbol, 'rsi14');
    if (close == null || sma60 == null || rsi14 == null) continue;
    if (close <= sma60) continue;
    const lower = ctx.ind(symbol, 'bbLower');
    const upper = ctx.ind(symbol, 'bbUpper');
    let intensity = 0.4;
    let reason = 'uptrend, neutral band';
    if (rsi14 < 35 || (lower != null && close < lower)) {
      intensity = 1;
      reason = 'oversold pullback in an uptrend';
    } else if (rsi14 > 70 || (upper != null && close > upper)) {
      intensity = 0;
      reason = 'overbought extension trimmed to cash';
    }
    rows.push({ symbol, intensity, reason });
  }
  if (rows.length === 0) return { sleeve: {}, notes: {} };
  const slot = 1 / rows.length;
  const sleeve: Record<string, number> = {};
  const notes: Record<string, string> = {};
  for (const row of rows) {
    if (row.intensity <= 0) continue;
    sleeve[row.symbol] = slot * row.intensity;
    notes[row.symbol] = `Mean reversion: ${row.reason}`;
  }
  return { sleeve, notes };
}

/** Stay long when EMA(20) is above EMA(50) and price holds the fast average. Size by inverse ATR%. */
export function trendDecision(ctx: DecisionContext): StrategyDecision {
  const scores: Record<string, number> = {};
  const notes: Record<string, string> = {};
  for (const symbol of ctx.symbols) {
    if (ctx.cooling(symbol)) continue;
    const close = ctx.close(symbol);
    const ema20 = ctx.ind(symbol, 'ema20');
    const ema50 = ctx.ind(symbol, 'ema50');
    const atr = ctx.ind(symbol, 'atr14');
    if (close == null || ema20 == null || ema50 == null || atr == null || close <= 0) continue;
    const uptrend = ema20 > ema50 && close > ema20;
    const peak = ctx.peak(symbol);
    const stopped = peak != null && close < peak - 3 * atr;
    if (!uptrend || stopped) continue;
    const atrPct = atr / close;
    if (atrPct <= 1e-8) continue;
    scores[symbol] = 1 / atrPct;
    notes[symbol] = 'EMA20 above EMA50, inverse-ATR size';
  }
  const sleeve = proportional(scores);
  const kept: Record<string, string> = {};
  for (const symbol of Object.keys(sleeve)) kept[symbol] = notes[symbol];
  return { sleeve, notes: kept };
}

export function buyHoldDecision(): StrategyDecision {
  return { sleeve: {}, notes: {} };
}

export function manualDecision(): StrategyDecision {
  return { sleeve: {}, notes: {} };
}
