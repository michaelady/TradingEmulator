import { allocateWeights } from './allocate';
import { toBase } from './currency';
import { buildIndicators, type IndicatorKey, type IndicatorPack } from './indicators';
import { computeMetrics } from './metrics';
import {
  adaptiveDecision,
  meanReversionDecision,
  momentumDecision,
  trendDecision,
  type DecisionContext,
  type StrategyDecision,
} from './strategies';
import type {
  Bar,
  Currency,
  DayBook,
  ExecutionParams,
  FxTable,
  Holding,
  ManualOrder,
  MarketBook,
  NavPoint,
  PositionMark,
  Series,
  Side,
  SimResult,
  StrategyId,
  Timeframe,
  Trade,
} from '../types';
import { TIMEFRAME_SESSIONS } from '../types';

export interface SimInput {
  holdings: Holding[];
  market: MarketBook;
  params: ExecutionParams;
  fx: FxTable;
  base: Currency;
  timeframe: Timeframe;
  strategyId: StrategyId;
  manualOrders?: ManualOrder[];
}

interface Prepared {
  symbol: string;
  currency: Currency;
  bars: Bar[];
  dates: string[];
  indicators: IndicatorPack;
}

interface Position {
  quantity: number;
  avgCost: number;
  currency: Currency;
  locked: boolean;
  peak: number;
}

const QTY_EPS = 1e-6;
const NOTIONAL_EPS = 0.5;

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function prepare(series: Series): Prepared | null {
  const bars = series.bars
    .filter((bar) => bar.date && Number.isFinite(bar.close) && bar.close > 0)
    .slice()
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (bars.length === 0) return null;
  return {
    symbol: series.symbol,
    currency: series.currency,
    bars,
    dates: bars.map((bar) => bar.date),
    indicators: buildIndicators(bars),
  };
}

