import { formatDate, formatNumber, formatPct } from "./format.js";

const FONT = '"JetBrains Mono", "Cascadia Mono", ui-monospace, monospace';

export const SERIES_COLORS = {
  dark: {
    strategy: "#e4ff3a",
    buy_hold: "#d5ddd6",
    trim: "#e4ff3a",
    equal: "#9fd4ff",
    trend: "#ffc14d",
    sp500: "#7ec8ff",
    global_equities: "#d2b4ff",
    nasdaq100: "#ff8ec4",
    smi: "#ffb07a",
  },
  light: {
    strategy: "#3d5c00",
    buy_hold: "#3d4a44",
    trim: "#3d5c00",
    equal: "#0b4f86",
    trend: "#8a4b00",
    sp500: "#0b4f86",
    global_equities: "#5b3d8a",
    nasdaq100: "#9d174d",
    smi: "#9a3412",
  },
};

export function bookPalette(theme) {
  if (theme === "light") {
    return {
      Degiro: "#0b4f86",
      ETFs: "#3d5c00",
      Semtech: "#8a4b00",
      "True Wealth 3a": "#5b3d8a",
      "Locked RSU": "#b42318",
    };
  }
  return {
    Degiro: "#7ec8ff",
    ETFs: "#e4ff3a",
    Semtech: "#ffc14d",
    "True Wealth 3a": "#d2b4ff",
    "Locked RSU": "#ff8d86",
  };
}

export function sectorPalette(theme) {
  return theme === "light"
    ? ["#3d5c00", "#0b4f86", "#8a4b00", "#5b3d8a", "#0c7a3e", "#9d174d", "#0f6e56", "#9a3412", "#3c4a40"]
    : ["#e4ff3a", "#7ec8ff", "#ffc14d", "#d2b4ff", "#7dffa8", "#ff8ec4", "#8ee0c2", "#ffb07a", "#f4f7f2"];
}

export function currentTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function installChartDefaults() {
  if (typeof Chart !== "function") return;
  const theme = currentTheme();
  Chart.defaults.font.family = FONT;
  Chart.defaults.color = cssVar("--muted") || (theme === "light" ? "#3c4a40" : "#b7c4b8");
}

function tipColors() {
  const theme = currentTheme();
  return {
    backgroundColor: theme === "light" ? "#162019" : "#0c100d",
    titleColor: "#f4f7f2",
    bodyColor: "#f4f7f2",
    borderColor: theme === "light" ? "#2c382e" : "#3d5142",
    borderWidth: 1,
    padding: 10,
    boxPadding: 4,
  };
}

export function lineConfig({ labels, datasets, unit, animate, yearTicks = false }) {
  const muted = cssVar("--muted");
  const grid = cssVar("--line");
  const ys = [];
  for (const series of datasets) {
    for (const value of series.data || []) {
      if (Number.isFinite(value)) ys.push(value);
    }
  }
  const yMin = ys.length ? Math.min(...ys) : 0;
  const yMax = ys.length ? Math.max(...ys) : 0;
  const ySpan = yMax - yMin;
  const collapsed = labels.length < 3 || ySpan === 0;
  const yBounds = collapsed
    ? unit === "pct"
      ? { min: Math.min(-1, yMin - 1), max: Math.max(1, yMax + 1) }
      : { min: yMin === 0 ? -1 : yMin * 0.9, max: yMax === 0 ? 1 : yMax * 1.1 }
    : {};
  const compactChf = unit === "chf" && (yBounds.max ?? yMax) - (yBounds.min ?? yMin) > 20000;
  return {
    type: "line",
    data: {
      labels,
      datasets: datasets.map((series) => ({
        label: series.label,
        data: series.data,
        borderColor: series.color,
        backgroundColor: series.color,
        borderWidth: series.width || 2,
        borderDash: series.dash || [],
        pointRadius: labels.length < 3 ? 5 : 0,
        pointHoverRadius: 4,
        pointHitRadius: 8,
        tension: 0,
        spanGaps: true,
        fill: false,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: animate && !reducedMotion() ? { duration: 420 } : false,
      normalized: true,
      interaction: { mode: "index", intersect: false },
      layout: { padding: { left: 4, right: 12, top: 8, bottom: 4 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tipColors(),
          callbacks: {
            title(items) {
              const label = items[0]?.label || "";
              return `${formatDate(label)} · SIMULATED`;
            },
            label(ctx) {
              const y = ctx.parsed.y;
              const shown = unit === "pct" ? formatPct(y, 2) : `CHF ${formatNumber(y, 0)}`;
              return `${ctx.dataset.label}: ${shown}`;
            },
          },
        },
      },
      scales: {
        x: {
          ticks: {
            color: muted,
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: yearTicks ? 8 : labels.length < 3 ? 3 : 7,
            padding: 12,
            font: { family: FONT, size: 11 },
            callback(value) {
              const iso = this.getLabelForValue(value);
              const full = formatDate(iso);
              if (yearTicks) return full.replace(/^\d{1,2} /, "");
              return full.replace(/ \d{4}$/, "");
            },
          },
          grid: { color: grid, drawTicks: false },
          border: { color: grid },
        },
        y: {
          ...yBounds,
          grace: collapsed ? 0 : "8%",
          afterFit(scale) {
            scale.width = Math.max(scale.width, unit === "pct" ? 58 : 52);
          },
          ticks: {
            color: muted,
            maxTicksLimit: 5,
            padding: 8,
            font: { family: FONT, size: 11 },
            callback(value) {
              if (unit === "pct") {
                const digits = Math.abs(value) >= 10 ? 0 : 1;
                return formatPct(value, digits);
              }
              if (!compactChf) return formatNumber(value, 0);
              const abs = Math.abs(value);
              const sign = value < 0 ? "−" : "";
              if (abs >= 1000) return `${sign}${Math.round(abs / 1000)}k`;
              return sign + String(Math.round(abs));
            },
          },
          grid: { color: grid },
          border: { color: grid },
        },
      },
    },
  };
}

export function doughnutConfig({ labels, values, colors }) {
  const surface = cssVar("--bg-raise") || "#171d18";
  return {
    type: "doughnut",
    data: {
      labels,
      datasets: [
        {
          data: values,
          backgroundColor: colors,
          borderColor: surface,
          borderWidth: 2,
          hoverOffset: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "64%",
      animation: reducedMotion() ? false : { duration: 380 },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tipColors(),
          callbacks: {
            title() {
              return "SIMULATED · CHF";
            },
            label(ctx) {
              const rows = ctx.dataset.data.map(Number);
              const total = rows.reduce((sum, value) => sum + value, 0);
              const value = Number(ctx.raw);
              const pct = total > 0 ? (value / total) * 100 : 0;
              return `${ctx.label}: CHF ${formatNumber(value, 0)} (${formatPct(pct, 1, { sign: false })})`;
            },
          },
        },
      },
    },
  };
}

export function mountChart(previous, canvas, config) {
  if (previous) previous.destroy();
  return new Chart(canvas, config);
}
