import type { Bar } from '../types';

/** Last close on or before `date`. Bars may be unsorted. */
export function closeOn(bars: Bar[] | undefined, date: string): number | null {
  if (!bars || bars.length === 0) return null;
  let best: number | null = null;
  let bestDate = '';
  for (const bar of bars) {
    if (bar.date <= date && bar.date >= bestDate && bar.close > 0) {
      best = bar.close;
      bestDate = bar.date;
    }
  }
  return best;
}
