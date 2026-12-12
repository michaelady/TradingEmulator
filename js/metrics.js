/** Performance math aligned with the emulator engine.

total return: end / start − 1
CAGR: (end / start) ^ (365.25 / calendar days) − 1
volatility: sample stdev of daily simple returns × √252
Sharpe: mean(daily) / sample stdev × √252, risk-free rate 0
max drawdown: worst peak-to-trough on the level series
alpha (ann.): (mean daily − beta × mean benchmark daily) × 252
beta: sample covariance / sample variance
*/

const TRADING_DAYS = 252;

export function mean(values) {
  let sum = 0;
  for (const value of values) sum += value;
  return values.length ? sum / values.length : 0;
}

export function sampleVariance(values) {
  if (values.length < 2) return 0;
  const avg = mean(values);
  let sum = 0;
  for (const value of values) {
    const d = value - avg;
    sum += d * d;
  }
  return sum / (values.length - 1);
}

export function dailyReturns(values) {
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const prev = values[i - 1];
    out.push(prev > 0 && Number.isFinite(values[i]) ? values[i] / prev - 1 : 0);
  }
  return out;
}

export function calendarDays(start, end) {
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(start || "");
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(end || "");
  if (!a || !b) return 0;
  const ms = Date.UTC(+b[1], +b[2] - 1, +b[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3]);
  return Math.round(ms / 86400000);
}

export function maxDrawdown(values) {
  let peak = values[0];
  let worst = 0;
  for (const value of values) {
    if (value > peak) peak = value;
    if (peak > 0) worst = Math.min(worst, value / peak - 1);
  }
  return worst;
}

export function computeMetrics(dates, values) {
  const observations = values?.length || 0;
  const start = dates?.[0] || null;
  const end = dates?.[dates.length - 1] || null;
  if (!values || observations < 2 || !values.every((v) => Number.isFinite(v))) {
    return {
      status: "insufficient_data",
      observations,
      start,
      end,
      total_return_pct: observations === 1 ? 0 : null,
      cagr_pct: null,
      volatility_ann_pct: null,
      sharpe: null,
      max_drawdown_pct: null,
      positive_day_rate_pct: null,
      calendar_days: calendarDays(start, end),
    };
  }
  const rets = dailyReturns(values);
  const total = values[values.length - 1] / values[0] - 1;
  const days = calendarDays(start, end);
  const cagr = days > 0 && values[0] > 0 ? (values[values.length - 1] / values[0]) ** (365.25 / days) - 1 : null;
  const variance = sampleVariance(rets);
  const sd = Math.sqrt(variance);
  const vol = sd * Math.sqrt(TRADING_DAYS);
  const sharpe = sd > 0 ? (mean(rets) / sd) * Math.sqrt(TRADING_DAYS) : null;
  const up = rets.filter((r) => r > 0).length / rets.length;
  return {
    status: "ok",
    observations,
    start,
    end,
    total_return_pct: total * 100,
    cagr_pct: cagr == null ? null : cagr * 100,
    volatility_ann_pct: vol * 100,
    sharpe,
    max_drawdown_pct: maxDrawdown(values) * 100,
    positive_day_rate_pct: up * 100,
    calendar_days: days,
  };
}

export function alphaBeta(strategy, benchmark) {
  const left = dailyReturns(strategy);
  const right = dailyReturns(benchmark);
  const n = Math.min(left.length, right.length);
  if (n < 2) {
    return { beta: null, alpha_ann_pct: null, excess_total_return_pct: null, observations: n };
  }
  const a = left.slice(0, n);
  const b = right.slice(0, n);
  const ma = mean(a);
  const mb = mean(b);
  let cov = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    cov += (a[i] - ma) * (b[i] - mb);
    vb += (b[i] - mb) ** 2;
  }
  cov /= n - 1;
  vb /= n - 1;
  const beta = vb > 0 ? cov / vb : null;
  const alpha = beta == null ? null : (ma - beta * mb) * TRADING_DAYS * 100;
  const excess = (strategy[strategy.length - 1] / strategy[0] - benchmark[benchmark.length - 1] / benchmark[0]) * 100;
  return {
    beta,
    alpha_ann_pct: alpha,
    excess_total_return_pct: excess,
    observations: n,
  };
}

export function pathsMatch(a, b, tolerance = 0.05) {
  if (!a || !b || a.length !== b.length || a.length === 0) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > tolerance) return false;
  }
  return true;
}
