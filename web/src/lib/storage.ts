import type { Currency, ExecutionParams, FxTable, Holding, ManualOrder, MarketBook } from '../types';

const KEY = 'te-desk-v1';

export interface PersistedDesk {
  version: 1;
  holdings: Holding[];
  params: ExecutionParams;
  fx: FxTable;
  base: Currency;
  manualOrders: ManualOrder[];
  market?: MarketBook;
  demo: boolean;
}

export function loadDesk(): PersistedDesk | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedDesk;
    if (parsed?.version !== 1 || !Array.isArray(parsed.holdings)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveDesk(desk: PersistedDesk): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(desk));
  } catch {
    try {
      const rest: PersistedDesk = { ...desk };
      delete rest.market;
      localStorage.setItem(KEY, JSON.stringify(rest));
    } catch {
      // A full book can exceed the origin quota. The session still works in memory.
    }
  }
}
