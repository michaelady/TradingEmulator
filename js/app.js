import {
  csvCell,
  downloadBlob,
  formatDate,
  formatNumber,
  formatPct,
  formatPp,
  formatPrice,
  formatShares,
  formatSigned,
  formatTimestamp,
  toneClass,
} from "./format.js";
import { clear, el, replace } from "./dom.js";
import { runLab } from "./strategies.js";
import {
  bookPalette,
  currentTheme,
  doughnutConfig,
  installChartDefaults,
  lineConfig,
  mountChart,
  sectorPalette,
  SERIES_COLORS,
} from "./charts.js";
import { drawAltChart, paintAlternatives, syncAltToggles } from "./alternatives.js";

const TABS = ["overview", "portfolio", "trades", "lab", "alts"];
const BOOK_ORDER = ["Degiro", "ETFs", "Semtech", "True Wealth 3a"];
const SERIES = [
  { key: "strategy", label: "Simulated book" },
  { key: "buy_hold", label: "Buy & Hold", dash: [5, 4] },
  { key: "sp500", label: "S&P 500 (^GSPC)" },
  { key: "global_equities", label: "FTSE All-World (VWCE.DE)" },
  { key: "nasdaq100", label: "Nasdaq-100 (^NDX)" },
  { key: "smi", label: "SMI (^SSMI)" },
];
const ALPHA_KEYS = [
  ["buy_hold", "Buy & Hold"],
  ["sp500", "S&P 500"],
  ["global_equities", "FTSE All-World"],
  ["nasdaq100", "Nasdaq-100"],
  ["smi", "SMI"],
];

const state = {
  data: null,
  tz: "Europe/Zurich",
  tab: "overview",
  curveMode: "proforma",
  curveUnit: "chf",
  seriesOn: {
    strategy: true,
    buy_hold: true,
    sp500: true,
    global_equities: true,
    nasdaq100: true,
    smi: true,
  },
  book: "all",
  query: "",
  sortKey: "market_value_chf",
  sortDir: "desc",
  showLockedAlloc: false,
  trades: [],
  lab: null,
  labDefaults: null,
  labResult: null,
  altBuilt: null,
  altVisible: null,
  altUnit: "chf",
  charts: {},
  allocSig: "",
};

function guardrailsEnabled(data = state.data) {
  const summary = data?.config_summary || {};
  if (typeof summary.guardrails_enabled === "boolean") return summary.guardrails_enabled;
  if (typeof summary.risk?.guardrails_enabled === "boolean") return summary.risk.guardrails_enabled;
  return true;
}

