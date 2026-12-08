/**
 * The top of the page: where the paper run stands, readable in ten seconds.
 *
 * Three questions, in the order the eye takes them:
 *   1. How much is there, and is it up or down?   (the total and one sentence)
 *   2. Can I trust it, how far through, what now? (three status tiles)
 *   3. Who is doing what?                         (one line per agent)
 *
 * The detail lives further down. Nothing here is new information: it is the
 * same view, summarised, so it cannot disagree with the cards below.
 */

import type { AgentView, ControlPanelView, PerformanceSeries, Readiness } from '../../lib/api';
import { formatGBP, formatPp, formatSigned } from '../../lib/format';
import { benchLabel } from '../../lib/benchmark';
import { JUDGE_AFTER_DAYS, type IntegrityState, type NextStep } from '../../lib/guidance';
import { addTradingDays, fundChange, glanceRow, headline, signedPct, type GlanceRow } from '../../lib/glance';

const dayMonth = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const weekdayDayMonth = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const sign = (minor: bigint | null) => (minor === null ? 'unk' : minor > 0n ? 'up' : minor < 0n ? 'down' : 'flat');

function Tile({ tone, label, title, children }: { tone: 'ok' | 'warn' | 'bad' | 'info'; label: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="ag-tile" data-tone={tone}>
      <span className="ag-label">{label}</span>
      <b>{title}</b>
      {children}
    </div>
  );
}

function VsIndex({ row }: { row: GlanceRow }) {
  if (row.vsIndex === 'benchmark') return <span className="why">is the benchmark</span>;
  if (row.vsIndex === 'none') return <span className="why">—</span>;
  const { pp, judged } = row.vsIndex;
  return (
    <>
      <span className={pp > 0 ? 'up' : pp < 0 ? 'down' : 'flat'}>{formatPp(pp)}</span>
      {!judged && <small className="why"> too early</small>}
    </>
  );
}

