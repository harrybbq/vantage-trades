/**
 * The panel's guidance: verdicts, the next step, the luck band, capital advice.
 *
 * Process and risk only. Nothing here suggests what to buy or predicts a
 * price — see "The owner is new to trading" in CLAUDE.md.
 *
 * Money arithmetic here is integer (BigInt) and advisory: it decides which
 * sentence to show, never a figure the ledger records. The server re-checks
 * every action that moves money.
 */

import type { AgentView, ControlPanelView, PerformancePoint, Readiness } from './api';
import { bench, benchLabel } from './benchmark';

export const JUDGE_AFTER_DAYS = 60;
/** What the paper broker charges per order. Mirrors DEFAULT_COSTS on the server. */
export const COMMISSION_MINOR = 100n;
const COMMISSION_TEXT = '£1';
/** The smallest hand purchase the server accepts. */
export const MIN_BUY_MINOR = 500n;
export const MIN_CHART_DAYS = 8;
/** Soft ceiling on one untested agent's share of the fund. */
export const SOFT_SHARE_PCT = 25;

/* ---------- Luck band ---------- */

/**
 * How far the lead over the benchmark can wander by luck alone, after `n` days.
 *
 * The daily change in the lead has some spread; with no skill at all, its sum
 * after n days spreads with the square root of n. The floor stops a quiet
 * first fortnight producing a band so narrow that noise looks like skill.
 */
export function leadVolatility(points: readonly PerformancePoint[]): number {
  const gaps = points.map((p) => (p.benchPct === null ? null : p.twrPct - p.benchPct));
  const diffs: number[] = [];
  for (let i = 1; i < gaps.length; i++) {
    const a = gaps[i - 1];
    const b = gaps[i];
    if (a != null && b != null) diffs.push(b - a);
  }
  if (diffs.length < 2) return 0.5;
  const mean = diffs.reduce((x, y) => x + y, 0) / diffs.length;
  const sd = Math.sqrt(diffs.reduce((x, y) => x + (y - mean) ** 2, 0) / (diffs.length - 1));
  return Math.max(0.25, sd);
}

/** Half-width of the band, in pp, `days` after the start. z: 0.67 half, 1.28 four in five, 1.96 nineteen in twenty. */
export const band = (sd: number, days: number, z = 1.96) => z * sd * Math.sqrt(Math.max(0, days));

export interface LeadSummary {
  leadPp: number;
  bandPp: number;
  days: number;
  inside: boolean;
}

export function leadSummary(points: readonly PerformancePoint[]): LeadSummary | null {
  const known = points.filter((p) => p.benchPct !== null);
  const last = known[known.length - 1];
  if (!last || points.length < 2) return null;
  const sd = leadVolatility(points);
  const leadPp = last.twrPct - (last.benchPct ?? 0);
  const bandPp = band(sd, points.length - 1);
  return { leadPp, bandPp, days: points.length, inside: Math.abs(leadPp) < bandPp };
}

/* ---------- Verdicts ---------- */

export type VerdictTone = 'wait' | 'decide' | 'ready' | 'good' | 'bad';

export interface Verdict {
  tone: VerdictTone;
  title: string;
  body: string;
  options?: string[];
}

export const isHold = (agent: AgentView) => agent.strategy === 'hold';
/** The owner places every order; there is no rule. */
export const isManual = (agent: AgentView) => agent.strategy === 'manual';

