import { useMemo, useState } from 'react';
import { formatFactor, formatMoney, formatNumber, formatPct, signedClass } from '../lib/format';
import type { Currency, Metrics, StrategyId } from '../types';

export interface BoardRow {
  id: string;
  name: string;
  kind: 'strategy' | 'benchmark';
  strategyId?: StrategyId;
  metrics: Metrics;
}

const COLUMNS: { key: keyof Metrics; label: string; kind: 'pct' | 'num' | 'factor' | 'int' | 'fee' }[] = [
  { key: 'totalReturn', label: 'Total return', kind: 'pct' },
  { key: 'alphaVsBuyHold', label: 'Alpha vs buy & hold', kind: 'pct' },
  { key: 'alphaVsSpx', label: 'Alpha vs S&P 500', kind: 'pct' },
  { key: 'cagr', label: 'CAGR', kind: 'pct' },
  { key: 'maxDrawdown', label: 'Max drawdown', kind: 'pct' },
  { key: 'sharpe', label: 'Sharpe', kind: 'num' },
  { key: 'sortino', label: 'Sortino', kind: 'num' },
  { key: 'volatility', label: 'Ann. volatility', kind: 'pct' },
  { key: 'winRate', label: 'Win rate', kind: 'pct' },
  { key: 'profitFactor', label: 'Profit factor', kind: 'factor' },
  { key: 'trades', label: 'Trades', kind: 'int' },
  { key: 'fees', label: 'Fees', kind: 'fee' },
];

export function Leaderboard({
  rows,
  currency,
  activeId,
  onPick,
}: {
  rows: BoardRow[];
  currency: Currency;
  activeId?: string;
  onPick?: (row: BoardRow) => void;
}) {
  const [sortKey, setSortKey] = useState<keyof Metrics>('totalReturn');
  const [dir, setDir] = useState<'desc' | 'asc'>('desc');
  const sorted = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = a.metrics[sortKey];
      const bv = b.metrics[sortKey];
      const an = typeof av === 'number' && Number.isFinite(av) ? av : null;
      const bn = typeof bv === 'number' && Number.isFinite(bv) ? bv : null;
      if (an == null && bn == null) return a.name.localeCompare(b.name);
      if (an == null) return 1;
      if (bn == null) return -1;
      return dir === 'desc' ? bn - an : an - bn;
    });
    return copy;
  }, [rows, sortKey, dir]);

  function toggle(key: keyof Metrics) {
    if (sortKey === key) setDir((current) => (current === 'desc' ? 'asc' : 'desc'));
    else {
      setSortKey(key);
      setDir(key === 'maxDrawdown' ? 'asc' : 'desc');
    }
  }

  return (
    <div data-testid="leaderboard" className="overflow-x-auto">
      <table className="w-full min-w-[1080px] border-collapse text-left text-sm">
        <thead>
          <tr className="text-[11px] uppercase tracking-wider text-muted">
            <th className="px-3 py-2 font-medium">Book</th>
            {COLUMNS.map((column) => (
              <th key={column.key} className="px-3 py-2 font-medium">
                <button type="button" className="inline-flex items-center gap-1 hover:text-ink" onClick={() => toggle(column.key)}>
                  {column.label}
                  {sortKey === column.key ? (dir === 'desc' ? '↓' : '↑') : ''}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr
              key={row.id}
              className={`border-t border-line ${activeId === row.id ? 'bg-accent/10' : 'hover:bg-bg/80'} ${onPick ? 'cursor-pointer' : ''}`}
              onClick={() => onPick?.(row)}
            >
              <td className="px-3 py-2.5">
                <div className="font-medium">{row.name}</div>
                <div className="text-[11px] uppercase tracking-wider text-muted">
                  {row.kind === 'benchmark' ? 'Benchmark' : 'Emulated strategy'}
                </div>
              </td>
              {COLUMNS.map((column) => {
                const value = row.metrics[column.key];
                const numeric = typeof value === 'number' ? value : null;
                const text =
                  column.kind === 'pct'
                    ? formatPct(numeric)
                    : column.kind === 'factor'
                      ? formatFactor(numeric)
                      : column.kind === 'int'
                        ? numeric == null
                          ? '—'
                          : String(Math.round(numeric))
                        : column.kind === 'fee'
                          ? formatMoney(numeric ?? 0, currency)
                          : formatNumber(numeric);
                const colored = ['totalReturn', 'alphaVsBuyHold', 'alphaVsSpx', 'cagr', 'maxDrawdown', 'sharpe', 'sortino', 'winRate'].includes(column.key);
                return (
                  <td key={column.key} className={`num px-3 py-2.5 ${colored ? signedClass(numeric) : ''}`}>
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-3 pb-3 pt-2 text-[11px] leading-relaxed text-muted">
        Sharpe and Sortino use daily simple returns, a 0% risk-free rate, and 252-session annualization. Alpha is excess total return over the selected window. Fees are emulated commission plus slippage.
      </p>
    </div>
  );
}
