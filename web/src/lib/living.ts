/**
 * What makes an agent's card feel alive: what it is doing now, what it did
 * today, when it acts next, and its week in a few numbers.
 *
 * Everything here is read from records the app already keeps: the activity
 * feed (trades, controls, money, research runs) and the research view. None
 * of it is new information, and none of it can move money. The schedule is
 * the one the scheduled functions run on (netlify/functions/*-scheduled.ts),
 * in UTC, weekdays only; shown in the viewer's own time.
 *
 * Process only. The diary says what an agent did, never what anyone should buy.
 */

import type { ActivityItem, AgentView, ForecastRecord, ResearchRunView, ResearchView } from './api';
import { isHold, isManual } from './guidance';
import { addTradingDays, isParked } from './glance';
import { formatGBP, formatSigned } from './format';

/** When each scheduled job runs, UTC, Monday to Friday. Agents run only with AGENTS_ENABLED set. */
export const SCHEDULE = {
  research: [[8, 5]],
  agents: [
    [9, 11],
    [13, 11],
  ],
  check: [[22, 37]],
} as const satisfies Record<string, readonly (readonly [number, number])[]>;

type Slots = readonly (readonly [number, number])[];

/** The next weekday slot strictly after `now`. */
export function nextSlot(slots: Slots, now: Date): Date {
  for (let day = 0; day < 8; day++) {
    for (const [h, m] of slots) {
      const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + day, h, m));
      const wd = at.getUTCDay();
      if (wd !== 0 && wd !== 6 && at > now) return at;
    }
  }
  throw new Error('no slot in the next week');
}