export function verdictFor(agent: AgentView, points: readonly PerformancePoint[]): Verdict {
  if (agent.status === 'killing') {
    return {
      tone: 'decide',
      title: 'Kill not finished',
      body: 'It is part-way through being killed: it can only sell. Press Kill again to sell what is left; anything without a price waits until it has one.',
    };
  }
  if (agent.status === 'halted') {
    return {
      tone: 'decide',
      title: 'Your decision',
      body: 'It is frozen: it opens nothing and closes nothing, but what it holds still moves with the market.',
      options: [
        'If you halted it over something now fixed, Resume.',
        'If you have lost confidence in the strategy itself, Kill. That sells what it holds.',
      ],
    };
  }
  if (isHold(agent) && agent.status === 'running') {
    const invested = agent.holdings.length > 0;
    return {
      tone: 'ready',
      title: 'Nothing to judge: this is the benchmark',
      body: invested
        ? `It holds ${bench()} and makes no decisions. Its line sits a touch behind the comparison only because buying cost something. Leave it alone; every other agent is measured against it.`
        : `It buys ${bench()} at the next morning run and then holds it. It makes no other decisions.`,
    };
  }
  if (agent.status === 'idle') {
    if (BigInt(agent.allocatedMinor) <= 0n) {
      return { tone: 'ready', title: 'Needs capital', body: 'Give it some capital from the pool. It cannot buy anything until it has a budget.' };
    }
    if (isManual(agent)) {
      return {
        tone: 'ready',
        title: 'Ready to start',
        body: `It has capital. Start it, then use Buy whenever you have decided on something. It is measured against the same money in ${bench()} from the day it gets capital, so cash left waiting counts too. Nothing real is at risk.`,
      };
    }
    if (agent.universe.length === 0) {
      return { tone: 'ready', title: 'Needs a share list', body: 'Choose which shares it may trade. With an empty list it cannot open anything.' };
    }
    return {
      tone: 'ready',
      title: 'Ready to start',
      body: isHold(agent)
        ? `It has capital. Once started it buys ${bench()} at the next morning run and holds it. Nothing real is at risk.`
        : `It has capital and ${agent.universe.length} share${agent.universe.length === 1 ? '' : 's'} it may trade. Starting begins its paper record. Nothing real is at risk.`,
    };
  }

  const lead = leadSummary(points);
  if (isManual(agent) && agent.holdings.length === 0 && !lead) {
    return {
      tone: 'ready',
      title: 'Waiting for your first order',
      body: `Use Buy when you have decided on something; there is no hurry. Every order costs ${COMMISSION_TEXT} commission, so a few larger purchases cost less than many small ones.`,
    };
  }
  if (!lead) {
    return { tone: 'wait', title: 'Too early to judge: leave it running', body: `It has no record yet to compare with ${bench()}. The first point appears after the nightly check.` };
  }
  const gap = `${Math.abs(lead.leadPp).toFixed(1)} pp ${lead.leadPp >= 0 ? 'ahead of' : 'behind'} ${bench()}`;
  if (lead.days < JUDGE_AFTER_DAYS) {
    return {
      tone: 'wait',
      title: 'Too early to judge: leave it running',
      body: `Day ${lead.days} of ${JUDGE_AFTER_DAYS}. It is ${gap}, ${lead.inside ? `well inside the ±${lead.bandPp.toFixed(1)} pp luck alone produces` : 'outside the range luck usually produces, but with this little record one agent in several will do that by chance'}. Judge it at ${JUDGE_AFTER_DAYS} days.`,
    };
  }
  if (lead.inside) {
    return {
      tone: 'wait',
      title: 'No sign of skill yet',
      body: `After ${lead.days} trading days it is ${gap}, inside the ±${lead.bandPp.toFixed(1)} pp luck alone produces. Simply holding ${bench()} would have done about as well, for less risk and no effort.`,
    };
  }
  return lead.leadPp > 0
    ? {
        tone: 'good',
        title: 'Ahead by more than luck usually explains',
        body: `After ${lead.days} trading days it is ${gap}, outside the ±${lead.bandPp.toFixed(1)} pp band. Encouraging, not proof: with several agents, one will do this by chance.`,
      }
    : {
        tone: 'bad',
        title: 'Behind by more than luck usually explains',
        body: `After ${lead.days} trading days it is ${gap}, outside the ±${lead.bandPp.toFixed(1)} pp band. Worth considering whether to stop it; ${bench()} would have done better with the same money.`,
      };
}

