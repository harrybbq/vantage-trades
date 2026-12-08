/**
 * The ten-second summary at the top of the page.
 *
 * It must agree with the detail below, say the price date, carry a real sign
 * on every figure, never pin a mixed result on one agent, and treat an agent
 * left with no money as parked rather than as a job to do.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AtAGlance } from '../components/panel/AtAGlance';
import { addTradingDays, fundChange, glanceRow, headline, signedPct } from '../lib/glance';
import { integrityOf, nextStep } from '../lib/guidance';
import { setBenchmark } from '../lib/benchmark';
import type { Readiness } from '../lib/api';
import { agent, view } from './fixtures';

afterEach(cleanup);
setBenchmark('World index fund', 'VWRP');

// The live run on 8 Dec: £300 in the index fund, £100 by hand, £100 in the pool.
const index = agent({ id: 'world-index-fund', name: 'World index fund', strategy: 'hold', allocatedMinor: '30000', cashMinor: '779', equityMinor: '29337', dailyLossCapPct: null, maxOrderPct: 100, universe: ['VWRP'], startedAt: '2026-12-01T08:56:14.000Z', createdAt: '2026-12-01T08:56:14.000Z', holdings: [{ symbol: 'VWRP', qty: '2.05421431', costBasisMinor: '29121', marketValueMinor: '28558' }] });
const picks = agent({ id: 'my-own-picks', name: 'My own picks', strategy: 'manual', allocatedMinor: '10000', cashMinor: '10000', equityMinor: '10000', dailyLossCapPct: null, universe: [], holdings: [], startedAt: '2026-12-01T08:56:14.000Z', createdAt: '2026-12-01T08:56:14.000Z' });
const parked = agent({ id: 'momentum-1', name: 'momentum-1', status: 'idle', allocatedMinor: '0', cashMinor: '0', equityMinor: '0', universe: [], holdings: [], startedAt: null, createdAt: '2026-08-04T03:04:32.000Z' });
const live = view({ agents: [parked, index, picks], unallocatedMinor: '10000', allocatedMinor: '40000', totalEquityMinor: '49337', alerts: { channel: 'push' }, pricesAsOf: '2026-12-07T16:35:00.000Z' });
const readiness: Readiness = { tradingDays: 5, cleanStreak: 5, killTested: false, agentsWithLimits: 0, agentsActive: 0, minTradingDays: 60, minCleanNights: 20 };

describe('the summary figures', () => {
  it('measures the whole fund against what was put in, since the first agent got money', () => {
    const c = fundChange(live);
    expect(c).toMatchObject({ totalMinor: 49337n, putInMinor: 50000n, changeMinor: -663n, changePct: -1.32, since: '2026-12-01T08:56:14.000Z' });
  });

  it('says where the move came from only when one agent accounts for most of it', () => {
    expect(headline(live, fundChange(live), 'since 1 Dec')).toBe('Down £6.63 since 1 Dec, all of it the world index fund moving with the market.');
    // Two agents pulling opposite ways: no single culprit.
    const mixed = view({ ...live, agents: [index, { ...picks, equityMinor: '10500' }], totalEquityMinor: '49837' });
    expect(headline(mixed, fundChange(mixed), 'since 1 Dec')).toBe('Down £1.63 since 1 Dec.');
  });

  it('signs every percentage with a real minus', () => {
    expect([signedPct(-1.32), signedPct(0.57), signedPct(0), signedPct(null)]).toEqual(['−1.32%', '+0.57%', '0.00%', '—']);
  });

  it('counts trading days, skipping weekends', () => {
    expect(addTradingDays(new Date('2026-12-04T12:00:00Z'), 1).toISOString().slice(0, 10)).toBe('2026-12-07');
  });
});

describe('each agent in one line', () => {
  it('calls the index fund the benchmark rather than showing it behind itself', () => {
    expect(glanceRow(index, undefined)).toMatchObject({ kind: 'Index fund', vsIndex: 'benchmark', doing: 'Holding the world index fund', sinceStartMinor: -663n });
  });

  it('shows a parked agent as parked, with no record to compare', () => {
    expect(glanceRow(parked, undefined)).toMatchObject({ vsIndex: 'none', tone: 'quiet', doing: 'Parked: no money, not started', sinceStartMinor: null });
  });

  it('says plainly when your own picks have not traded', () => {
    expect(glanceRow(picks, undefined).doing).toBe('No trades yet: all cash');
  });
});

describe('the next step', () => {
  it('does not ask you to fund a test agent left over from before the run', () => {
    expect(nextStep(live, integrityOf(live)).title).not.toMatch(/momentum-1/);
  });

  it('still asks you to set up an agent added after the run began', () => {
    const fresh = { ...parked, id: 'rule-2', name: 'Rule two', createdAt: '2026-12-05T10:00:00.000Z' };
    const v = view({ ...live, agents: [...live.agents, fresh] });
    expect(nextStep(v, integrityOf(v)).title).toBe('Give Rule two some capital');
  });
});

describe('the summary on screen', () => {
  const show = () =>
    render(<AtAGlance view={live} readiness={readiness} series={new Map()} colors={new Map()} integrity={integrityOf(live)} next={nextStep(live, integrityOf(live))} />);

  it('answers the three questions: how much, can I trust it, how far through', () => {
    show();
    expect(screen.getByText('£493.37')).toBeTruthy();
    expect(screen.getByText('Valued at Mon 7 Dec closing prices')).toBeTruthy();
    expect(screen.getByText('Books match the broker')).toBeTruthy();
    expect(screen.getByText('5 clean nights in a row')).toBeTruthy();
    expect(screen.getByText('Day 5 of 60')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('5');
  });

  it('lists every agent and the pool, and never shows the share code for the benchmark', () => {
    show();
    for (const name of ['World index fund', 'My own picks', 'momentum-1', 'Pool']) expect(screen.getByText(name)).toBeTruthy();
    expect(document.querySelector('.ataglance')?.textContent).not.toMatch(/VWRP/);
  });
});