/** "3m", "1h 04m", "22h 53m", "2d 4h". */
export function countdown(from: Date, to: Date): string {
  const mins = Math.max(0, Math.ceil((to.getTime() - from.getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 48) return `${h}h ${String(mins % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** The viewer's calendar day, YYYY-MM-DD. */
export const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const clock = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "13:11" today, "Wed 08:05" on another day. */
export function whenLabel(at: Date, now: Date): string {
  return localDay(at) === localDay(now) ? clock(at) : `${at.toLocaleDateString('en-GB', { weekday: 'short' })} ${clock(at)}`;
}

/** Monday 00:00 UTC of the week `now` is in. */
export function weekStart(now: Date): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
}

/** Rough AI cost from the model's published per-token prices, in dollars. */
export function aiCostUsd(t: { inputTokens: number; outputTokens: number }): number {
  return (t.inputTokens * 4 + t.outputTokens * 20) / 1_000_000;
}

export type BadgeTone = 'live' | 'acted' | 'waiting' | 'quiet' | 'warn';

export interface TimelineEntry {
  at: string;
  text: string;
  tone: 'done' | 'trade' | 'live' | 'problem';
}

export interface Living {
  badge: { label: string; tone: BadgeTone };
  /** What happens next, and when. */
  next: string;
  /** "Today", or the last day it did anything, or empty when it never has. */
  dayLabel: string;
  timeline: TimelineEntry[];
  /** One or two plain sentences about that day. */
  diary: string;
  week: { value: string; label: string }[];
}

export interface LivingContext {
  research: ResearchView | undefined;
  items: ActivityItem[] | null;
  now: Date;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function splitOf(run: Pick<ResearchRunView, 'holds' | 'buys' | 'sells'>): string {
  return [run.holds && `${run.holds} hold`, run.buys && `${run.buys} buy`, run.sells && `${run.sells} sell`].filter(Boolean).join(', ');
}

function entryFor(i: ActivityItem): TimelineEntry {
  if (i.kind === 'fill') {
    const amount = i.amountMinor === null ? '' : `, ${formatGBP((i.amountMinor.startsWith('-') ? i.amountMinor.slice(1) : i.amountMinor))} in all`;
    return { at: i.at, text: `${i.title}${amount}`, tone: 'trade' };
  }
  if (i.kind === 'research') return { at: i.at, text: i.title, tone: i.title.startsWith('Read') ? 'done' : 'problem' };
  return { at: i.at, text: i.title, tone: 'done' };
}

export function livingState(agent: AgentView, ctx: LivingContext): Living {
  const { now } = ctx;
  const today = localDay(now);
  const mine = (ctx.items ?? []).filter((i) => i.agentId === agent.id && i.kind !== 'check');
  const isResearch = agent.strategy === 'research';
  const run = isResearch ? ctx.research?.runs.find((r) => r.agentId === agent.id) : undefined;
  const pending = isResearch ? (ctx.research?.notes ?? []).filter((n) => n.agentId === agent.id && n.status === 'pending').length : 0;
  const keysMissing = isResearch && ctx.research !== undefined && !(ctx.research.ready.firecrawl && ctx.research.ready.anthropic);
  const runToday = run !== undefined && localDay(new Date(run.startedAt)) === today;

  // The day the card describes: today if anything happened, else the last day that did.
  const entries: TimelineEntry[] = mine.map(entryFor);
  if (run) {
    entries.push({ at: run.startedAt, text: 'Started reading the news', tone: 'done' });
    if (run.status === 'running') entries.push({ at: now.toISOString(), text: 'Reading the news now…', tone: 'live' });
  }
  entries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const lastDay = entries.length ? localDay(new Date(entries[entries.length - 1]!.at)) : null;
  const shownDay = entries.some((e) => localDay(new Date(e.at)) === today) ? today : lastDay;
  const timeline = shownDay ? entries.filter((e) => localDay(new Date(e.at)) === shownDay).slice(-6) : [];
  const dayLabel =
    shownDay === null ? '' : shownDay === today ? 'Today' : `Last active ${new Date(timeline[0]!.at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`;

  const fillsToday = mine.filter((i) => i.kind === 'fill' && localDay(new Date(i.at)) === today);
  const monday = weekStart(now).toISOString();
  const tradesThisWeek = mine.filter((i) => i.kind === 'fill' && i.at >= monday).length;

  // ---- badge ----
  let badge: Living['badge'];
  if (agent.status === 'killing') badge = { label: 'Selling up', tone: 'warn' };
  else if (agent.status === 'halted') badge = { label: 'Halted', tone: 'warn' };
  else if (isParked(agent)) badge = { label: 'Parked', tone: 'quiet' };
  else if (agent.status !== 'running') badge = { label: 'Not started', tone: 'quiet' };
  else if (keysMissing) badge = { label: 'Not set up', tone: 'warn' };
  else if (run?.status === 'running') badge = { label: 'Reading the news', tone: 'live' };
  else if (run?.status === 'error' && runToday) badge = { label: 'Research failed', tone: 'warn' };
  else if (fillsToday.length > 0) badge = { label: 'Acted today', tone: 'acted' };
  else if (pending > 0) badge = { label: 'Notes ready', tone: 'waiting' };
  else if (isResearch && runToday) badge = { label: 'Read today', tone: 'quiet' };
  else if (isResearch) badge = { label: 'Asleep', tone: 'quiet' };
  else if (isManual(agent)) badge = { label: 'Waiting for you', tone: 'waiting' };
  else if (agent.holdings.length > 0) badge = { label: 'Holding', tone: 'quiet' };
  else badge = { label: 'Watching', tone: 'quiet' };

  // ---- next ----
  const at = (slots: Slots) => {
    const t = nextSlot(slots, now);
    return `${whenLabel(t, now)}, in ${countdown(now, t)}`;
  };
  let next: string;
  if (agent.status === 'killing') next = 'Finishes when you confirm the kill';
  else if (agent.status !== 'running') next = 'Nothing until you start it';
  else if (isManual(agent)) next = 'Whenever you decide';
  else if (isResearch && keysMissing) next = 'Nothing until its keys are set';
  else if (run?.status === 'running') next = 'Writing its notes now';
  else if (pending > 0) next = `Acts on its notes at ${at(SCHEDULE.agents)}`;
  else if (isResearch) next = `Reads the news at ${at(SCHEDULE.research)}`;
  else next = `Next run at ${at(SCHEDULE.agents)}`;

  // ---- diary ----
  const fillsShown = shownDay ? mine.filter((i) => i.kind === 'fill' && localDay(new Date(i.at)) === shownDay) : [];
  const traded = fillsShown.length > 0 ? ` ${fillsShown.map((f) => f.title.replace(/ at £[\d,.]+$/, '')).join('; ')}.` : '';
  let diary: string;
  if (agent.status === 'killing') diary = 'Selling everything it held after a Kill. Confirm the kill again to finish it.';
  else if (agent.status === 'halted') diary = 'Halted: frozen. It opens and closes nothing, and keeps what it holds until you decide.';
  else if (isParked(agent)) diary = 'Parked: no money and not started. It costs nothing while parked.';
  else if (agent.status !== 'running') diary = 'Has money but is not started, so it does nothing until you press Start.';
  else if (isResearch) {
    if (keysMissing) diary = 'Not set up: it needs its two keys before it can read anything.';
    else if (agent.universe.length === 0) diary = 'No share list, so it has nothing to read.';
    else if (run?.status === 'running') diary = `Reading this week’s news on its ${plural(agent.universe.length, 'share')}.`;
    else if (run && run.status === 'error' && runToday) diary = 'This morning’s research had a problem, so nothing was traded because of it. The notes below say what went wrong.';
    else if (run && run.status === 'ok' && (runToday || shownDay === localDay(new Date(run.startedAt)))) {
      const split = splitOf(run);
      const then =
        traded ||
        (pending > 0
          ? ' Its suggestions wait for the next agent run.'
          : run.buys + run.sells === 0
            ? ' Nothing was concrete enough to trade on, so it held.'
            : ' It placed nothing: each note says why.');
      diary = `Read ${plural(run.documents, 'article')} and wrote ${plural(run.notes, 'note')}${split ? ` (${split})` : ''}.${then}`;
    } else diary = 'Asleep. It reads the news each weekday morning, then acts on its notes at the next agent run.';
  } else if (isHold(agent)) {
    const h = agent.holdings[0];
    diary = fillsShown.length > 0 ? `${traded.trim()} After that it only holds.` : h ? `Held ${h.qty.replace(/\.?0+$/, '')} ${h.symbol}. It moves with world markets and makes no decisions.` : 'Has cash, and buys the index fund at its next run.';
  } else if (isManual(agent)) {
    diary =
      fillsShown.length > 0
        ? `You placed ${plural(fillsShown.length, 'order')}${shownDay === today ? ' today' : ''}.${traded}`
        : agent.holdings.length === 0
          ? 'No trades yet. Cash is measured against the index fund all the same.'
          : 'Nothing placed today. Your shares move with their prices.';
  } else {
    diary =
      agent.universe.length === 0
        ? 'No share list, so it cannot trade.'
        : fillsShown.length > 0
          ? `Its rule placed ${plural(fillsShown.length, 'order')}.${traded}`
          : 'It checks its rule at each run. Nothing traded today.';
  }

  // ---- this week ----
  let week: Living['week'];
  if (isResearch) {
    const w = ctx.research?.week?.find((x) => x.agentId === agent.id);
    week = [
      { value: String(w?.documents ?? 0), label: 'articles read' },
      { value: String(w?.notes ?? 0), label: 'notes' },
      { value: String(tradesThisWeek), label: 'trades' },
      { value: `$${aiCostUsd(w ?? { inputTokens: 0, outputTokens: 0 }).toFixed(2)}`, label: 'AI cost' },
    ];
  } else {
    week = [
      { value: String(tradesThisWeek), label: 'trades' },
      { value: agent.todayMinor === null ? '—' : formatSigned(agent.todayMinor), label: 'today' },
      { value: String(agent.holdings.length), label: agent.holdings.length === 1 ? 'holding' : 'holdings' },
      { value: formatGBP(agent.feesMinor), label: 'fees so far' },
    ];
  }

  return { badge, next, dayLabel, timeline, diary, week };
}

/** A trade in the last hour, to show as a moment at the top of the agents. */
export function latestMoment(items: ActivityItem[] | null, now: Date, withinMinutes = 60): ActivityItem | null {
  const cutoff = now.getTime() - withinMinutes * 60_000;
  return (items ?? []).find((i) => i.kind === 'fill' && new Date(i.at).getTime() >= cutoff && new Date(i.at).getTime() <= now.getTime() + 60_000) ?? null;
}

/** The next scheduled things, in order. */
export function comingUp(agents: AgentView[], now: Date): { what: string; at: Date }[] {
  const running = agents.filter((a) => a.status === 'running');
  const out: { what: string; at: Date }[] = [];
  if (running.some((a) => a.strategy === 'research')) out.push({ what: 'research reads the news', at: nextSlot(SCHEDULE.research, now) });
  if (running.some((a) => !isManual(a))) out.push({ what: 'agents run', at: nextSlot(SCHEDULE.agents, now) });
  out.push({ what: 'nightly check', at: nextSlot(SCHEDULE.check, now) });
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** One plain verdict on a forecast record. Says "too early" until it can say more. */
export function forecastVerdict(r: ForecastRecord | undefined): { title: string; body: string } {
  if (!r || r.made === 0) {
    return { title: 'No forecasts yet', body: `From now on each note makes one forecast, scored after 20 trading days.` };
  }
  if (r.scored === 0) {
    const due = r.oldestWaitingAt ? addTradingDays(new Date(r.oldestWaitingAt), r.horizonDays + 1) : null;
    return {
      title: `${plural(r.made, 'forecast')} made, none scored yet`,
      body: `Each is scored after ${r.horizonDays} trading days${due ? `; the first around ${due.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}` : ''}.`,
    };
  }
  const right = `${r.cameTrue} of ${plural(r.calls, 'call')} came true`;
  if (r.scored < r.minScored) {
    return { title: `${r.scored} scored: too few to tell`, body: `${right}. That many is mostly luck either way; it needs ${r.minScored} scored before the record says anything.` };
  }
  const better = (r.brier ?? 1) < 0.25;
  return {
    title: better ? 'A little better than a coin toss so far' : 'No better than a coin toss',
    body: `${right}, scored ${r.brier} where a coin scores 0.25 (lower is better).${
      r.meanConfidence !== null && r.calls > 0 && r.meanConfidence > (100 * r.cameTrue) / r.calls + 5
        ? ` It said about ${r.meanConfidence}% each time but was right less often, so it is overconfident.`
        : ''
    } More money only if this holds over months, after costs.`,
  };
}

/** Where a Brier score sits on a worse-to-better scale, 0 to 1, with the coin at 0.5. */
export const brierPosition = (brier: number) => Math.max(0, Math.min(1, 1 - brier / 0.5));