/* ---------- Integrity ---------- */

export type Integrity = 'clean' | 'stale' | 'unknown' | 'diverged';

export interface IntegrityState {
  level: Integrity;
  title: string;
  detail: string;
}

/** Worst wins. A check that found a problem is never quieter than one that diverged. */
export function integrityOf(view: ControlPanelView): IntegrityState {
  const r = view.reconciliation;
  const when = r ? new Date(r.runAt).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

  if (r && (r.status === 'diverged' || r.status === 'error')) {
    return {
      level: 'diverged',
      title: r.status === 'diverged' ? 'Ledger and broker disagree: investigate today' : 'The last check found a problem',
      detail: `${r.summary || 'No detail recorded.'} Every figure on this page is suspect until this is explained. Consider halting all agents. (${when})`,
    };
  }
  if (!r) {
    return { level: 'unknown', title: 'Never checked', detail: 'The ledger has not yet been compared with the broker. Press Check now.' };
  }
  if (r.stale) {
    return {
      level: 'unknown',
      title: 'No recent check',
      detail: `The nightly check has not run since ${when}. The numbers below may be right, but nothing has confirmed them since.`,
    };
  }
  const unpriced = [...new Set(view.agents.filter((a) => a.status !== 'killed').flatMap((a) => a.unpricedSymbols))];
  if (unpriced.length > 0) {
    return {
      level: 'stale',
      title: `Prices are missing for ${unpriced.join(', ')}`,
      detail: `The last check (${when}) found shares and cash matching the broker, but ${unpriced.length === 1 ? 'that holding’s' : 'those holdings’'} value is unknown, so totals below are partial.`,
    };
  }
  return { level: 'clean', title: 'Reconciled clean', detail: `Shares, cash and value all matched the broker at the last check (${when}).` };
}

/* ---------- Next step ---------- */

export interface NextStep {
  title: string;
  why: string;
  steps?: string[];
}