function indexOnOrBefore(dates: string[], date: string): number {
  let lo = 0;
  let hi = dates.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (dates[mid] <= date) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function closeAt(prep: Prepared, date: string): { index: number; close: number } | null {
  const index = indexOnOrBefore(prep.dates, date);
  if (index < 0) return null;
  return { index, close: prep.bars[index].close };
}

function isoWeekKey(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function isRebalance(date: string, prev: string | null, cadence: ExecutionParams['cadence']): boolean {
  if (!prev) return true;
  if (cadence === 'daily') return true;
  if (cadence === 'weekly') return isoWeekKey(date) !== isoWeekKey(prev);
  return date.slice(0, 7) !== prev.slice(0, 7);
}

function fxOn(input: SimInput, date: string): FxTable {
  const daily = input.market.fxDaily;
  if (!daily || daily.length === 0) return input.fx;
  let chosen = daily[0].rates;
  for (const row of daily) {
    if (row.date <= date) chosen = row.rates;
    else break;
  }
  return chosen;
}

export function decideFor(strategyId: StrategyId, ctx: DecisionContext): StrategyDecision {
  switch (strategyId) {
    case 'adaptive':
      return adaptiveDecision(ctx);
    case 'momentum':
      return momentumDecision(ctx);
    case 'meanrev':
      return meanReversionDecision(ctx);
    case 'trend':
      return trendDecision(ctx);
    default:
      return { sleeve: {}, notes: {} };
  }
}

function unitBase(price: number, currency: Currency, fx: FxTable, base: Currency): number {
  return toBase(price, currency, fx, base);
}

/**
 * Run one strategy over the shared market window.
 * Buy & hold never trades. Other strategies may sell on the trailing stop
 * any session, and they rebalance on the chosen cadence.
 */
export function simulate(input: SimInput): SimResult {
  const prepared = new Map<string, Prepared>();
  for (const series of Object.values(input.market.series)) {
    const prep = prepare(series);
    if (prep) prepared.set(prep.symbol, prep);
  }

  const portfolioSymbols = input.holdings
    .filter((holding) => holding.quantity > QTY_EPS)
    .map((holding) => holding.symbol);
  const union = new Set<string>();
  for (const symbol of portfolioSymbols) {
    const prep = prepared.get(symbol);
    if (!prep) continue;
    for (const date of prep.dates) union.add(date);
  }
  if (union.size === 0) {
    for (const prep of prepared.values()) {
      for (const date of prep.dates) union.add(date);
    }
  }
  const allDates = [...union].sort();
  const sessions = TIMEFRAME_SESSIONS[input.timeframe];
  const dates = allDates.slice(-sessions);
  const tradableUniverse = [
    ...new Set(
      input.holdings
        .filter((holding) => !holding.locked && holding.quantity > QTY_EPS)
        .map((holding) => holding.symbol)
        .concat((input.manualOrders ?? []).map((order) => order.symbol.toUpperCase())),
    ),
  ]
    .filter((symbol) => prepared.has(symbol))
    .sort();

  const positions = new Map<string, Position>();
  const fx0 = dates.length ? fxOn(input, dates[0]) : input.fx;
  for (const holding of input.holdings) {
    if (holding.quantity <= QTY_EPS) continue;
    const prep = prepared.get(holding.symbol);
    const quote = prep && dates.length ? closeAt(prep, dates[0]) : null;
    positions.set(holding.symbol, {
      quantity: holding.quantity,
      avgCost: holding.avgCost,
      currency: prep?.currency ?? holding.currency,
      locked: holding.locked,
      peak: quote?.close ?? holding.avgCost,
    });
  }

  let cash = input.params.startingCash;
  const trades: Trade[] = [];
  const nav: NavPoint[] = [];
  const days: DayBook[] = [];
  const cooldown = new Map<string, number>();

  const initialMarks = dates.length
    ? mark(positions, prepared, dates[0], fx0, input.base, cash)
    : { cash, value: cash, positions: [] as PositionMark[] };
  const initialCapital = initialMarks.value;

  const ordersByDate = new Map<string, ManualOrder[]>();
  if (input.strategyId === 'manual') {
    for (const order of input.manualOrders ?? []) {
      const symbol = order.symbol.toUpperCase();
      const prep = prepared.get(symbol);
      if (!prep || dates.length === 0) continue;
      const snapped = dates.find((date) => date >= order.date) ?? null;
      if (!snapped) continue;
      const list = ordersByDate.get(snapped) ?? [];
      list.push({ ...order, symbol });
      ordersByDate.set(snapped, list);
    }
  }

  const active = input.strategyId !== 'buyhold';

  dates.forEach((date, windowIndex) => {
    const fx = fxOn(input, date);
    const priceOf = (symbol: string) => {
      const prep = prepared.get(symbol);
      if (!prep) return null;
      return closeAt(prep, date);
    };

    for (const symbol of [...positions.keys()].sort()) {
      const position = positions.get(symbol);
      if (!position || position.quantity <= QTY_EPS) continue;
      const quote = priceOf(symbol);
      if (!quote) continue;
      position.peak = Math.max(position.peak, quote.close);
      const stopArmed = active && input.params.trailingStop > 0 && !position.locked;
      if (stopArmed && quote.close < position.peak * (1 - input.params.trailingStop)) {
        sell({
          positions,
          cashRef: () => cash,
          setCash: (next) => {
            cash = next;
          },
          symbol,
          quantity: position.quantity,
          close: quote.close,
          date,
          rationale: `Trailing stop: close is more than ${(input.params.trailingStop * 100).toFixed(1)}% below the peak since entry`,
          strategyId: input.strategyId,
          params: input.params,
          fx,
          base: input.base,
          trades,
        });
        cooldown.set(symbol, windowIndex + 5);
      }
    }

    if (active && input.strategyId === 'manual') {
      for (const order of ordersByDate.get(date) ?? []) {
        const quote = priceOf(order.symbol);
        if (!quote) continue;
        const prep = prepared.get(order.symbol)!;
        if (order.side === 'SELL') {
          sell({
            positions,
            cashRef: () => cash,
            setCash: (next) => {
              cash = next;
            },
            symbol: order.symbol,
            quantity: order.quantity,
            close: quote.close,
            date,
            rationale: 'Manual paper order',
            strategyId: 'manual',
            params: input.params,
            fx,
            base: input.base,
            trades,
            currency: prep.currency,
          });
        } else {
          cash = buy({
            positions,
            cash,
            symbol: order.symbol,
            quantity: order.quantity,
            close: quote.close,
            date,
            rationale: 'Manual paper order',
            strategyId: 'manual',
            params: input.params,
            fx,
            base: input.base,
            trades,
            currency: prep.currency,
            locked: false,
          });
        }
      }
    } else if (active && input.strategyId !== 'manual') {
      const prev = windowIndex > 0 ? dates[windowIndex - 1] : null;
      if (isRebalance(date, prev, input.params.cadence)) {
        const equityNow = mark(positions, prepared, date, fx, input.base, cash).value;
        const lockedValue = lockedMarketValue(positions, prepared, date, fx, input.base);
        const lockedWeight = equityNow > 0 ? lockedValue / equityNow : 0;
        const investable = Math.max(0, 1 - input.params.cashReserve - lockedWeight);
        const ctx: DecisionContext = {
          date,
          symbols: tradableUniverse.filter((symbol) => priceOf(symbol) != null),
          close: (symbol) => priceOf(symbol)?.close ?? null,
          ind: (symbol, key) => {
            const quote = priceOf(symbol);
            const prep = prepared.get(symbol);
            if (!quote || !prep) return null;
            return prep.indicators[key][quote.index];
          },
          peak: (symbol) => positions.get(symbol)?.peak ?? null,
          cooling: (symbol) => (cooldown.get(symbol) ?? -1) > windowIndex,
        };
        const decision = decideFor(input.strategyId, ctx);
        const informed = ctx.symbols.some(
          (symbol) =>
            ctx.ind(symbol, 'mom60') != null ||
            ctx.ind(symbol, 'ema50') != null ||
            ctx.ind(symbol, 'rsi14') != null,
        );
        if (!informed) {
          // Not enough history to form a view — keep the book instead of liquidating it.
        } else {
        for (const symbol of tradableUniverse) {
          const cooling = (cooldown.get(symbol) ?? -1) > windowIndex;
          const qty = positions.get(symbol)?.quantity ?? 0;
          if (cooling && qty <= QTY_EPS) delete decision.sleeve[symbol];
        }
        const weights = allocateWeights(decision.sleeve, investable, input.params.maxPositionWeight);
        rebalance({
          positions,
          weights,
          priceOf,
          prepared,
          date,
          fx,
          base: input.base,
          params: input.params,
          notes: decision.notes,
          strategyId: input.strategyId,
          trades,
          getCash: () => cash,
          setCash: (next) => {
            cash = next;
          },
          equity: equityNow,
        });
        }
      }
    }

    for (const [symbol, position] of positions) {
      const quote = priceOf(symbol);
      if (quote) position.peak = Math.max(position.peak, quote.close);
    }

    const book = mark(positions, prepared, date, fx, input.base, cash);
    cash = book.cash;
    nav.push({ date, value: book.value });
    days.push(book);
  });

  const metrics = computeMetrics(nav, initialCapital, trades);
  return { strategyId: input.strategyId, initialCapital, nav, days, trades, metrics };
}

export function runAll(
  input: Omit<SimInput, 'strategyId'>,
  ids: StrategyId[],
): Record<string, SimResult> {
  const out: Record<string, SimResult> = {};
  for (const strategyId of ids) out[strategyId] = simulate({ ...input, strategyId });
  const bhReturn = out.buyhold?.metrics.totalReturn ?? null;
  for (const result of Object.values(out)) {
    const own = result.metrics.totalReturn;
    result.metrics = computeMetrics(result.nav, result.initialCapital, result.trades, {
      buyHoldReturn: result.strategyId === 'buyhold' ? own : bhReturn,
      spxReturn: null,
    });
  }
  return out;
}

function mark(
  positions: Map<string, Position>,
  prepared: Map<string, Prepared>,
  date: string,
  fx: FxTable,
  base: Currency,
  cash: number,
): DayBook {
  const rows: PositionMark[] = [];
  let securities = 0;
  for (const [symbol, position] of [...positions.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (position.quantity <= QTY_EPS) continue;
    const prep = prepared.get(symbol);
    const quote = prep ? closeAt(prep, date) : null;
    const price = quote?.close ?? position.avgCost;
    const currency = prep?.currency ?? position.currency;
    const marketValue = toBase(price * position.quantity, currency, fx, base);
    const costValue = toBase(position.avgCost * position.quantity, currency, fx, base);
    securities += marketValue;
    rows.push({
      symbol,
      quantity: position.quantity,
      avgCost: position.avgCost,
      currency,
      locked: position.locked,
      price,
      marketValue,
      weight: 0,
      unrealizedPnl: marketValue - costValue,
    });
  }
  const value = cash + securities;
  for (const row of rows) row.weight = value > 0 ? row.marketValue / value : 0;
  return { date, cash, value, positions: rows };
}

function lockedMarketValue(
  positions: Map<string, Position>,
  prepared: Map<string, Prepared>,
  date: string,
  fx: FxTable,
  base: Currency,
): number {
  let total = 0;
  for (const [symbol, position] of positions) {
    if (!position.locked || position.quantity <= QTY_EPS) continue;
    const prep = prepared.get(symbol);
    const quote = prep ? closeAt(prep, date) : null;
    const price = quote?.close ?? position.avgCost;
    total += toBase(price * position.quantity, prep?.currency ?? position.currency, fx, base);
  }
  return total;
}

interface SellArgs {
  positions: Map<string, Position>;
  cashRef: () => number;
  setCash: (next: number) => void;
  symbol: string;
  quantity: number;
  close: number;
  date: string;
  rationale: string;
  strategyId: StrategyId;
  params: ExecutionParams;
  fx: FxTable;
  base: Currency;
  trades: Trade[];
  currency?: Currency;
}

function sell(args: SellArgs): void {
  const position = args.positions.get(args.symbol);
  if (!position || position.locked) return;
  const quantity = Math.min(position.quantity, args.quantity);
  if (quantity <= QTY_EPS) return;
  const currency = args.currency ?? position.currency;
  const fill = args.close * (1 - args.params.slippageBps / 10_000);
  const notional = unitBase(fill, currency, args.fx, args.base) * quantity;
  const grossClose = unitBase(args.close, currency, args.fx, args.base) * quantity;
  const commission = args.params.commissionFlat + (notional * args.params.commissionBps) / 10_000;
  const slippageCost = Math.max(0, grossClose - notional);
  const realized =
    unitBase(fill - position.avgCost, currency, args.fx, args.base) * quantity - commission;
  args.setCash(args.cashRef() + notional - commission);
  position.quantity = round6(position.quantity - quantity);
  if (position.quantity <= QTY_EPS) args.positions.delete(args.symbol);
  args.trades.push({
    date: args.date,
    symbol: args.symbol,
    side: 'SELL',
    quantity: round6(quantity),
    fillPrice: fill,
    closePrice: args.close,
    commission,
    slippageCost,
    realizedPnl: realized,
    rationale: args.rationale,
    strategy: args.strategyId,
  });
}

interface BuyArgs {
  positions: Map<string, Position>;
  cash: number;
  symbol: string;
  quantity: number;
  close: number;
  date: string;
  rationale: string;
  strategyId: StrategyId;
  params: ExecutionParams;
  fx: FxTable;
  base: Currency;
  trades: Trade[];
  currency: Currency;
  locked: boolean;
  floorCash?: number;
}

function buy(args: BuyArgs): number {
  const existing = args.positions.get(args.symbol);
  if (existing?.locked) return args.cash;
  const fill = args.close * (1 + args.params.slippageBps / 10_000);
  const unit = unitBase(fill, args.currency, args.fx, args.base);
  if (!(unit > 0) || args.quantity <= QTY_EPS) return args.cash;
  const floor = args.floorCash ?? 0;
  const available = args.cash - floor;
  if (available <= args.params.commissionFlat + 1e-8) return args.cash;
  const variable = 1 + args.params.commissionBps / 10_000;
  const affordable = (available - args.params.commissionFlat) / (unit * variable);
  const quantity = round6(Math.min(args.quantity, Math.max(0, affordable)));
  if (quantity <= QTY_EPS) return args.cash;
  const notional = unit * quantity;
  const closeNotional = unitBase(args.close, args.currency, args.fx, args.base) * quantity;
  const commission = args.params.commissionFlat + (notional * args.params.commissionBps) / 10_000;
  const slippageCost = Math.max(0, notional - closeNotional);
  const commissionNative = commission * (args.fx[args.base] / args.fx[args.currency]);
  const prevQty = existing?.quantity ?? 0;
  const prevAvg = existing?.avgCost ?? 0;
  const avgCost = (prevQty * prevAvg + fill * quantity + commissionNative) / (prevQty + quantity);
  const nextCash = args.cash - notional - commission;
  args.positions.set(args.symbol, {
    quantity: round6(prevQty + quantity),
    avgCost,
    currency: args.currency,
    locked: false,
    peak: Math.max(existing?.peak ?? args.close, args.close),
  });
  args.trades.push({
    date: args.date,
    symbol: args.symbol,
    side: 'BUY' as Side,
    quantity,
    fillPrice: fill,
    closePrice: args.close,
    commission,
    slippageCost,
    realizedPnl: 0,
    rationale: args.rationale,
    strategy: args.strategyId,
  });
  return nextCash;
}

interface RebalanceArgs {
  positions: Map<string, Position>;
  weights: Record<string, number>;
  priceOf: (symbol: string) => { index: number; close: number } | null;
  prepared: Map<string, Prepared>;
  date: string;
  fx: FxTable;
  base: Currency;
  params: ExecutionParams;
  notes: Record<string, string>;
  strategyId: StrategyId;
  trades: Trade[];
  getCash: () => number;
  setCash: (next: number) => void;
  equity: number;
}

function rebalance(args: RebalanceArgs): void {
  const desired = new Map<string, number>();
  for (const [symbol, weight] of Object.entries(args.weights)) {
    const quote = args.priceOf(symbol);
    const prep = args.prepared.get(symbol);
    if (!quote || !prep || !(quote.close > 0)) continue;
    const targetValue = weight * args.equity;
    const qty = targetValue / unitBase(quote.close, prep.currency, args.fx, args.base);
    desired.set(symbol, qty);
  }
  for (const [symbol, position] of args.positions) {
    if (position.locked) continue;
    if (!desired.has(symbol)) desired.set(symbol, 0);
  }

  const symbols = [...desired.keys()].sort();
  for (const symbol of symbols) {
    const position = args.positions.get(symbol);
    if (position?.locked) continue;
    const current = position?.quantity ?? 0;
    const target = desired.get(symbol) ?? 0;
    if (target >= current - QTY_EPS) continue;
    const quote = args.priceOf(symbol);
    const prep = args.prepared.get(symbol);
    if (!quote || !prep) continue;
    const delta = current - target;
    if (unitBase(quote.close, prep.currency, args.fx, args.base) * delta < NOTIONAL_EPS && delta < 0.01) continue;
    sell({
      positions: args.positions,
      cashRef: args.getCash,
      setCash: args.setCash,
      symbol,
      quantity: delta,
      close: quote.close,
      date: args.date,
      rationale: args.notes[symbol] ?? 'Rebalance toward target weight',
      strategyId: args.strategyId,
      params: args.params,
      fx: args.fx,
      base: args.base,
      trades: args.trades,
      currency: prep.currency,
    });
  }

  const floorCash = args.params.cashReserve * args.equity;
  for (const symbol of symbols) {
    const position = args.positions.get(symbol);
    if (position?.locked) continue;
    const current = args.positions.get(symbol)?.quantity ?? 0;
    const target = desired.get(symbol) ?? 0;
    if (target <= current + QTY_EPS) continue;
    const quote = args.priceOf(symbol);
    const prep = args.prepared.get(symbol);
    if (!quote || !prep) continue;
    const delta = target - current;
    if (unitBase(quote.close, prep.currency, args.fx, args.base) * delta < NOTIONAL_EPS) continue;
    const next = buy({
      positions: args.positions,
      cash: args.getCash(),
      symbol,
      quantity: delta,
      close: quote.close,
      date: args.date,
      rationale: args.notes[symbol] ?? 'Rebalance toward target weight',
      strategyId: args.strategyId,
      params: args.params,
      fx: args.fx,
      base: args.base,
      trades: args.trades,
      currency: prep.currency,
      locked: false,
      floorCash,
    });
    args.setCash(next);
  }
}

export function attachBenchmarkAlphas(
  results: Record<string, SimResult>,
  spxReturn: number | null,
): Record<string, SimResult> {
  const buyHold = results.buyhold;
  for (const result of Object.values(results)) {
    const ret = result.metrics.totalReturn;
    result.metrics = {
      ...result.metrics,
      alphaVsBuyHold:
        result.strategyId === 'buyhold' ? 0 : ret != null && buyHold?.metrics.totalReturn != null ? ret - buyHold.metrics.totalReturn : null,
      alphaVsSpx: ret != null && spxReturn != null ? ret - spxReturn : null,
    };
  }
  return results;
}

export function benchmarkReturn(
  market: MarketBook,
  symbols: string[],
  dates: string[],
  fx: FxTable,
  base: Currency,
): number | null {
  if (dates.length === 0) return null;
  for (const symbol of symbols) {
    const series = market.series[symbol];
    if (!series || series.bars.length === 0) continue;
    const prep = prepare(series);
    if (!prep) continue;
    const first = closeAt(prep, dates[0]);
    const last = closeAt(prep, dates[dates.length - 1]);
    if (!first || !last || first.close <= 0) continue;
    const fxTo = (date: string) => {
      const table = market.fxDaily?.length
        ? market.fxDaily.reduce((chosen, row) => (row.date <= date ? row.rates : chosen), market.fxDaily[0].rates)
        : fx;
      return toBase(1, prep.currency, table, base);
    };
    const u0 = first.close * fxTo(dates[0]);
    const u1 = last.close * fxTo(dates[dates.length - 1]);
    if (!(u0 > 0)) continue;
    return u1 / u0 - 1;
  }
  return null;
}

export function benchmarkCurve(
  market: MarketBook,
  symbols: string[],
  dates: string[],
  initial: number,
  fx: FxTable,
  base: Currency,
): NavPoint[] | null {
  if (dates.length === 0 || !(initial > 0)) return null;
  for (const symbol of symbols) {
    const series = market.series[symbol];
    if (!series) continue;
    const prep = prepare(series);
    if (!prep) continue;
    const points: NavPoint[] = [];
    let unit0 = 0;
    for (const date of dates) {
      const quote = closeAt(prep, date);
      if (!quote) continue;
      const table = market.fxDaily?.length
        ? market.fxDaily.reduce((chosen, row) => (row.date <= date ? row.rates : chosen), market.fxDaily[0].rates)
        : fx;
      const unit = quote.close * toBase(1, prep.currency, table, base);
      if (points.length === 0) unit0 = unit;
      if (!(unit0 > 0)) return null;
      points.push({ date, value: initial * (unit / unit0) });
    }
    if (points.length === dates.length) return points;
  }
  return null;
}

/** Indicator lookup used by tests and the decision context. */
export function indicatorAt(series: Series, date: string, key: IndicatorKey): number | null {
  const prep = prepare(series);
  if (!prep) return null;
  const quote = closeAt(prep, date);
  if (!quote) return null;
  return prep.indicators[key][quote.index];
}
