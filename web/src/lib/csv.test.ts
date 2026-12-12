import { describe, expect, it } from 'vitest';
import { aggregateLots, parseCsv, parseDate, parseNumber, parsePortfolioCsv, parseSide } from './csv';
import type { ParsedLot } from './csv';

const YAHOO = `Symbol,Current Price,Date,Time,Change,Open,High,Low,Volume,Trade Date,Purchase Price,Quantity,Commission,High Limit,Low Limit,Comment,Transaction Type
MSFT,420,20261201,16:00,1,410,425,408,1000000,20240115,380,40,2,,,Synthetic demo,BUY
NVDA,130,20261201,16:00,2,120,132,118,2000000,20240601,90,20,1,,,Synthetic demo,BUY
NVDA,,,,,,,,,20250301,110,10,1,,,Synthetic add,BUY
AAPL,190,20261201,16:00,0.5,188,191,187,900000,20240201,175,30,,,, ,BUY
VWCE.DE,120,20261201,16:00,0.2,119,121,118,50000,20240315,110,15,3,,,"Quoted, note",BUY
SPY,520,20261201,16:00,1,515,522,512,3000000,20240501,450,10,0,,,,BUY
NESN.SW,90,20261201,16:00,-0.2,91,92,89,80000,20230110,92,20,5,,,Synthetic unvested RSU,BUY
MSFT,,,,,,,,,20250901,400,10,1,,,Synthetic trim,SELL
`;

describe('Yahoo Finance CSV parser', () => {
  it('parses quoted commas and blank cells', () => {
    const rows = parseCsv('Symbol,Comment\nAAPL,"Hello, world"\nMSFT,\n');
    expect(rows).toEqual([
      ['Symbol', 'Comment'],
      ['AAPL', 'Hello, world'],
      ['MSFT', ''],
    ]);
  });

  it('reads YYYYMMDD trade dates and empty numbers', () => {
    expect(parseDate('20240315')).toBe('2024-03-15');
    expect(parseDate('2024-03-15')).toBe('2024-03-15');
    expect(parseNumber('')).toBeNull();
    expect(parseNumber('$1,250.50')).toBe(1250.5);
    expect(parseSide('', 5)).toBe('BUY');
    expect(parseSide('Sell', 5)).toBe('SELL');
    expect(parseSide('', -3)).toBe('SELL');
  });

  it('aggregates multi-lot buys, sells, commissions, and cost basis', () => {
    const result = parsePortfolioCsv([YAHOO]);
    const msft = result.holdings.find((row) => row.symbol === 'MSFT');
    const nvda = result.holdings.find((row) => row.symbol === 'NVDA');
    const vwce = result.holdings.find((row) => row.symbol === 'VWCE.DE');
    const nesn = result.holdings.find((row) => row.symbol === 'NESN.SW');
    expect(msft).toMatchObject({ quantity: 30, currency: 'USD' });
    expect(msft?.avgCost).toBeCloseTo(380.05, 6);
    expect(msft?.realizedPnl).toBeCloseTo(198.5, 6);
    expect(nvda?.quantity).toBe(30);
    expect(nvda?.avgCost).toBeCloseTo(2902 / 30, 6);
    expect(vwce?.currency).toBe('EUR');
    expect(vwce?.comment).toBe('Quoted, note');
    expect(nesn?.currency).toBe('CHF');
    expect(result.holdings.map((row) => row.symbol).sort()).toEqual([
      'AAPL',
      'MSFT',
      'NESN.SW',
      'NVDA',
      'SPY',
      'VWCE.DE',
    ]);
  });

  it('merges several files and clamps a sell that exceeds open shares', () => {
    const first = 'Symbol,Trade Date,Purchase Price,Quantity,Commission,Transaction Type\nIBM,20240101,100,10,0,BUY\n';
    const second =
      'Symbol,Trade Date,Purchase Price,Quantity,Commission,Transaction Type\nIBM,20240201,130,4,1,SELL\nIBM,20240301,140,2,0,SELL\n';
    const result = parsePortfolioCsv([first, second]);
    const ibm = result.holdings.find((row) => row.symbol === 'IBM');
    expect(ibm?.quantity).toBe(4);
    expect(ibm?.avgCost).toBeCloseTo(100, 6);
    expect(ibm?.realizedPnl).toBeCloseTo((130 - 100) * 4 - 1 + (140 - 100) * 2, 6);

    const oversold = parsePortfolioCsv([
      'Symbol,Trade Date,Purchase Price,Quantity,Commission\nIBM,20240101,100,4,0\nIBM,20240601,150,-10,0\n',
    ]);
    expect(oversold.holdings).toHaveLength(0);
    expect(oversold.closed[0].realizedPnl).toBeCloseTo(200, 6);
    expect(oversold.warnings.some((warning) => warning.includes('clamped'))).toBe(true);
  });

  it('accepts a holdings-only CSV and a negative quantity as a sell', () => {
    const simple = parsePortfolioCsv(['Symbol,Quantity,Purchase Price\nMSFT,10,300\nAAPL,2,180\n']);
    expect(simple.holdings).toHaveLength(2);
    expect(simple.holdings.find((row) => row.symbol === 'MSFT')).toMatchObject({ quantity: 10, avgCost: 300 });

    const lots: ParsedLot[] = [
      { symbol: 'MSFT', tradeDate: '2024-01-01', purchasePrice: 100, quantity: 5, commission: 0, side: 'BUY', comment: '', row: 2 },
      { symbol: 'MSFT', tradeDate: '2024-02-01', purchasePrice: 120, quantity: 5, commission: 0, side: 'SELL', comment: '', row: 3 },
    ];
    const closed = aggregateLots(lots);
    expect(closed.holdings).toHaveLength(0);
    expect(closed.closed[0].realizedPnl).toBeCloseTo(100, 6);
  });
});
