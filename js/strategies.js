import { alphaBeta, computeMetrics, dailyReturns, pathsMatch } from "./metrics.js";

/**
 * In-browser illustrations on the pro-forma CHF path.
 *
 * Buy & hold replays pro_forma_trailing.tradable_chf with no costs.
 * The file has portfolio and benchmark series, not a daily price per symbol.
 * SMTC's path is the residual after mapping the rest of the tradable book:
 *   VWCE.DE → global equities, NQSE.DE → Nasdaq-100, XD9C.SW → S&P 500,
 *   every other single name → the selected proxy.
 * That residual is an attribution identity on end-period weights, not a
 * stored SMTC print. Equal-weight uses the same map. The trend filter
 * reads the actual portfolio path and can go to simulated cash (return 0).
 */

const BENCH_KEYS = ["sp500", "global_equities", "nasdaq100", "smi"];
const CADENCE_DAYS = { daily: 1, weekly: 5, monthly: 21, quarterly: 63, once: 0 };

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sourceOf(symbol) {
  if (symbol === "SMTC") return "smtc";
  if (symbol === "VWCE.DE") return "global_equities";
  if (symbol === "NQSE.DE") return "nasdaq100";
  if (symbol === "XD9C.SW") return "sp500";
  return "proxy";
}

function tradableSymbols(positions) {
  const map = new Map();
  for (const position of positions || []) {
    if (!position?.tradable) continue;
    const symbol = position.symbol || position.id;
    if (!symbol) continue;
    const row = map.get(symbol) || {
      symbol,
      name: position.name || symbol,
      sector: position.sector || "",
      asset: position.asset_class || "",
      value: 0,
    };
    row.value += Number(position.market_value_chf) || 0;
    if ((position.name || "").length > row.name.length) row.name = position.name;
    map.set(symbol, row);
  }
  const nav = [...map.values()].reduce((sum, row) => sum + row.value, 0);
  return [...map.values()]
    .map((row) => ({
      ...row,
      weight: nav > 0 ? row.value / nav : 0,
      source: sourceOf(row.symbol),
    }))
    .sort((a, b) => b.weight - a.weight);
}

function proxyAt(index, params, benchRets) {
  if (params.proxy === "sp500") return benchRets.sp500[index];
  if (params.proxy === "blend") return 0.5 * benchRets.nasdaq100[index] + 0.5 * benchRets.sp500[index];
  return benchRets.nasdaq100[index];
}

function decompose(portRets, benchRets, symbols, params) {
  const wS = symbols.filter((s) => s.source === "smtc").reduce((sum, s) => sum + s.weight, 0);
  const rest = symbols.filter((s) => s.source !== "smtc");
  const rRest = [];
  const rSmtc = [];
  for (let i = 0; i < portRets.length; i++) {
    let acc = 0;
    for (const sleeve of rest) {
      const r = sleeve.source === "proxy" ? proxyAt(i, params, benchRets) : benchRets[sleeve.source][i];
      acc += sleeve.weight * r;
    }
    rRest.push(wS < 1 ? acc / (1 - wS) : 0);
    rSmtc.push(wS > 1e-8 ? (portRets[i] - acc) / wS : portRets[i]);
  }
  return { wS, rRest, rSmtc };
}

function isRebalance(dateIndex, cadence) {
  const period = CADENCE_DAYS[cadence] ?? 21;
  if (!period) return false;
  return dateIndex > 0 && dateIndex % period === 0;
}

/**
 * Move sleeve values back to target weights.
 * Slippage hits the gross traded notional (both legs). Commission is per
 * leg of at least CHF 1. The whole rebalance is skipped when the largest
 * leg is under the minimum order, unless force is set.
 */
function rebalanceToWeights(values, weights, params, force) {
  const nav = values.reduce((sum, value) => sum + value, 0);
  const weightSum = weights.reduce((sum, value) => sum + value, 0) || 1;
  const norm = weights.map((weight) => weight / weightSum);
  const targets = norm.map((weight) => weight * nav);
  const legs = values.map((value, i) => targets[i] - value);
  const gross = legs.reduce((sum, leg) => sum + Math.abs(leg), 0);
  const largest = legs.reduce((max, leg) => Math.max(max, Math.abs(leg)), 0);
  if (!force && largest < params.minOrderChf) {
    return { values, cost: 0, orders: 0, skipped: true };
  }
  const active = legs.filter((leg) => Math.abs(leg) >= 1);
  const cost = active.length * params.commissionChf + (gross * params.slippageBps) / 10000;
  const nextNav = Math.max(0, nav - cost);
  return {
    values: norm.map((weight) => weight * nextNav),
    cost,
    orders: active.length,
    skipped: false,
  };
}

function grow(values, rates) {
  return values.map((value, i) => value * (1 + rates[i]));
}

