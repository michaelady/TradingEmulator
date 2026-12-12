import { useMemo, useState } from 'react';
import { downloadText, formatMoney, formatNumber, formatQty, signedClass, tradesToCsv } from '../lib/format';
import { STRATEGY_LABEL, type Currency, type StrategyId, type Trade } from '../types';

export function TradeLog({ trades, currency }: { trades: Trade[]; currency: Currency }) {
  const [query, setQuery] = useState('');
  const [side, setSide] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [strategy, setStrategy] = useState<'ALL' | StrategyId>('ALL');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return trades.filter((trade) => {
      if (side !== 'ALL' && trade.side !== side) return false;
      if (strategy !== 'ALL' && trade.strategy !== strategy) return false;
      if (!q) return true;
      return (
        trade.symbol.toLowerCase().includes(q) ||
        trade.rationale.toLowerCase().includes(q) ||
        trade.date.includes(q)
      );
    });
  }, [trades, query, side, strategy]);

  return (
    <section data-testid="trade-log" className="panel overflow-hidden">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold tracking-wide">Emulated trade log</h2>
          <p className="text-xs text-muted">{filtered.length} of {trades.length} fills through the playback date. Nothing here is routed to a broker.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search symbol or rationale"
            aria-label="Search trades"
            className="rounded-md border border-line bg-bg px-2 py-1.5 text-sm"
          />
          <select aria-label="Filter side" value={side} onChange={(event) => setSide(event.target.value as 'ALL' | 'BUY' | 'SELL')} className="rounded-md border border-line bg-bg px-2 py-1.5 text-sm">
            <option value="ALL">All sides</option>
            <option value="BUY">Buy</option>
            <option value="SELL">Sell</option>
          </select>
          <select aria-label="Filter strategy" value={strategy} onChange={(event) => setStrategy(event.target.value as 'ALL' | StrategyId)} className="rounded-md border border-line bg-bg px-2 py-1.5 text-sm">
            <option value="ALL">All strategies</option>
            {(Object.keys(STRATEGY_LABEL) as StrategyId[]).map((id) => (
              <option key={id} value={id}>{STRATEGY_LABEL[id]}</option>
            ))}
          </select>
          <button
            type="button"
            className="rounded-md border border-line px-3 py-1.5 text-sm hover:border-accent"
            onClick={() => downloadText('emulated-trades.csv', tradesToCsv(filtered), 'text/csv')}
          >
            Export CSV
          </button>
        </div>
      </header>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[980px] text-left text-sm">
          <thead className="text-[11px] uppercase tracking-wider text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Date</th>
              <th className="px-3 py-2 font-medium">Symbol</th>
              <th className="px-3 py-2 font-medium">Side</th>
              <th className="px-3 py-2 font-medium">Qty</th>
              <th className="px-3 py-2 font-medium">Fill (native)</th>
              <th className="px-3 py-2 font-medium">Commission + slippage</th>
              <th className="px-3 py-2 font-medium">Realized P&L</th>
              <th className="px-3 py-2 font-medium">Rationale</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-muted">No emulated fills match this filter. Buy & hold stays flat on purpose.</td>
              </tr>
            ) : (
              filtered.map((trade, index) => (
                <tr key={`${trade.date}-${trade.symbol}-${trade.side}-${index}`} className="border-t border-line align-top">
                  <td className="num px-3 py-2">{trade.date}</td>
                  <td className="px-3 py-2 font-medium">{trade.symbol}</td>
                  <td className={`px-3 py-2 ${trade.side === 'BUY' ? 'text-up' : 'text-down'}`}>{trade.side}</td>
                  <td className="num px-3 py-2">{formatQty(trade.quantity)}</td>
                  <td className="num px-3 py-2">{formatNumber(trade.fillPrice)}</td>
                  <td className="num px-3 py-2">{formatMoney(trade.commission + trade.slippageCost, currency)}</td>
                  <td className={`num px-3 py-2 ${signedClass(trade.realizedPnl)}`}>{formatMoney(trade.realizedPnl, currency)}</td>
                  <td className="max-w-xs px-3 py-2 text-xs text-muted">{trade.rationale}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
