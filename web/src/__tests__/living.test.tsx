/**
 * The living cards: what each agent is doing, when it acts next, what it did
 * today, and the research agent's forecast record.
 *
 * What must hold: the schedule matches the scheduled functions (weekdays,
 * UTC), a problem outranks activity, nothing claims an agent is doing
 * something it is not, the benchmark keeps its plain name, and signed figures
 * carry a real minus.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ActivityItem, ForecastRecord, ResearchView } from '../lib/api';
import { countdown, forecastVerdict, latestMoment, livingState, nextSlot, SCHEDULE, weekStart } from '../lib/living';
import { ForecastCard, LiveStrip, WhatHappened } from '../components/panel/Living';
import { setBenchmark } from '../lib/benchmark';
import { agent } from './fixtures';

afterEach(cleanup);
setBenchmark('World index fund', 'VWRP');

// Wednesday 9 December 2026, 09:12 UTC.
const now = new Date('2026-12-09T09:12:00Z');

const reader = agent({ id: 'reader', name: 'Research', strategy: 'research', holdings: [], universe: ['AZN', 'GSK'], cashMinor: '10000', allocatedMinor: '10000', equityMinor: '10000' });

const research = (over: Partial<ResearchView> = {}): ResearchView => ({
  ready: { firecrawl: true, anthropic: true },
  runs: [
    { agentId: 'reader', startedAt: '2026-12-09T08:05:00Z', finishedAt: '2026-12-09T08:07:00Z', status: 'ok', detail: null, documents: 14, notes: 6, inputTokens: 40000, outputTokens: 4000, pagesRead: 18, holds: 5, buys: 1, sells: 0 },
  ],
  notes: [],
  week: [{ agentId: 'reader', runs: 1, documents: 14, notes: 6, inputTokens: 40000, outputTokens: 4000 }],
  forecasts: [],
  memory: [],
  ...over,
});

const fill: ActivityItem = { at: '2026-12-09T09:11:30Z', kind: 'fill', agentId: 'reader', title: 'Bought 0.17 AZN at £141.12', tags: ['placed by the agent', 'fee £1.00'], amountMinor: '-2499' };
const readRun: ActivityItem = { at: '2026-12-09T08:07:00Z', kind: 'research', agentId: 'reader', title: 'Read 14 articles on 6 shares and wrote 6 notes: 5 hold, 1 buy', tags: [], amountMinor: null };

describe('the schedule', () => {
  it('follows the scheduled functions: weekdays, UTC', () => {
    expect(nextSlot(SCHEDULE.agents, now).toISOString()).toBe('2026-12-09T13:11:00.000Z');
    expect(nextSlot(SCHEDULE.research, now).toISOString()).toBe('2026-12-10T08:05:00.000Z');
    // Friday afternoon: the next agent run is Monday morning.
    expect(nextSlot(SCHEDULE.agents, new Date('2026-12-11T14:00:00Z')).toISOString()).toBe('2026-12-14T09:11:00.000Z');
    expect(weekStart(now).toISOString()).toBe('2026-12-07T00:00:00.000Z');
  });

  it('counts down in plain units', () => {
    expect(countdown(now, new Date('2026-12-09T09:15:00Z'))).toBe('3m');
    expect(countdown(now, new Date('2026-12-10T08:05:00Z'))).toBe('22h 53m');
    expect(countdown(now, new Date('2026-12-12T10:12:00Z'))).toBe('3d 1h');
  });
});

describe('a research agent through its day', () => {
  it('reading now: says so, and that its notes come next', () => {
    const l = livingState(reader, {
      research: research({ runs: [{ ...research().runs[0]!, status: 'running', finishedAt: null }] }),
      items: [],
      now,
    });
    expect(l.badge).toEqual({ label: 'Reading the news', tone: 'live' });
    expect(l.next).toBe('Writing its notes now');
    expect(l.timeline.map((e) => e.text)).toEqual(['Started reading the news', 'Reading the news now…']);
  });

  it('notes waiting: says when it will act on them', () => {
    const l = livingState(reader, {
      research: research({ notes: [{ id: '1', agentId: 'reader', symbol: 'AZN', createdAt: '2026-12-09T08:07:00Z', summary: '', sentiment: 'positive', action: 'buy', sizePct: 20, confidence: 'medium', reason: 'r', sources: [], status: 'pending', statusReason: null, movePct: null, benchMovePct: null, beatChance: 60 }] }),
      items: [readRun],
      now: new Date('2026-12-09T08:30:00Z'),
    });
    expect(l.badge.label).toBe('Notes ready');
    expect(l.next).toMatch(/^Acts on its notes at 09:11, in 41m$/);
    expect(l.diary).toBe('Read 14 articles and wrote 6 notes (5 hold, 1 buy). Its suggestions wait for the next agent run.');
  });

  it('after a trade: acted today, with the trade on its timeline and in its diary', () => {
    const l = livingState(reader, { research: research(), items: [fill, readRun], now });
    expect(l.badge).toEqual({ label: 'Acted today', tone: 'acted' });
    expect(l.dayLabel).toBe('Today');
    expect(l.timeline.map((e) => e.text)).toEqual([
      'Started reading the news',
      'Read 14 articles on 6 shares and wrote 6 notes: 5 hold, 1 buy',
      'Bought 0.17 AZN at £141.12, £24.99 in all',
    ]);
    expect(l.diary).toBe('Read 14 articles and wrote 6 notes (5 hold, 1 buy). Bought 0.17 AZN.');
    expect(l.week).toEqual([
      { value: '14', label: 'articles read' },
      { value: '6', label: 'notes' },
      { value: '1', label: 'trades' },
      { value: '$0.24', label: 'AI cost' },
    ]);
  });

  it('keys missing outranks everything it might otherwise say', () => {
    const l = livingState(reader, { research: research({ ready: { firecrawl: true, anthropic: false } }), items: [fill], now });
    expect(l.badge).toEqual({ label: 'Not set up', tone: 'warn' });
    expect(l.next).toBe('Nothing until its keys are set');
  });
});

describe('other agents', () => {
  it('a halted agent is frozen, and nothing is promised next', () => {
    const l = livingState(agent({ status: 'halted' }), { research: research(), items: [], now });
    expect(l.badge).toEqual({ label: 'Halted', tone: 'warn' });
    expect(l.next).toBe('Nothing until you start it');
    expect(l.diary).toMatch(/frozen/);
  });

  it('your own picks wait for you, and say cash is still measured', () => {
    const l = livingState(agent({ id: 'mine', strategy: 'manual', holdings: [] }), { research: research(), items: [], now });
    expect(l.badge.label).toBe('Waiting for you');
    expect(l.next).toBe('Whenever you decide');
    expect(l.diary).toMatch(/No trades yet/);
  });

  it('shows the last active day when nothing happened today, and a signed today figure', () => {
    const l = livingState(agent(), { research: research(), items: [{ ...fill, agentId: 'momentum-1', at: '2026-12-04T09:11:00Z' }], now });
    expect(l.dayLabel).toBe('Last active Fri 4 Dec');
    expect(l.next).toBe('Next run at 13:11, in 3h 59m');
    expect(l.week.find((w) => w.label === 'today')?.value).toBe('−£4.10');
  });
});

describe('a trade moment', () => {
  it('is a fill in the last hour, and only that', () => {
    expect(latestMoment([fill], now)).toBe(fill);
    expect(latestMoment([fill], new Date('2026-12-09T10:30:00Z'))).toBeNull();
    expect(latestMoment([readRun], now)).toBeNull();
  });
});

describe('the forecast record', () => {
  const rec = (over: Partial<ForecastRecord>): ForecastRecord => ({
    agentId: 'reader', made: 6, scored: 0, calls: 0, cameTrue: 0, brier: null, meanConfidence: null, oldestWaitingAt: '2026-12-09T08:07:00Z', minScored: 30, horizonDays: 20, ...over,
  });

  it('says too early until enough are scored, then compares with a coin', () => {
    expect(forecastVerdict(undefined).title).toBe('No forecasts yet');
    expect(forecastVerdict(rec({})).body).toMatch(/first around 7 Jan/);
    expect(forecastVerdict(rec({ scored: 12, calls: 12, cameTrue: 7, brier: 0.27 })).title).toBe('12 scored: too few to tell');
    const v = forecastVerdict(rec({ scored: 34, calls: 30, cameTrue: 16, brier: 0.26, meanConfidence: 64 }));
    expect(v.title).toBe('No better than a coin toss');
    expect(v.body).toMatch(/overconfident/);
  });

  it('shows its memory with the benchmark by its plain name and real minus signs', () => {
    render(
      <ForecastCard
        guide
        agents={[reader]}
        research={research({ memory: [{ agentId: 'reader', symbol: 'HSBA', at: '2026-12-08T08:07:00Z', action: 'hold', sizePct: 0, beatChance: 45, reason: 'r', sharePct: -0.6, benchPct: -0.3 }] })}
      />,
    );
    expect(screen.getByText('−0.6%')).toBeTruthy();
    expect(screen.getByText('World index fund')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/VWRP/);
  });
});

describe('rendering', () => {
  it('the live strip shows the badge, what is next, the week and the diary', () => {
    render(<LiveStrip living={livingState(reader, { research: research(), items: [fill, readRun], now })} />);
    expect(screen.getByText('Acted today')).toBeTruthy();
    expect(screen.getByText('articles read')).toBeTruthy();
    expect(screen.getByText(/Bought 0\.17 AZN\.$/)).toBeTruthy();
  });

  it('what happened names the agent and what is coming up', () => {
    render(<WhatHappened items={[fill, readRun]} agents={[reader]} colors={new Map()} now={now} onAll={() => undefined} />);
    expect(document.querySelector('.happened-list')?.textContent).toMatch(/Research ▲ bought 0\.17 AZN/);
    expect(document.querySelector('.coming')?.textContent).toMatch(/agents run 13:11 \(in 3h 59m\)/);
  });
});
