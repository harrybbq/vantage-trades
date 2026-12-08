/**
 * The ten-second read: where the paper run stands, in one place.
 *
 * Everything here is derived from the same view and record the rest of the
 * panel uses, so the summary can never say something the detail below
 * contradicts. Pence stay BigInt; percentages are display-only numbers.
 *
 * Process and position only: how much, since when, how far through the
 * record, whether the books balance. Never which share to buy.
 */

import type { AgentView, ControlPanelView, PerformanceSeries } from './api';
import { benchLabel } from './benchmark';
import { isHold, isManual, JUDGE_AFTER_DAYS, leadSummary } from './guidance';

export interface FundChange {
  totalMinor: bigint | null;
  putInMinor: bigint;
  changeMinor: bigint | null;
  changePct: number | null;
  /** The first day an agent was given money, when the record began. */
  since: string | null;
}

/** Money given to live agents plus the pool: what has been put in, net. */
export function fundChange(view: ControlPanelView): FundChange {
  const live = view.agents.filter((a) => a.status !== 'killed');
  const putIn = BigInt(view.unallocatedMinor) + live.reduce((s, a) => s + BigInt(a.allocatedMinor), 0n);
  const total = view.totalEquityMinor === null ? null : BigInt(view.totalEquityMinor);
  const change = total === null ? null : total - putIn;
  const starts = live.filter((a) => BigInt(a.allocatedMinor) > 0n && a.startedAt).map((a) => a.startedAt!).sort();
  return {
    totalMinor: total,
    putInMinor: putIn,
    changeMinor: change,
    changePct: change === null || putIn <= 0n ? null : Number((change * 10000n) / putIn) / 100,
    since: starts[0] ?? null,
  };
}

/** An agent given no money and never started: set aside, not part of the run. */
export const isParked = (a: AgentView) => a.status === 'idle' && BigInt(a.allocatedMinor) <= 0n && a.holdings.length === 0;

export type Kind = 'Index fund' | 'Your picks' | 'Rule' | 'AI research';
export function kindOf(a: AgentView): Kind {
  if (isHold(a)) return 'Index fund';
  if (isManual(a)) return 'Your picks';
  if (a.strategy === 'research') return 'AI research';
  return 'Rule';
}

export interface GlanceRow {
  id: string;
  name: string;
  kind: Kind;
  valueMinor: bigint | null;
  sinceStartMinor: bigint | null;
  sinceStartPct: number | null;
  /** The lead over the index fund, in pp, or why there is none. */
  vsIndex: { pp: number; judged: boolean } | 'benchmark' | 'none';
  /** What it is doing, in a few plain words. */
  doing: string;
  tone: 'ok' | 'quiet' | 'warn';
}

export function glanceRow(a: AgentView, series: PerformanceSeries | undefined): GlanceRow {
  const alloc = BigInt(a.allocatedMinor);
  const value = a.equityMinor === null ? null : BigInt(a.equityMinor);
  const since = value === null || alloc <= 0n ? null : value - alloc;
  const lead = leadSummary(series?.points ?? []);
  const holding = a.holdings.length;

  let doing: string;
  let tone: GlanceRow['tone'] = 'ok';
  if (a.status === 'halted') [doing, tone] = ['Halted: frozen until you decide', 'warn'];
  else if (a.status === 'killing') [doing, tone] = ['Kill not finished', 'warn'];
  else if (isParked(a)) [doing, tone] = ['Parked: no money, not started', 'quiet'];
  else if (a.status === 'idle') [doing, tone] = ['Ready, not started', 'quiet'];
  else if (a.unpricedSymbols.length > 0) [doing, tone] = [`No price for ${a.unpricedSymbols.join(', ')}`, 'warn'];
  else if (isHold(a)) doing = holding > 0 ? `Holding the ${benchLabel().toLowerCase()}` : 'Buys at the next morning run';
  else if (holding === 0) doing = isManual(a) ? 'No trades yet: all cash' : 'Waiting: all cash';
  else doing = `${holding} holding${holding === 1 ? '' : 's'}${BigInt(a.cashMinor) > 0n ? ' and some cash' : ''}`;

  return {
    id: a.id,
    name: a.name,
    kind: kindOf(a),
    valueMinor: value,
    sinceStartMinor: since,
    sinceStartPct: since === null || alloc <= 0n ? null : Number((since * 10000n) / alloc) / 100,
    vsIndex: isHold(a) ? 'benchmark' : isParked(a) || !lead ? 'none' : { pp: lead.leadPp, judged: lead.days >= JUDGE_AFTER_DAYS },
    doing,
    tone,
  };
}

/** The weekday `n` trading days after `from`. Bank holidays are not known, so callers say "around". */
export function addTradingDays(from: Date, n: number): Date {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) left -= 1;
  }
  return d;
}

const gbp = (minor: bigint) => {
  const abs = minor < 0n ? -minor : minor;
  return `£${(abs / 100n).toLocaleString('en-GB')}.${(abs % 100n).toString().padStart(2, '0')}`;
};

/**
 * One plain sentence: which way, how much, and where most of it came from.
 *
 * Names a single agent only when every agent moved the same way and that one
 * accounts for at least three quarters of it, so a mixed result is never
 * pinned on one agent.
 */
export function headline(view: ControlPanelView, change: FundChange, sinceLabel: string): string {
  if (change.changeMinor === null) return 'A holding has no price yet, so the total is not known. It will be after the next price run.';
  if (change.putInMinor <= 0n) return 'Nothing has been put in yet.';
  const c = change.changeMinor;
  if (c === 0n) return `Exactly level with what you put in, ${sinceLabel}.`;

  const word = c > 0n ? 'Up' : 'Down';
  const movers = view.agents
    .filter((a) => a.status !== 'killed' && a.equityMinor !== null)
    .map((a) => ({ a, d: BigInt(a.equityMinor!) - BigInt(a.allocatedMinor) }))
    .filter((m) => m.d !== 0n);
  const abs = (x: bigint) => (x < 0n ? -x : x);
  const top = movers.sort((x, y) => (abs(y.d) > abs(x.d) ? 1 : -1))[0];
  let source = '';
  // Agents pulling opposite ways have no single source worth naming.
  const oneWay = movers.every((m) => (m.d > 0n) === (c > 0n));
  if (top && oneWay && abs(top.d) * 4n >= abs(c) * 3n) {
    source = isHold(top.a)
      ? `, ${abs(top.d) === abs(c) ? 'all' : 'nearly all'} of it the ${benchLabel().toLowerCase()} moving with the market`
      : `, mostly from ${top.a.name}`;
  }
  return `${word} ${gbp(abs(c))} ${sinceLabel}${source}.`;
}

/** Signed percent with a real minus sign: `+0.57%`, `−1.33%`. */
export function signedPct(value: number | null, dp = 2): string {
  if (value === null) return '—';
  if (Math.abs(value) < 10 ** -dp / 2) return `${(0).toFixed(dp)}%`;
  return `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(dp)}%`;
}