function simulateSleeves(startValues, weights, rateRows, params) {
  let values = startValues.slice();
  let costs = 0;
  let orders = 0;
  let skipped = 0;
  const nav = [values.reduce((sum, value) => sum + value, 0)];
  const sessions = rateRows[0].length;
  for (let i = 0; i < sessions; i++) {
    values = grow(values, rateRows.map((row) => row[i]));
    if (isRebalance(i + 1, params.cadence)) {
      const step = rebalanceToWeights(values, weights, params, false);
      values = step.values;
      costs += step.cost;
      orders += step.orders;
      if (step.skipped) skipped += 1;
    }
    nav.push(values.reduce((sum, value) => sum + value, 0));
  }
  return { nav, costs, orders, skipped };
}

function trendSignal(prices, index, params) {
  if (index < params.sma || index < params.volWindow) return true;
  let sum = 0;
  for (let k = index - params.sma + 1; k <= index; k++) sum += prices[k];
  const sma = sum / params.sma;
  const rets = [];
  for (let k = index - params.volWindow + 1; k <= index; k++) {
    const prev = prices[k - 1];
    rets.push(prev > 0 ? prices[k] / prev - 1 : 0);
  }
  if (rets.length < 2) return prices[index] > sma;
  const avg = rets.reduce((s, r) => s + r, 0) / rets.length;
  const variance = rets.reduce((s, r) => s + (r - avg) ** 2, 0) / (rets.length - 1);
  const vol = Math.sqrt(variance) * Math.sqrt(252) * 100;
  return prices[index] > sma && vol < params.maxVolPct;
}

function simulateTrend(port, portRets, params) {
  let invested = true;
  let nav = port[0];
  let costs = 0;
  let flips = 0;
  let daysIn = 0;
  let locked = false;
  const out = [nav];
  for (let i = 0; i < portRets.length; i++) {
    if (invested) {
      nav *= 1 + portRets[i];
      daysIn += 1;
    }
    const dateIndex = i + 1;
    const ready = dateIndex >= Math.max(params.sma, params.volWindow);
    const scheduled = params.cadence === "once" ? ready && !locked : isRebalance(dateIndex, params.cadence);
    if (ready && scheduled) {
      const want = trendSignal(port, dateIndex, params);
      if (want !== invested && nav > 0) {
        const cost = params.commissionChf + (nav * params.slippageBps) / 10000;
        nav = Math.max(0, nav - cost);
        costs += cost;
        invested = want;
        flips += 1;
      }
      if (params.cadence === "once") locked = true;
    }
    out.push(nav);
  }
  return { nav: out, costs, orders: flips, daysIn, sessions: portRets.length };
}

function sourceLabel(source, proxy) {
  if (source === "smtc") return "Residual extracted from the portfolio path";
  if (source === "global_equities") return "FTSE All-World CHF series (VWCE.DE)";
  if (source === "nasdaq100") return "Nasdaq-100 CHF series (^NDX)";
  if (source === "sp500") return "S&P 500 CHF series (^GSPC)";
  if (proxy === "sp500") return "Proxy · S&P 500 (^GSPC). No own history in the file.";
  if (proxy === "blend") return "Proxy · 50/50 Nasdaq-100 and S&P 500. No own history in the file.";
  return "Proxy · Nasdaq-100 (^NDX). No own history in the file.";
}

function pack(id, label, dates, curve, benchmarks, buyHold) {
  const metrics = computeMetrics(dates, curve);
  const alpha = {};
  const versus = { buy_hold: buyHold, ...benchmarks };
  for (const [key, series] of Object.entries(versus)) {
    if (key !== "buy_hold" && id === "buy_hold") {
      alpha[key] = alphaBeta(curve, series);
      continue;
    }
    if (pathsMatch(curve, series)) {
      alpha[key] = { beta: 1, alpha_ann_pct: 0, excess_total_return_pct: 0, observations: curve.length - 1 };
    } else {
      alpha[key] = alphaBeta(curve, series);
    }
  }
  return { id, label, curve, metrics, alpha };
}

