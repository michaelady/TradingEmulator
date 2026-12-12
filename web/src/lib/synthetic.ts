import { currencyOfSymbol } from './currency';
import type { Bar, Currency, MarketBook, MarketMode } from '../types';

export interface PathSpec {
  seed: number;
  start: number;
  drift: number;
  vol: number;
  currency: Currency;
  /** Share of the common market shock. The rest is idiosyncratic and keeps variance near `vol`. */
  beta: number;
}

export const SYNTHETIC_START = '2022-01-03';
export const SYNTHETIC_END = '2026-12-11';

export const PATHS: Record<string, PathSpec> = {
  MSFT: { seed: 101, start: 310, drift: 0.14, vol: 0.22, currency: 'USD', beta: 0.65 },
  NVDA: { seed: 202, start: 48, drift: 0.32, vol: 0.48, currency: 'USD', beta: 0.75 },
  AAPL: { seed: 303, start: 160, drift: 0.11, vol: 0.24, currency: 'USD', beta: 0.7 },
  'VWCE.DE': { seed: 404, start: 98, drift: 0.08, vol: 0.14, currency: 'EUR', beta: 0.85 },
  SPY: { seed: 505, start: 430, drift: 0.1, vol: 0.16, currency: 'USD', beta: 0.98 },
  'NESN.SW': { seed: 606, start: 112, drift: 0.03, vol: 0.15, currency: 'CHF', beta: 0.45 },
  '^GSPC': { seed: 707, start: 4600, drift: 0.09, vol: 0.16, currency: 'USD', beta: 1 },
  '^NDX': { seed: 808, start: 15500, drift: 0.13, vol: 0.22, currency: 'USD', beta: 0.9 },
  '^SSMI': { seed: 909, start: 12400, drift: 0.04, vol: 0.13, currency: 'CHF', beta: 0.55 },
  URTH: { seed: 111, start: 128, drift: 0.08, vol: 0.15, currency: 'USD', beta: 0.88 },
  QQQ: { seed: 222, start: 360, drift: 0.14, vol: 0.22, currency: 'USD', beta: 0.9 },
};

export function businessDays(start: string, end: string): string[] {
  const out: string[] = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cursor.getTime() <= last.getTime()) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function hashSymbol(symbol: string): number {
  let hash = 2166136261;
  for (let i = 0; i < symbol.length; i++) {
    hash ^= symbol.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function specFor(symbol: string): PathSpec {
  const known = PATHS[symbol];
  if (known) return known;
  const seed = hashSymbol(symbol) || 1;
  const rng = mulberry32(seed);
  return {
    seed,
    start: 40 + rng() * 180,
    drift: 0.04 + rng() * 0.12,
    vol: 0.16 + rng() * 0.2,
    currency: currencyOfSymbol(symbol),
    beta: 0.6,
  };
}

export function generateBars(symbol: string, dates: string[], marketShock: number[]): Bar[] {
  const spec = specFor(symbol);
  const rng = mulberry32(spec.seed);
  const idioScale = Math.sqrt(Math.max(0, 1 - spec.beta * spec.beta));
  let prev = spec.start;
  const dt = 1 / 252;
  return dates.map((date, index) => {
    const shock = spec.beta * (marketShock[index] ?? 0) + idioScale * gaussian(rng);
    const ret = (spec.drift - 0.5 * spec.vol * spec.vol) * dt + spec.vol * Math.sqrt(dt) * shock;
    const open = prev;
    const close = Math.max(0.5, prev * Math.exp(ret));
    const span = Math.abs(gaussian(rng)) * spec.vol * Math.sqrt(dt) * close;
    const high = Math.max(open, close) + span;
    const low = Math.max(0.2, Math.min(open, close) - span);
    const volume = Math.round(250_000 + rng() * 8_000_000);
    prev = close;
    return { date, open, high, low, close, volume };
  });
}

export function marketShocks(dates: string[], seed = 42): number[] {
  const rng = mulberry32(seed);
  return dates.map(() => gaussian(rng));
}

export function buildSyntheticBook(
  symbols: string[],
  options?: { start?: string; end?: string; mode?: MarketMode; note?: string },
): MarketBook {
  const start = options?.start ?? SYNTHETIC_START;
  const end = options?.end ?? SYNTHETIC_END;
  const dates = businessDays(start, end);
  const shocks = marketShocks(dates);
  const wanted = new Set<string>([...Object.keys(PATHS), ...symbols.map((symbol) => symbol.toUpperCase())]);
  const series: MarketBook['series'] = {};
  for (const symbol of [...wanted].sort()) {
    const spec = specFor(symbol);
    series[symbol] = {
      symbol,
      currency: spec.currency,
      bars: generateBars(symbol, dates, shocks),
    };
  }
  return {
    mode: options?.mode ?? 'synthetic',
    asOf: dates[dates.length - 1] ?? end,
    series,
    note:
      options?.note ??
      'Synthetic market simulation. These prices are generated for the paper desk and are not live quotes.',
  };
}
