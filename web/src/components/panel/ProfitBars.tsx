/**
 * Gain or loss, day by day or week by week: a bar up for a gain, a bar down
 * for a loss, from one zero line.
 *
 * Every bar is a fact, not a trend, so it is drawn from the first day rather
 * than waiting for eight; the caption says what a few days can and cannot
 * tell you. No line is drawn through the bars, which is what would invite
 * reading a trend into noise.
 *
 * Marks follow the chart guidance: bars at most 24px wide with a rounded end
 * and a square base, a hairline zero line and grid, the extremes and the
 * latest bar labelled, everything else on hover, focus and in the table.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentView, PerformanceSeries } from '../../lib/api';
import { benchLabel } from '../../lib/benchmark';
import { formatSigned } from '../../lib/format';
import { isParked } from '../../lib/glance';
import { dailyBars, niceStep, summarise, weeklyBars } from '../../lib/pnl';

/** Drawn at the width it is shown at, so text stays at its real size on a phone. */
const MIN_W = 300;
const PLOT_H = 170;
const AXIS_H = 26;
const PAD_L = 52;
const PAD_R = 8;
const PAD_T = 18;
const PAD_B = 18;

const signed = (minor: bigint | null) => formatSigned(minor === null ? null : minor.toString());
const tick = (pence: number) => (pence === 0 ? '£0' : `${pence < 0 ? '−' : '+'}£${(Math.abs(pence) / 100).toLocaleString('en-GB', { maximumFractionDigits: 2 })}`);

/** A bar with a 4px rounded data end and a square base on the zero line. */
function barPath(x: number, w: number, y0: number, y1: number): string {
  const h = Math.abs(y1 - y0);
  const r = Math.min(4, h / 2, w / 2);
  if (y1 < y0) {
    // Up from the line: round the top.
    return `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 + r} V${y0} Z`;
  }
  // Down from the line: round the bottom.
  return `M${x},${y0} V${y1 - r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 - r} V${y0} Z`;
}

