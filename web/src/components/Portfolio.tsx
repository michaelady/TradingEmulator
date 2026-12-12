import { useState } from 'react';
import type { Currency, ExecutionParams, FxTable } from '../types';

export function PortfolioPanel({
  params,
  fx,
  base,
  demo,
  note,
  warnings,
  closed,
  busy,
  onParams,
  onFx,
  onLoadDemo,
  onFetchYahoo,
  onExportState,
  onFiles,
}: {
  params: ExecutionParams;
  fx: FxTable;
  base: Currency;
  demo: boolean;
  note: string | null;
  warnings: string[];
  closed: { symbol: string; realizedPnl: number; currency: Currency }[];
  busy: string | null;
  onParams: (next: ExecutionParams) => void;
  onFx: (next: FxTable) => void;
  onLoadDemo: () => void;
  onFetchYahoo: () => void;
  onExportState: () => void;
  onFiles: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);

  return (
    <div className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr]">
      <section className="panel p-4">
        <h2 className="text-sm font-semibold tracking-wide">Import</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          Drop one or more Yahoo Finance portfolio CSV exports, or a <span className="num">simulation-state.json</span> file from the Python engine. Files stay in this browser.
        </p>
        <label
          data-testid="import-drop"
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            onFiles([...event.dataTransfer.files]);
          }}
          className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-4 py-10 text-center ${over ? 'border-accent bg-accent/10' : 'border-line bg-bg/40'}`}
        >
          <input
            data-testid="file-input"
            type="file"
            multiple
            accept=".csv,.json,text/csv,application/json"
            className="sr-only"
            onChange={(event) => {
              const list = event.target.files;
              if (list && list.length > 0) onFiles([...list]);
              event.target.value = '';
            }}
          />
          <span className="text-sm font-medium">Drag and drop CSV or JSON</span>
          <span className="mt-1 text-xs text-muted">or click to choose several files</span>
        </label>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" data-testid="load-demo" onClick={onLoadDemo} className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-ink">
            Load demo portfolio
          </button>
          <button type="button" data-testid="fetch-yahoo" onClick={onFetchYahoo} className="rounded-md border border-line px-3 py-2 text-sm hover:border-accent" disabled={Boolean(busy)}>
            {busy ?? 'Try live Yahoo data'}
          </button>
          <button type="button" onClick={onExportState} className="rounded-md border border-line px-3 py-2 text-sm hover:border-accent">
            Export bot state
          </button>
        </div>
        {demo ? (
          <p className="mt-3 text-xs leading-relaxed text-amber-700 dark:text-accent">
            The built-in book is a synthetic example (MSFT, NVDA, AAPL, VWCE.DE, SPY, and a locked NESN.SW line). It is not your account.
          </p>
        ) : null}
        {note ? <p className="mt-3 text-xs leading-relaxed text-muted">{note}</p> : null}
        {warnings.length > 0 ? (
          <ul className="mt-3 list-disc space-y-1 pl-4 text-xs text-down">
            {warnings.slice(0, 6).map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        ) : null}
        {closed.length > 0 ? (
          <p className="mt-3 text-xs text-muted">
            Closed symbols kept for realized P&L only: {closed.map((row) => `${row.symbol} ${row.realizedPnl.toFixed(2)} ${row.currency}`).join(', ')}. That history is not added to simulation cash.
          </p>
        ) : null}
        <pre className="mt-4 overflow-x-auto rounded-lg bg-bg p-3 text-[11px] leading-relaxed text-muted">
{`Symbol,Current Price,Date,Time,Change,Open,High,Low,Volume,Trade Date,Purchase Price,Quantity,Commission,High Limit,Low Limit,Comment,Transaction Type
MSFT,,,,,,,,,20240115,380,40,1,,,Synthetic example,BUY

Also accepted: Symbol,Quantity,Purchase Price`}
        </pre>
      </section>
      <div className="grid gap-4">
        <section className="panel p-4">
          <h2 className="text-sm font-semibold tracking-wide">Execution</h2>
          <p className="mt-1 text-xs text-muted">Applied to every emulated fill. Cadence controls rebalance days; trailing stops can exit on any session.</p>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <NumberField label={`Flat commission (${base})`} value={params.commissionFlat} min={0} step={0.5} onChange={(value) => onParams({ ...params, commissionFlat: value })} />
            <NumberField label="Commission (bps)" value={params.commissionBps} min={0} step={1} onChange={(value) => onParams({ ...params, commissionBps: value })} />
            <NumberField label="Slippage (bps)" value={params.slippageBps} min={0} step={1} onChange={(value) => onParams({ ...params, slippageBps: value })} />
            <NumberField label="Max position %" value={params.maxPositionWeight * 100} min={1} max={100} step={1} onChange={(value) => onParams({ ...params, maxPositionWeight: clampPct(value) })} />
            <NumberField label="Cash reserve %" value={params.cashReserve * 100} min={0} max={100} step={1} onChange={(value) => onParams({ ...params, cashReserve: clampPct(value) })} />
            <NumberField label="Trailing stop %" value={params.trailingStop * 100} min={0} max={80} step={1} onChange={(value) => onParams({ ...params, trailingStop: clampPct(value) })} />
            <label className="block text-[11px] uppercase tracking-wider text-muted">
              Rebalance
              <select
                aria-label="Rebalance cadence"
                value={params.cadence}
                onChange={(event) => onParams({ ...params, cadence: event.target.value as ExecutionParams['cadence'] })}
                className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-sm normal-case tracking-normal text-ink"
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
            </label>
            <NumberField label={`Starting extra cash (${base})`} value={params.startingCash} min={0} step={1000} onChange={(value) => onParams({ ...params, startingCash: value })} />
          </div>
        </section>
        <section className="panel p-4">
          <h2 className="text-sm font-semibold tracking-wide">FX to CHF</h2>
          <p className="mt-1 text-xs text-muted">Editable units of CHF per 1 unit of currency. Symbols pick a currency from the exchange suffix.</p>
          <div className="mt-3 grid grid-cols-3 gap-3">
            {(['USD', 'EUR', 'GBP'] as const).map((ccy) => (
              <NumberField
                key={ccy}
                label={ccy}
                value={fx[ccy]}
                min={0.01}
                step={0.01}
                onChange={(value) => onFx({ ...fx, [ccy]: value > 0 ? value : fx[ccy], CHF: 1 })}
              />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function clampPct(value: number): number {
  return Math.min(1, Math.max(0, value / 100));
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label className="block text-[11px] uppercase tracking-wider text-muted">
      {label}
      <input
        type="number"
        value={Number.isFinite(value) ? roundInput(value) : 0}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(next);
        }}
        className="num mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-sm normal-case tracking-normal text-ink"
      />
    </label>
  );
}

function roundInput(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