export function AtAGlance({
  view,
  readiness,
  series,
  colors,
  integrity,
  next,
  onNext,
}: {
  view: ControlPanelView;
  readiness: Readiness | null;
  series: Map<string, PerformanceSeries>;
  colors: Map<string, string>;
  integrity: IntegrityState;
  next: NextStep;
  onNext?: () => void;
}) {
  const change = fundChange(view);
  const sinceLabel = change.since ? `since ${dayMonth(change.since)}` : 'so far';
  const live: AgentView[] = view.agents.filter((a) => a.status !== 'killed');
  const rows = live
    .map((a) => glanceRow(a, series.get(a.id)))
    // Problems first, then the agents doing something, then the parked ones.
    .sort((x, y) => ({ warn: 0, ok: 1, quiet: 2 })[x.tone] - ({ warn: 0, ok: 1, quiet: 2 })[y.tone] || Number((y.valueMinor ?? 0n) - (x.valueMinor ?? 0n)));

  const days = readiness?.tradingDays ?? null;
  const target = readiness?.minTradingDays ?? JUDGE_AFTER_DAYS;
  const eta = days !== null && days < target ? addTradingDays(new Date(), target - days) : null;

  const checks =
    integrity.level === 'clean'
      ? { tone: 'ok' as const, title: 'Books match the broker', sub: readiness ? `${readiness.cleanStreak} clean night${readiness.cleanStreak === 1 ? '' : 's'} in a row` : 'checked every weeknight' }
      : integrity.level === 'diverged'
        ? { tone: 'bad' as const, title: 'Books do not match', sub: 'See the red box above' }
        : integrity.level === 'stale'
          ? { tone: 'warn' as const, title: 'A price is missing', sub: 'Totals are partial until it arrives' }
          : { tone: 'warn' as const, title: 'Not checked recently', sub: 'See the box above' };

  const quiet = /^Nothing needs you/.test(next.title);

  return (
    <section className="card ataglance" aria-label="At a glance">
      <div className="ag-top">
        <span className="ag-label">At a glance · paper money</span>
        {view.pricesAsOf && <span className="why">Valued at {weekdayDayMonth(view.pricesAsOf)} closing prices</span>}
      </div>

      <div className="ag-money">
        <div className="ag-total">{change.totalMinor === null ? '—' : formatGBP(change.totalMinor.toString())}</div>
        <div>
          <div className={`ag-change ${sign(change.changeMinor)}`}>
            {formatSigned(change.changeMinor?.toString() ?? null)} <span>({signedPct(change.changePct)})</span>
            <small className="why"> on {formatGBP(change.putInMinor.toString())} put in</small>
          </div>
          <p className="ag-sentence">{headline(view, change, sinceLabel)}</p>
        </div>
      </div>

      <div className="ag-tiles">
        <Tile tone={checks.tone} label="Can you trust the numbers?" title={checks.title}>
          <span className="why">{checks.sub}</span>
        </Tile>
        <Tile
          tone="info"
          label="How far through the test?"
          title={days === null ? 'Loading…' : days >= target ? 'Ready to judge' : `Day ${days} of ${target}`}
        >
          <div className="ag-bar" role="progressbar" aria-valuemin={0} aria-valuemax={target} aria-valuenow={days ?? 0} aria-label="Trading days of record">
            <span style={{ width: `${Math.min(100, ((days ?? 0) / target) * 100)}%` }} />
          </div>
          <span className="why">{eta ? `Verdicts around ${dayMonth(eta.toISOString())}. Until then, gaps are noise.` : 'Each agent’s verdict is on its card.'}</span>
        </Tile>
        <Tile tone={quiet ? 'ok' : 'warn'} label="What do you need to do?" title={next.title}>
          {onNext && !quiet ? (
            <button className="btn v-sm ag-link" onClick={onNext}>
              Why, and how
            </button>
          ) : (
            <span className="why">{quiet ? 'Checking once a day is plenty.' : next.why}</span>
          )}
        </Tile>
      </div>

      <div className="ag-table" role="table" aria-label="Each agent">
        <div className="ag-row ag-head" role="row">
          <span role="columnheader">Agent</span>
          <span role="columnheader" className="r">Worth</span>
          <span role="columnheader" className="r">Since start</span>
          <span role="columnheader" className="r">vs {benchLabel().toLowerCase()}</span>
          <span role="columnheader">Doing</span>
        </div>
        {rows.map((r) => (
          <div className="ag-row" role="row" key={r.id} data-tone={r.tone}>
            <span role="cell" className="ag-name">
              <i className="sw" style={{ background: r.tone === 'quiet' ? 'transparent' : colors.get(r.id), borderColor: colors.get(r.id) }} />
              <span>
                <b>{r.name}</b>
                <small className="why">{r.kind}</small>
              </span>
            </span>
            <span role="cell" className="r num">{r.valueMinor === null ? '—' : formatGBP(r.valueMinor.toString())}</span>
            <span role="cell" className={`r num ${sign(r.sinceStartMinor)}`}>
              {r.sinceStartMinor === null ? '—' : formatSigned(r.sinceStartMinor.toString())}
              {r.sinceStartPct !== null && <small> {signedPct(r.sinceStartPct)}</small>}
            </span>
            <span role="cell" className="r num">
              <VsIndex row={r} />
            </span>
            <span role="cell" className="ag-doing">{r.doing}</span>
          </div>
        ))}
        {BigInt(view.unallocatedMinor) > 0n && (
          <div className="ag-row" role="row" data-tone="quiet">
            <span role="cell" className="ag-name">
              <i className="sw pool" />
              <span>
                <b>Pool</b>
                <small className="why">Not given to any agent</small>
              </span>
            </span>
            <span role="cell" className="r num">{formatGBP(view.unallocatedMinor)}</span>
            <span role="cell" className="r num why">—</span>
            <span role="cell" className="r num why">—</span>
            <span role="cell" className="ag-doing">Waiting as cash</span>
          </div>
        )}
      </div>

      <div className="explain">
        <b>Since start</b> is each agent’s value against the money it was given. <b>vs {benchLabel().toLowerCase()}</b> is how far ahead
        or behind the same money in that fund would be, in <b>percentage points</b> (5% against 4% is 1 point ahead). Until{' '}
        {target} trading days it says “too early”: gaps that small are what luck alone produces.
      </div>
    </section>
  );
}
