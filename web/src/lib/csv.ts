import { currencyOfSymbol } from './currency';
import type { Currency, Holding, Side } from '../types';

export interface ParsedLot {
  symbol: string;
  tradeDate: string | null;
  purchasePrice: number;
  quantity: number;
  commission: number;
  side: Side;
  comment: string;
  row: number;
}

export interface ClosedSymbol {
  symbol: string;
  realizedPnl: number;
  currency: Currency;
}

export interface AggregateResult {
  holdings: Holding[];
  closed: ClosedSymbol[];
  lots: number;
  warnings: string[];
}

const HEADER_MAP: Record<string, string> = {
  symbol: 'symbol',
  currentprice: 'currentPrice',
  date: 'date',
  time: 'time',
  change: 'change',
  open: 'open',
  high: 'high',
  low: 'low',
  volume: 'volume',
  tradedate: 'tradeDate',
  purchaseprice: 'purchasePrice',
  quantity: 'quantity',
  qty: 'quantity',
  shares: 'quantity',
  commission: 'commission',
  highlimit: 'highLimit',
  lowlimit: 'lowLimit',
  comment: 'comment',
  transactiontype: 'transactionType',
  type: 'transactionType',
  action: 'transactionType',
};

function normHeader(value: string): string {
  return value.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[\s_]+/g, '');
}

/** RFC-4180-ish CSV reader. Supports quotes, commas inside quotes, and CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      continue;
    }
    if (ch === '\n') {
      row.push(field);
      field = '';
      if (!(row.length === 1 && row[0].trim() === '')) rows.push(row);
      row = [];
      continue;
    }
    if (ch === '\r') continue;
    field += ch;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (!(row.length === 1 && row[0].trim() === '')) rows.push(row);
  }
  return rows;
}

export function parseNumber(raw: string | undefined | null): number | null {
  if (raw == null) return null;
  let s = raw.trim();
  if (!s || s === '--' || s.toLowerCase() === 'n/a' || s === '-') return null;
  s = s.replace(/[$,\s]/g, '').replace(/%$/, '');
  if (s.startsWith('(') && s.endsWith(')')) s = `-${s.slice(1, -1)}`;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function parseDate(raw: string | undefined | null): string | null {
  if (raw == null) return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const slash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slash) {
    return `${slash[3]}-${slash[1].padStart(2, '0')}-${slash[2].padStart(2, '0')}`;
  }
  return null;
}

export function parseSide(raw: string | undefined | null, quantity: number): Side {
  const s = (raw ?? '').trim().toUpperCase();
  if (s.includes('SELL') || s === 'S') return 'SELL';
  if (s.includes('BUY') || s === 'B') return 'BUY';
  if (quantity < 0) return 'SELL';
  return 'BUY';
}

function looksLikeSimple(headers: string[]): boolean {
  const set = new Set(headers);
  return set.has('symbol') && set.has('quantity') && set.has('purchasePrice') && !set.has('tradeDate');
}

export function parseLots(text: string, source = 'CSV'): { lots: ParsedLot[]; warnings: string[] } {
  const warnings: string[] = [];
  const table = parseCsv(text);
  if (table.length < 2) {
    throw new Error(`${source} has no data rows.`);
  }
  const headers = table[0].map((cell) => HEADER_MAP[normHeader(cell)] ?? normHeader(cell));
  if (!headers.includes('symbol') || !headers.includes('quantity')) {
    throw new Error(
      `${source} is missing Symbol and Quantity columns. Expected a Yahoo Finance portfolio export or Symbol,Quantity,Purchase Price.`,
    );
  }
  const simple = looksLikeSimple(headers);
  if (!simple && !headers.includes('purchasePrice')) {
    throw new Error(`${source} is missing a Purchase Price column.`);
  }
  const lots: ParsedLot[] = [];
  for (let r = 1; r < table.length; r++) {
    const cells = table[r];
    if (cells.every((cell) => cell.trim() === '')) continue;
    const get = (key: string) => {
      const idx = headers.indexOf(key);
      return idx >= 0 ? cells[idx] ?? '' : '';
    };
    const symbol = get('symbol').trim().toUpperCase();
    if (!symbol) {
      warnings.push(`Row ${r + 1}: skipped a line with an empty symbol.`);
      continue;
    }
    const qtyRaw = parseNumber(get('quantity'));
    if (qtyRaw == null || qtyRaw === 0) {
      warnings.push(`Row ${r + 1} (${symbol}): skipped because quantity is empty or zero.`);
      continue;
    }
    const price = parseNumber(get('purchasePrice')) ?? 0;
    const commission = parseNumber(get('commission')) ?? 0;
    const side = parseSide(get('transactionType'), qtyRaw);
    const tradeDate = parseDate(get('tradeDate')) ?? parseDate(get('date'));
    lots.push({
      symbol,
      tradeDate,
      purchasePrice: price,
      quantity: Math.abs(qtyRaw),
      commission: Math.abs(commission),
      side,
      comment: get('comment').trim(),
      row: r + 1,
    });
  }
  if (lots.length === 0) {
    throw new Error(`${source} did not contain any usable lots.`);
  }
  return { lots, warnings };
}

interface BookEntry {
  symbol: string;
  quantity: number;
  cost: number;
  realized: number;
  comment: string;
}

/**
 * Fold BUY and SELL lots into net open shares, weighted-average cost
 * (commissions included in basis), and realized P&L in the symbol currency.
 * Oversized sells are clamped to the open quantity.
 */
