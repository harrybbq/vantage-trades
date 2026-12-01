/**
 * Hand orders, for a "My own picks" agent.
 *
 * The owner types these, so the cases that matter are the ones typing gets
 * wrong: spending more than the agent has, selling more than it holds,
 * pressing the button twice, and nudging an agent that is supposed to be
 * following a rule.
 */

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { inTransaction, closePool, getPool } from '../src/db.js';
import { parseMoney, parseQty } from '../src/money.js';
import { PaperBroker } from '../src/broker/paper.js';
import { recordDeposit, allocate } from '../src/ledger/allocation.js';
import { createAgent } from '../src/ledger/agents.js';
import { halt, start } from '../src/ledger/control.js';
import { agentEquity } from '../src/ledger/equity.js';
import { placeManualOrder, ManualOrderRefused } from '../src/pipeline/manual.js';
import { runAllAgents } from '../src/jobs/run-agents.js';
import { runDailyReconcile } from '../src/jobs/daily-reconcile.js';
import { readiness, activity } from '../src/api/insights.js';
import { doCreateAgent, doPlaceOrder } from '../src/api/actions.js';
import { resetData, newAgent } from './helpers.js';

const broker = () => new PaperBroker(getPool());
const noFeed = { priceSymbol: async () => ({ priced: false, reason: 'the feed is switched off in tests' }) };
const KEY = '11111111-2222-3333-4444-555555555555';

beforeEach(async () => {
  await resetData();
  await getPool().query(`truncate paper.fills, paper.orders, paper.positions, paper.market_prices restart identity cascade`);
  await getPool().query(`update paper.account set cash_minor = 0`);
  await broker().fundAccount(parseMoney('500.00'));
  await inTransaction((tx) => recordDeposit(tx, parseMoney('500.00'), new Date(), 'bank-transfer'));
  await broker().setPrice('AZN', parseMoney('100.00'));
});
afterAll(closePool);

async function picks(capital = '100.00', id = 'picks'): Promise<void> {
  await inTransaction(async (tx) => {
    await createAgent(tx, { id, name: 'My own picks', strategy: 'manual' });
    await allocate(tx, id, parseMoney(capital));
    await start(tx, id, 'test');
  });
}

const equity = (id = 'picks') => inTransaction((tx) => agentEquity(tx, id));
const orders = async () => Number((await getPool().query('select count(*)::int as n from ledger.orders')).rows[0].n);

describe('a hand buy', () => {
  it('spends no more than the amount asked for, commission included', async () => {
    await picks();
    const before = (await equity()).cashMinor;
    const result = await placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'azn', amountMinor: parseMoney('50.00') }, 'owner', noFeed);

    expect(result.filled).toBe(true);
    expect(result.summary).toMatch(/^Bought .* AZN at £100\.\d\d a share: £\d+\.\d\d in all, including £1\.00 commission\.$/);

    const after = await equity();
    const spent = before - after.cashMinor;
    expect(spent).toBeLessThanOrEqual(parseMoney('50.00'));
    expect(spent).toBeGreaterThan(parseMoney('49.90'));
    expect(after.holdings.map((h) => h.symbol)).toEqual(['AZN']);
  });

  it('may spend every penny the agent has, and still reconciles', async () => {
    await picks();
    await placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('100.00') }, 'owner', noFeed);
    expect((await equity()).cashMinor).toBeGreaterThanOrEqual(0n);
    expect(await runDailyReconcile(broker())).toBe(true);
  });

  it('adds the share to the agent’s list, so the order is the permission', async () => {
    await picks();
    await placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('20.00') }, 'owner', noFeed);
    const u = await getPool().query(`select symbol from ledger.agent_universe where agent_id = 'picks'`);
    expect(u.rows.map((r) => r.symbol)).toEqual(['AZN']);
  });

  it('is refused above the agent’s cash, and nothing is placed', async () => {
    await picks();
    await expect(
      placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('100.01') }, 'owner', noFeed),
    ).rejects.toThrow(/has £100\.00 in cash/);
    expect(await orders()).toBe(0);
  });

  it('is refused when too small to be worth the commission', async () => {
    await picks();
    await expect(
      placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('4.99') }, 'owner', noFeed),
    ).rejects.toThrow(/smallest purchase is £5\.00/);
  });

  it('fetches a price for a share nobody has asked about, and refuses if there is none', async () => {
    await picks();
    const asked: string[] = [];
    const feed = {
      priceSymbol: async (symbol: string) => {
        asked.push(symbol);
        await broker().setPrice(symbol, parseMoney('12.50'));
        return { priced: true };
      },
    };
    const ok = await placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'GSK', amountMinor: parseMoney('30.00') }, 'owner', feed);
    expect(asked).toEqual(['GSK']);
    expect(ok.summary).toMatch(/Bought .* GSK/);

    await expect(
      placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'NOPE', amountMinor: parseMoney('30.00') }, 'owner', noFeed),
    ).rejects.toThrow(/no price for NOPE.*switched off in tests/);
    expect(await orders()).toBe(1);
  });

  it('keeps the owner’s reason with the order and shows it in Activity', async () => {
    await picks();
    await placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('50.00'), note: '  results looked strong  ' }, 'owner', noFeed);
    const items = await inTransaction((tx) => activity(tx, 20));
    const fill = items.find((i) => i.kind === 'fill');
    expect(fill?.tags).toContain('placed by you');
    expect(fill?.tags).toContain('“results looked strong”');
  });
});

