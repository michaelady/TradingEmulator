import { currencyOfSymbol } from './currency';
import type { Bar, FxTable, MarketBook } from '../types';

const CHART = 'https://query1.finance.yahoo.com/v8/finance/chart/';

interface ChartResponse {
  chart?: {
    result?: {
      timestamp?: number[];
      indicators?: {
        quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }[];
        adjclose?: { adjclose?: (number | null)[] }[];
      };
    }[];
    error?: { description?: string } | null;
  };
}

function utcDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

export function barsFromChart(payload: ChartResponse): Bar[] {
  const result = payload.chart?.result?.[0];
  if (!result?.timestamp || !result.indicators?.quote?.[0]) return [];
  const quote = result.indicators.quote[0];
  const adjusted = result.indicators.adjclose?.[0]?.adjclose;
  const bars: Bar[] = [];
  for (let i = 0; i < result.timestamp.length; i++) {
    const close = quote.close?.[i];
    if (close == null || !Number.isFinite(close) || close <= 0) continue;
    const adj = adjusted?.[i];
    const scale = adj != null && Number.isFinite(adj) && close !== 0 ? adj / close : 1;
    const open = (quote.open?.[i] ?? close) * scale;
    const high = (quote.high?.[i] ?? close) * scale;
    const low = (quote.low?.[i] ?? close) * scale;
    const adjClose = close * scale;
    bars.push({
      date: utcDate(result.timestamp[i]),
      open: Math.max(open, 0.0001),
      high: Math.max(high, open, adjClose),
      low: Math.min(Math.max(low, 0.0001), open, adjClose),
      close: adjClose,
      volume: quote.volume?.[i] ?? 0,
    });
  }
  bars.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return bars;
}

export async function fetchYahooDaily(symbol: string, signal?: AbortSignal): Promise<Bar[] | null> {
  const url = `${CHART}${encodeURIComponent(symbol)}?interval=1d&range=5y&events=div%2Csplits&includeAdjustedClose=true`;
  try {
    const response = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    const payload = (await response.json()) as ChartResponse;
    if (payload.chart?.error) return null;
    const bars = barsFromChart(payload);
    return bars.length > 30 ? bars : null;
  } catch {
    return null;
  }
}

async function fetchLastClose(symbol: string, signal?: AbortSignal): Promise<number | null> {
  const bars = await fetchYahooDaily(symbol, signal);
  if (!bars || bars.length === 0) return null;
  return bars[bars.length - 1].close;
}

export async function fetchFxRates(signal?: AbortSignal): Promise<Partial<FxTable> | null> {
  const [usd, eur, gbp] = await Promise.all([
    fetchLastClose('USDCHF=X', signal),
    fetchLastClose('EURCHF=X', signal),
    fetchLastClose('GBPCHF=X', signal),
  ]);
  if (usd == null && eur == null && gbp == null) return null;
  const rates: Partial<FxTable> = { CHF: 1 };
  if (usd != null && usd > 0) rates.USD = usd;
  if (eur != null && eur > 0) rates.EUR = eur;
  if (gbp != null && gbp > 0) rates.GBP = gbp;
  return rates;
}

export interface YahooLoad {
  book: MarketBook;
  fx: Partial<FxTable> | null;
  missingBenchmarks: string[];
}

/**
 * Fetch daily history for every required symbol. If any required symbol fails,
 * return null so the caller can fall back to a clearly labeled synthetic book
 * instead of mixing live and invented prices.
 */
export async function loadYahooBook(
  required: string[],
  optional: string[],
  signal?: AbortSignal,
): Promise<YahooLoad | null> {
  const unique = (symbols: string[]) => [...new Set(symbols.map((symbol) => symbol.toUpperCase()))];
  const needed = unique(required);
  const extra = unique(optional).filter((symbol) => !needed.includes(symbol));
  const [requiredBars, optionalBars, fx] = await Promise.all([
    Promise.all(needed.map(async (symbol) => [symbol, await fetchYahooDaily(symbol, signal)] as const)),
    Promise.all(extra.map(async (symbol) => [symbol, await fetchYahooDaily(symbol, signal)] as const)),
    fetchFxRates(signal),
  ]);
  if (needed.length > 0 && requiredBars.some(([, bars]) => !bars)) return null;
  const series: MarketBook['series'] = {};
  let asOf = '';
  for (const [symbol, bars] of [...requiredBars, ...optionalBars]) {
    if (!bars) continue;
    series[symbol] = { symbol, currency: currencyOfSymbol(symbol), bars };
    const last = bars[bars.length - 1]?.date ?? '';
    if (last > asOf) asOf = last;
  }
  const missingBenchmarks = extra.filter((symbol) => !series[symbol]);
  return {
    book: {
      mode: 'yahoo-live',
      asOf: asOf || new Date().toISOString().slice(0, 10),
      series,
      note: 'Daily bars from the public Yahoo Finance chart endpoint, adjusted for splits.',
    },
    fx,
    missingBenchmarks,
  };
}