export function aggregateLots(lots: ParsedLot[]): AggregateResult {
  const warnings: string[] = [];
  const ordered = lots
    .map((lot, index) => ({ lot, index }))
    .sort((a, b) => {
      const da = a.lot.tradeDate ?? '0000-01-01';
      const db = b.lot.tradeDate ?? '0000-01-01';
      if (da !== db) return da < db ? -1 : 1;
      return a.index - b.index;
    });
  const book = new Map<string, BookEntry>();
  for (const { lot } of ordered) {
    let entry = book.get(lot.symbol);
    if (!entry) {
      entry = { symbol: lot.symbol, quantity: 0, cost: 0, realized: 0, comment: '' };
      book.set(lot.symbol, entry);
    }
    if (lot.comment) entry.comment = lot.comment;
    if (lot.side === 'BUY') {
      entry.cost += lot.purchasePrice * lot.quantity + lot.commission;
      entry.quantity += lot.quantity;
      continue;
    }
    if (entry.quantity <= 1e-9) {
      warnings.push(`${lot.symbol}: ignored a sell of ${lot.quantity} with no open shares.`);
      continue;
    }
    const sellQty = Math.min(lot.quantity, entry.quantity);
    if (sellQty + 1e-9 < lot.quantity) {
      warnings.push(
        `${lot.symbol}: sell of ${lot.quantity} clamped to the ${sellQty} shares that were open.`,
      );
    }
    const avg = entry.cost / entry.quantity;
    entry.realized += (lot.purchasePrice - avg) * sellQty - lot.commission;
    entry.cost -= avg * sellQty;
    entry.quantity -= sellQty;
    if (entry.quantity < 1e-8) {
      entry.quantity = 0;
      entry.cost = 0;
    }
  }

  const holdings: Holding[] = [];
  const closed: ClosedSymbol[] = [];
  const symbols = [...book.keys()].sort();
  for (const symbol of symbols) {
    const entry = book.get(symbol)!;
    const currency = currencyOfSymbol(symbol);
    if (entry.quantity > 1e-8) {
      holdings.push({
        symbol,
        quantity: round6(entry.quantity),
        avgCost: entry.cost / entry.quantity,
        currency,
        locked: false,
        realizedPnl: entry.realized,
        comment: entry.comment || undefined,
      });
    } else if (Math.abs(entry.realized) > 1e-8) {
      closed.push({ symbol, realizedPnl: entry.realized, currency });
    }
  }
  return { holdings, closed, lots: lots.length, warnings };
}

export function parsePortfolioCsv(texts: string[]): AggregateResult {
  const lots: ParsedLot[] = [];
  const warnings: string[] = [];
  texts.forEach((text, index) => {
    const parsed = parseLots(text, texts.length > 1 ? `File ${index + 1}` : 'CSV');
    lots.push(...parsed.lots);
    warnings.push(...parsed.warnings);
  });
  const aggregated = aggregateLots(lots);
  aggregated.warnings = [...warnings, ...aggregated.warnings];
  return aggregated;
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