export function nextStep(view: ControlPanelView, integrity: IntegrityState): NextStep {
  const live = view.agents.filter((a) => a.status !== 'killed');
  const fund = BigInt(view.unallocatedMinor) + BigInt(view.allocatedMinor);

  if (integrity.level === 'diverged') {
    return { title: 'Find out why the ledger and broker disagree', why: integrity.detail, steps: ['Halt all agents while you look.', 'Read the check’s detail in Activity.', 'Press Check now once you think it is fixed.'] };
  }
  if (fund <= 0n) {
    return { title: 'Record your first bank transfer', why: 'Nothing can happen until the pot has money in it. In paper mode this is pretend money: record any amount you would one day be willing to trade with.' };
  }
  if (live.length === 0) {
    return {
      title: 'Add your first agent',
      why: `Start with the "${benchLabel()}" kind. It simply buys one fund holding thousands of companies worldwide and keeps it, which is the result every other agent has to beat. It starts idle and places nothing until you give it capital and start it.`,
    };
  }
  const killing = live.find((a) => a.status === 'killing');
  if (killing) return { title: `Finish killing ${killing.name}`, why: 'It is part-way through being killed and can only sell. Press Kill on it again to sell what is left.' };
  const halted = live.find((a) => a.status === 'halted');
  if (halted) {
    return {
      title: `Decide what to do with ${halted.name}`,
      why: 'It is halted: frozen, but what it holds still moves with the market. Halted is safe to leave while you decide.',
      steps: ['If you halted it over something now fixed, Resume.', 'If you have lost confidence in the strategy, Kill it.'],
    };
  }
  // Once the run has begun, an agent left with no money from before it is set
  // aside, not a job: nagging to fund it would push money at a test agent the
  // owner never chose to use. One added after the run began is still set up.
  const runStart = live.filter((a) => a.status === 'running' && a.startedAt).map((a) => a.startedAt!).sort()[0];
  const parked = (a: AgentView) => runStart !== undefined && a.status === 'idle' && BigInt(a.allocatedMinor) <= 0n && a.createdAt < runStart;
  const broke = live.find((a) => a.status === 'idle' && BigInt(a.allocatedMinor) <= 0n && !parked(a));
  if (broke) return { title: `Give ${broke.name} some capital`, why: 'It cannot buy anything without a budget. Use Capital on its card; the dialog suggests a sensible size.' };
  const listless = live.find((a) => a.universe.length === 0 && !isManual(a) && !parked(a));
  if (listless) return { title: `Choose what ${listless.name} may trade`, why: 'With an empty share list it cannot open anything. Use Universe on its card.' };
  const reader = live.find((a) => a.strategy === 'research');
  const r = view.research;
  if (reader && r && (!r.ready.firecrawl || !r.ready.anthropic)) {
    return {
      title: `Add the research keys for ${reader.name}`,
      why: 'It reads the news with two paid services, and their keys are not set. Until they are, it reads nothing and trades nothing; nothing else is affected.',
      steps: [
        'Make a Firecrawl account and copy its API key (it searches and reads the news).',
        'Make an Anthropic Console account, add a little credit, and create an API key (the AI that reads it).',
        'In Netlify, add them as FIRECRAWL_API_KEY and ANTHROPIC_API_KEY, then redeploy. Never paste them anywhere else.',
      ],
    };
  }
  const ready = live.find((a) => a.status === 'idle' && !parked(a));
  if (ready) {
    return {
      title: `Start ${ready.name}`,
      why: isManual(ready)
        ? 'It has capital. Once started, its Buy button works. Nothing real is at risk.'
        : 'It has capital and a share list. Starting begins its paper record, and nothing real is at risk.',
    };
  }
  // After setup: while the owner is still adding money and agents, there is
  // nothing for a check to confirm, and "get a check" would bury the step
  // they actually need.
  if (integrity.level === 'unknown') {
    return { title: 'Get a fresh check', why: integrity.detail, steps: ['Press Check now.', 'If it keeps failing, the nightly job may have stopped: see /api/health.'] };
  }
  if (integrity.level === 'stale') return { title: 'Wait for tonight’s prices', why: integrity.detail };
  if (view.alerts.channel === null && live.some((a) => a.status === 'running')) {
    return {
      title: 'Set up alerts, so you do not have to check',
      why: 'Agents are running and nothing tells you if a check fails or one halts itself. With alerts on, silence means everything is fine, and you get a summary each Saturday.',
      steps: ['Install the free ntfy app on your phone and subscribe to a long, random topic name.', 'Put that name in Netlify as ALERT_NTFY_TOPIC and redeploy.', 'Press "Send a test alert" at the bottom of this page.'],
    };
  }
  const waiting = live.find((a) => isManual(a) && a.status === 'running' && a.holdings.length === 0 && BigInt(a.realisedMinor) === 0n && BigInt(a.feesMinor) === 0n);
  if (waiting) {
    // Not urgent, and never a nudge towards a particular share.
    return {
      title: `${waiting.name} is ready when you are`,
      why: `It is running with ${poundsText(BigInt(waiting.cashMinor))} in cash and has not traded. Press Buy on its card when you have decided on something. There is no hurry: it is compared with ${bench()} either way.`,
    };
  }
  return { title: 'Nothing needs you today', why: 'Checking once a day is plenty. Agents only act a few times a day, and more watching tends to mean more meddling.' };
}

const poundsText = (minor: bigint) => `£${(Number(minor) / 100).toFixed(2)}`;

/* ---------- Capital advice ---------- */

/** Parse an exact decimal pounds string to pence, or null. No floats. */
export function parsePence(text: string): bigint | null {
  const m = /^\s*£?\s*(\d{1,9})(?:\.(\d{1,2}))?\s*$/.exec(text.replace(/,/g, ''));
  if (!m) return null;
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
}

export interface CapitalAdvice {
  level: 'ok' | 'warn' | 'stop';
  title: string;
  detail: string;
}

