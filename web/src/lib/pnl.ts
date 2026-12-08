/**
 * Gain or loss per day, or per week, for the bar chart.
 *
 * Built from the same nightly record as everything else. A day's figure is
 * the change in value with money put in or taken out removed, so a top-up is
 * never a "good day". A weekday with no check is a gap, never zero, and the
 * first day of a record has nothing to compare with, so it has no bar.
 *
 * Beside each figure: what the same money in the index fund made over the
 * same day, because a gain only means something next to what doing nothing
 * would have made.
 */

import type { PerformanceSeries } from './api';

export interface PnlBar {
  key: string;
  /** Short, for the axis: "8 Dec" or "w/c 1 Dec". */
  label: string;
  /** Full, for the tooltip and table: "Mon 8 Dec" or "Week of 1 Dec". */
  longLabel: string;
  kind: 'value' | 'start' | 'gap';
  pnlMinor: bigint | null;
  /** The same money in the index fund over the same day(s). Null when unknown. */
  benchMinor: bigint | null;
  /** Days with a figure, and weekdays without one, in a weekly bar. */
  days: number;
  missing: number;
  trades: number;
  /** The latest prices, not yet confirmed by a nightly check. */
  provisional?: boolean;
}

/**
 * The move since the last nightly check, at the latest prices.
 *
 * Without it the bars stop at the last check while the total at the top of the
 * page includes today's prices, and the two disagree.
 */
export interface Latest {
  minor: bigint;
  /** Today's date, `YYYY-MM-DD`: the bar is only added when no check has run yet today. */
  today: string;
}

const day = (iso: string) => new Date(`${iso}T12:00:00Z`);
const short = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const long = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** One bar per weekday from the start of the record, the last `max` of them. */
export function dailyBars(series: PerformanceSeries | undefined, max = 30, latest?: Latest): PnlBar[] {
  const pts = series?.points ?? [];
  if (pts.length === 0) return [];
  const byDate = new Map(pts.map((p, i) => [p.date, i]));
  const out: PnlBar[] = [];
  const d = day(pts[0]!.date);
  const last = day(pts[pts.length - 1]!.date);

  while (d <= last) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) {
      const key = d.toISOString().slice(0, 10);
      const i = byDate.get(key);
      const base = { key, label: short(d), longLabel: long(d) };
      if (i === undefined) {
        out.push({ ...base, kind: 'gap', pnlMinor: null, benchMinor: null, days: 0, missing: 1, trades: 0 });
      } else {
        const p = pts[i]!;
        const prev = i > 0 ? pts[i - 1]! : null;
        let bench: bigint | null = null;
        if (prev && p.shadowMinor !== null && prev.shadowMinor !== null) {
          const flow = BigInt(p.putInMinor) - BigInt(prev.putInMinor);
          bench = BigInt(p.shadowMinor) - BigInt(prev.shadowMinor) - flow;
        }
        out.push(
          p.dayPnlMinor === null
            ? { ...base, kind: i === 0 ? 'start' : 'gap', pnlMinor: null, benchMinor: null, days: 0, missing: i === 0 ? 0 : 1, trades: p.trades }
            : { ...base, kind: 'value', pnlMinor: BigInt(p.dayPnlMinor), benchMinor: bench, days: 1, missing: 0, trades: p.trades },
        );
      }
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  const lastKey = pts[pts.length - 1]!.date;
  if (latest && latest.minor !== 0n && lastKey < latest.today) {
    const t = day(latest.today);
    out.push({ key: latest.today, label: 'Latest', longLabel: `Since the last check (${long(t)})`, kind: 'value', pnlMinor: latest.minor, benchMinor: null, days: 1, missing: 0, trades: 0, provisional: true });
  }
  return out.slice(-max);
}

/** Monday of the week a date falls in. */
function monday(key: string): Date {
  const d = day(key);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
}

/** Days summed into weeks, Monday to Friday. A week's gaps are counted, not filled. */
export function weeklyBars(series: PerformanceSeries | undefined, max = 26, latest?: Latest): PnlBar[] {
  const days = dailyBars(series, 10_000, latest);
  const weeks = new Map<string, PnlBar>();
  for (const b of days) {
    const m = monday(b.key);
    const key = m.toISOString().slice(0, 10);
    const w = weeks.get(key) ?? {
      key,
      label: `w/c ${short(m)}`,
      longLabel: `Week of ${short(m)}`,
      kind: 'start' as PnlBar['kind'],
      pnlMinor: null,
      benchMinor: null,
      days: 0,
      missing: 0,
      trades: 0,
    };
    w.trades += b.trades;
    w.missing += b.missing;
    if (b.provisional) w.provisional = true;
    if (b.kind === 'value') {
      w.kind = 'value';
      w.days += 1;
      w.pnlMinor = (w.pnlMinor ?? 0n) + b.pnlMinor!;
      // The comparison is only shown for a week when every day of it is known.
      w.benchMinor = w.days === 1 ? b.benchMinor : w.benchMinor === null || b.benchMinor === null ? null : w.benchMinor + b.benchMinor;
    } else if (b.kind === 'gap' && w.kind !== 'value') {
      w.kind = 'gap';
    }
    weeks.set(key, w);
  }
  return [...weeks.values()].slice(-max);
}

export interface PnlSummary {
  up: number;
  down: number;
  flat: number;
  totalMinor: bigint;
  benchTotalMinor: bigint | null;
  best: PnlBar | null;
  worst: PnlBar | null;
}

export function summarise(bars: readonly PnlBar[]): PnlSummary {
  const values = bars.filter((b) => b.kind === 'value');
  let bench: bigint | null = 0n;
  for (const b of values) bench = bench === null || b.benchMinor === null ? null : bench + b.benchMinor;
  const sorted = [...values].sort((a, b) => (a.pnlMinor! < b.pnlMinor! ? -1 : a.pnlMinor! > b.pnlMinor! ? 1 : 0));
  return {
    up: values.filter((b) => b.pnlMinor! > 0n).length,
    down: values.filter((b) => b.pnlMinor! < 0n).length,
    flat: values.filter((b) => b.pnlMinor! === 0n).length,
    totalMinor: values.reduce((s, b) => s + b.pnlMinor!, 0n),
    benchTotalMinor: values.length === 0 ? null : bench,
    best: sorted.length && sorted[sorted.length - 1]!.pnlMinor! > 0n ? sorted[sorted.length - 1]! : null,
    worst: sorted.length && sorted[0]!.pnlMinor! < 0n ? sorted[0]! : null,
  };
}

/** A clean step for the axis: 1, 2 or 5 times a power of ten, in pence. */
export function niceStep(maxAbsMinor: number, ticks = 2): number {
  const raw = Math.max(maxAbsMinor, 100) / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const m = raw / pow;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * pow;
}
