/** Number, date, and CHF formatting for the simulated book. Swiss grouping, Zurich clock. */

export function formatSigned(value, digits = 2) {
  if (value == null || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  if (n > 0) return "+" + formatNumber(n, digits);
  return formatNumber(n, digits);
}

export function formatNumber(value, digits = 2) {
  if (value == null || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const neg = n < 0;
  const [intRaw, frac] = Math.abs(n).toFixed(digits).split(".");
  const grouped = intRaw.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  return (neg ? "−" : "") + grouped + (frac ? "." + frac : "");
}

export function formatShares(value) {
  if (value == null || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const neg = n < 0;
  const trimmed = Math.abs(n).toFixed(4).replace(/\.?0+$/, "");
  const [intRaw, frac] = trimmed.split(".");
  const grouped = intRaw.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  return (neg ? "−" : "") + grouped + (frac ? "." + frac : "");
}

export function formatPct(value, digits = 2, { sign = true } = {}) {
  if (value == null || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const body = Math.abs(n).toFixed(digits) + "%";
  if (n < 0) return "−" + body;
  if (sign && n > 0) return "+" + body;
  return body;
}

export function formatPp(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const body = Math.abs(n).toFixed(digits);
  if (n < 0) return "−" + body;
  if (n > 0) return "+" + body;
  return body;
}

export function toneClass(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return "flat";
  return n > 0 ? "pos" : "neg";
}

export function formatDate(iso) {
  if (!iso) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (!match) return String(iso);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatTimestamp(iso, timeZone = "Europe/Zurich") {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).format(date);
}

export function formatPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const digits = Math.abs(n) > 0 && Math.abs(n) < 2 ? 4 : 2;
  return formatNumber(n, digits);
}

export function csvCell(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function downloadBlob(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
