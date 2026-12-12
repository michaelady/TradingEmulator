/**
 * Turn sleeve fractions (share of the investable book, summing to at most 1)
 * into equity weights. No sleeve is scaled up. Weights above `maxWeight`
 * are capped and the excess is offered to uncapped names; leftover stays cash.
 */
export function allocateWeights(
  sleeve: Record<string, number>,
  investable: number,
  maxWeight: number,
): Record<string, number> {
  const entries = Object.entries(sleeve).filter(([, value]) => value > 0);
  if (entries.length === 0 || investable <= 1e-12 || maxWeight <= 1e-12) return {};
  const sum = entries.reduce((acc, [, value]) => acc + value, 0);
  const scale = sum > 1 ? 1 / sum : 1;
  const weights: Record<string, number> = {};
  for (const [symbol, value] of entries) weights[symbol] = value * scale * investable;

  const capped = new Set<string>();
  for (let iter = 0; iter < entries.length + 2; iter++) {
    const over = Object.keys(weights).filter((key) => !capped.has(key) && weights[key] > maxWeight + 1e-12);
    if (over.length === 0) break;
    let excess = 0;
    for (const key of over) {
      excess += weights[key] - maxWeight;
      weights[key] = maxWeight;
      capped.add(key);
    }
    const free = Object.keys(weights).filter((key) => !capped.has(key));
    if (free.length === 0 || excess <= 0) break;
    const freeSum = free.reduce((acc, key) => acc + weights[key], 0);
    if (freeSum <= 1e-12) {
      const add = excess / free.length;
      for (const key of free) weights[key] += add;
    } else {
      for (const key of free) weights[key] += (excess * weights[key]) / freeSum;
    }
  }

  for (const key of Object.keys(weights)) {
    if (weights[key] > maxWeight) weights[key] = maxWeight;
    if (weights[key] <= 1e-12) delete weights[key];
  }
  return weights;
}
