import { describe, expect, it } from 'vitest';
import { benchmarkNav, cagr, computeMetrics, maxDrawdown, sharpeRatio, sortinoRatio, totalReturn, tradeStats } from './metrics';
import type { Trade } from '../types';

function trade(partial: Partial<Trade>): Trade {
  return {
    date: '2024-01-02',
    symbol: 'MSFT',
    side: 'SELL',
    quantity: 1,
    fillPrice: 1,
    closePrice: 1,
    commission: 0,
    slippageCost: 0,
    realizedPnl: 0,
    rationale: 'test',
    strategy: 'adaptive',
    ...partial,
  };
}

describe('benchmark metrics', () => {
  it('computes total return, CAGR, and max drawdown on a known path', () => {
    expect(totalReturn(100, 121)).toBeCloseTo(0.21, 8);
    expect(cagr(100, 121, 252)).toBeCloseTo(0.21, 8);
    expect(maxDrawdown([100, 120, 90, 110])).toBeCloseTo(-0.25, 8);
  });

  it('annualizes Sharpe with 252 sessions and returns null when volatility is zero', () => {
    const values = [100, 110, 100];
    const rets = [0.1, 100 / 110 - 1];
    const mean = (rets[0] + rets[1]) / 2;
    const sd = Math.sqrt(((rets[0] - mean) ** 2 + (rets[1] - mean) ** 2) / 1);
    expect(sharpeRatio(values)).toBeCloseTo((mean / sd) * Math.sqrt(252), 8);
    expect(sharpeRatio([100, 110, 121])).toBeNull();
    expect(sortinoRatio([100, 110, 121])).toBeNull();
    expect(sortinoRatio(values)).not.toBeNull();
  });

  it('scores win rate, profit factor, and fees from the emulated ledger', () => {
    const stats = tradeStats([
      trade({ side: 'BUY', commission: 1, slippageCost: 0.5, realizedPnl: 0 }),
      trade({ realizedPnl: 100, commission: 1, slippageCost: 1 }),
      trade({ realizedPnl: 50, commission: 1, slippageCost: 0 }),
      trade({ realizedPnl: -50, commission: 2, slippageCost: 0.25 }),
    ]);
    expect(stats.winRate).toBeCloseTo(2 / 3, 8);
    expect(stats.profitFactor).toBeCloseTo(3, 8);
    expect(stats.fees).toBeCloseTo(1 + 0.5 + 1 + 1 + 1 + 2 + 0.25, 8);
    expect(stats.trades).toBe(4);
  });

  it('builds a benchmark wealth path and FX-adjusted return', () => {
    expect(benchmarkNav(
      [
        { close: 100, fxToBase: 2 },
        { close: 120, fxToBase: 2 },
      ],
      1000,
    )).toEqual([1000, 1200]);
    const changed = benchmarkNav(
      [
        { close: 100, fxToBase: 2 },
        { close: 120, fxToBase: 4 },
      ],
      1000,
    );
    expect(changed[1]).toBeCloseTo(2400, 6);
  });

  it('reports alpha against buy & hold and the S&P path', () => {
    const metrics = computeMetrics(
      [
        { date: '2024-01-02', value: 100 },
        { date: '2024-01-03', value: 121 },
      ],
      100,
      [],
      { buyHoldReturn: 0.1, spxReturn: 0.05 },
    );
    expect(metrics.totalReturn).toBeCloseTo(0.21, 8);
    expect(metrics.alphaVsBuyHold).toBeCloseTo(0.11, 8);
    expect(metrics.alphaVsSpx).toBeCloseTo(0.16, 8);
    expect(metrics.cagr).toBeCloseTo(1.21 ** 252 - 1, 4);
  });
});
