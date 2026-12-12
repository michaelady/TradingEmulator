import { currencyOfSymbol } from './currency';
import { sanitizeFx } from './currency';
import type {
  BotStateFile,
  Currency,
  ExecutionParams,
  FxTable,
  Holding,
  ManualOrder,
  MarketBook,
} from '../types';
import { DEFAULT_FX, DEFAULT_PARAMS } from '../types';

const CURRENCIES: Currency[] = ['CHF', 'USD', 'EUR', 'GBP'];

function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && CURRENCIES.includes(value as Currency);
}

function asHolding(value: unknown): Holding | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const symbol = typeof row.symbol === 'string' ? row.symbol.trim().toUpperCase() : '';
  const quantity = Number(row.quantity);
  const avgCost = Number(row.avgCost ?? row.purchasePrice);
  if (!symbol || !Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(avgCost)) return null;
  const currency = isCurrency(row.currency) ? row.currency : currencyOfSymbol(symbol);
  return {
    symbol,
    quantity,
    avgCost,
    currency,
    locked: Boolean(row.locked),
    realizedPnl: Number.isFinite(Number(row.realizedPnl)) ? Number(row.realizedPnl) : 0,
    comment: typeof row.comment === 'string' ? row.comment : undefined,
  };
}

function asParams(value: unknown): ExecutionParams {
  const row = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const cadence = row.cadence === 'daily' || row.cadence === 'monthly' || row.cadence === 'weekly' ? row.cadence : DEFAULT_PARAMS.cadence;
  const num = (key: keyof ExecutionParams, fallback: number) => {
    const next = Number(row[key]);
    return Number.isFinite(next) ? next : fallback;
  };
  return {
    commissionFlat: Math.max(0, num('commissionFlat', DEFAULT_PARAMS.commissionFlat)),
    commissionBps: Math.max(0, num('commissionBps', DEFAULT_PARAMS.commissionBps)),
    slippageBps: Math.max(0, num('slippageBps', DEFAULT_PARAMS.slippageBps)),
    maxPositionWeight: clamp01(num('maxPositionWeight', DEFAULT_PARAMS.maxPositionWeight)),
    cashReserve: clamp01(num('cashReserve', DEFAULT_PARAMS.cashReserve)),
    trailingStop: clamp01(num('trailingStop', DEFAULT_PARAMS.trailingStop)),
    cadence,
    startingCash: Math.max(0, num('startingCash', DEFAULT_PARAMS.startingCash)),
  };
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function asFx(value: unknown): FxTable {
  const row = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return sanitizeFx({
    USD: Number(row.USD ?? DEFAULT_FX.USD),
    EUR: Number(row.EUR ?? DEFAULT_FX.EUR),
    GBP: Number(row.GBP ?? DEFAULT_FX.GBP),
    CHF: 1,
  });
}

export function parseBotState(text: string): BotStateFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Bot state file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('Bot state file is empty.');
  const raw = parsed as Record<string, unknown>;
  if (raw.kind !== 'trading-emulator-state') {
    throw new Error('This JSON is not a Trading Emulator bot state file.');
  }
  const holdingsRaw = Array.isArray(raw.holdings) ? raw.holdings : [];
  const holdings = holdingsRaw.map(asHolding).filter((row): row is Holding => row != null);
  if (holdings.length === 0) throw new Error('Bot state does not include any holdings.');
  const marketRaw = raw.marketData;
  if (!marketRaw || typeof marketRaw !== 'object') throw new Error('Bot state is missing marketData.');
  const marketData: BotStateFile['marketData'] = {};
  for (const [symbol, value] of Object.entries(marketRaw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const series = value as Record<string, unknown>;
    const bars = Array.isArray(series.bars) ? series.bars : [];
    const cleaned = bars
      .map((bar) => {
        if (!bar || typeof bar !== 'object') return null;
        const row = bar as Record<string, unknown>;
        const date = typeof row.date === 'string' ? row.date.slice(0, 10) : '';
        const close = Number(row.close);
        if (!date || !Number.isFinite(close) || close <= 0) return null;
        return {
          date,
          open: Number(row.open) > 0 ? Number(row.open) : close,
          high: Number(row.high) > 0 ? Number(row.high) : close,
          low: Number(row.low) > 0 ? Number(row.low) : close,
          close,
          volume: Number(row.volume) >= 0 ? Number(row.volume) : 0,
        };
      })
      .filter((bar): bar is NonNullable<typeof bar> => bar != null);
    if (cleaned.length === 0) continue;
    const key = symbol.toUpperCase();
    marketData[key] = {
      currency: isCurrency(series.currency) ? series.currency : currencyOfSymbol(key),
      bars: cleaned,
    };
  }
  if (Object.keys(marketData).length === 0) throw new Error('Bot state marketData has no price bars.');
  const mode = raw.marketDataMode === 'yahoo-live' || raw.marketDataMode === 'synthetic' || raw.marketDataMode === 'imported'
    ? raw.marketDataMode
    : 'imported';
  const manualOrders = Array.isArray(raw.manualOrders)
    ? raw.manualOrders
        .map((order) => {
          if (!order || typeof order !== 'object') return null;
          const row = order as Record<string, unknown>;
          const side = row.side === 'SELL' ? 'SELL' : row.side === 'BUY' ? 'BUY' : null;
          const quantity = Number(row.quantity);
          const symbol = typeof row.symbol === 'string' ? row.symbol.toUpperCase() : '';
          const date = typeof row.date === 'string' ? row.date.slice(0, 10) : '';
          if (!side || !symbol || !date || !Number.isFinite(quantity) || quantity <= 0) return null;
          const manual: ManualOrder = {
            id: typeof row.id === 'string' ? row.id : `${date}-${symbol}-${side}`,
            date,
            symbol,
            side,
            quantity,
          };
          return manual;
        })
        .filter((order): order is ManualOrder => order != null)
    : [];
  return {
    version: 1,
    kind: 'trading-emulator-state',
    generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : new Date().toISOString(),
    marketDataMode: mode,
    baseCurrency: isCurrency(raw.baseCurrency) ? raw.baseCurrency : 'CHF',
    fxRates: asFx(raw.fxRates),
    params: asParams(raw.params),
    holdings,
    manualOrders,
    marketData,
    note: typeof raw.note === 'string' ? raw.note : undefined,
  };
}

export function bookFromBotState(state: BotStateFile): MarketBook {
  const series: MarketBook['series'] = {};
  let asOf = '';
  for (const [symbol, value] of Object.entries(state.marketData)) {
    series[symbol] = { symbol, currency: value.currency, bars: value.bars };
    const last = value.bars[value.bars.length - 1]?.date ?? '';
    if (last > asOf) asOf = last;
  }
  const mode = state.marketDataMode === 'synthetic' ? 'synthetic' : 'imported';
  return {
    mode,
    asOf,
    series,
    note:
      state.note ??
      (mode === 'synthetic'
        ? 'Synthetic prices embedded in the imported bot state.'
        : 'Market data imported from a bot state file. No browser request to Yahoo was made.'),
  };
}

export function toBotState(input: {
  market: MarketBook;
  holdings: Holding[];
  params: ExecutionParams;
  fx: FxTable;
  base: Currency;
  manualOrders: ManualOrder[];
}): BotStateFile {
  const marketData: BotStateFile['marketData'] = {};
  for (const [symbol, series] of Object.entries(input.market.series)) {
    marketData[symbol] = { currency: series.currency, bars: series.bars };
  }
  return {
    version: 1,
    kind: 'trading-emulator-state',
    generatedAt: new Date().toISOString(),
    marketDataMode: input.market.mode,
    baseCurrency: input.base,
    fxRates: input.fx,
    params: input.params,
    holdings: input.holdings,
    manualOrders: input.manualOrders,
    marketData,
    note: input.market.note,
  };
}
