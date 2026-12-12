import type { Holding } from '../types';
import { currencyOfSymbol } from './currency';

/**
 * Fictional lots used so the desk is explorable on a first visit.
 * These are not an account, a recommendation, or a real portfolio.
 */
export function demoHoldings(): Holding[] {
  const rows: Omit<Holding, 'currency'>[] = [
    {
      symbol: 'MSFT',
      quantity: 40,
      avgCost: 380,
      locked: false,
      realizedPnl: 420,
      comment: 'Synthetic example lot',
    },
    {
      symbol: 'NVDA',
      quantity: 25,
      avgCost: 95,
      locked: false,
      realizedPnl: 1200,
      comment: 'Synthetic example lot',
    },
    {
      symbol: 'AAPL',
      quantity: 30,
      avgCost: 175,
      locked: false,
      realizedPnl: 0,
      comment: 'Synthetic example lot',
    },
    {
      symbol: 'VWCE.DE',
      quantity: 15,
      avgCost: 110,
      locked: false,
      realizedPnl: 0,
      comment: 'Synthetic example lot',
    },
    {
      symbol: 'SPY',
      quantity: 10,
      avgCost: 450,
      locked: false,
      realizedPnl: 0,
      comment: 'Synthetic example lot',
    },
    {
      symbol: 'NESN.SW',
      quantity: 20,
      avgCost: 92,
      locked: true,
      realizedPnl: 0,
      comment: 'Synthetic unvested RSU — locked, non-tradable',
    },
  ];
  return rows.map((row) => ({ ...row, currency: currencyOfSymbol(row.symbol) }));
}
