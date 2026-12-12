import { toBase } from '../lib/currency';
import { formatMoney, formatPct, formatQty, signedClass } from '../lib/format';
import { closeOn } from '../lib/quotes';
import type { Currency, DayBook, FxTable, Holding, MarketBook, PositionMark } from '../types';

export function HoldingsView({
  holdings,
  day,
  market,
  fx,
  base,
  startingCash,
  onToggleLock,
}: {
  holdings: Holding[];
  day: DayBook | null;
  market: MarketBook;
  fx: FxTable;
  base: Currency;
  startingCash: number;
  onToggleLock: (symbol: string) => void;
}) {
  const asOf = day?.date ?? market.asOf;
  const starting = holdings.map((holding) => {
    const price = closeOn(market.series[holding.symbol]?.bars, asOf) ?? holding.avgCost;
    const marketValue = toBase(price * holding.quantity, holding.currency, fx, base);
    const costValue = toBase(holding.avgCost * holding.quantity, holding.currency, fx, base);
    return { holding, price, marketValue, unrealized: marketValue - costValue };
  });
  const startEquity = starting.reduce((sum, row) => sum + row.marketValue, 0) + startingCash;
  const simulated = day?.positions ?? [];

  return (
    <div data-testid="holdings" className="grid gap-4">
      <section className="panel overflow-hidden">
        <header className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold tracking-wide">Starting portfolio</h2>
            <p className="text-xs text-muted">Imported lots, marked at {asOf}. Locked lines stay out of the emulator.</p>
          </div>
          <div className="num text-sm">{formatMoney(startEquity, base)}</div>
        </header>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-[11px] uppercase tracking-wider text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Symbol</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Qty</th>
                <th className="px-3 py-2 font-medium">Avg cost</th>
                <th className="px-3 py-2 font-medium">Price</th>
                <th className="px-3 py-2 font-medium">Value</th>
                <th className="px-3 py-2 font-medium">Weight</th>
                <th className="px-3 py-2 font-medium">Unrealized</th>
              </tr>
            </thead>
            <tbody>
              {starting.map((row) => (
                <tr key={row.holding.symbol} className="border-t border-line" title={row.holding.comment}>
                  <td className="px-3 py-2 font-medium">
                    {row.holding.symbol}
                    <div className="text-[11px] text-muted">{row.holding.currency}{row.holding.comment ? ` · ${row.holding.comment}` : ''}</div>
                  </td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      aria-pressed={row.holding.locked}
                      onClick={() => onToggleLock(row.holding.symbol)}
                      className={`rounded-full border px-2 py-0.5 text-[11px] uppercase tracking-wider ${row.holding.locked ? 'border-accent text-accent' : 'border-line text-muted'}`}
                    >
                      {row.holding.locked ? 'Locked' : 'Tradable'}
                    </button>
                  </td>
                  <td className="num px-3 py-2">{formatQty(row.holding.quantity)}</td>
                  <td className="num px-3 py-2">{formatMoney(row.holding.avgCost, row.holding.currency)}</td>
                  <td className="num px-3 py-2">{formatMoney(row.price, row.holding.currency)}</td>
                  <td className="num px-3 py-2">{formatMoney(row.marketValue, base)}</td>
                  <td className="num px-3 py-2">{formatPct(startEquity > 0 ? row.marketValue / startEquity : 0)}</td>
                  <td className={`num px-3 py-2 ${signedClass(row.unrealized)}`}>{formatMoney(row.unrealized, base)}</td>
                </tr>
              ))}
              <tr className="border-t border-line text-muted">
                <td className="px-3 py-2" colSpan={5}>Starting extra cash</td>
                <td className="num px-3 py-2">{formatMoney(startingCash, base)}</td>
                <td className="num px-3 py-2">{formatPct(startEquity > 0 ? startingCash / startEquity : 0)}</td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel overflow-hidden">
        <header className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold tracking-wide">Simulated holdings</h2>
            <p className="text-xs text-muted">Emulated book as of {asOf}, after the selected strategy.</p>
          </div>
          <div className="num text-sm">{day ? formatMoney(day.value, base) : '—'}</div>
        </header>
        <PositionTable rows={simulated} cash={day?.cash ?? 0} total={day?.value ?? 0} base={base} />
      </section>
    </div>
  );
}

function PositionTable({ rows, cash, total, base }: { rows: PositionMark[]; cash: number; total: number; base: Currency }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-[11px] uppercase tracking-wider text-muted">
          <tr>
            <th className="px-3 py-2 font-medium">Symbol</th>
            <th className="px-3 py-2 font-medium">Qty</th>
            <th className="px-3 py-2 font-medium">Avg cost</th>
            <th className="px-3 py-2 font-medium">Price</th>
            <th className="px-3 py-2 font-medium">Value</th>
            <th className="px-3 py-2 font-medium">Weight</th>
            <th className="px-3 py-2 font-medium">Unrealized</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr className="border-t border-line">
              <td className="px-3 py-6 text-muted" colSpan={7}>No open simulated positions on this date.</td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.symbol} className="border-t border-line">
                <td className="px-3 py-2 font-medium">
                  {row.symbol}
                  {row.locked ? <span className="ml-2 text-[11px] uppercase tracking-wider text-accent">Locked</span> : null}
                </td>
                <td className="num px-3 py-2">{formatQty(row.quantity)}</td>
                <td className="num px-3 py-2">{formatMoney(row.avgCost, row.currency)}</td>
                <td className="num px-3 py-2">{formatMoney(row.price, row.currency)}</td>
                <td className="num px-3 py-2">{formatMoney(row.marketValue, base)}</td>
                <td className="num px-3 py-2">{formatPct(row.weight)}</td>
                <td className={`num px-3 py-2 ${signedClass(row.unrealizedPnl)}`}>{formatMoney(row.unrealizedPnl, base)}</td>
              </tr>
            ))
          )}
          <tr className="border-t border-line text-muted">
            <td className="px-3 py-2" colSpan={4}>Cash</td>
            <td className="num px-3 py-2">{formatMoney(cash, base)}</td>
            <td className="num px-3 py-2">{formatPct(total > 0 ? cash / total : 0)}</td>
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  );
}