export function capitalAdvice(agent: AgentView, view: ControlPanelView, addText: string, giving: boolean): CapitalAdvice {
  const add = parsePence(addText);
  if (add === null || add <= 0n) return { level: 'stop', title: 'Enter an amount above zero, like 250 or 250.00.', detail: '' };
  if (giving && isHold(agent)) {
    return add > BigInt(view.unallocatedMinor)
      ? { level: 'stop', title: `The pool only has £${(BigInt(view.unallocatedMinor) / 100n).toLocaleString('en-GB')}.`, detail: 'To give more, record a bank transfer in first, or take capital back from another agent.' }
      : { level: 'ok', title: `This agent just buys ${bench()} and holds it.`, detail: 'It is the benchmark, so there is no size limit to suggest. It buys at the next morning run.' };
  }

  const pool = BigInt(view.unallocatedMinor);
  const fund = pool + BigInt(view.allocatedMinor);
  const current = BigInt(agent.allocatedMinor);

  if (!giving) {
    const cash = BigInt(agent.cashMinor);
    if (add > cash) {
      return { level: 'stop', title: `It only has £${(cash / 100n).toLocaleString('en-GB')} in cash to give back.`, detail: 'Anything invested in shares has to be sold first.' };
    }
    return { level: 'ok', title: 'Returns uninvested cash to the pool.', detail: 'It keeps what it holds; only its spending limit goes down.' };
  }

  if (add > pool) {
    return { level: 'stop', title: `The pool only has £${(pool / 100n).toLocaleString('en-GB')}.`, detail: 'To give more, record a bank transfer in first, or take capital back from another agent.' };
  }
  const after = current + add;
  const sharePct = fund > 0n ? Number((after * 100n) / fund) : 100;
  const soft = (fund * BigInt(SOFT_SHARE_PCT)) / 100n;
  const cap = agent.dailyLossCapPct;
  const capLine =
    cap === null
      ? 'It has no daily loss cap set, so nothing stops it after a bad day.'
      : `Its daily loss cap would be about £${((after * BigInt(Math.round(cap * 100))) / 1000000n).toLocaleString('en-GB')} (${cap}%). That stops it trading after a bad day, but what it holds can still fall further.`;

  if (after > soft) {
    return {
      level: 'warn',
      title: `That puts ${sharePct}% of everything into one agent with no track record.`,
      detail: `New traders usually keep each agent at or below ${SOFT_SHARE_PCT}% (£${(soft / 100n).toLocaleString('en-GB')}) until it has ${JUDGE_AFTER_DAYS} days of record. You can still go ahead; treat paper money as practice for real money. ${capLine}`,
    };
  }
  return { level: 'ok', title: `Sensible: ${agent.name} would have £${(after / 100n).toLocaleString('en-GB')}, ${sharePct}% of the fund.`, detail: capLine };
}

/* ---------- Readiness ---------- */

export interface Check {
  ok: boolean;
  label: string;
  hint: string;
  progress: string;
}

/* ---------- Limits advice ---------- */

