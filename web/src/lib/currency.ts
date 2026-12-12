import type { Currency, FxTable } from '../types';

const SUFFIX: { test: (symbol: string) => boolean; currency: Currency }[] = [
  { test: (s) => s.endsWith('.SW') || s === '^SSMI', currency: 'CHF' },
  {
    test: (s) => s.endsWith('.DE') || s.endsWith('.AS') || s.endsWith('.F') || s.endsWith('.PA'),
    currency: 'EUR',
  },
  { test: (s) => s.endsWith('.L'), currency: 'GBP' },
];

/** Exchange-suffix currency guess. Unknown listings default to USD. */
export function currencyOfSymbol(symbol: string): Currency {
  const s = symbol.trim().toUpperCase();
  for (const rule of SUFFIX) {
    if (rule.test(s)) return rule.currency;
  }
  return 'USD';
}

export function sanitizeFx(fx: FxTable): FxTable {
  const pos = (n: number, fallback: number) => (Number.isFinite(n) && n > 0 ? n : fallback);
  return {
    USD: pos(fx.USD, 0.88),
    EUR: pos(fx.EUR, 0.94),
    GBP: pos(fx.GBP, 1.12),
    CHF: 1,
  };
}

/** Convert a native-currency amount into the selected base currency. */
export function toBase(amountNative: number, currency: Currency, fx: FxTable, base: Currency): number {
  const table = sanitizeFx(fx);
  const chf = amountNative * table[currency];
  return chf / table[base];
}

/** Native currency units per one unit of base currency. */
export function nativePerBase(currency: Currency, fx: FxTable, base: Currency): number {
  const table = sanitizeFx(fx);
  return table[base] / table[currency];
}
