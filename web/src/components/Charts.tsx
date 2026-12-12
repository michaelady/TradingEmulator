import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { NavPoint } from '../types';

export interface ChartSeries {
  id: string;
  name: string;
  color: string;
  nav: NavPoint[];
  initial: number;
}

interface Props {
  series: ChartSeries[];
  mode: 'pct' | 'value';
  theme: 'dark' | 'light';
  currency?: string;
}

function axisDate(value: string): string {
  return value.slice(2);
}

export function EquityChart({ series, mode, theme }: Props) {
  const grid = theme === 'dark' ? '#2a3544' : '#d5dee7';
  const tick = theme === 'dark' ? '#93a1b0' : '#5c6c7b';
  const tipBg = theme === 'dark' ? '#141a21' : '#ffffff';
  const tipBorder = theme === 'dark' ? '#2a3544' : '#d5dee7';
  const dates = series[0]?.nav.map((point) => point.date) ?? [];
  const lookup = series.map((item) => ({
    ...item,
    byDate: new Map(item.nav.map((point) => [point.date, point.value])),
  }));
  const data = dates.map((date) => {
    const row: Record<string, string | number> = { date };
    for (const item of lookup) {
      const value = item.byDate.get(date);
      if (value == null || !(item.initial > 0)) continue;
      row[item.id] = mode === 'pct' ? (value / item.initial - 1) * 100 : value;
    }
    return row;
  });

  return (
    <div data-testid="equity-chart" className="h-[320px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={grid} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="date" tickFormatter={axisDate} tick={{ fill: tick, fontSize: 11 }} minTickGap={32} axisLine={false} tickLine={false} />
          <YAxis
            tick={{ fill: tick, fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            width={56}
            tickFormatter={(value: number) => (mode === 'pct' ? `${value.toFixed(0)}%` : compact(value))}
          />
          <Tooltip
            contentStyle={{ background: tipBg, border: `1px solid ${tipBorder}`, borderRadius: 10, fontSize: 12 }}
            labelStyle={{ color: tick }}
            formatter={(value, name) => {
              const n = typeof value === 'number' ? value : Number(value);
              const label = series.find((item) => item.id === name)?.name ?? String(name);
              const text = mode === 'pct' ? `${n >= 0 ? '+' : ''}${n.toFixed(2)}%` : n.toLocaleString('de-CH', { maximumFractionDigits: 0 });
              return [text, label];
            }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {series.map((item) => (
            <Line key={item.id} type="monotone" dataKey={item.id} name={item.name} stroke={item.color} dot={false} strokeWidth={2} isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function DrawdownChart({ series, theme }: { series: ChartSeries[]; theme: 'dark' | 'light' }) {
  const grid = theme === 'dark' ? '#2a3544' : '#d5dee7';
  const tick = theme === 'dark' ? '#93a1b0' : '#5c6c7b';
  const tipBg = theme === 'dark' ? '#141a21' : '#ffffff';
  const tipBorder = theme === 'dark' ? '#2a3544' : '#d5dee7';
  const dates = series[0]?.nav.map((point) => point.date) ?? [];
  const peaks = new Map<string, number>();
  const data = dates.map((date) => {
    const row: Record<string, string | number> = { date };
    for (const item of series) {
      const point = item.nav.find((entry) => entry.date === date);
      if (!point) continue;
      const peak = Math.max(peaks.get(item.id) ?? item.initial, point.value);
      peaks.set(item.id, peak);
      row[item.id] = peak > 0 ? (point.value / peak - 1) * 100 : 0;
    }
    return row;
  });

  return (
    <div data-testid="drawdown-chart" className="h-[240px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={grid} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="date" tickFormatter={axisDate} tick={{ fill: tick, fontSize: 11 }} minTickGap={32} axisLine={false} tickLine={false} />
          <YAxis tick={{ fill: tick, fontSize: 11 }} axisLine={false} tickLine={false} width={56} tickFormatter={(value: number) => `${value.toFixed(0)}%`} />
          <Tooltip
            contentStyle={{ background: tipBg, border: `1px solid ${tipBorder}`, borderRadius: 10, fontSize: 12 }}
            formatter={(value, name) => {
              const n = typeof value === 'number' ? value : Number(value);
              const label = series.find((item) => item.id === name)?.name ?? String(name);
              return [`${n.toFixed(2)}%`, label];
            }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {series.map((item) => (
            <Area key={item.id} type="monotone" dataKey={item.id} name={item.name} stroke={item.color} fill={item.color} fillOpacity={0.16} isAnimationActive={false} />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function compact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(0)}k`;
  return value.toFixed(0);
}