export function ProfitBars({
  fund,
  agents,
  views,
  fundToday,
}: {
  fund: PerformanceSeries | undefined;
  agents: PerformanceSeries[];
  views: AgentView[];
  /** The whole fund's move since the last check, at the latest prices. */
  fundToday: string | null;
}) {
  const [period, setPeriod] = useState<'day' | 'week'>('day');
  const [who, setWho] = useState<string>('fund');
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const hasBars = (fund?.points.length ?? 0) > 0;
  const [W, setW] = useState(760);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(MIN_W, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
    // The plot only exists once there are bars, so observe it when it appears.
  }, [hasBars]);

  // Agents with a record worth showing: not parked, not stood down.
  const choices = agents.filter((s) => {
    const v = views.find((a) => a.id === s.id);
    return v && v.status !== 'killed' && !isParked(v);
  });
  const series = who === 'fund' ? fund : (choices.find((s) => s.id === who) ?? fund);
  const todayMinor = who === 'fund' ? fundToday : (views.find((a) => a.id === who)?.todayMinor ?? null);
  const bars = useMemo(() => {
    const latest = todayMinor === null ? undefined : { minor: BigInt(todayMinor), today: new Date().toISOString().slice(0, 10) };
    return period === 'day' ? dailyBars(series, 30, latest) : weeklyBars(series, 26, latest);
  }, [series, period, todayMinor]);
  const sum = summarise(bars);
  // The comparison covers checked days only: the latest move has no index-fund figure until the check.
  const checked = summarise(bars.filter((b) => !b.provisional));
  const hasLatest = bars.some((b) => b.provisional);
  const values = bars.filter((b) => b.kind === 'value');

  const maxAbs = Math.max(...values.map((b) => Math.abs(Number(b.pnlMinor))), ...values.map((b) => (b.benchMinor === null ? 0 : Math.abs(Number(b.benchMinor)))), 1);
  const step = niceStep(maxAbs);
  const top = Math.ceil(maxAbs / step) * step;
  const plotTop = PAD_T;
  const plotBottom = PLOT_H - PAD_B;
  const y = (pence: number) => plotTop + ((top - pence) / (2 * top)) * (plotBottom - plotTop);
  const y0 = y(0);
  const slot = bars.length > 0 ? (W - PAD_L - PAD_R) / bars.length : 0;
  const bw = Math.max(4, Math.min(24, slot * 0.6));
  const labelEvery = Math.max(1, Math.ceil(bars.length / Math.max(3, Math.floor((W - PAD_L) / 62))));

  // Label sparingly: the best, the worst and the latest.
  const latest = [...bars].reverse().find((b) => b.kind === 'value') ?? null;
  const labelled = new Set([sum.best?.key, sum.worst?.key, latest?.key].filter(Boolean) as string[]);
  const unit = period === 'day' ? 'day' : 'week';
  const h = hover === null ? null : bars[hover] ?? null;

  return (
    <section className="card dbd" aria-labelledby="dbd-title">
      <div className="dbd-head">
        <div>
          <h2 id="dbd-title">Gain or loss, {period === 'day' ? 'day by day' : 'week by week'}</h2>
          {values.length > 0 ? (
            <p className="dbd-sum">
              <b className={sum.totalMinor > 0n ? 'up' : sum.totalMinor < 0n ? 'down' : 'flat'}>{signed(sum.totalMinor)}</b> over {values.length} {unit}
              {values.length === 1 ? '' : 's'}: {sum.up} up, {sum.down} down{sum.flat ? `, ${sum.flat} level` : ''}.
              {checked.benchTotalMinor !== null && (
                <span className="why">
                  {' '}
                  {hasLatest ? `Up to the last check: ${signed(checked.totalMinor)}, against ` : 'The same money in the '}
                  {hasLatest ? `${signed(checked.benchTotalMinor)} for the same money in the ${benchLabel().toLowerCase()}.` : `${benchLabel().toLowerCase()}: ${signed(checked.benchTotalMinor)}.`}
                </span>
              )}
            </p>
          ) : (
            <p className="why">No gains or losses yet: the first bar appears the night after money first goes in.</p>
          )}
        </div>
        <div className="dbd-controls">
          <div className="seg" role="group" aria-label="Period">
            <button aria-pressed={period === 'day'} onClick={() => setPeriod('day')}>
              Daily
            </button>
            <button aria-pressed={period === 'week'} onClick={() => setPeriod('week')}>
              Weekly
            </button>
          </div>
          <select aria-label="Whose gains and losses" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="fund">Whole fund</option>
            {choices.map((s) => (
              <option key={s.id!} value={s.id!}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {bars.length > 0 && (
        <div className="dbd-plot" ref={box} onPointerLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${PLOT_H + AXIS_H}`} role="img" aria-label={`Bar chart of gain or loss each ${unit}. ${sum.up} up, ${sum.down} down, total ${signed(sum.totalMinor)}.`}>
            {[top, top / 2, 0, -top / 2, -top].map((t) => (
              <g key={t}>
                <line x1={PAD_L} x2={W - PAD_R} y1={y(t)} y2={y(t)} className={t === 0 ? 'dbd-zero' : 'dbd-grid'} />
                {(t === 0 || Math.abs(t) === top) && (
                  <text x={PAD_L - 8} y={y(t) + 4} textAnchor="end" className="dbd-tick">
                    {tick(t)}
                  </text>
                )}
              </g>
            ))}
            {bars.map((b, i) => {
              const cx = PAD_L + slot * i + slot / 2;
              const x = cx - bw / 2;
              const v = b.pnlMinor === null ? null : Number(b.pnlMinor);
              const label = b.kind === 'value' && labelled.has(b.key);
              return (
                <g key={b.key}>
                  {b.kind === 'value' && v !== 0 && (
                    <path
                      d={barPath(x, bw, y0, y(v!))}
                      className={`${v! > 0 ? 'dbd-up' : 'dbd-down'}${b.provisional && period === 'day' ? ' dbd-latest' : ''}`}
                      opacity={hover === null || hover === i ? 1 : 0.45}
                    />
                  )}
                  {b.kind === 'value' && v === 0 && <line x1={x} x2={x + bw} y1={y0} y2={y0} className="dbd-level" />}
                  {b.kind === 'gap' && (
                    <text x={cx} y={y0 - 6} textAnchor="middle" className="dbd-gapmark">
                      no check
                    </text>
                  )}
                  {label && (
                    <text x={cx} y={v! >= 0 ? y(v!) - 5 : y(v!) + 13} textAnchor="middle" className="dbd-val">
                      {signed(b.pnlMinor)}
                    </text>
                  )}
                  {i % labelEvery === 0 && (
                    <text x={cx} y={PLOT_H + 14} textAnchor="middle" className="dbd-tick">
                      {b.label}
                    </text>
                  )}
                  {/* The whole slot is the hit target, so a short bar is still easy to hover. */}
                  <rect
                    x={PAD_L + slot * i}
                    y={plotTop}
                    width={slot}
                    height={plotBottom - plotTop}
                    className="dbd-hit"
                    tabIndex={b.kind === 'start' ? -1 : 0}
                    aria-label={`${b.longLabel}: ${b.kind === 'value' ? signed(b.pnlMinor) : b.kind === 'gap' ? 'no check that day' : 'start of the record'}`}
                    onPointerEnter={() => setHover(i)}
                    onFocus={() => setHover(i)}
                    onBlur={() => setHover(null)}
                  />
                </g>
              );
            })}
          </svg>
          {h && h.kind !== 'start' && (
            <div
              className="dbd-tip"
              role="status"
              style={(() => {
                // Kept inside the card: anchored left near the start, right near the end.
                const at = (PAD_L + slot * (hover! + 0.5)) / W;
                return { left: `${at * 100}%`, transform: at > 0.7 ? 'translateX(-100%)' : at < 0.3 ? 'translateX(0)' : 'translateX(-50%)' };
              })()}
            >
              <b className={h.pnlMinor === null ? '' : h.pnlMinor > 0n ? 'up' : h.pnlMinor < 0n ? 'down' : ''}>{h.kind === 'gap' ? 'No check' : signed(h.pnlMinor)}</b>
              <span>{h.longLabel}</span>
              {h.kind === 'value' && h.benchMinor !== null && (
                <span className="why">
                  {benchLabel()}, same money: {signed(h.benchMinor)}
                </span>
              )}
              {h.missing > 0 && h.kind === 'value' && <span className="why">{h.missing} day{h.missing > 1 ? 's' : ''} with no check</span>}
              {h.trades > 0 && <span className="why">{h.trades} trade{h.trades > 1 ? 's' : ''}</span>}
              {h.provisional && <span className="why">{period === 'day' ? 'At the latest prices; the nightly check confirms it.' : 'Includes the latest prices, not yet checked.'}</span>}
            </div>
          )}
        </div>
      )}

      <details className="dbd-table">
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr>
              <th>{period === 'day' ? 'Day' : 'Week'}</th>
              <th>Gain or loss</th>
              <th>{benchLabel()}, same money</th>
            </tr>
          </thead>
          <tbody>
            {[...bars].reverse().map((b) => (
              <tr key={b.key}>
                <td>{b.longLabel}</td>
                <td className="num">{b.kind === 'value' ? signed(b.pnlMinor) : b.kind === 'gap' ? 'no check' : 'start'}</td>
                <td className="num">{b.kind === 'value' ? signed(b.benchMinor) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>

      <div className="explain">
        Each bar is one {unit}’s gain or loss in pounds, with money you put in or took out left out, so a top-up never looks like a good
        {' '}{unit}. A day with no nightly check is a gap, never zero. Single days are mostly the market moving: a run of up days says nothing
        about skill. Judge on the whole record against the {benchLabel().toLowerCase()}, at 60 trading days.
      </div>
    </section>
  );
}
