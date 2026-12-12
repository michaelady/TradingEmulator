import type { Currency } from '../types';

export function formatMoney(value: number, currency: Currency, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('de-CH', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

export function formatPct(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const pct = value * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(digits)}%`;
}

export function formatNumber(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('de-CH', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatQty(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const digits = Math.abs(value) >= 100 ? 2 : 4;
  return value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function formatFactor(value: number | null | undefined): string {
  if (value == null) return '—';
  if (!Number.isFinite(value)) return '∞';
  return value.toFixed(2);
}

export function signedClass(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || Math.abs(value) < 1e-8) return 'text-ink';
  return value > 0 ? 'text-up' : 'text-down';
}

export function downloadText(filename: string, contents: string, mime: string): void {
  const blob = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function tradesToCsv(
  trades: {
    date: string;
    symbol: string;
    side: string;
    quantity: number;
    fillPrice: number;
    commission: number;
    slippageCost: number;
    realizedPnl: number;
    strategy: string;
    rationale: string;
  }[],
): string {
  const header = [
    'Date',
    'Symbol',
    'Side',
    'Quantity',
    'Fill Price',
    'Commission',
    'Slippage',
    'Realized P&L',
    'Strategy',
    'Rationale',
  ];
  const lines = trades.map((trade) =>
    [
      trade.date,
      trade.symbol,
      trade.side,
      trade.quantity,
      trade.fillPrice,
      trade.commission,
      trade.slippageCost,
      trade.realizedPnl,
      trade.strategy,
      trade.rationale,
    ]
      .map(csvCell)
      .join(','),
  );
  return [header.join(','), ...lines].join('\n');
}

function csvCell(value: string | number): string {
  const text = String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}
