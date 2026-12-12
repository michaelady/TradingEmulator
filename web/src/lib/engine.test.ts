import { describe, expect, it } from 'vitest';
import { allocateWeights } from './allocate';
import { currencyOfSymbol, toBase } from './currency';
import { attachBenchmarkAlphas, benchmarkReturn, simulate } from './engine';
import { ema, rsi } from './indicators';
import { buildSyntheticBook } from './synthetic';
import { adaptiveDecision, meanReversionDecision, momentumDecision, trendDecision } from './strategies';
import type { DecisionContext } from './strategies';
import type { Bar, ExecutionParams, FxTable, Holding, MarketBook, StrategyId } from '../types';
import { DEFAULT_FX, DEFAULT_PARAMS } from '../types';

const FX: FxTable = { USD: 1, EUR: 1, GBP: 1, CHF: 1 };

function bars(closes: number[], start = '2024-01-02'): Bar[] {
  const out: Bar[] = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  for (const close of closes) {
    while (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6) cursor.setUTCDate(cursor.getUTCDate() + 1);
    const date = cursor.toISOString().slice(0, 10);
    out.push({ date, open: close, high: close * 1.01, low: close * 0.99, close, volume: 1_000_000 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

function book(symbols: Record<string, number[]>): MarketBook {
  const series: MarketBook['series'] = {};
  for (const [symbol, closes] of Object.entries(symbols)) {
    series[symbol] = { symbol, currency: 'USD', bars: bars(closes) };
  }
  const asOf = Object.values(series)[0]?.bars.at(-1)?.date ?? '';
  return { mode: 'synthetic', asOf, series, note: 'fixture' };
}

function holding(symbol: string, quantity: number, avgCost: number, locked = false): Holding {
  return { symbol, quantity, avgCost, currency: 'USD', locked, realizedPnl: 0 };
}

function params(overrides: Partial<ExecutionParams> = {}): ExecutionParams {
  return { ...DEFAULT_PARAMS, commissionFlat: 0, commissionBps: 0, slippageBps: 0, trailingStop: 0, cashReserve: 0, maxPositionWeight: 1, startingCash: 0, cadence: 'daily', ...overrides };
}

function ctx(map: Record<string, Partial<Record<string, number | null>> & { close?: number; peak?: number | null; cooling?: boolean }>): DecisionContext {
  const symbols = Object.keys(map);
  return {
    date: '2024-06-03',
    symbols,
    close: (symbol) => map[symbol]?.close ?? null,
    ind: (symbol, key) => {
      const value = map[symbol]?.[key];
      return typeof value === 'number' ? value : null;
    },
    peak: (symbol) => map[symbol]?.peak ?? null,
    cooling: (symbol) => Boolean(map[symbol]?.cooling),
  };
}

describe('currency and weights', () => {
  it('maps exchange suffixes and converts through CHF', () => {
    expect(currencyOfSymbol('NESN.SW')).toBe('CHF');
    expect(currencyOfSymbol('VWCE.DE')).toBe('EUR');
    expect(currencyOfSymbol('ASML.AS')).toBe('EUR');
    expect(currencyOfSymbol('SAP.F')).toBe('EUR');
    expect(currencyOfSymbol('MC.PA')).toBe('EUR');
    expect(currencyOfSymbol('ULVR.L')).toBe('GBP');
    expect(currencyOfSymbol('AAPL')).toBe('USD');
    expect(currencyOfSymbol('^SSMI')).toBe('CHF');
    const fx: FxTable = { USD: 0.9, EUR: 0.95, GBP: 1.1, CHF: 1 };
    expect(toBase(100, 'USD', fx, 'CHF')).toBeCloseTo(90, 8);
    expect(toBase(100, 'EUR', fx, 'USD')).toBeCloseTo((100 * 0.95) / 0.9, 8);
  });

  it('caps single-name weights and leaves the excess in cash', () => {
    expect(allocateWeights({ A: 1 }, 1, 0.3)).toEqual({ A: 0.3 });
    const split = allocateWeights({ A: 0.5, B: 0.5 }, 1, 0.3);
    expect(split.A).toBeCloseTo(0.3, 8);
    expect(split.B).toBeCloseTo(0.3, 8);
    const defensive = allocateWeights({ A: 0.35 }, 0.95, 0.25);
    expect(defensive.A).toBeCloseTo(0.25, 8);
  });
});

describe('indicators and strategy decisions', () => {
  it('pins RSI and EMA on simple paths', () => {
    const up = Array.from({ length: 20 }, (_, i) => 10 + i);
    expect(rsi(up, 14).at(-1)).toBe(100);
    expect(ema(Array(30).fill(50), 10).at(-1)).toBeCloseTo(50, 8);
  });

  it('sizes the adaptive sleeve with RSI trim and a defensive scale', () => {
    const calm = adaptiveDecision(ctx({
      MSFT: { close: 110, mom20: 0.04, mom60: 0.1, vol20: 0.2, rsi14: 55, sma100: 90 },
    }));
    expect(calm.sleeve.MSFT).toBeCloseTo(1, 8);
    const trimmed = adaptiveDecision(ctx({
      MSFT: { close: 110, mom20: 0.04, mom60: 0.1, vol20: 0.2, rsi14: 80, sma100: 90 },
    }));
    expect(trimmed.sleeve.MSFT).toBeCloseTo(0.45, 8);
    const riskOff = adaptiveDecision(ctx({
      MSFT: { close: 90, mom20: -0.1, mom60: -0.12, vol20: 0.3, rsi14: 40, sma100: 100 },
      AAPL: { close: 90, mom20: -0.08, mom60: -0.1, vol20: 0.25, rsi14: 42, sma100: 100 },
    }));
    expect(Object.keys(riskOff.sleeve)).toHaveLength(0);
  });

  it('concentrates momentum, fades extensions, and requires an EMA stack', () => {
    const rotation = momentumDecision(ctx({
      AAA: { mom126: 0.2, vol20: 0.2 },
      BBB: { mom126: 0.05, vol20: 0.2 },
      CCC: { mom126: -0.04, vol20: 0.2 },
    }));
    expect(rotation.sleeve).toEqual({ AAA: 1 });
    const revert = meanReversionDecision(ctx({
      AAA: { close: 90, sma60: 100, rsi14: 20, bbLower: 95, bbUpper: 110 },
      BBB: { close: 110, sma60: 100, rsi14: 28, bbLower: 90, bbUpper: 120 },
      CCC: { close: 130, sma60: 100, rsi14: 82, bbLower: 90, bbUpper: 120 },
    }));
    expect(revert.sleeve.AAA).toBeUndefined();
    expect(revert.sleeve.BBB).toBeCloseTo(0.5, 8);
    expect(revert.sleeve.CCC).toBeUndefined();
    const trend = trendDecision(ctx({
      AAA: { close: 115, ema20: 110, ema50: 100, atr14: 2 },
      BBB: { close: 90, ema20: 95, ema50: 100, atr14: 2 },
    }));
    expect(trend.sleeve.AAA).toBeCloseTo(1, 8);
    expect(trend.sleeve.BBB).toBeUndefined();
    const stopped = trendDecision(ctx({
      AAA: { close: 100, ema20: 110, ema50: 100, atr14: 2, peak: 120 },
    }));
    expect(stopped.sleeve.AAA).toBeUndefined();
  });
});

describe('simulation engine', () => {
  it('holds the imported book with zero trades', () => {
    const result = simulate({
      holdings: [holding('MSFT', 10, 80)],
      market: book({ MSFT: [100, 110, 121] }),
      params: params({ startingCash: 1_000, trailingStop: 0.2 }),
      fx: FX,
      base: 'USD',
      timeframe: '1Y',
      strategyId: 'buyhold',
    });
    expect(result.trades).toHaveLength(0);
    expect(result.initialCapital).toBeCloseTo(2_000, 6);
    expect(result.nav.map((point) => point.value)).toEqual([2000, 2100, 2210]);
    expect(result.days[2].positions[0].quantity).toBe(10);
  });

  it('charges commission on a manual round trip and keeps average cost honest', () => {
    const result = simulate({
      holdings: [],
      market: book({ MSFT: [100, 110] }),
      params: params({ startingCash: 10_000, commissionFlat: 2, trailingStop: 0 }),
      fx: FX,
      base: 'USD',
      timeframe: '1Y',
      strategyId: 'manual',
      manualOrders: [
        { id: '1', date: '2024-01-02', symbol: 'MSFT', side: 'BUY', quantity: 10 },
        { id: '2', date: '2024-01-03', symbol: 'MSFT', side: 'SELL', quantity: 10 },
      ],
    });
    expect(result.trades).toHaveLength(2);
    expect(result.days[0].cash).toBeCloseTo(8_998, 6);
    expect(result.days[0].positions[0].avgCost).toBeCloseTo(100.2, 6);
    expect(result.trades[1].realizedPnl).toBeCloseTo(96, 6);
    expect(result.days[1].cash).toBeCloseTo(10_096, 6);
    expect(result.metrics.fees).toBeGreaterThan(0);
  });

  it('sells through the trailing stop and never trades a locked line', () => {
    const stopped = simulate({
      holdings: [holding('MSFT', 10, 100)],
      market: book({ MSFT: [100, 110, 130, 100] }),
      params: params({ trailingStop: 0.1, startingCash: 0 }),
      fx: FX,
      base: 'USD',
      timeframe: '1Y',
      strategyId: 'manual',
    });
    expect(stopped.trades.map((trade) => trade.side)).toEqual(['SELL']);
    expect(stopped.trades[0].quantity).toBe(10);
    expect(stopped.days.at(-1)?.positions).toHaveLength(0);

    const locked = simulate({
      holdings: [holding('MSFT', 10, 100, true)],
      market: book({ MSFT: [100, 80] }),
      params: params({ trailingStop: 0.1 }),
      fx: FX,
      base: 'USD',
      timeframe: '1Y',
      strategyId: 'manual',
      manualOrders: [{ id: 's', date: '2024-01-02', symbol: 'MSFT', side: 'SELL', quantity: 10 }],
    });
    expect(locked.trades).toHaveLength(0);
    expect(locked.days.at(-1)?.positions[0].quantity).toBe(10);
    expect(locked.days.at(-1)?.positions[0].locked).toBe(true);
  });

  it('respects the cash reserve and the max position weight on a trend', () => {
    const closes = Array.from({ length: 80 }, (_, i) => 100 * 1.004 ** i);
    const reserved = simulate({
      holdings: [holding('MSFT', 1, 100)],
      market: book({ MSFT: closes }),
      params: params({ cashReserve: 0.2, maxPositionWeight: 1, startingCash: 100_000, cadence: 'daily' }),
      fx: FX,
      base: 'USD',
      timeframe: '2Y',
      strategyId: 'trend',
    });
    const last = reserved.days.at(-1)!;
    expect(last.positions[0].weight).toBeGreaterThan(0.7);
    expect(last.positions[0].weight).toBeLessThan(0.85);
    expect(last.cash / last.value).toBeGreaterThan(0.15);

    const capped = simulate({
      holdings: [holding('MSFT', 1, 100)],
      market: book({ MSFT: closes }),
      params: params({ cashReserve: 0, maxPositionWeight: 0.3, startingCash: 100_000, cadence: 'daily' }),
      fx: FX,
      base: 'CHF',
      timeframe: '2Y',
      strategyId: 'trend',
    });
    const weight = capped.days.at(-1)!.positions[0].weight;
    expect(weight).toBeLessThanOrEqual(0.305);
    expect(weight).toBeGreaterThan(0.2);
  });

  it('is deterministic and keeps every built-in strategy finite on the demo book', () => {
    const market = buildSyntheticBook(['MSFT', 'NVDA', 'AAPL', 'VWCE.DE', 'SPY', 'NESN.SW']);
    const holdings: Holding[] = [
      holding('MSFT', 40, 380),
      holding('NVDA', 25, 95),
      holding('AAPL', 30, 175),
      { symbol: 'VWCE.DE', quantity: 15, avgCost: 110, currency: 'EUR', locked: false, realizedPnl: 0 },
      holding('SPY', 10, 450),
      { symbol: 'NESN.SW', quantity: 20, avgCost: 92, currency: 'CHF', locked: true, realizedPnl: 0 },
    ];
    const input = {
      holdings,
      market,
      params: params({ ...DEFAULT_PARAMS, cadence: 'monthly' as const }),
      fx: DEFAULT_FX,
      base: 'CHF' as const,
      timeframe: '1Y' as const,
    };
    const ids: StrategyId[] = ['adaptive', 'momentum', 'meanrev', 'trend', 'buyhold'];
    const once = ids.map((strategyId) => simulate({ ...input, strategyId }));
    const twice = ids.map((strategyId) => simulate({ ...input, strategyId }));
    expect(JSON.stringify(once.map((result) => result.trades))).toBe(JSON.stringify(twice.map((result) => result.trades)));
    const spx = benchmarkReturn(market, ['^GSPC', 'SPY'], once[0].nav.map((point) => point.date), DEFAULT_FX, 'CHF');
    expect(spx).not.toBeNull();
    const byId = Object.fromEntries(once.map((result) => [result.strategyId, result]));
    attachBenchmarkAlphas(byId, spx);
    for (const result of once) {
      expect(result.nav.length).toBeGreaterThan(200);
      for (const point of result.nav) expect(Number.isFinite(point.value)).toBe(true);
      expect(result.metrics.totalReturn).not.toBeNull();
      expect(result.metrics.sharpe === null || Number.isFinite(result.metrics.sharpe!)).toBe(true);
    }
    expect(byId.buyhold.trades).toHaveLength(0);
    expect(byId.buyhold.metrics.alphaVsBuyHold).toBe(0);
    expect(byId.adaptive.metrics.alphaVsSpx).not.toBeNull();
    const locked = byId.adaptive.days.at(-1)?.positions.find((row) => row.symbol === 'NESN.SW');
    expect(locked?.quantity).toBe(20);
    expect(locked?.locked).toBe(true);
  });

  it('applies slippage against the trader', () => {
    const result = simulate({
      holdings: [],
      market: book({ MSFT: [100] }),
      params: params({ startingCash: 50_000, slippageBps: 100, commissionFlat: 0 }),
      fx: FX,
      base: 'USD',
      timeframe: '3M',
      strategyId: 'manual',
      manualOrders: [{ id: 'b', date: '2024-01-02', symbol: 'MSFT', side: 'BUY', quantity: 10 }],
    });
    expect(result.trades[0].fillPrice).toBeCloseTo(101, 6);
    expect(result.trades[0].slippageCost).toBeCloseTo(10, 4);
  });
});