function compactSpan(start, end) {
  const a = formatDate(start);
  const b = formatDate(end);
  if (a.slice(-4) === b.slice(-4)) return `${a.replace(/ \d{4}$/, "")}–${b}`;
  return `${a} – ${b}`;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function numberOr(raw, fallback) {
  if (raw === "" || raw == null) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function setSeg(id, value) {
  const root = document.getElementById(id);
  if (!root) return;
  for (const button of root.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", button.dataset.value === value ? "true" : "false");
  }
}

function bookMeta(name) {
  return state.data?.config_summary?.books?.[name] || {};
}

function bookNames(data) {
  const found = new Set(
    [
      ...Object.keys(data.totals?.by_book || {}),
      ...Object.keys(data.config_summary?.books || {}),
      ...(data.positions || []).map((position) => position.book),
    ].filter(Boolean),
  );
  const ordered = BOOK_ORDER.filter((name) => found.has(name));
  for (const name of found) if (!ordered.includes(name)) ordered.push(name);
  return ordered;
}

function bookSnapshot(data, name) {
  const row = data.totals?.by_book?.[name];
  if (row) return row;
  const positions = (data.positions || []).filter((position) => position.book === name);
  const tradable = positions.filter((position) => position.tradable).reduce((sum, position) => sum + (num(position.market_value_chf) || 0), 0);
  const locked = positions.filter((position) => !position.tradable).reduce((sum, position) => sum + (num(position.market_value_chf) || 0), 0);
  return { tradable_chf: tradable, locked_chf: locked, cash_chf: 0, total_chf: tradable + locked };
}

function limitsOf(data) {
  const risk = data.config_summary?.risk || {};
  return {
    position: num(risk.max_position_pct_of_tradable_nav) ?? 15,
    sector: num(risk.max_sector_pct_of_tradable_nav) ?? 35,
    book: num(risk.max_book_pct_of_tradable_nav) ?? 60,
    minOrder: num(risk.min_order_chf) ?? 250,
    rule: risk.concentration_rule || "",
  };
}

function buildConcentration(data) {
  const positions = (data.positions || []).filter((position) => position?.tradable);
  const declared = num(data.totals?.tradable_nav_chf ?? data.totals?.tradable_chf);
  const tradable = declared && declared > 0
    ? declared
    : positions.reduce((sum, position) => sum + (num(position.market_value_chf) || 0), 0);
  const limits = limitsOf(data);
  const aggregate = (keyFn) => {
    const map = new Map();
    for (const position of positions) {
      const key = keyFn(position) || "Unclassified";
      map.set(key, (map.get(key) || 0) + (num(position.market_value_chf) || 0));
    }
    return [...map.entries()].map(([name, value]) => ({ name, value }));
  };
  const decorate = (rows, limit, kind) => rows.map((row) => {
    const pct = tradable > 0 ? (row.value / tradable) * 100 : 0;
    let status = "ok";
    if (pct > limit + 1e-6) status = "breach";
    else if (pct >= limit - 5) status = "near";
    return { ...row, pct, limit, status, kind, util: limit > 0 ? pct / limit : 0 };
  });
  const names = decorate(aggregate((position) => position.symbol), limits.position, "Single position");
  const sectors = decorate(aggregate((position) => position.sector), limits.sector, "Sector");
  const books = decorate(aggregate((position) => position.book), limits.book, "Book");
  const rank = { breach: 0, near: 1, ok: 2 };
  const all = [...names, ...sectors, ...books].sort((a, b) => rank[a.status] - rank[b.status] || b.util - a.util);
  const locked = (data.positions || []).filter((position) => position.locked || position.lot_type === "unvested_rsu");
  return { tradable, limits, names, sectors, books, all, locked };
}

function insufficient(block) {
  if (!block) return true;
  if (block.status === "insufficient_data") return true;
  return (block.observations || 0) < 2;
}

function perfBlock() {
  const data = state.data;
  if (state.curveMode === "live") return data.metrics?.strategy_tradable || {};
  return data.pro_forma_trailing?.metrics?.starting_portfolio_tradable || {};
}

function kpiMoney(label, value, sub) {
  return el("article", { class: "kpi" }, [
    el("p", { class: "eyebrow", text: "SIMULATED · SNAPSHOT" }),
    el("h3", { text: label }),
    el("p", { class: "value" }, [
      el("span", { class: "ccy", text: "CHF" }),
      document.createTextNode(` ${formatNumber(value, 2)}`),
    ]),
    el("p", { class: "sub", text: sub }),
  ]);
}

function kpiPerf(label, valueText, sub, tone, title) {
  const mode = state.curveMode === "live" ? "SIMULATED · LIVE" : "SIMULATED · PRO-FORMA";
  return el("article", { class: "kpi", title }, [
    el("p", { class: "eyebrow", text: mode }),
    el("h3", { text: label }),
    el("p", { class: `value ${tone || "flat"}`, text: valueText }),
    el("p", { class: "sub", text: sub }),
  ]);
}

function renderHeader() {
  const data = state.data;
  state.tz = data.timezone || "Europe/Zurich";
  const updated = document.getElementById("updated");
  updated.textContent = `Last updated ${formatTimestamp(data.generated_at, state.tz)} · as of ${formatDate(data.as_of)}`;
  updated.classList.add("last-updated");
  const fx = data.fx_rates_to_chf || {};
  const usd = num(fx.USD?.rate);
  const eur = num(fx.EUR?.rate);
  const fxNode = document.getElementById("fx");
  const asof = fx.USD?.date || fx.EUR?.date;
  fxNode.textContent = `USD/CHF ${usd == null ? "—" : formatNumber(usd, 4)} · EUR/CHF ${eur == null ? "—" : formatNumber(eur, 4)}${asof ? ` · ${formatDate(asof)}` : ""}`;
  fxNode.title = `1 USD = ${usd == null ? "—" : formatNumber(usd, 4)} CHF. 1 EUR = ${eur == null ? "—" : formatNumber(eur, 4)} CHF. Simulated marks.`;
  const parts = [data.disclaimer || "Simulation only. All figures are simulated."];
  if (data.simulated !== true) parts.unshift("This payload is not flagged simulated. Treat every figure as paper output anyway.");
  if (data.base_currency && data.base_currency !== "CHF") parts.push(`Payload base currency is ${data.base_currency}.`);
  document.getElementById("disclaimer").textContent = parts.join(" ");
  const on = guardrailsEnabled(data);
  const chip = document.getElementById("guardrail-chip");
  chip.textContent = on ? "Guardrails on" : "Guardrails off";
  chip.className = on ? "pill ok" : "pill off";
  chip.title = on
    ? "Simulated position, sector, and book caps are enforced."
    : "Simulated — Emulation Only. Risk guardrails are disabled. Locked unvested RSUs and the True Wealth 3a read-only book still apply.";
}

function renderMoney() {
  const totals = state.data.totals || {};
  const navNote = totals.tradable_nav_chf == null
    ? "Holdings, cash, and locked RSUs"
    : `Includes cash · tradable NAV CHF ${formatNumber(totals.tradable_nav_chf, 2)}`;
  replace(document.getElementById("kpi-money"), [
    kpiMoney("Simulated tradable", totals.tradable_chf, "Vested holdings the simulator can paper-trade"),
    kpiMoney("Cash", totals.cash_chf, "Simulated cash across books"),
    kpiMoney("Locked RSUs", totals.locked_chf, "Unvested SMTC · not tradable"),
    kpiMoney("Total simulated", totals.total_nav_chf, navNote),
  ]);
}

function renderPerf() {
  const block = perfBlock();
  const thin = insufficient(block);
  const span = block.start && block.end ? compactSpan(block.start, block.end) : "Simulated window";
  const sub = thin ? `${block.observations || 0} session · not a track record` : span;
  const pct = (value, digits, opts) => (thin || value == null ? "—" : formatPct(value, digits, opts));
  const signed = (value, digits) => (thin || value == null ? "—" : formatSigned(value, digits));
  replace(document.getElementById("kpi-perf"), [
    kpiPerf("Total return", thin ? (block.total_return_pct == null ? "—" : formatPct(block.total_return_pct, 2)) : formatPct(block.total_return_pct, 2), sub, thin ? "flat" : toneClass(block.total_return_pct), "End value divided by start value, minus one. Simulated."),
    kpiPerf("CAGR", pct(block.cagr_pct, 2), thin ? sub : "365.25-day year", thin ? "flat" : toneClass(block.cagr_pct), "Annualized with a 365.25-day year over the calendar span. Simulated."),
    kpiPerf("Max drawdown", pct(block.max_drawdown_pct, 2), thin ? sub : "Peak to trough", thin ? "flat" : toneClass(block.max_drawdown_pct), "Largest peak-to-trough decline of the simulated CHF path."),
    kpiPerf("Sharpe ratio", signed(block.sharpe, 3), thin ? sub : "rf 0 · √252", thin ? "flat" : toneClass(block.sharpe), "Mean daily simple return divided by its sample standard deviation, times √252. Risk-free rate 0."),
    kpiPerf("Volatility", pct(block.volatility_ann_pct, 2, { sign: false }), thin ? sub : "Annualized daily σ", "flat", "Sample standard deviation of daily simple returns, times √252."),
    kpiPerf("Win rate", pct(block.positive_day_rate_pct, 1, { sign: false }), thin ? sub : "Share of up-days", "flat", "Sessions with a positive simulated daily CHF return. Not a closed-trade win rate."),
  ]);
}

function renderModeNote() {
  const data = state.data;
  const note = document.getElementById("mode-note");
  note.className = "callout";
  if (state.curveMode === "live") {
    const block = data.metrics?.strategy_tradable || {};
    note.textContent = `LIVE SIMULATED BOOK. Inception ${formatDate(data.inception_date)}, marked sessions: ${block.observations ?? data.equity_curve?.length ?? 0}. With one session, CAGR, drawdown, Sharpe, volatility, and win rate are not a track record. The file's total return is ${formatPct(block.total_return_pct, 2)} because the path has not moved. Still paper trading, CHF only.`;
    return;
  }
  const pf = data.pro_forma_trailing;
  const total = pf?.metrics?.starting_portfolio_total;
  const extra = total?.total_return_pct == null ? "" : ` Including locked RSUs, the static total return is ${formatPct(total.total_return_pct, 2)}.`;
  note.textContent = `PRO-FORMA BACKCAST. ${pf?.note || "Static holdings, not a trade log."} The chart and the performance cards use the tradable path from ${formatDate(pf?.start)} to ${formatDate(pf?.end)}.${extra} Every figure is still simulated paper data in CHF.`;
}

function renderRiskStrip() {
  const host = document.getElementById("risk-strip");
  clear(host);
  if (!guardrailsEnabled()) {
    const rule = state.data.config_summary?.risk?.concentration_rule || "Risk guardrails are disabled.";
    host.append(el("div", { class: "callout" }, [
      el("p", { class: "eyebrow", text: "GUARDRAILS · SETTINGS" }),
      el("p", {}, [
        el("strong", { text: "Guardrails off. " }),
        "Simulated — Emulation Only. Position, sector, book, order-size, turnover, stop-loss, and drawdown caps are not applied, so this book is not marked with limit breaches.",
      ]),
      el("p", { text: rule }),
      el("p", { text: "Locked unvested RSUs stay locked. True Wealth 3a stays a read-only book." }),
      el("button", { type: "button", class: "text-btn", "data-open-portfolio": "true", text: "Open holdings" }),
    ]));
    return;
  }
  const concentration = buildConcentration(state.data);
  const breaches = concentration.all.filter((row) => row.status === "breach");
  const nears = concentration.all.filter((row) => row.status === "near");
  const callout = el("div", { class: breaches.length ? "callout danger" : "callout" });
  const phrase = (row) => {
    const cap = row.kind === "Single position" ? "single-position cap" : row.kind === "Sector" ? "sector cap" : "book cap";
    return `${row.name} ${formatPct(row.pct, 1, { sign: false })} vs ${formatPct(row.limit, 0, { sign: false })} ${cap}`;
  };
  let text = "No simulated limit breaches on the tradable book.";
  if (breaches.length) text = `SIMULATED limit breaches on the tradable book: ${breaches.map(phrase).join("; ")}.`;
  if (nears.length) text += ` Near the cap: ${nears.map(phrase).join("; ")}.`;
  text += " Locked RSUs are excluded from these tradable limits.";
  callout.append(
    el("p", { text }),
    el("button", { type: "button", class: "text-btn", "data-open-portfolio": "true", text: "Open holdings and gauges" }),
  );
  host.append(callout);
}

function alphaCell(alpha, { reference = false } = {}) {
    if (reference) return el("td", { text: "—", title: "The simulated book is the series being compared." });
  if (!alpha || alpha.alpha_ann_pct == null) return el("td", { text: "—" });
  const title = `beta ${alpha.beta == null ? "—" : formatNumber(alpha.beta, 2)} · excess total return ${formatPp(alpha.excess_total_return_pct)} pp · simulated`;
  return el("td", { title, class: toneClass(alpha.alpha_ann_pct) }, [
    el("div", { class: "num", text: formatPp(alpha.alpha_ann_pct) }),
    el("div", { class: "subnum", text: `excess ${formatPp(alpha.excess_total_return_pct)} pp` }),
  ]);
}

function metricCells(block) {
  const thin = insufficient(block);
  const ret = block?.total_return_pct;
  const dd = block?.max_drawdown_pct;
  return [
    el("td", { class: thin ? "flat" : toneClass(ret), text: ret == null ? "—" : formatPct(ret, 2) }),
    el("td", { class: dd == null ? "flat" : toneClass(dd), text: dd == null ? "—" : formatPct(dd, 2) }),
  ];
}

function renderBenchmarkTable() {
  const data = state.data;
  const live = state.curveMode === "live";
  const metrics = live ? data.metrics || {} : data.pro_forma_trailing?.metrics || {};
  const alpha = live ? data.metrics?.alpha_vs || {} : data.pro_forma_trailing?.alpha_vs || {};
  const book = live ? metrics.strategy_tradable : metrics.starting_portfolio_tradable;
  const buyHold = live ? metrics.buy_and_hold_tradable : metrics.starting_portfolio_tradable;
  const body = document.getElementById("bench-body");
  clear(body);
  const add = (label, block, alphaRow, reference = false) => {
    body.append(el("tr", {}, [
      el("td", { class: "left", text: label }),
      ...metricCells(block || {}),
      alphaCell(alphaRow, { reference }),
    ]));
  };
  add("Simulated book", book, null, true);
  const buyAlpha = live ? alpha.buy_and_hold : (insufficient(book) ? null : { alpha_ann_pct: 0, excess_total_return_pct: 0, beta: 1 });
  add("Buy & Hold", buyHold, buyAlpha, false);
  const benches = [
    ["sp500", "S&P 500 (^GSPC)"],
    ["global_equities", "FTSE All-World (VWCE.DE)"],
    ["nasdaq100", "Nasdaq-100 (^NDX)"],
    ["smi", "SMI (^SSMI)"],
  ];
  for (const [key, label] of benches) add(label, metrics[key], alpha[key]);
  const total = data.pro_forma_trailing?.metrics?.starting_portfolio_total;
  const lockedLine = !live && total?.total_return_pct != null
    ? ` Including locked RSUs, the static pro-forma total return is ${formatPct(total.total_return_pct, 2)} and is kept out of this table so the benchmarks stay comparable.`
    : "";
  document.getElementById("bench-note").textContent = live
    ? "SIMULATED. Live alpha is blank because one session cannot support a beta. Return of 0.00% is the file's one-point result, not a flat track record. Benchmarks are in CHF."
    : `SIMULATED. Alpha is the annualized Jensen alpha of the tradable book versus that series (daily simple returns, risk-free rate 0, ×252). The second line is excess total return. Benchmarks are rebased to the tradable starting NAV in CHF.${lockedLine}`;
}

function curveBundle() {
  const data = state.data;
  if (state.curveMode === "proforma") {
    const pf = data.pro_forma_trailing;
    if (!pf?.dates?.length) return null;
    return {
      labels: pf.dates.slice(),
      series: {
        strategy: pf.tradable_chf || [],
        buy_hold: (pf.tradable_chf || []).slice(),
        sp500: pf.benchmarks_chf?.sp500 || [],
        global_equities: pf.benchmarks_chf?.global_equities || [],
        nasdaq100: pf.benchmarks_chf?.nasdaq100 || [],
        smi: pf.benchmarks_chf?.smi || [],
      },
    };
  }
  const rows = Array.isArray(data.equity_curve) ? data.equity_curve : [];
  return {
    labels: rows.map((row) => row.date),
    series: {
      strategy: rows.map((row) => row.strategy_tradable_chf),
      buy_hold: rows.map((row) => row.buy_and_hold_chf),
      sp500: rows.map((row) => row.sp500),
      global_equities: rows.map((row) => row.global_equities),
      nasdaq100: rows.map((row) => row.nasdaq100),
      smi: rows.map((row) => row.smi),
    },
  };
}

function toPct(values) {
  const base = num(values?.[0]);
  if (base == null || base === 0) return (values || []).map(() => null);
  return values.map((value) => (num(value) == null ? null : (value / base - 1) * 100));
}

function pathsMatch(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return false;
  return a.every((value, index) => Math.abs(Number(value) - Number(b[index])) < 0.05);
}

function putChart(key, canvas, config) {
  if (typeof Chart !== "function") return null;
  state.charts[key] = mountChart(state.charts[key], canvas, config);
  requestAnimationFrame(() => state.charts[key]?.resize());
  return state.charts[key];
}

function refreshEquityChart() {
  const box = document.getElementById("equity-box");
  const empty = document.getElementById("equity-empty");
  const bundle = curveBundle();
  const colors = SERIES_COLORS[currentTheme()];
  const active = SERIES.filter((series) => state.seriesOn[series.key] && bundle?.series?.[series.key]?.length);
  const title = document.getElementById("chart-title");
  const unitLabel = state.curveUnit === "pct" ? "% return" : "CHF";
  const modeLabel = state.curveMode === "live" ? "Live book" : "Pro-forma backcast";
  title.textContent = `Simulated equity curve · ${modeLabel} · ${unitLabel}`;
  if (!bundle || !active.length || typeof Chart !== "function") {
    box.hidden = true;
    empty.hidden = false;
    empty.textContent = typeof Chart !== "function"
      ? "Chart library failed to load from ./vendor/chart.umd.min.js."
      : !bundle
        ? "This simulated payload has no curve for the selected history."
        : "No simulated series is selected.";
    if (state.charts.equity) {
      state.charts.equity.destroy();
      delete state.charts.equity;
    }
    return;
  }
  box.hidden = false;
  empty.hidden = true;
  const datasets = active.map((series) => ({
    label: series.label,
    data: state.curveUnit === "pct" ? toPct(bundle.series[series.key]) : bundle.series[series.key],
    color: colors[series.key] || colors.strategy,
    dash: series.dash || [],
    width: series.key === "strategy" ? 2.5 : 1.75,
  }));
  putChart("equity", document.getElementById("equity-chart"), lineConfig({
    labels: bundle.labels,
    datasets,
    unit: state.curveUnit,
    animate: true,
  }));
  const canvas = document.getElementById("equity-chart");
  const last = bundle.series.strategy?.[bundle.series.strategy.length - 1];
  canvas.setAttribute("aria-label", `Simulated ${modeLabel} equity curve in ${unitLabel}. Latest simulated book ${formatNumber(last, 0)} CHF.`);
  const overlap = pathsMatch(bundle.series.strategy, bundle.series.buy_hold);
  const overlapText = overlap ? " Simulated book and Buy & Hold overlap on this window." : "";
  document.getElementById("chart-caption").textContent = state.curveMode === "proforma"
    ? `SIMULATED. Pro-forma tradable path versus CHF benchmarks rebased to the same start. Percent mode rebases each line to its own first point.${overlapText}`
    : `SIMULATED. Live equity_curve. A single session is a point, not a path.${overlapText}`;
}

function syncSortHeaders() {
  for (const th of document.querySelectorAll("#holdings-table th")) {
    const button = th.querySelector("[data-sort]");
    if (!button) continue;
    const on = button.dataset.sort === state.sortKey;
    th.setAttribute("aria-sort", on ? (state.sortDir === "asc" ? "ascending" : "descending") : "none");
  }
}

function sortValue(position, key) {
  if (key === "symbol" || key === "book" || key === "currency") return position[key] || "";
  if (key === "weight") {
    const raw = position.tradable ? position.weight_of_tradable_pct : position.weight_of_total_pct;
    return num(raw);
  }
  return num(position[key]);
}

function renderHoldings() {
  const positions = state.data.positions || [];
  const query = state.query.trim().toLowerCase();
  let rows = positions.filter((position) => {
    if (state.book !== "all" && position.book !== state.book) return false;
    if (!query) return true;
    const hay = [position.symbol, position.name, position.book, position.sector, position.currency, position.id].join(" ").toLowerCase();
    return hay.includes(query);
  });
  const dir = state.sortDir === "asc" ? 1 : -1;
  rows = rows.slice().sort((a, b) => {
    const va = sortValue(a, state.sortKey);
    const vb = sortValue(b, state.sortKey);
    if (typeof va === "string" || typeof vb === "string") return String(va).localeCompare(String(vb)) * dir;
    const na = va == null ? -Infinity : va;
    const nb = vb == null ? -Infinity : vb;
    if (na === nb) return String(a.symbol).localeCompare(String(b.symbol));
    return (na - nb) * dir;
  });
  const body = document.getElementById("holdings-body");
  clear(body);
  for (const position of rows) {
    const meta = bookMeta(position.book);
    const locked = position.locked || position.lot_type === "unvested_rsu";
    const readOnly = meta.trading_enabled === false;
    const badges = [];
    if (position.lot_type === "unvested_rsu" || (locked && position.symbol === "SMTC")) {
      badges.push(el("span", { class: "pill lock", title: position.lot_type || "locked", text: "LOCKED RSU" }));
    } else if (locked) {
      badges.push(el("span", { class: "pill lock", title: position.lot_type || "locked", text: "LOCKED" }));
    }
    if (readOnly) badges.push(el("span", { class: "pill ro", title: meta.note || "Trading disabled in the simulator", text: "READ-ONLY BOOK" }));
    const weightMain = position.tradable ? position.weight_of_tradable_pct : position.weight_of_total_pct;
    const weightSub = position.tradable ? "of tradable" : "of total · locked";
    const bits = [position.name, position.sector].filter(Boolean);
    if (position.id && position.id !== position.symbol) bits.push(position.id);
    body.append(el("tr", { class: [locked ? "row-locked" : "", readOnly ? "row-readonly" : ""].filter(Boolean).join(" ") }, [
      el("td", { class: "left sticky" }, [
        el("div", { class: "name", text: position.symbol || "—" }),
        el("div", { class: "subnum", text: bits.join(" · ") }),
      ]),
      el("td", { class: "left", text: position.book || "—" }),
      el("td", { class: "num", text: formatShares(position.shares) }),
      el("td", { class: "num", title: `${position.last_price ?? "—"} ${position.currency || ""} · ${formatDate(position.last_price_date)} · simulated`, text: formatPrice(position.last_price) }),
      el("td", { text: position.currency || "—" }),
      el("td", { class: "num", text: formatNumber(position.market_value_chf, 2) }),
      el("td", { title: position.tradable ? "Share of tradable simulated NAV" : "Share of total simulated NAV. Excluded from tradable weight." }, [
        el("div", { class: "num", text: formatPct(weightMain, 2, { sign: false }) }),
        el("div", { class: "subnum", text: weightSub }),
      ]),
      el("td", { class: "num", title: `Cost basis method: ${position.cost_basis_method || "unspecified"} · simulated`, text: formatNumber(position.cost_basis_chf, 2) }),
      el("td", { title: "Simulated unrealized P&L versus the stored cost basis." }, [
        el("div", { class: `num ${toneClass(position.unrealized_chf)}`, text: formatSigned(position.unrealized_chf, 2) }),
        el("div", { class: `subnum ${toneClass(position.unrealized_pct)}`, text: formatPct(position.unrealized_pct, 2) }),
      ]),
      el("td", { class: "left" }, [el("div", { class: "flags" }, badges.length ? badges : [el("span", { class: "subnum", text: "Tradable" })])]),
    ]));
  }
  document.getElementById("holdings-empty").hidden = rows.length !== 0;
  document.getElementById("holdings-count").textContent = `${rows.length} of ${positions.length} simulated holdings`;
  syncSortHeaders();
  for (const button of document.querySelectorAll("#book-filters .chip, #book-cards .book-card")) {
    button.setAttribute("aria-pressed", button.dataset.book === state.book ? "true" : "false");
  }
}

function renderBooks() {
  const data = state.data;
  const names = bookNames(data);
  const filters = document.getElementById("book-filters");
  clear(filters);
  const chip = (id, label) => el("button", {
    type: "button",
    class: "chip",
    "data-book": id,
    "aria-pressed": state.book === id ? "true" : "false",
    text: label,
  });
  filters.append(chip("all", "All books"));
  for (const name of names) filters.append(chip(name, name));

  const cards = document.getElementById("book-cards");
  clear(cards);
  for (const name of names) {
    const snap = bookSnapshot(data, name);
    const meta = bookMeta(name);
    const kids = [
      el("span", { class: "eyebrow", text: "SIMULATED BOOK" }),
      el("strong", { text: name }),
      el("span", { text: `CHF ${formatNumber(snap.tradable_chf, 2)} tradable` }),
    ];
    if ((num(snap.locked_chf) || 0) > 0) kids.push(el("span", { class: "muted", text: `CHF ${formatNumber(snap.locked_chf, 2)} locked` }));
    if ((num(snap.cash_chf) || 0) > 0) kids.push(el("span", { class: "muted", text: `CHF ${formatNumber(snap.cash_chf, 2)} cash` }));
    if (meta.trading_enabled === false) kids.push(el("span", { class: "pill ro", text: "READ-ONLY BOOK" }));
    cards.append(el("button", {
      type: "button",
      class: "book-card",
      "data-book": name,
      "aria-pressed": state.book === name ? "true" : "false",
      title: meta.note || name,
    }, kids));
  }
  renderHoldings();
}

function renderGauge(row, kicker) {
  if (!row) return null;
  const scale = Math.max(row.pct, row.limit, 1) * 1.08;
  const fill = Math.min(100, (row.pct / scale) * 100);
  const mark = Math.min(100, (row.limit / scale) * 100);
  const gap = row.limit - row.pct;
  const detail = row.status === "breach"
    ? `Over the ${formatPct(row.limit, 0, { sign: false })} cap by ${formatPct(Math.abs(gap), 1, { sign: false })}`
    : `${formatPct(Math.abs(gap), 1, { sign: false })} of headroom under the ${formatPct(row.limit, 0, { sign: false })} cap`;
  const track = el("div", { class: "gauge-track" });
  const fillEl = el("div", { class: `gauge-fill ${row.status}` });
  fillEl.style.width = `${fill}%`;
  const limit = el("div", { class: "gauge-limit", title: `Limit ${formatPct(row.limit, 0, { sign: false })}` });
  limit.style.left = `${mark}%`;
  track.append(fillEl, limit);
  return el("article", { class: "card" }, [
    el("p", { class: "eyebrow", text: "SIMULATED LIMIT" }),
    el("div", { class: "gauge-top" }, [
      el("h3", { text: kicker }),
      el("strong", { class: `num ${row.status === "ok" ? "pos" : "neg"}`, text: formatPct(row.pct, 1, { sign: false }) }),
    ]),
    track,
    el("p", { class: "sub", text: detail }),
  ]);
}

function renderLimits() {
  const panel = document.getElementById("guardrail-panel");
  const gauges = document.getElementById("gauges");
  const wrap = document.getElementById("limit-wrap");
  const summary = document.querySelector("#rule-details summary");
  if (!guardrailsEnabled()) {
    const concentration = buildConcentration(state.data);
    const lockedValue = concentration.locked.reduce((sum, position) => sum + (num(position.market_value_chf) || 0), 0);
    const total = num(state.data.totals?.total_nav_chf);
    const lockedPct = total ? (lockedValue / total) * 100 : null;
    const rule = state.data.config_summary?.risk?.concentration_rule || "Risk guardrails are disabled.";
    clear(panel);
    panel.append(el("div", { class: "callout" }, [
      el("p", { class: "eyebrow", text: "GUARDRAILS · SETTINGS" }),
      el("p", {}, [
        el("strong", { text: "Guardrails off. " }),
        "Simulated — Emulation Only. Concentration is not tested against a cap.",
      ]),
    ]));
    gauges.hidden = true;
    wrap.hidden = true;
    clear(gauges);
    document.getElementById("limit-note").textContent = lockedValue > 0
      ? `SIMULATED. Locked unvested SMTC RSUs are CHF ${formatNumber(lockedValue, 2)}${lockedPct == null ? "" : ` (${formatPct(lockedPct, 1, { sign: false })} of total simulated NAV)`} and stay locked. True Wealth 3a remains read-only. Those constraints are not risk-limit breaches.`
      : "SIMULATED. Guardrails are off. Locked lots and read-only books still apply.";
    if (summary) summary.textContent = "Guardrails setting";
    document.getElementById("rule-text").textContent = rule;
    return;
  }
  clear(panel);
  gauges.hidden = false;
  wrap.hidden = false;
  if (summary) summary.textContent = "Simulator concentration rule";
  const concentration = buildConcentration(state.data);
  const smtc = concentration.names.find((row) => row.name === "SMTC") || concentration.names[0];
  const semis = concentration.sectors.find((row) => /semiconductor/i.test(row.name)) || concentration.sectors[0];
  const tightestBook = concentration.books.slice().sort((a, b) => b.util - a.util)[0];
  replace(document.getElementById("gauges"), [
    renderGauge(smtc, smtc ? `Vested ${smtc.name} · single position` : "Single position"),
    renderGauge(semis, semis ? `${semis.name} · sector` : "Sector"),
    renderGauge(tightestBook, tightestBook ? `${tightestBook.name} · book` : "Book"),
  ].filter(Boolean));
  const lockedValue = concentration.locked.reduce((sum, position) => sum + (num(position.market_value_chf) || 0), 0);
  const total = num(state.data.totals?.total_nav_chf);
  const lockedPct = total ? (lockedValue / total) * 100 : null;
  document.getElementById("limit-note").textContent = lockedValue > 0
    ? `SIMULATED. Gauges use tradable NAV only. Locked SMTC RSUs are CHF ${formatNumber(lockedValue, 2)}${lockedPct == null ? "" : ` (${formatPct(lockedPct, 1, { sign: false })} of total simulated NAV)`} and do not count toward the 15% / 35% / book caps.`
    : "SIMULATED. Gauges use tradable NAV. The marker on each bar is the limit.";
  const body = document.getElementById("limit-body");
  clear(body);
  for (const row of concentration.all) {
    const label = row.status === "breach" ? "Breach" : row.status === "near" ? "Near limit" : "Within";
    body.append(el("tr", {}, [
      el("td", { class: "left", text: row.kind }),
      el("td", { class: "left", text: row.name }),
      el("td", { class: "num", text: formatPct(row.pct, 2, { sign: false }) }),
      el("td", { class: "num", text: formatPct(row.limit, 0, { sign: false }) }),
      el("td", { class: "num", text: `${formatNumber(row.util, 2)}×` }),
      el("td", { class: "left" }, [el("span", { class: `pill ${row.status}`, text: label })]),
    ]));
  }
  document.getElementById("rule-text").textContent = concentration.limits.rule
    ? `Simulator rule: ${concentration.limits.rule}`
    : "The payload does not include a concentration rule.";
}

function legendList(host, labels, values, colors) {
  const total = values.reduce((sum, value) => sum + value, 0);
  clear(host);
  labels.forEach((label, index) => {
    const pct = total > 0 ? (values[index] / total) * 100 : 0;
    const swatch = el("span", { class: "swatch" });
    swatch.style.background = colors[index];
    host.append(el("li", {}, [
      swatch,
      el("span", { text: label }),
      el("span", { class: "num", text: `${formatNumber(values[index], 0)} · ${formatPct(pct, 1, { sign: false })}` }),
    ]));
  });
}

function allocationSlices() {
  const data = state.data;
  const theme = currentTheme();
  const books = bookPalette(theme);
  const sectors = sectorPalette(theme);
  const bookLabels = [];
  const bookValues = [];
  const bookColors = [];
  for (const name of bookNames(data)) {
    const value = (data.positions || [])
      .filter((position) => position.book === name && position.tradable)
      .reduce((sum, position) => sum + (num(position.market_value_chf) || 0), 0);
    if (value <= 0) continue;
    bookLabels.push(name);
    bookValues.push(value);
    bookColors.push(books[name] || "#8ee0c2");
  }
  const sectorMap = new Map();
  for (const position of data.positions || []) {
    if (!position.tradable) continue;
    const key = position.sector || "Unclassified";
    sectorMap.set(key, (sectorMap.get(key) || 0) + (num(position.market_value_chf) || 0));
  }
  const sectorRows = [...sectorMap.entries()].sort((a, b) => b[1] - a[1]);
  const sectorLabels = sectorRows.map((row) => row[0]);
  const sectorValues = sectorRows.map((row) => row[1]);
  const sectorColors = sectorLabels.map((_, index) => sectors[index % sectors.length]);
  if (state.showLockedAlloc) {
    const locked = (data.positions || [])
      .filter((position) => position.locked || position.lot_type === "unvested_rsu")
      .reduce((sum, position) => sum + (num(position.market_value_chf) || 0), 0);
    if (locked > 0) {
      bookLabels.push("Locked RSU");
      bookValues.push(locked);
      bookColors.push(books["Locked RSU"]);
      sectorLabels.push("Locked RSU (SMTC)");
      sectorValues.push(locked);
      sectorColors.push(books["Locked RSU"]);
    }
  }
  return {
    bookLabels, bookValues, bookColors, sectorLabels, sectorValues, sectorColors,
  };
}

function refreshAllocCharts() {
  if (typeof Chart !== "function") return;
  const slices = allocationSlices();
  const sig = `${currentTheme()}|${state.showLockedAlloc}|${slices.bookLabels.join(",")}|${slices.bookValues.join(",")}|${slices.sectorLabels.join(",")}`;
  if (sig === state.allocSig && state.charts.book && state.charts.sector) {
    state.charts.book.resize();
    state.charts.sector.resize();
    return;
  }
  state.allocSig = sig;
  putChart("book", document.getElementById("book-chart"), doughnutConfig({
    labels: slices.bookLabels,
    values: slices.bookValues,
    colors: slices.bookColors,
  }));
  putChart("sector", document.getElementById("sector-chart"), doughnutConfig({
    labels: slices.sectorLabels,
    values: slices.sectorValues,
    colors: slices.sectorColors,
  }));
  legendList(document.getElementById("book-legend"), slices.bookLabels, slices.bookValues, slices.bookColors);
  legendList(document.getElementById("sector-legend"), slices.sectorLabels, slices.sectorValues, slices.sectorColors);
  document.getElementById("alloc-note").textContent = state.showLockedAlloc
    ? "SIMULATED. Locked RSUs are their own slice and stay outside the tradable risk limits. Percents are of the plotted total."
    : "SIMULATED. Tradable book only. Locked RSUs are omitted so the pies match the risk limits. Percents are of plotted tradable NAV.";
}

function pick(obj, keys) {
  for (const key of keys) {
    if (obj[key] != null && obj[key] !== "") return obj[key];
  }
  return null;
}

function normalizeTrade(raw) {
  const side = String(pick(raw, ["side", "action", "direction"]) || "").toLowerCase();
  return {
    id: pick(raw, ["id", "trade_id"]) || "",
    timestamp: pick(raw, ["timestamp", "time", "ts", "filled_at", "datetime", "date"]),
    book: pick(raw, ["book", "book_name"]) || "—",
    symbol: pick(raw, ["symbol", "ticker"]) || "—",
    side,
    quantity: num(pick(raw, ["quantity", "qty", "shares", "size"])),
    fill_price: num(pick(raw, ["fill_price", "price", "fill"])),
    currency: pick(raw, ["currency", "ccy"]) || "—",
    fx_rate: num(pick(raw, ["fx_rate_to_chf", "fx_rate", "fx", "fx_to_chf"])),
    gross_chf: num(pick(raw, ["gross_chf", "gross"])),
    fees_chf: num(pick(raw, ["fees_chf", "fees", "commission_chf", "fee_chf"])),
    net_chf: num(pick(raw, ["net_cash_chf", "net_chf", "net"])),
    realized_pnl_chf: num(pick(raw, ["realized_pnl_chf", "realized_pnl", "pnl_chf"])),
    slippage_bps: num(pick(raw, ["slippage_bps", "slippage"])),
    strategy: pick(raw, ["strategy", "strategy_id"]) || "",
    rationale: pick(raw, ["rationale", "reason", "note", "comment"]) || "",
  };
}

function tradeTime(trade) {
  const parsed = Date.parse(trade?.timestamp || "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

function filteredTrades() {
  const book = document.getElementById("trade-book").value;
  const strategy = document.getElementById("trade-strategy").value;
  const symbol = document.getElementById("trade-symbol").value;
  const side = document.getElementById("trade-side").value;
  const query = document.getElementById("trade-search").value.trim().toLowerCase();
  return state.trades.filter((trade) => {
    if (book !== "all" && trade.book !== book) return false;
    if (strategy !== "all" && (trade.strategy || "") !== strategy) return false;
    if (symbol !== "all" && trade.symbol !== symbol) return false;
    if (side !== "all" && trade.side !== side) return false;
    if (!query) return true;
    return [trade.id, trade.timestamp, trade.book, trade.symbol, trade.side, trade.strategy, trade.rationale].join(" ").toLowerCase().includes(query);
  }).sort((a, b) => tradeTime(b) - tradeTime(a) || String(b.id || "").localeCompare(String(a.id || "")));
}

function renderTrades() {
  const rows = filteredTrades();
  const body = document.getElementById("trades-body");
  clear(body);
  for (const trade of rows) {
    const when = trade.timestamp ? formatTimestamp(trade.timestamp, state.tz) : "—";
    const side = el("td", { class: "left" });
    if (trade.side === "buy" || trade.side === "sell") {
      side.append(el("span", { class: `pill ${trade.side}`, text: trade.side }));
    } else {
      side.textContent = trade.side || "—";
    }
    const whenCell = el("td", { class: "left" }, [
      el("div", { class: "num", text: when === "Invalid Date" ? String(trade.timestamp || "—") : when }),
      trade.id ? el("div", { class: "subnum", text: trade.id }) : null,
    ]);
    const priceText = trade.fill_price == null ? "—" : `${formatNumber(trade.fill_price, 4)} ${trade.currency && trade.currency !== "—" ? trade.currency : ""}`.trim();
    body.append(el("tr", {}, [
      whenCell,
      el("td", { class: "left", text: trade.book }),
      el("td", { class: "left", text: trade.symbol }),
      side,
      el("td", { class: "num", text: formatShares(trade.quantity) }),
      el("td", { class: "num", text: priceText }),
      el("td", { class: "num", text: trade.fx_rate == null ? "—" : formatNumber(trade.fx_rate, 6) }),
      el("td", { class: "num", text: formatNumber(trade.gross_chf, 2) }),
      el("td", { class: "num", text: formatNumber(trade.fees_chf, 2) }),
      el("td", { class: "num", text: formatNumber(trade.net_chf, 2) }),
      el("td", { class: `num ${toneClass(trade.realized_pnl_chf)}`, text: formatSigned(trade.realized_pnl_chf, 2) }),
      el("td", { class: "left", text: trade.strategy || "—" }),
      el("td", { class: "left wrap", text: trade.rationale || "—" }),
    ]));
  }
  const noneAtAll = state.trades.length === 0;
  document.getElementById("trades-empty").hidden = !noneAtAll;
  document.getElementById("trades-none").hidden = noneAtAll || rows.length !== 0;
  document.getElementById("trades-wrap").hidden = rows.length === 0;
  document.getElementById("trade-count").textContent = noneAtAll
    ? "0 simulated trades"
    : `${rows.length} of ${state.trades.length} simulated trades`;
}

function fillTradeFilters() {
  const books = new Set(bookNames(state.data));
  const symbols = new Set();
  const strategies = new Set();
  for (const trade of state.trades) {
    if (trade.book && trade.book !== "—") books.add(trade.book);
    if (trade.symbol && trade.symbol !== "—") symbols.add(trade.symbol);
    if (trade.strategy) strategies.add(trade.strategy);
  }
  const fill = (id, values, allLabel) => {
    const select = document.getElementById(id);
    const current = select.value || "all";
    clear(select);
    select.append(el("option", { value: "all", text: allLabel }));
    for (const value of values) select.append(el("option", { value, text: value }));
    if ([...select.options].some((option) => option.value === current)) select.value = current;
  };
  fill("trade-book", [...books], "All books");
  fill("trade-strategy", [...strategies].sort(), "All strategies");
  fill("trade-symbol", [...symbols].sort(), "All symbols");
}

function exportTrades(kind) {
  const rows = filteredTrades();
  if (kind === "csv") {
    const header = ["id", "timestamp", "book", "symbol", "side", "quantity", "fill_price", "currency", "fx_rate", "gross_chf", "fees_chf", "net_chf", "realized_pnl_chf", "strategy", "rationale"];
    const lines = [header.join(",")];
    for (const trade of rows) {
      lines.push(header.map((key) => csvCell(trade[key] ?? "")).join(","));
    }
    downloadBlob("simulated-trades.csv", `\uFEFF${lines.join("\n")}\n`, "text/csv;charset=utf-8");
    return;
  }
  const payload = {
    simulated: true,
    base_currency: "CHF",
    timezone: state.tz,
    disclaimer: state.data.disclaimer || "Simulation only.",
    count: rows.length,
    trades: rows,
  };
  downloadBlob("simulated-trades.json", `${JSON.stringify(payload, null, 2)}\n`, "application/json");
}

function defaultLab() {
  const risk = state.data.config_summary?.risk || {};
  const costs = state.data.config_summary?.costs || {};
  const profile = costs.profiles?.[costs.default_book_profile] || {};
  return {
    capPct: guardrailsEnabled() ? (num(risk.max_position_pct_of_tradable_nav) ?? 15) : 15,
    cadence: "monthly",
    commissionChf: num(profile.commission_fixed_chf) ?? 2,
    slippageBps: num(costs.slippage_bps?.default) ?? 5,
    minOrderChf: num(risk.min_order_chf) ?? 250,
    sma: 20,
    volWindow: 20,
    maxVolPct: 80,
    proxy: "nasdaq",
    show: { buy_hold: true, trim: true, equal: true, trend: true },
    bench: { sp500: false, global_equities: false, nasdaq100: false, smi: false },
    unit: "chf",
  };
}

function writeLabInputs() {
  const lab = state.lab;
  document.getElementById("cap-range").value = lab.capPct;
  document.getElementById("cap-num").value = lab.capPct;
  document.getElementById("cap-range").setAttribute("aria-valuenow", String(lab.capPct));
  document.getElementById("cadence").value = lab.cadence;
  document.getElementById("commission").value = lab.commissionChf;
  document.getElementById("slippage").value = lab.slippageBps;
  document.getElementById("sma").value = lab.sma;
  document.getElementById("vol-window").value = lab.volWindow;
  document.getElementById("max-vol").value = lab.maxVolPct;
  document.getElementById("proxy").value = lab.proxy;
  for (const box of document.querySelectorAll("[data-strategy]")) box.checked = !!lab.show[box.dataset.strategy];
  for (const box of document.querySelectorAll("[data-bench]")) box.checked = !!lab.bench[box.dataset.bench];
  setSeg("lab-unit", lab.unit);
  document.getElementById("min-order-note").textContent = `Minimum simulated order CHF ${formatNumber(lab.minOrderChf, 0)}. Rebalance legs smaller than that are skipped.`;
  const capHint = document.getElementById("cap-hint");
  if (capHint) {
    capHint.textContent = guardrailsEnabled()
      ? "Percent of tradable NAV. Default is the simulator's single-position limit."
      : "Illustration only. Guardrails are off, so this cap is not a live limit.";
  }
}

function pullLabFromDom() {
  const lab = state.lab;
  const range = document.getElementById("cap-range");
  const cap = document.getElementById("cap-num");
  lab.capPct = numberOr(cap.value, lab.capPct);
  range.value = lab.capPct;
  range.setAttribute("aria-valuenow", String(lab.capPct));
  lab.cadence = document.getElementById("cadence").value;
  lab.commissionChf = numberOr(document.getElementById("commission").value, lab.commissionChf);
  lab.slippageBps = numberOr(document.getElementById("slippage").value, lab.slippageBps);
  lab.sma = numberOr(document.getElementById("sma").value, lab.sma);
  lab.volWindow = numberOr(document.getElementById("vol-window").value, lab.volWindow);
  lab.maxVolPct = numberOr(document.getElementById("max-vol").value, lab.maxVolPct);
  lab.proxy = document.getElementById("proxy").value;
  for (const box of document.querySelectorAll("[data-strategy]")) lab.show[box.dataset.strategy] = box.checked;
  for (const box of document.querySelectorAll("[data-bench]")) lab.bench[box.dataset.bench] = box.checked;
}

function selectedStrategies() {
  return ["buy_hold", "trim", "equal", "trend"].filter((id) => state.lab.show[id]);
}

function paintLab(result) {
  const lead = document.getElementById("lab-lead");
  if (result.error) {
    lead.textContent = result.error;
    clear(document.getElementById("lab-metrics"));
    clear(document.getElementById("lab-alpha"));
    clear(document.getElementById("lab-notes"));
    document.getElementById("lab-caption").textContent = "SIMULATED. The illustration could not run on this payload.";
    return;
  }
  const meta = result.meta;
  lead.textContent = [
    "In-browser illustration on the pro-forma backcast. Not a brokerage backtest and not the live trade log.",
    "Buy & Hold replays the engine CHF path. The trend filter uses that same path and can sit in simulated cash earning 0.",
    "SMTC trim and equal-weight need a daily return per symbol. This file stores the portfolio and four benchmarks, so names without a series use the proxy you pick and SMTC is the residual that makes those weights add up.",
    "Latest tradable weights are applied across the whole window. Costs are commission per leg plus slippage on the gross traded notional. FX conversion and whole-share rounding are not applied.",
    meta.note || "",
  ].filter(Boolean).join(" ");

  const metricsBody = document.getElementById("lab-metrics");
  const alphaBody = document.getElementById("lab-alpha");
  clear(metricsBody);
  clear(alphaBody);
  const chosen = selectedStrategies();
  for (const id of chosen) {
    const row = result.curves[id];
    const m = row.metrics;
    metricsBody.append(el("tr", {}, [
      el("td", { class: "left", text: row.label }),
      el("td", { class: "num", text: formatNumber(row.curve[row.curve.length - 1], 2) }),
      el("td", { class: `num ${toneClass(m.total_return_pct)}`, text: formatPct(m.total_return_pct, 2) }),
      el("td", { class: `num ${toneClass(m.max_drawdown_pct)}`, text: formatPct(m.max_drawdown_pct, 2) }),
      el("td", { class: `num ${toneClass(m.sharpe)}`, text: formatSigned(m.sharpe, 3) }),
      el("td", { class: "num", text: formatPct(m.volatility_ann_pct, 2, { sign: false }) }),
      el("td", { class: "num", text: formatNumber(result.costs[id], 2) }),
    ]));
    alphaBody.append(el("tr", {}, [
      el("td", { class: "left", text: row.label }),
      ...ALPHA_KEYS.map(([key]) => alphaCell(row.alpha[key])),
    ]));
  }
  if (!chosen.length) {
    metricsBody.append(el("tr", {}, [el("td", { class: "left", colspan: "7", text: "Select a strategy. The table stays empty until one is on." })]));
  }

  const notes = [];
  notes.push(`Window ${formatDate(meta.start)} – ${formatDate(meta.end)} · ${meta.sessions} simulated sessions · starting tradable NAV CHF ${formatNumber(result.origin, 0)}.`);
  if (meta.trimApplied) {
    notes.push(`SMTC trim: vested weight ${formatPct(meta.wSmtc * 100, 1, { sign: false })} cut to ${formatPct(meta.cap * 100, 1, { sign: false })}. About CHF ${formatNumber(meta.shiftChf, 0)} is shifted into the FTSE All-World path at the open. Simulated costs CHF ${formatNumber(result.costs.trim, 2)} across ${result.orders.trim} legs.`);
  } else {
    notes.push(`SMTC trim does not trade. Vested weight is ${formatPct(meta.wSmtc * 100, 1, { sign: false })} and the cap is ${formatPct(state.lab.capPct, 1, { sign: false })}. A shift under the CHF ${formatNumber(state.lab.minOrderChf, 0)} minimum order is skipped, so this path matches Buy & Hold.`);
  }
  notes.push(`Equal-weight gives each of ${meta.symbolCount} symbols the same start. ${meta.proxyCount} use the ${meta.proxyLabel} proxy. Simulated costs CHF ${formatNumber(result.costs.equal, 2)}.`);
  notes.push(`Trend filter is invested on ${meta.trendDaysIn} of ${meta.trendSessions} sessions, with ${result.orders.trend} simulated switches and CHF ${formatNumber(result.costs.trend, 2)} of costs. The signal is read from the static-holdings path and applied on the next session.`);
  replace(document.getElementById("lab-notes"), notes.map((text) => el("li", { text })));

  const details = document.getElementById("lab-mapping");
  const open = details.open;
  clear(details);
  details.append(el("summary", { text: `Symbol return sources · ${meta.proxyCount} of ${meta.symbolCount} use a proxy` }));
  const wrap = el("div", { class: "table-wrap" });
  const table = el("table");
  table.append(el("thead", {}, [el("tr", {}, [
    el("th", { class: "left", scope: "col", text: "Symbol" }),
    el("th", { class: "left", scope: "col", text: "Name" }),
    el("th", { scope: "col", text: "Weight" }),
    el("th", { class: "left", scope: "col", text: "Return source" }),
  ])]));
  const tbody = el("tbody");
  for (const row of meta.mapping) {
    tbody.append(el("tr", {}, [
      el("td", { class: "left", text: row.symbol }),
      el("td", { class: "left", text: row.name }),
      el("td", { class: "num", text: formatPct(row.weightPct, 2, { sign: false }) }),
      el("td", { class: "left wrap", text: row.sourceLabel }),
    ]));
  }
  table.append(tbody);
  wrap.append(table);
  details.append(el("p", { class: "note", text: "SIMULATED model. The residual is an attribution identity on the latest weights, not a stored SMTC price history." }));
  details.append(wrap);
  details.open = open;
  document.getElementById("lab-caption").textContent = `SIMULATED CHF curves from ${formatDate(meta.start)} to ${formatDate(meta.end)}. Percent mode is versus the pro-forma starting tradable NAV, before strategy costs, so commissions show up as a gap.`;
}

function drawLabChart() {
  const result = state.labResult;
  const box = document.getElementById("lab-box");
  const empty = document.getElementById("lab-empty");
  if (!result || result.error || typeof Chart !== "function") {
    box.hidden = true;
    empty.hidden = false;
    empty.textContent = result?.error || "Chart library failed to load from ./vendor/chart.umd.min.js.";
    return;
  }
  const colors = SERIES_COLORS[currentTheme()];
  const datasets = [];
  for (const id of selectedStrategies()) {
    const curve = result.curves[id];
    const data = state.lab.unit === "pct"
      ? curve.curve.map((value) => (value / result.origin - 1) * 100)
      : curve.curve;
    datasets.push({
      label: curve.label,
      data,
      color: colors[id],
      dash: id === "buy_hold" ? [5, 4] : [],
      width: id === "trim" ? 2.5 : 2,
    });
  }
  const benchLabels = {
    sp500: "S&P 500 (^GSPC)",
    global_equities: "FTSE All-World (VWCE.DE)",
    nasdaq100: "Nasdaq-100 (^NDX)",
    smi: "SMI (^SSMI)",
  };
  for (const key of Object.keys(benchLabels)) {
    if (!state.lab.bench[key]) continue;
    const series = result.benchmarks[key];
    datasets.push({
      label: benchLabels[key],
      data: state.lab.unit === "pct" ? series.map((value) => (value / result.origin - 1) * 100) : series,
      color: colors[key],
      dash: [3, 3],
      width: 1.5,
    });
  }
  if (!datasets.length) {
    box.hidden = true;
    empty.hidden = false;
    empty.textContent = "Select a strategy to plot the simulated curves.";
    if (state.charts.lab) {
      state.charts.lab.destroy();
      delete state.charts.lab;
    }
    return;
  }
  box.hidden = false;
  empty.hidden = true;
  putChart("lab", document.getElementById("lab-chart"), lineConfig({
    labels: result.dates,
    datasets,
    unit: state.lab.unit,
    animate: false,
  }));
  document.getElementById("lab-chart-title").textContent = state.lab.unit === "pct"
    ? "Simulated strategy curves · % versus starting NAV"
    : "Simulated strategy curves · CHF";
  document.getElementById("lab-chart").setAttribute("aria-label", "Simulated strategy comparison. Paper trading illustration in CHF.");
}

function renderLab() {
  state.labResult = runLab(state.data, state.lab);
  paintLab(state.labResult);
  if (!document.getElementById("panel-lab").hidden) drawLabChart();
}

function renderOverview() {
  setSeg("curve-mode", state.curveMode);
  setSeg("curve-unit", state.curveUnit);
  renderMoney();
  renderPerf();
  renderModeNote();
  renderRiskStrip();
  renderBenchmarkTable();
}

function dropCharts() {
  for (const key of Object.keys(state.charts)) {
    state.charts[key].destroy();
    delete state.charts[key];
  }
  state.allocSig = "";
}

function redrawVisible() {
  if (!state.data) return;
  if (!document.getElementById("panel-overview").hidden) refreshEquityChart();
  if (!document.getElementById("panel-portfolio").hidden) refreshAllocCharts();
  if (!document.getElementById("panel-lab").hidden) drawLabChart();
  if (!document.getElementById("panel-alts").hidden) {
    drawAltChart(state.altBuilt, state.altVisible, state.altUnit, state.charts);
  }
}

function activateTab(id, { push = true } = {}) {
  const next = TABS.includes(id) ? id : "overview";
  state.tab = next;
  for (const tab of TABS) {
    const on = tab === next;
    const button = document.getElementById(`tab-${tab}`);
    const panel = document.getElementById(`panel-${tab}`);
    button.setAttribute("aria-selected", on ? "true" : "false");
    button.tabIndex = on ? 0 : -1;
    panel.hidden = !on;
  }
  if (push && location.hash !== `#${next}`) history.replaceState(null, "", `#${next}`);
  window.scrollTo(0, 0);
  if (!state.data) return;
  requestAnimationFrame(redrawVisible);
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
  try { localStorage.setItem("te-theme", document.documentElement.dataset.theme); } catch { /* private mode */ }
  const button = document.getElementById("theme-toggle");
  const light = document.documentElement.dataset.theme === "light";
  button.textContent = light ? "Dark mode" : "Light mode";
  button.setAttribute("aria-pressed", light ? "true" : "false");
  installChartDefaults();
  dropCharts();
  requestAnimationFrame(redrawVisible);
}

function bind() {
  document.getElementById("theme-toggle").addEventListener("click", () => {
    setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
  });
  const tablist = document.querySelector(".tabs");
  tablist.addEventListener("click", (event) => {
    const button = event.target.closest("[data-tab]");
    if (button) activateTab(button.dataset.tab);
  });
  tablist.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    const index = tabs.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : (index - 1 + tabs.length) % tabs.length;
    tabs[next].focus();
    activateTab(tabs[next].dataset.tab);
  });
  window.addEventListener("hashchange", () => activateTab(location.hash.slice(1), { push: false }));

  document.getElementById("curve-mode").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || !state.data) return;
    state.curveMode = button.dataset.value;
    setSeg("curve-mode", state.curveMode);
    renderPerf();
    renderModeNote();
    renderBenchmarkTable();
    refreshEquityChart();
  });
  document.getElementById("curve-unit").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    state.curveUnit = button.dataset.value;
    setSeg("curve-unit", state.curveUnit);
    refreshEquityChart();
  });
  document.getElementById("series-toggles").addEventListener("change", (event) => {
    const input = event.target.closest("[data-series]");
    if (!input) return;
    state.seriesOn[input.dataset.series] = input.checked;
    refreshEquityChart();
  });
  document.getElementById("risk-strip").addEventListener("click", (event) => {
    if (event.target.closest("[data-open-portfolio]")) activateTab("portfolio");
  });
  document.getElementById("book-filters").addEventListener("click", (event) => {
    const button = event.target.closest("[data-book]");
    if (!button) return;
    state.book = button.dataset.book;
    renderHoldings();
  });
  document.getElementById("book-cards").addEventListener("click", (event) => {
    const button = event.target.closest("[data-book]");
    if (!button) return;
    state.book = button.dataset.book;
    renderHoldings();
  });
  document.getElementById("holding-search").addEventListener("input", (event) => {
    state.query = event.target.value;
    renderHoldings();
  });
  document.getElementById("holdings-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-sort]");
    if (!button) return;
    const key = button.dataset.sort;
    if (state.sortKey === key) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
    else {
      state.sortKey = key;
      state.sortDir = key === "symbol" || key === "book" || key === "currency" ? "asc" : "desc";
    }
    renderHoldings();
  });
  document.getElementById("alloc-locked").addEventListener("change", (event) => {
    state.showLockedAlloc = event.target.checked;
    state.allocSig = "";
    refreshAllocCharts();
  });
  for (const id of ["trade-book", "trade-strategy", "trade-symbol", "trade-side"]) {
    document.getElementById(id).addEventListener("change", renderTrades);
  }
  document.getElementById("trade-search").addEventListener("input", renderTrades);
  document.getElementById("export-csv").addEventListener("click", () => exportTrades("csv"));
  document.getElementById("export-json").addEventListener("click", () => exportTrades("json"));

  const labRoot = document.getElementById("panel-lab");
  labRoot.addEventListener("input", (event) => {
    if (!state.lab) return;
    const range = document.getElementById("cap-range");
    const cap = document.getElementById("cap-num");
    if (event.target === range) cap.value = range.value;
    pullLabFromDom();
    renderLab();
  });
  labRoot.addEventListener("change", (event) => {
    if (!state.lab || event.target === document.getElementById("cap-range")) return;
    pullLabFromDom();
    renderLab();
  });
  document.getElementById("lab-unit").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || !state.lab) return;
    state.lab.unit = button.dataset.value;
    setSeg("lab-unit", state.lab.unit);
    renderLab();
  });
  document.getElementById("alt-toggles").addEventListener("change", (event) => {
    const input = event.target.closest("[data-alt]");
    if (!input || !state.altVisible) return;
    state.altVisible[input.dataset.alt] = input.checked;
    drawAltChart(state.altBuilt, state.altVisible, state.altUnit, state.charts);
  });
  document.getElementById("alt-unit").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    state.altUnit = button.dataset.value;
    setSeg("alt-unit", state.altUnit);
    drawAltChart(state.altBuilt, state.altVisible, state.altUnit, state.charts);
  });
  document.getElementById("lab-reset").addEventListener("click", () => {
    state.lab = structuredClone(state.labDefaults);
    writeLabInputs();
    renderLab();
  });
  for (const input of document.querySelectorAll('input[type="number"]')) {
    input.addEventListener("wheel", () => input.blur(), { passive: true });
  }
}

