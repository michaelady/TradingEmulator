import { formatDate, formatNumber, formatPct, formatSigned, toneClass } from "./format.js";
import { clear, el } from "./dom.js";
import { currentTheme, lineConfig, mountChart } from "./charts.js";

const STRATEGY_ORDER = ["S1_momentum_leaders", "S2_leveraged_trend", "S3_breakout_hybrid"];
const BENCH_ORDER = [
  ["sp500", "S&P 500", "^GSPC"],
  ["nasdaq100", "Nasdaq-100", "^NDX"],
  ["smi", "SMI", "^SSMI"],
];

const COLORS = {
  dark: {
    S1_momentum_leaders: "#e4ff3a",
    S2_leveraged_trend: "#9fd4ff",
    S3_breakout_hybrid: "#ffc14d",
    sp500: "#d5ddd6",
    nasdaq100: "#ff8ec4",
    smi: "#ffb07a",
  },
  light: {
    S1_momentum_leaders: "#3d5c00",
    S2_leveraged_trend: "#0b4f86",
    S3_breakout_hybrid: "#8a4b00",
    sp500: "#3d4a44",
    nasdaq100: "#9d174d",
    smi: "#9a3412",
  },
};

function multiple(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `${formatNumber(n, 2)}×`;
}

function holdingsText(positions) {
  if (!positions || (typeof positions === "object" && Object.keys(positions).length === 0)) return "100% simulated cash";
  if (Array.isArray(positions)) {
    return positions.map((row) => [row.symbol, row.shares ?? row.quantity].filter((part) => part != null && part !== "").join(" ")).join(", ") || "100% simulated cash";
  }
  return Object.entries(positions).map(([symbol, value]) => {
    if (value && typeof value === "object") return `${symbol} ${value.shares ?? value.weight ?? ""}`.trim();
    return `${symbol} ${value}`;
  }).join(", ");
}

function targetsText(targets) {
  if (!targets || Object.keys(targets).length === 0) return "100% simulated cash";
  return Object.entries(targets).map(([symbol, weight]) => {
    const n = Number(weight);
    if (Number.isFinite(n) && n <= 1) return `${symbol} ${formatPct(n * 100, 1, { sign: false })}`;
    return `${symbol} ${weight}`;
  }).join(", ");
}

function curveMap(pairs) {
  const map = new Map();
  for (const pair of pairs || []) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    map.set(String(pair[0]), Number(pair[1]));
  }
  return map;
}

export function alternativeSeries(pack) {
  const strategies = pack?.strategies || {};
  const benches = pack?.backtest_benchmarks || {};
  const rows = [];
  for (const id of STRATEGY_ORDER) {
    const strategy = strategies[id];
    if (!strategy) continue;
    rows.push({
      id,
      kind: "strategy",
      label: strategy.short || strategy.label || id,
      full: strategy.label || id,
      metrics: strategy.backtest_metrics || {},
      curve: curveMap(strategy.backtest_equity_curve_monthly),
      dash: [],
    });
  }
  for (const [id, name, ticker] of BENCH_ORDER) {
    const bench = benches[id];
    if (!bench) continue;
    rows.push({
      id,
      kind: "benchmark",
      label: `${name} (${ticker})`,
      full: name,
      metrics: bench.metrics || {},
      curve: curveMap(bench.equity_curve_monthly),
      dash: [5, 4],
    });
  }
  const dates = [...new Set(rows.flatMap((row) => [...row.curve.keys()]))].sort();
  return { rows, dates };
}

function metricRow(row) {
  const m = row.metrics;
  const win = m.monthly_win_rate_pct;
  const vs = row.id === "sp500" ? 1 : m.return_multiple_vs_sp500;
  return el("tr", {}, [
    el("td", { class: "left", title: row.full, text: row.label }),
    el("td", { class: `num ${toneClass(m.total_return_pct)}`, text: formatPct(m.total_return_pct, 2) }),
    el("td", { class: "num", text: vs == null ? "—" : multiple(vs) }),
    el("td", { class: "num", text: multiple(m.wealth_multiple) }),
    el("td", { class: "num", text: formatNumber(m.final_chf, 0) }),
    el("td", { class: `num ${toneClass(m.cagr_pct)}`, text: formatPct(m.cagr_pct, 2) }),
    el("td", { class: `num ${toneClass(m.max_drawdown_pct)}`, text: formatPct(m.max_drawdown_pct, 2) }),
    el("td", { class: `num ${toneClass(m.sharpe)}`, text: formatSigned(m.sharpe, 3) }),
    el("td", { class: "num", text: formatPct(m.volatility_pct, 2, { sign: false }) }),
    el("td", { class: "num", title: "Share of up months in the simulated backtest.", text: formatPct(win, 1, { sign: false }) }),
    el("td", { class: "num", text: m.trade_count == null ? "—" : formatNumber(m.trade_count, 0) }),
  ]);
}

