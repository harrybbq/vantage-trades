/**
 * Trading by hand, for a "My own picks" agent.
 *
 * The dialog guides size and cost and must never have a view on the share.
 * Its button stays dead for anything the server would refuse, and a retry
 * after a timeout must be the same order, not a second one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as api from '../lib/api';
import { TradeDialog } from '../components/dialogs';
import { AgentPanel } from '../components/panel/Sections';
import { buyAdvice, nextStep, integrityOf, sellAdvice, verdictFor } from '../lib/guidance';
import { agent, view } from './fixtures';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const picks = (over: Parameters<typeof agent>[0] = {}) =>
  agent({
    id: 'picks',
    name: 'My own picks',
    strategy: 'manual',
    allocatedMinor: '10000',
    cashMinor: '10000',
    equityMinor: '10000',
    realisedMinor: '0',
    maxOrderPct: 100,
    dailyLossCapPct: null,
    universe: [],
    holdings: [],
    todayMinor: '0',
    ...over,
  });

const holding = { symbol: 'AZN', qty: '0.50000000', costBasisMinor: '5000', marketValueMinor: '5600' };
const actions = { onLimits: vi.fn(), onCapital: vi.fn(), onUniverse: vi.fn(), onHalt: vi.fn(), onStart: vi.fn(), onKill: vi.fn(), onBuy: vi.fn(), onSell: vi.fn() };

describe('advice beside a hand buy', () => {
  it('stops anything above the agent’s cash or below the smallest purchase', () => {
    expect(buyAdvice(picks(), 'AZN', '100.01').level).toBe('stop');
    expect(buyAdvice(picks(), 'AZN', '4.99').title).toMatch(/smallest purchase is £5\.00/);
    expect(buyAdvice(picks(), '', '50').level).toBe('stop');
    expect(buyAdvice(picks(), 'AZN', 'fifty').level).toBe('stop');
  });

  it('says what commission costs as a share of a small purchase', () => {
    const small = buyAdvice(picks(), 'AZN', '25');
    expect(small.level).toBe('warn');
    expect(small.title).toMatch(/4\.0% gone before the share moves/);
    expect(small.detail).toMatch(/rise about 8\.0% just to get back to level/);

    const larger = buyAdvice(picks(), 'AZN', '100');
    expect(larger.level).toBe('ok');
    expect(larger.title).toMatch(/commission \(1\.0%\)/);
  });

  it('respects a largest-order limit the owner has set', () => {
    expect(buyAdvice(picks({ maxOrderPct: 25 }), 'AZN', '30').title).toMatch(/largest single order is £25\.00/);
  });
});

describe('advice beside a hand sell', () => {
  it('says what comes back and what it locks in, for all or part', () => {
    const a = picks({ holdings: [holding], cashMinor: '5000' });
    const all = sellAdvice(a, 'AZN', 'all');
    expect(all.title).toMatch(/About £55\.00 comes back as cash/);
    expect(all.detail).toMatch(/gain of about £5\.00/);

    const half = sellAdvice(a, 'AZN', '0.25');
    expect(half.title).toMatch(/About £27\.00 comes back/);
    expect(sellAdvice(a, 'AZN', '0.6').level).toBe('stop');
    expect(sellAdvice(a, 'GSK', 'all').level).toBe('stop');
  });

  it('calls a loss a loss', () => {
    const a = picks({ holdings: [{ ...holding, marketValueMinor: '4000' }] });
    expect(sellAdvice(a, 'AZN', 'all').detail).toMatch(/loss of about £11\.00/);
  });
});

describe('the trade dialog', () => {
  it('keeps Buy dead until the amount fits, then sends the order with its reason', async () => {
    const place = vi.spyOn(api, 'placeOrder').mockResolvedValue(view());
    const onClose = vi.fn();
    render(<TradeDialog agent={picks()} side="buy" onClose={onClose} onDone={vi.fn()} />);
    const go = screen.getByRole('button', { name: 'Place paper buy' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);

    await userEvent.type(screen.getByPlaceholderText('A few letters'), 'azn');
    await userEvent.type(screen.getByPlaceholderText('50.00'), '500');
    expect(go.disabled).toBe(true);
    expect(screen.getByText(/It only has £100\.00 in cash/)).toBeTruthy();

    await userEvent.clear(screen.getByPlaceholderText('50.00'));
    await userEvent.type(screen.getByPlaceholderText('50.00'), '60');
    await userEvent.type(screen.getByPlaceholderText(/Your reason/), 'trying it');
    expect(go.disabled).toBe(false);
    await userEvent.click(go);

    await waitFor(() => expect(place).toHaveBeenCalledOnce());
    const [agentId, order, note, key] = place.mock.calls[0]!;
    expect(agentId).toBe('picks');
    expect(order).toEqual({ side: 'buy', symbol: 'AZN', amount: '60' });
    expect(note).toBe('trying it');
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('repeats the same order after a timeout, and a new one after a refusal', async () => {
    const place = vi
      .spyOn(api, 'placeOrder')
      .mockRejectedValueOnce(new api.ApiError('Could not reach the control API.', 0))
      .mockRejectedValueOnce(new api.ApiError('There is no price for AZN.', 400))
      .mockResolvedValue(view());
    render(<TradeDialog agent={picks()} side="buy" onClose={vi.fn()} onDone={vi.fn()} />);
    await userEvent.type(screen.getByPlaceholderText('A few letters'), 'AZN');
    await userEvent.type(screen.getByPlaceholderText('50.00'), '60');
    const go = screen.getByRole('button', { name: 'Place paper buy' });

    await userEvent.click(go);
    expect(await screen.findByText(/Nothing has been placed twice/)).toBeTruthy();
    await userEvent.click(go);
    expect(await screen.findByText('There is no price for AZN.')).toBeTruthy();
    await userEvent.click(go);
    await waitFor(() => expect(place).toHaveBeenCalledTimes(3));

    const keys = place.mock.calls.map((c) => c[3]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('sells all by default, or a typed number of shares', async () => {
    const place = vi.spyOn(api, 'placeOrder').mockResolvedValue(view());
    const a = picks({ holdings: [holding], cashMinor: '5000' });
    render(<TradeDialog agent={a} side="sell" symbol="AZN" onClose={vi.fn()} onDone={vi.fn()} />);
    await userEvent.type(screen.getByLabelText('Number of shares to sell'), '0.25');
    await userEvent.click(screen.getByRole('button', { name: 'Place paper sell' }));
    await waitFor(() => expect(place).toHaveBeenCalledOnce());
    expect(place.mock.calls[0]![1]).toEqual({ side: 'sell', symbol: 'AZN', qty: '0.25' });
  });

  it('never suggests a share', () => {
    render(<TradeDialog agent={picks()} side="buy" onClose={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getByText(/This panel will never suggest what\s+to buy/)).toBeTruthy();
    expect((screen.getByPlaceholderText('A few letters') as HTMLInputElement).value).toBe('');
  });
});

describe('a hand-traded agent’s card', () => {
  it('has Buy and a Sell per holding, and no share list to manage', async () => {
    render(<AgentPanel agent={picks({ holdings: [holding] })} color="var(--a1)" series={undefined} busy={false} first={false} {...actions} />);
    expect(screen.queryByRole('button', { name: 'Universe' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Buy…' }));
    expect(actions.onBuy).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Sell…' }));
    expect(actions.onSell).toHaveBeenCalledWith('AZN');
  });

  it('cannot be traded until it is started', () => {
    render(<AgentPanel agent={picks({ status: 'idle' })} color="var(--a1)" series={undefined} busy={false} first={false} {...actions} />);
    expect((screen.getByRole('button', { name: 'Buy…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('gives a rule-following agent no Buy button', () => {
    render(<AgentPanel agent={agent()} color="var(--a1)" series={undefined} busy={false} first={false} {...actions} />);
    expect(screen.queryByRole('button', { name: 'Buy…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sell…' })).toBeNull();
  });
});

describe('guidance for a hand-traded agent', () => {
  it('is ready to start with capital alone, with no share list asked for', () => {
    const idle = picks({ status: 'idle' });
    expect(verdictFor(idle, []).title).toBe('Ready to start');
    const v = view({ agents: [idle], allocatedMinor: '10000' });
    expect(nextStep(v, integrityOf(v)).title).toBe('Start My own picks');
  });

  it('waits for the owner without hurrying them', () => {
    const running = picks({ feesMinor: '0' });
    expect(verdictFor(running, []).title).toBe('Waiting for your first order');
    const v = view({ agents: [running], allocatedMinor: '10000' });
    const step = nextStep(v, integrityOf(v));
    expect(step.title).toBe('My own picks is ready when you are');
    expect(step.why).toMatch(/There is no hurry/);
  });
});