export function limitsAdvice(agent: AgentView, capText: string | null, orderText: string): CapitalAdvice {
  const alloc = BigInt(agent.allocatedMinor);
  const pounds = (pctText: string) => {
    const hundredths = parsePence(pctText); // "2.5" → 250: percent in hundredths
    return hundredths === null ? null : (alloc * hundredths) / 10000n;
  };
  const order = parsePence(orderText);
  if (order === null || order <= 0n || order > 10000n) return { level: 'stop', title: 'The largest order must be between 1 and 100 percent.', detail: '' };
  if (capText !== null) {
    const cap = parsePence(capText);
    if (cap === null || cap <= 0n || cap > 10000n) return { level: 'stop', title: 'The daily loss cap must be above 0 and at most 100 percent.', detail: '' };
  }
  const gbp = (minor: bigint | null) => (minor === null ? '—' : `£${(Number(minor) / 100).toFixed(2)}`);
  const orderLine = `No single purchase can be bigger than ${gbp(pounds(orderText))}.`;

  if (capText === null) {
    if (isManual(agent)) {
      return { level: 'ok', title: 'No daily loss cap, which is right for this agent.', detail: `A cap stops a rule from trading after a bad day. Here every order is yours, so there is nothing for it to stop. ${orderLine}` };
    }
    return isHold(agent)
      ? { level: 'ok', title: 'No daily loss cap, which is right for this agent.', detail: `It makes no decisions for a cap to stop. ${orderLine}` }
      : { level: 'warn', title: 'With no cap, nothing stops it after a bad day.', detail: `The real-money checklist asks for a cap on every agent that trades. ${orderLine}` };
  }
  const capPounds = pounds(capText);
  const capPct = Number(capText);
  if (capPct > 10) {
    return { level: 'warn', title: `A ${capPct}% cap lets it lose about ${gbp(capPounds)} in one day before it stops.`, detail: `Most people starting out use 2 to 5 percent. ${orderLine}` };
  }
  return {
    level: 'ok',
    title: `If it loses about ${gbp(capPounds)} in a day, it stops trading until you press Resume.`,
    detail: `That limits what it does, not what the market does: what it already holds can still fall further. ${orderLine}`,
  };
}

export function readinessChecks(r: Readiness, leads: (LeadSummary | null)[]): Check[] {
  const outside = leads.filter((l) => l && l.days >= JUDGE_AFTER_DAYS && !l.inside && l.leadPp > 0).length;
  return [
    { ok: r.tradingDays >= r.minTradingDays, label: `At least ${r.minTradingDays} trading days of paper record`, hint: 'About three months. The minimum before judging, not proof of skill.', progress: `${Math.min(r.tradingDays, r.minTradingDays)} / ${r.minTradingDays}` },
    { ok: r.cleanStreak >= r.minCleanNights, label: `The ledger matched the broker every night for ${r.minCleanNights} nights in a row`, hint: 'Proves the money tracking is right before trusting any number.', progress: `${Math.min(r.cleanStreak, r.minCleanNights)} / ${r.minCleanNights}` },
    { ok: outside > 0, label: `An agent’s lead over ${bench()} has left the luck band, after all costs`, hint: outside > 0 ? 'At least one has. Encouraging, not proof.' : 'None has yet.', progress: `${outside} / ${leads.length}` },
    { ok: r.killTested, label: 'Kill tried on paper, with an agent holding shares', hint: 'So the first real Kill is not the first Kill.', progress: r.killTested ? 'done' : 'not yet' },
    { ok: r.agentsActive > 0 && r.agentsWithLimits === r.agentsActive, label: 'A daily loss cap set on every agent that trades', hint: 'So a bad day ends with the agent stopping itself. An agent that only holds the index fund needs none.', progress: `${r.agentsWithLimits} / ${r.agentsActive}` },
  ];
}

/* ---------- Hand trades ---------- */

const QTY_SCALE = 100_000_000n;

/** "4.5" → 450000000 (eight decimal places), or null. No floats. */
export function parseShares(text: string): bigint | null {
  const m = /^\s*(\d{1,9})(?:\.(\d{1,8}))?\s*$/.exec(text);
  if (!m) return null;
  return BigInt(m[1]!) * QTY_SCALE + BigInt((m[2] ?? '').padEnd(8, '0') || '0');
}

/**
 * What to say beside a purchase the owner is about to make by hand.
 *
 * About size and cost only. Which share, and whether it is a good idea, is
 * the one thing this must never have an opinion on.
 */