function indicatorCard(symbol, info) {
  const close = Number(info.close);
  const lines = [`Close ${formatNumber(close, 2)}`];
  if (info.sma200 != null) {
    const above = close >= Number(info.sma200);
    lines.push(`200-day ${formatNumber(info.sma200, 2)} · ${above ? "at or above" : "below"}`);
  }
  if (info.sma50 != null) lines.push(`50-day ${formatNumber(info.sma50, 2)}`);
  if (info.vol20_annual != null) lines.push(`20-day vol ${formatPct(Number(info.vol20_annual) * 100, 1, { sign: false })}`);
  return el("article", { class: "kpi" }, [
    el("p", { class: "eyebrow", text: "SIMULATED · LAST CLOSE" }),
    el("h3", { text: symbol }),
    el("p", { class: "sub", text: lines.join(" · ") }),
  ]);
}

function liveCard(id, strategy, pack) {
  const live = strategy.live || {};
  const signal = strategy.next_signal || {};
  const trades = Array.isArray(live.trades) ? live.trades : [];
  const kids = [
    el("p", { class: "eyebrow", text: "SIMULATED · LIVE" }),
    el("h3", { text: strategy.short || id }),
    el("p", { text: live.status || "No live status in the payload." }),
    el("p", { class: "num", text: `NAV CHF ${formatNumber(live.nav_chf, 2)}` }),
    el("p", { class: "sub", text: `Cash CHF ${formatNumber(live.cash_chf, 2)} · ${holdingsText(live.positions)}` }),
    el("p", { class: "sub", text: `Monday target ${formatDate(signal.execute_on || pack.live_start_date)} · ${targetsText(signal.targets)}` }),
    el("p", { text: signal.reason || "No Monday signal in the payload." }),
  ];
  if (trades.length === 0) {
    kids.push(el("p", { class: "sub", text: "No simulated trades logged yet." }));
  } else {
    const list = el("ul", { class: "stack" });
    for (const trade of trades.slice(0, 8)) {
      const when = trade.timestamp || trade.date || trade.time || "";
      const side = trade.side || "";
      const symbol = trade.symbol || "";
      const qty = trade.quantity ?? trade.qty ?? trade.shares ?? "";
      list.append(el("li", { text: [when, side, qty, symbol, trade.rationale || trade.reason || ""].filter(Boolean).join(" · ") }));
    }
    kids.push(list);
  }
  return el("article", { class: "card" }, kids);
}

function sensitivityTable(sensitivity) {
  const head = document.getElementById("alt-sens-head");
  const body = document.getElementById("alt-sens-body");
  clear(head);
  clear(body);
  const columns = sensitivity?.columns || [];
  const labels = {
    variant: "Variant",
    total_return_pct: "Total return",
    return_multiple_vs_sp500: "Return vs S&P",
    ending_wealth_multiple_vs_sp500: "Wealth vs S&P",
    max_drawdown_pct: "Max DD",
    sharpe: "Sharpe",
  };
  head.append(el("tr", {}, columns.map((column, index) => el("th", {
    scope: "col",
    class: index === 0 ? "left" : "",
    text: labels[column] || column,
  }))));
  for (const row of sensitivity?.rows || []) {
    body.append(el("tr", {}, row.map((value, index) => {
      const column = columns[index];
      let text = value == null ? "—" : String(value);
      if (column === "total_return_pct" || column === "max_drawdown_pct") text = formatPct(value, 2);
      else if (column === "return_multiple_vs_sp500" || column === "ending_wealth_multiple_vs_sp500") text = multiple(value);
      else if (column === "sharpe") text = formatSigned(value, 3);
      return el("td", { class: index === 0 ? "left" : `num ${column === "total_return_pct" || column === "max_drawdown_pct" || column === "sharpe" ? toneClass(value) : ""}`, text });
    })));
  }
}