function syncThemeButton() {
  const light = document.documentElement.dataset.theme === "light";
  const button = document.getElementById("theme-toggle");
  button.textContent = light ? "Dark mode" : "Light mode";
  button.setAttribute("aria-pressed", light ? "true" : "false");
}

async function boot() {
  bind();
  syncThemeButton();
  installChartDefaults();
  try {
    const response = await fetch("./data/dashboard.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data || typeof data !== "object") throw new Error("unexpected payload");
    state.data = data;
    state.trades = (Array.isArray(data.trades) ? data.trades : []).map(normalizeTrade);
    state.curveMode = data.pro_forma_trailing?.dates?.length > 1 ? "proforma" : "live";
    state.labDefaults = defaultLab();
    state.lab = structuredClone(state.labDefaults);
    if (!Number.isFinite(state.lab.commissionChf)) state.lab.commissionChf = 2;
    renderHeader();
    renderOverview();
    renderBooks();
    renderLimits();
    fillTradeFilters();
    renderTrades();
    writeLabInputs();
    renderLab();
    state.altBuilt = paintAlternatives(data);
    state.altVisible = Object.fromEntries((state.altBuilt?.rows || []).map((row) => [row.id, true]));
    syncAltToggles(state.altBuilt, state.altVisible);
    setSeg("alt-unit", state.altUnit);
    document.getElementById("boot").hidden = true;
    document.getElementById("main").hidden = false;
    const hash = location.hash.replace("#", "");
    activateTab(TABS.includes(hash) ? hash : "overview", { push: true });
  } catch (err) {
    document.getElementById("boot").hidden = true;
    const box = document.getElementById("load-error");
    box.hidden = false;
    box.textContent = `Could not load ./data/dashboard.json (${err.message}). Serve this folder over HTTP so the simulated book can load.`;
  }
}

boot();