export function runLab(dashboard, raw = {}) {
  const pf = dashboard?.pro_forma_trailing;
  const port = pf?.tradable_chf;
  const dates = pf?.dates;
  const bench = pf?.benchmarks_chf;
  if (!dates || !port || dates.length < 2 || port.length !== dates.length) {
    return { error: "The simulated payload has no pro-forma backcast to run." };
  }
  if (!bench) return { error: "Benchmark CHF series are missing from the pro-forma backcast." };
  for (const key of BENCH_KEYS) {
    if (!bench[key] || bench[key].length !== port.length) {
      return { error: "A benchmark series does not match the pro-forma length." };
    }
  }
  if (port.some((value) => !Number.isFinite(value))) {
    return { error: "The pro-forma path contains a non-numeric value." };
  }

  const params = {
    capPct: clamp(raw.capPct, 0, 100, 15),
    cadence: ["daily", "weekly", "monthly", "quarterly", "once"].includes(raw.cadence) ? raw.cadence : "monthly",
    commissionChf: clamp(raw.commissionChf, 0, 10000, 2),
    slippageBps: clamp(raw.slippageBps, 0, 1000, 5),
    minOrderChf: clamp(raw.minOrderChf, 0, 1e9, 250),
    sma: Math.round(clamp(raw.sma, 2, 120, 20)),
    volWindow: Math.round(clamp(raw.volWindow, 2, 120, 20)),
    maxVolPct: clamp(raw.maxVolPct, 1, 400, 80),
    proxy: raw.proxy === "sp500" || raw.proxy === "blend" ? raw.proxy : "nasdaq",
  };

  const symbols = tradableSymbols(dashboard.positions);
  if (!symbols.length) return { error: "No tradable simulated holdings to weight." };

  const portRets = dailyReturns(port);
  const benchRets = {
    sp500: dailyReturns(bench.sp500),
    global_equities: dailyReturns(bench.global_equities),
    nasdaq100: dailyReturns(bench.nasdaq100),
    smi: dailyReturns(bench.smi),
  };
  const { wS, rRest, rSmtc } = decompose(portRets, benchRets, symbols, params);
  const rProxy = portRets.map((_, i) => proxyAt(i, params, benchRets));

  const buyHold = port.slice();
  const cap = params.capPct / 100;
  const wStar = Math.min(wS, cap);
  const wExtra = Math.max(0, wS - wStar);
  const wCore = Math.max(0, 1 - wS);
  const origin = port[0];
  const shiftChf = wExtra * origin;

  let trimRun;
  let trimApplied = false;
  if (wExtra * origin >= params.minOrderChf && wExtra > 1e-8) {
    const opened = rebalanceToWeights(
      [wS * origin, 0, wCore * origin],
      [wStar, wExtra, wCore],
      params,
      false,
    );
    trimApplied = !opened.skipped && opened.orders > 0;
    if (trimApplied) {
      const followed = simulateSleeves(opened.values, [wStar, wExtra, wCore], [rSmtc, benchRets.global_equities, rRest], params);
      trimRun = {
        nav: followed.nav,
        costs: opened.cost + followed.costs,
        orders: opened.orders + followed.orders,
        skipped: followed.skipped,
      };
    }
  }
  if (!trimRun) {
    trimRun = { nav: buyHold.slice(), costs: 0, orders: 0, skipped: 0 };
  }

  const equalWeights = symbols.map(() => 1 / symbols.length);
  const equalOpen = rebalanceToWeights(symbols.map((s) => s.weight * origin), equalWeights, params, false);
  const rateRows = symbols.map((s) => (s.source === "proxy" ? rProxy : s.source === "smtc" ? rSmtc : benchRets[s.source]));
  const equalFollow = simulateSleeves(equalOpen.values, equalWeights, rateRows, params);
  const equalRun = {
    nav: equalFollow.nav,
    costs: equalOpen.cost + equalFollow.costs,
    orders: equalOpen.orders + equalFollow.orders,
    skipped: equalFollow.skipped + (equalOpen.skipped ? 1 : 0),
  };

  const trendRun = simulateTrend(port, portRets, params);

  const curves = {
    buy_hold: pack("buy_hold", "Buy & Hold", dates, buyHold, bench, buyHold),
    trim: pack("trim", "SMTC trim → global ETFs", dates, trimRun.nav, bench, buyHold),
    equal: pack("equal", "Equal-weight rebalance", dates, equalRun.nav, bench, buyHold),
    trend: pack("trend", "Trend / volatility filter", dates, trendRun.nav, bench, buyHold),
  };

  const proxyNames = { nasdaq: "Nasdaq-100", sp500: "S&P 500", blend: "50/50 Nasdaq-100 and S&P 500" };

  return {
    error: null,
    dates,
    origin,
    benchmarks: bench,
    params,
    curves,
    costs: {
      buy_hold: 0,
      trim: trimRun.costs,
      equal: equalRun.costs,
      trend: trendRun.costs,
    },
    orders: {
      buy_hold: 0,
      trim: trimRun.orders,
      equal: equalRun.orders,
      trend: trendRun.orders,
    },
    meta: {
      start: dates[0],
      end: dates[dates.length - 1],
      sessions: dates.length,
      wSmtc: wS,
      cap,
      shiftChf,
      trimApplied,
      trimSkippedRebalances: trimRun.skipped,
      equalSkippedRebalances: equalRun.skipped,
      trendDaysIn: trendRun.daysIn,
      trendSessions: trendRun.sessions,
      equalApplied: !equalOpen.skipped,
      proxyLabel: proxyNames[params.proxy],
      proxyCount: symbols.filter((s) => s.source === "proxy").length,
      symbolCount: symbols.length,
      note: pf.note || "",
      mapping: symbols.map((s) => ({
        symbol: s.symbol,
        name: s.name,
        sector: s.sector,
        weightPct: s.weight * 100,
        source: s.source,
        sourceLabel: sourceLabel(s.source, params.proxy),
      })),
    },
  };
}