export function paintAlternatives(data) {
  const pack = data?.alternative_strategies;
  const missing = document.getElementById("alt-missing");
  const body = document.getElementById("alt-body");
  if (!pack?.strategies) {
    missing.hidden = false;
    body.hidden = true;
    return null;
  }
  missing.hidden = true;
  body.hidden = false;
  const built = alternativeSeries(pack);
  const period = pack.backtest_period || {};
  const execution = pack.execution || {};
  document.getElementById("alt-lead").textContent = [
    "Simulated — Emulation Only.",
    "Three Degiro-only paper strategies, in CHF, next to the S&P 500, Nasdaq-100, and SMI.",
    `Backtest ${formatDate(period.start)} – ${formatDate(period.end)}, started at CHF ${formatNumber(pack.start_capital_chf, 0)}.`,
    execution.signal_timing ? String(execution.signal_timing) : "",
    pack.live_start_date ? `Live simulation is scheduled from ${formatDate(pack.live_start_date)}.` : "",
  ].filter(Boolean).join(" ");
  document.getElementById("alt-caption").textContent = "SIMULATED. Monthly marks. Percent mode rebases each line to its own first point. Benchmarks are the CHF paths stored with this backtest, not the six-month pro-forma overlay.";
  document.getElementById("alt-live-title").textContent = `Live simulation from ${formatDate(pack.live_start_date)}`;
  document.getElementById("alt-live-note").textContent = pack.live_last_run
    ? `Last simulated run ${pack.live_last_run}.`
    : "No open-hours run yet. Each strategy is still the starting cash balance. Monday targets are the signals stored for the next session.";

  const metrics = document.getElementById("alt-metrics");
  clear(metrics);
  for (const row of built.rows) metrics.append(metricRow(row));

  const indicators = document.getElementById("alt-indicators");
  clear(indicators);
  for (const [symbol, info] of Object.entries(pack.indicators_last_close || {})) {
    indicators.append(indicatorCard(symbol, info || {}));
  }

  const live = document.getElementById("alt-live");
  clear(live);
  for (const id of STRATEGY_ORDER) {
    if (pack.strategies[id]) live.append(liveCard(id, pack.strategies[id], pack));
  }

  const caveats = document.getElementById("alt-caveats");
  clear(caveats);
  for (const item of pack.caveats || []) caveats.append(el("li", { text: item }));
  document.getElementById("alt-sensitivity-note").textContent = pack.sensitivity?.note || "";
  sensitivityTable(pack.sensitivity || {});
  return built;
}

export function drawAltChart(built, visible, unit, charts) {
  const box = document.getElementById("alt-box");
  const empty = document.getElementById("alt-chart-empty");
  if (!built?.dates?.length) {
    box.hidden = true;
    empty.hidden = false;
    return;
  }
  const colors = COLORS[currentTheme()] || COLORS.dark;
  const datasets = [];
  for (const row of built.rows) {
    if (visible && visible[row.id] === false) continue;
    const values = built.dates.map((date) => (row.curve.has(date) ? row.curve.get(date) : null));
    const base = values.find((value) => Number.isFinite(value) && value !== 0);
    datasets.push({
      label: row.label,
      data: unit === "pct"
        ? values.map((value) => (Number.isFinite(value) && base ? (value / base - 1) * 100 : null))
        : values,
      color: colors[row.id] || "#9fd4ff",
      dash: row.dash,
      width: row.kind === "strategy" ? 2.25 : 1.5,
    });
  }
  if (!datasets.length || typeof Chart !== "function") {
    box.hidden = true;
    empty.hidden = false;
    empty.textContent = typeof Chart !== "function"
      ? "Chart library failed to load from ./vendor/chart.umd.min.js."
      : "Select a series to plot the simulated curves.";
    if (charts.alts) {
      charts.alts.destroy();
      delete charts.alts;
    }
    return;
  }
  box.hidden = false;
  empty.hidden = true;
  charts.alts = mountChart(charts.alts, document.getElementById("alt-chart"), lineConfig({
    labels: built.dates,
    datasets,
    unit,
    animate: false,
    yearTicks: true,
  }));
  document.getElementById("alt-chart-title").textContent = unit === "pct"
    ? "Simulated 10-year monthly curves · % return"
    : "Simulated 10-year monthly equity curves · CHF";
}

export function syncAltToggles(built, visible) {
  const host = document.getElementById("alt-toggles");
  clear(host);
  for (const row of built?.rows || []) {
    const box = el("input", { type: "checkbox", "data-alt": row.id });
    box.checked = visible[row.id] !== false;
    host.append(el("label", { class: "check" }, [box, row.label]));
  }
}