describe('pressing the button twice', () => {
  it('places one order, not two', async () => {
    await picks();
    const input = { agentId: 'picks', side: 'buy' as const, symbol: 'AZN', amountMinor: parseMoney('40.00'), key: KEY };
    const first = await placeManualOrder(broker(), input, 'owner', noFeed);
    const cash = (await equity()).cashMinor;
    const second = await placeManualOrder(broker(), input, 'owner', noFeed);

    expect(await orders()).toBe(1);
    expect((await equity()).cashMinor).toBe(cash);
    // The repeat reports the trade that did happen, not a second one.
    expect(second.summary).toBe(first.summary);
  });
});

describe('a hand sell', () => {
  it('sells everything, and the cash comes back to the agent', async () => {
    await picks();
    await placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('60.00') }, 'owner', noFeed);
    const result = await placeManualOrder(broker(), { agentId: 'picks', side: 'sell', symbol: 'AZN', qty: 'all' }, 'owner', noFeed);

    expect(result.summary).toMatch(/^Sold .* AZN .* back as cash, after £1\.00 commission\.$/);
    const after = await equity();
    expect(after.holdings).toEqual([]);
    // Two commissions and two spreads: a round trip costs a little over £2.
    expect(after.cashMinor).toBeLessThan(parseMoney('98.00'));
    expect(after.cashMinor).toBeGreaterThan(parseMoney('97.50'));
    expect(await runDailyReconcile(broker())).toBe(true);
  });

  it('cannot sell more than this agent holds, even when another agent holds the same share', async () => {
    await picks();
    await picks('100.00', 'picks-2');
    await placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('30.00') }, 'owner', noFeed);
    await placeManualOrder(broker(), { agentId: 'picks-2', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('90.00') }, 'owner', noFeed);

    await expect(
      placeManualOrder(broker(), { agentId: 'picks', side: 'sell', symbol: 'AZN', qty: parseQty('0.5') }, 'owner', noFeed),
    ).rejects.toThrow(/it cannot sell 0\.5/);
    await expect(
      placeManualOrder(broker(), { agentId: 'picks', side: 'sell', symbol: 'GSK', qty: 'all' }, 'owner', noFeed),
    ).rejects.toThrow(/holds no GSK/);
  });
});

describe('who may be traded by hand', () => {
  it('refuses an agent that follows a rule', async () => {
    await inTransaction(async (tx) => {
      await newAgent(tx, 'rule-1', 'Rule', ['AZN']);
      await allocate(tx, 'rule-1', parseMoney('100.00'));
      await start(tx, 'rule-1', 'test');
    });
    await expect(
      placeManualOrder(broker(), { agentId: 'rule-1', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('20.00') }, 'owner', noFeed),
    ).rejects.toThrow(ManualOrderRefused);
    expect(await orders()).toBe(0);
  });

  it('refuses while the agent is halted or not yet started', async () => {
    await picks();
    await inTransaction((tx) => halt(tx, 'picks', 'owner', 'thinking'));
    await expect(
      placeManualOrder(broker(), { agentId: 'picks', side: 'buy', symbol: 'AZN', amountMinor: parseMoney('20.00') }, 'owner', noFeed),
    ).rejects.toThrow(/is halted, not running/);
    expect(await orders()).toBe(0);
  });
});

describe('the scheduled run and the checklist', () => {
  it('never gives a hand-traded agent a rule to run', async () => {
    await picks();
    const picked: string[] = [];
    await runAllAgents(broker(), (agent) => {
      picked.push(agent.id);
      throw new Error('should not be asked');
    });
    expect(picked).toEqual([]);
    expect(await orders()).toBe(0);
  });

  it('does not ask a hand-traded agent for a daily loss cap', async () => {
    await picks();
    const r = await inTransaction((tx) => readiness(tx));
    expect(r.agentsActive).toBe(0);
  });
});

describe('through the control API', () => {
  it('creates the agent, places a buy by amount and answers with what happened', async () => {
    await doCreateAgent({ id: 'mine', name: 'My own picks', strategy: 'manual' }, 'owner');
    await inTransaction(async (tx) => {
      await allocate(tx, 'mine', parseMoney('100.00'));
      await start(tx, 'mine', 'test');
    });
    const view = await doPlaceOrder({ agentId: 'mine', side: 'buy', symbol: 'AZN', amount: '25.00', note: 'trying it', key: KEY }, 'owner', noFeed);
    expect(view.notice).toMatch(/^Bought /);
    const mine = view.agents.find((a) => a.id === 'mine');
    expect(mine?.strategy).toBe('manual');
    expect(mine?.dailyLossCapPct).toBeNull();
    expect(mine?.holdings).toHaveLength(1);
  });

  it('turns a bad quantity or side into a message, not an order', async () => {
    await picks();
    await expect(doPlaceOrder({ agentId: 'picks', side: 'sell', symbol: 'AZN', qty: 'lots' }, 'owner', noFeed)).rejects.toThrow(/must be a number/);
    await expect(doPlaceOrder({ agentId: 'picks', side: 'short', symbol: 'AZN', amount: '10' }, 'owner', noFeed)).rejects.toThrow(/"buy" or "sell"/);
    expect(await orders()).toBe(0);
  });
});
