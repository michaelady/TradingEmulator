export type IndicatorKey =
  | 'rsi14'
  | 'ema20'
  | 'ema50'
  | 'sma60'
  | 'sma100'
  | 'bbUpper'
  | 'bbLower'
  | 'atr14'
  | 'mom20'
  | 'mom60'
  | 'mom126'
  | 'vol20';

export interface IndicatorPack {
  rsi14: (number | null)[];
  ema20: (number | null)[];
  ema50: (number | null)[];
  sma60: (number | null)[];
  sma100: (number | null)[];
  bbUpper: (number | null)[];
  bbLower: (number | null)[];
  atr14: (number | null)[];
  mom20: (number | null)[];
  mom60: (number | null)[];
  mom126: (number | null)[];
  vol20: (number | null)[];
}

export interface Ohlc {
  high: number;
  low: number;
  close: number;
}

function empty(n: number): (number | null)[] {
  return Array.from({ length: n }, () => null);
}

export function sma(values: number[], period: number): (number | null)[] {
  const out = empty(values.length);
  if (period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values: number[], period: number): (number | null)[] {
  const out = empty(values.length);
  if (values.length < period || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Sample standard deviation. Returns 0 when fewer than 2 points are given. */
export function sampleStdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

export function bollinger(
  values: number[],
  period = 20,
  mult = 2,
): { upper: (number | null)[]; lower: (number | null)[] } {
  const upper = empty(values.length);
  const lower = empty(values.length);
  for (let i = period - 1; i < values.length; i++) {
    const window = values.slice(i - period + 1, i + 1);
    const mid = window.reduce((a, b) => a + b, 0) / period;
    const sd = sampleStdev(window);
    upper[i] = mid + mult * sd;
    lower[i] = mid - mult * sd;
  }
  return { upper, lower };
}

export function rsi(closes: number[], period = 14): (number | null)[] {
  const out = empty(closes.length);
  if (closes.length <= period || period <= 0) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = closes[i] - closes[i - 1];
    if (change >= 0) gain += change;
    else loss -= change;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const toRsi = () => (avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  out[period] = toRsi();
  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const g = change > 0 ? change : 0;
    const l = change < 0 ? -change : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = toRsi();
  }
  return out;
}

export function trueRanges(bars: Ohlc[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    if (i === 0) {
      out.push(bar.high - bar.low);
      continue;
    }
    const prev = bars[i - 1].close;
    out.push(Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev)));
  }
  return out;
}

export function wilder(values: number[], period: number): (number | null)[] {
  const out = empty(values.length);
  if (values.length < period || period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = (prev * (period - 1) + values[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function momentum(closes: number[], lookback: number): (number | null)[] {
  const out = empty(closes.length);
  for (let i = lookback; i < closes.length; i++) {
    const base = closes[i - lookback];
    out[i] = base !== 0 ? closes[i] / base - 1 : null;
  }
  return out;
}

export function realizedVol(closes: number[], period = 20): (number | null)[] {
  const out = empty(closes.length);
  for (let i = period; i < closes.length; i++) {
    const rets: number[] = [];
    for (let j = i - period + 1; j <= i; j++) {
      const prev = closes[j - 1];
      rets.push(prev !== 0 ? closes[j] / prev - 1 : 0);
    }
    out[i] = sampleStdev(rets) * Math.sqrt(252);
  }
  return out;
}

export function buildIndicators(bars: Ohlc[]): IndicatorPack {
  const closes = bars.map((bar) => bar.close);
  const bands = bollinger(closes, 20, 2);
  return {
    rsi14: rsi(closes, 14),
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    sma60: sma(closes, 60),
    sma100: sma(closes, 100),
    bbUpper: bands.upper,
    bbLower: bands.lower,
    atr14: wilder(trueRanges(bars), 14),
    mom20: momentum(closes, 20),
    mom60: momentum(closes, 60),
    mom126: momentum(closes, 126),
    vol20: realizedVol(closes, 20),
  };
}
