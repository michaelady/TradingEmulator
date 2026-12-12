export type Currency = 'CHF' | 'USD' | 'EUR' | 'GBP';

export type Cadence = 'daily' | 'weekly' | 'monthly';

export type Timeframe = '3M' | '6M' | '1Y' | '2Y';

export type StrategyId = 'adaptive' | 'momentum' | 'meanrev' | 'trend' | 'buyhold' | 'manual';

export type MarketMode = 'yahoo-live' | 'imported' | 'synthetic';

export type Side = 'BUY' | 'SELL';

export interface Bar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Holding {
  symbol: string;
  quantity: number;
  avgCost: number;
  currency: Currency;
  locked: boolean;
  realizedPnl: number;
  comment?: string;
}

export interface FxTable {
  USD: number;
  EUR: number;
  GBP: number;
  CHF: number;
}

export interface ExecutionParams {
  commissionFlat: number;
  commissionBps: number;
  slippageBps: number;
  /** Fraction of total equity, 0–1. */
  maxPositionWeight: number;
  /** Fraction of total equity kept as cash, 0–1. */
  cashReserve: number;
  /** Fraction pulled back from the peak close, 0–1. 0 disables the stop. */
  trailingStop: number;
  cadence: Cadence;
  /** Extra starting cash in the base currency, on top of securities. */
  startingCash: number;
}

export interface Trade {
  date: string;
  symbol: string;
  side: Side;
  quantity: number;
  fillPrice: number;
  closePrice: number;
  commission: number;
  slippageCost: number;
  realizedPnl: number;
  rationale: string;
  strategy: StrategyId;
}

export interface PositionMark {
  symbol: string;
  quantity: number;
  avgCost: number;
  currency: Currency;
  locked: boolean;
  price: number;
  marketValue: number;
  weight: number;
  unrealizedPnl: number;
}

export interface NavPoint {
  date: string;
  value: number;
}

export interface DayBook {
  date: string;
  cash: number;
  value: number;
  positions: PositionMark[];
}

export interface Metrics {
  totalReturn: number | null;
  alphaVsBuyHold: number | null;
  alphaVsSpx: number | null;
  cagr: number | null;
  maxDrawdown: number | null;
  sharpe: number | null;
  sortino: number | null;
  volatility: number | null;
  winRate: number | null;
  profitFactor: number | null;
  trades: number;
  fees: number;
}

export interface SimResult {
  strategyId: StrategyId;
  initialCapital: number;
  nav: NavPoint[];
  days: DayBook[];
  trades: Trade[];
  metrics: Metrics;
}

export interface Series {
  symbol: string;
  currency: Currency;
  bars: Bar[];
}

export interface MarketBook {
  mode: MarketMode;
  asOf: string;
  series: Record<string, Series>;
  /** Optional daily CHF-per-unit rates. Constant table is used when absent. */
  fxDaily?: { date: string; rates: FxTable }[];
  note?: string;
}

export interface ManualOrder {
  id: string;
  date: string;
  symbol: string;
  side: Side;
  quantity: number;
}

export interface BotStateFile {
  version: 1;
  kind: 'trading-emulator-state';
  generatedAt: string;
  marketDataMode: MarketMode;
  baseCurrency: Currency;
  fxRates: FxTable;
  params: ExecutionParams;
  holdings: Holding[];
  manualOrders?: ManualOrder[];
  marketData: Record<string, { currency: Currency; bars: Bar[] }>;
  note?: string;
}

export const DEFAULT_FX: FxTable = {
  USD: 0.88,
  EUR: 0.94,
  GBP: 1.12,
  CHF: 1,
};

export const DEFAULT_PARAMS: ExecutionParams = {
  commissionFlat: 1,
  commissionBps: 5,
  slippageBps: 5,
  maxPositionWeight: 0.25,
  cashReserve: 0.05,
  trailingStop: 0.12,
  cadence: 'weekly',
  startingCash: 25_000,
};

export const TIMEFRAME_SESSIONS: Record<Timeframe, number> = {
  '3M': 63,
  '6M': 126,
  '1Y': 252,
  '2Y': 504,
};

export const STRATEGY_LABEL: Record<StrategyId, string> = {
  adaptive: 'Adaptive Multi-Factor Alpha',
  momentum: 'Momentum Rotation',
  meanrev: 'Mean Reversion (RSI + Bollinger)',
  trend: 'Trend Following (EMA + ATR)',
  buyhold: 'Buy & Hold',
  manual: 'Manual Paper Trade',
};

export const BENCHMARKS: { id: string; label: string; symbols: string[] }[] = [
  { id: 'spx', label: 'S&P 500', symbols: ['^GSPC', 'SPY'] },
  { id: 'world', label: 'Global Equities', symbols: ['VWCE.DE', 'URTH'] },
  { id: 'ndx', label: 'Nasdaq-100', symbols: ['^NDX', 'QQQ'] },
  { id: 'smi', label: 'Swiss Market Index', symbols: ['^SSMI'] },
];