export function buyAdvice(agent: AgentView, symbol: string, amountText: string): CapitalAdvice {
  const cash = BigInt(agent.cashMinor);
  const amount = parsePence(amountText);
  if (!/^[A-Za-z0-9.]{1,12}$/.test(symbol.trim())) {
    return { level: 'stop', title: 'Enter the share’s London stock-market code.', detail: 'A few letters, like the code shown beside the company’s name on any share-price site. Only shares priced in pounds or pence can be traded here.' };
  }
  if (amount === null || amount <= 0n) return { level: 'stop', title: 'Enter how much to spend, like 50 or 50.00.', detail: `It has ${poundsText(cash)} in cash.` };
  if (amount < MIN_BUY_MINOR) return { level: 'stop', title: `The smallest purchase is ${poundsText(MIN_BUY_MINOR)}.`, detail: 'Below that it is mostly commission.' };
  if (amount > cash) return { level: 'stop', title: `It only has ${poundsText(cash)} in cash.`, detail: 'Give it more capital with Capital, or sell something first.' };

  const worth = agent.equityMinor === null ? cash + agent.holdings.reduce((s, h) => s + BigInt(h.costBasisMinor), 0n) : BigInt(agent.equityMinor);
  const maxOrder = (worth * BigInt(Math.round(agent.maxOrderPct * 100))) / 10000n;
  if (amount > maxOrder) return { level: 'stop', title: `Its largest single order is ${poundsText(maxOrder)}.`, detail: 'Change that with Limits if you mean to.' };

  // Commission as a share of the purchase, in hundredths of a percent.
  const costBp = Number((COMMISSION_MINOR * 10000n) / amount);
  const costPct = (costBp / 100).toFixed(1);
  const roundTrip = ((costBp * 2) / 100).toFixed(1);
  const how = 'Paper orders fill at the latest closing price, a little worse for the spread, so the exact number of shares appears once it is done.';
  if (costBp >= 200) {
    return {
      level: 'warn',
      title: `${COMMISSION_TEXT} of this is commission: ${costPct}% gone before the share moves.`,
      detail: `Selling later costs another ${COMMISSION_TEXT}, so it must rise about ${roundTrip}% just to get back to level. Fewer, larger purchases lose less this way. You can still go ahead. ${how}`,
    };
  }
  return {
    level: 'ok',
    title: `${COMMISSION_TEXT} of this is commission (${costPct}%).`,
    detail: `Selling later costs another ${COMMISSION_TEXT}. That leaves ${poundsText(cash - amount)} in cash. ${how}`,
  };
}

export function sellAdvice(agent: AgentView, symbol: string, qtyText: string | 'all'): CapitalAdvice {
  const holding = agent.holdings.find((h) => h.symbol === symbol);
  const held = holding ? parseShares(holding.qty) : null;
  if (!holding || held === null || held <= 0n) return { level: 'stop', title: `It holds no ${symbol}.`, detail: '' };
  const qty = qtyText === 'all' ? held : parseShares(qtyText);
  if (qty === null || qty <= 0n) return { level: 'stop', title: 'Enter how many shares to sell, like 2 or 0.5.', detail: '' };
  if (qty > held) return { level: 'stop', title: `It only holds ${holding.qty.replace(/\.?0+$/, '')} ${symbol}.`, detail: '' };

  const cost = (BigInt(holding.costBasisMinor) * qty) / held;
  if (holding.marketValueMinor === null) {
    return { level: 'warn', title: 'There is no current price for this share.', detail: 'The order may be refused until one arrives. Prices are fetched each weekday morning and evening.' };
  }
  const value = (BigInt(holding.marketValueMinor) * qty) / held;
  const back = value - COMMISSION_MINOR;
  const gain = back - cost;
  const word = gain >= 0n ? 'gain' : 'loss';
  return {
    level: 'ok',
    title: `About ${poundsText(back > 0n ? back : 0n)} comes back as cash, after ${COMMISSION_TEXT} commission.`,
    detail: `That locks in a ${word} of about ${poundsText(gain >= 0n ? gain : -gain)} against what these shares cost. Once sold it is final; the cash stays with this agent until you spend it or take it back with Capital.`,
  };
}
