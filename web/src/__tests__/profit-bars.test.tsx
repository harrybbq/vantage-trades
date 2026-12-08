/**
 * Gain or loss per day and per week.
 *
 * A top-up is not a gain, a missing day is a gap and never zero, the bars add
 * up to the total at the top of the page, and the index-fund comparison only
 * covers days that have one.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProfitBars } from '../components/panel/ProfitBars';
import { dailyBars, niceStep, summarise, weeklyBars } from '../lib/pnl';
import { setBenchmark } from '../lib/benchmark';
import type { PerformancePoint, PerformanceSeries } from '../lib/api';

afterEach(cleanup);
setBenchmark('World index fund', 'VWRP');

const pt = (date: string, dayPnl: string | null, putIn = '50000', shadow: string | null = null, trades = 0): PerformancePoint => ({
  date, equityMinor: '0', shadowMinor: shadow, putInMinor: putIn, dayPnlMinor: dayPnl, twrPct: 0, benchPct: 0, trades,
});

// The live run's first days: in on Tue 1 Dec, a buy on Thu, no check on Mon 7th.
const fund: PerformanceSeries = {
  id: null, name: 'Whole fund', status: null,
  points: [
    pt('2026-12-01', null, '50000', '50000'),
    pt('2026-12-02', '0', '50000', '50529'),
    pt('2026-12-03', '-121', '50000', '50586', 1),
    pt('2026-12-04', '156', '50000', '50857'),
    pt('2026-12-08', '-329', '50000', '50286'),
  ],
};

describe('bars from the nightly record', () => {
  it('has no bar for the first day, and a gap for a weekday with no check', () => {
    const bars = dailyBars(fund);
    expect(bars.map((b) => [b.key, b.kind])).toEqual([
      ['2026-12-01', 'start'], ['2026-12-02', 'value'], ['2026-12-03', 'value'], ['2026-12-04', 'value'],
      ['2026-12-07', 'gap'], ['2026-12-08', 'value'],
    ]);
    expect(bars.find((b) => b.kind === 'gap')?.pnlMinor).toBeNull();
  });

  it('sets each day beside what the same money in the index fund made', () => {
    const [, d2, d3] = dailyBars(fund);
    expect([d2!.benchMinor, d3!.benchMinor]).toEqual([529n, 57n]);
  });

  it('leaves a top-up out of the index fund figure too', () => {
    const topped: PerformanceSeries = { ...fund, points: [pt('2026-12-01', null, '50000', '50000'), pt('2026-12-02', '100', '60000', '60150')] };
    expect(dailyBars(topped)[1]!.benchMinor).toBe(150n);
  });

  it('adds the move since the last check as a bar marked not yet checked, only before tonight’s check', () => {
    const bars = dailyBars(fund, 30, { minor: -369n, today: '2026-12-09' });
    expect(bars.at(-1)).toMatchObject({ label: 'Latest', pnlMinor: -369n, provisional: true });
    expect(dailyBars(fund, 30, { minor: -369n, today: '2026-12-08' }).some((b) => b.provisional)).toBe(false);
  });

  it('sums weeks Monday to Friday, counting the gap rather than filling it', () => {
    const weeks = weeklyBars(fund);
    expect(weeks.map((w) => [w.label, w.pnlMinor, w.missing, w.days])).toEqual([
      ['w/c 30 Nov', 35n, 0, 3],
      ['w/c 7 Dec', -329n, 1, 1],
    ]);
  });

  it('adds up to the same total as the summary at the top', () => {
    const s = summarise(dailyBars(fund, 30, { minor: -369n, today: '2026-12-09' }));
    expect(s).toMatchObject({ up: 1, down: 3, flat: 1, totalMinor: -663n });
    expect(s.worst?.pnlMinor).toBe(-369n);
  });

  it('picks clean axis steps', () => {
    expect([niceStep(571), niceStep(2400), niceStep(10)]).toEqual([500, 2000, 50]);
  });
});

describe('the chart on screen', () => {
  it('switches between days and weeks, and every figure is in the table too', async () => {
    render(<ProfitBars fund={fund} agents={[]} views={[]} fundToday={null} />);
    expect(screen.getByRole('heading', { name: 'Gain or loss, day by day' })).toBeTruthy();
    expect(screen.getByText(/over 4 days: 1 up, 2 down, 1 level/)).toBeTruthy();
    expect(document.querySelector('.dbd-gapmark')?.textContent).toBe('no check');
    const rows = document.querySelectorAll('.dbd-table tbody tr');
    expect([...rows].map((r) => r.textContent)).toContain('Mon 7 Decno check—');

    await userEvent.click(screen.getByRole('button', { name: 'Weekly' }));
    expect(screen.getByRole('heading', { name: 'Gain or loss, week by week' })).toBeTruthy();
    expect(screen.getByText(/over 2 weeks: 1 up, 1 down/)).toBeTruthy();
  });

  it('shows the full figures for a bar on keyboard focus, not only on hover', async () => {
    render(<ProfitBars fund={fund} agents={[]} views={[]} fundToday={null} />);
    const bar = screen.getByLabelText('Tue 8 Dec: −£3.29');
    bar.focus();
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/−£3\.29Tue 8 DecWorld index fund, same money: −£5\.71/);
  });
});
