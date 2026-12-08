/**
 * Every control-panel action that changes something.
 *
 * These are the only write paths the UI has. Each takes an explicit `actor`,
 * which is recorded — when an agent stops trading at 04:00 you want to know
 * whether it halted itself, you halted it, or the global switch caught it.
 *
 * Nothing here trusts an amount, a symbol or an id from the browser. The
 * database constraints are the real guard, but these validate first so the
 * failure is a clear message rather than a raised Postgres exception.
 */

import { inTransaction, getPool } from '../db.js';
import { formatQty, parseMoney, type Minor } from '../money.js';
import { createAgent } from '../ledger/agents.js';
import { allocate, deallocate, recordDeposit, recordWithdrawal } from '../ledger/allocation.js';
import { halt, start, globalHalt, previewKill, setLimits, type KillPreview } from '../ledger/control.js';
import { notify, alertChannel } from '../alerts/notify.js';
import { kill } from '../pipeline/kill.js';
import { tradingBroker } from '../broker/select.js';
import { addToUniverse, removeFromUniverse } from '../ledger/universe.js';
import { controlPanelView, type ControlPanelView } from './view.js';
import { PaperBroker } from '../broker/paper.js';
import { usingPaperBroker } from '../broker/config.js';
import { runDailyReconcile } from '../jobs/daily-reconcile.js';
import { refreshPrices, priceSymbol, checkSymbol } from '../market/feed.js';
import { placeManualOrder, ManualOrderRefused, type ManualDeps, type ManualOrderInput } from '../pipeline/manual.js';
import { parseQty } from '../money.js';

export class ValidationError extends Error {}

const AGENT_ID = /^[a-z0-9][a-z0-9-]{1,62}$/;

function checkAgentId(id: unknown): string {
  if (typeof id !== 'string' || !AGENT_ID.test(id)) {
    throw new ValidationError(
      'agent id must be lowercase letters, digits and hyphens, 2-63 characters',
    );
  }
  return id;
}

/**
 * Parse an amount that arrived over the wire.
 *
 * Accepts a decimal string only. A JSON number would already have been through
 * a double by the time it got here, and `parseMoney` refuses anything it
 * cannot represent exactly rather than rounding it into the ledger.
 */
function checkAmount(raw: unknown): Minor {
  if (typeof raw !== 'string') {
    throw new ValidationError('amount must be a decimal string, e.g. "500.00"');
  }
  let amount: Minor;
  try {
    amount = parseMoney(raw);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'invalid amount');
  }
  if (amount <= 0n) throw new ValidationError('amount must be positive');
  return amount;
}

export async function doCreateAgent(
  input: { id: unknown; name: unknown; strategy?: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const id = checkAgentId(input.id);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw new ValidationError('name is required');
  const strategy = input.strategy ?? 'sma';
  if (strategy !== 'sma' && strategy !== 'hold' && strategy !== 'manual' && strategy !== 'research') {
    throw new ValidationError('strategy must be "sma", "hold", "manual" or "research"');
  }

  return inTransaction(async (tx) => {
    await createAgent(tx, { id, name, strategy });
    // Deliberately no capital, and no universe beyond the benchmark a hold
    // agent exists to buy: a new agent places nothing until it is given
    // capital and started.
    return controlPanelView(tx);
  });
}

/** A percentage from the panel: a number, or a plain decimal string. */
function checkPct(value: unknown, what: string): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,3}(\.\d{1,2})?$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isFinite(n)) throw new ValidationError(`${what} must be a number like 3 or 2.5`);
  return n;
}

export async function doSetLimits(
  input: { agentId: unknown; dailyLossCapPct: unknown; maxOrderPct: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const agentId = checkAgentId(input.agentId);
  const cap = input.dailyLossCapPct === null ? null : checkPct(input.dailyLossCapPct, 'the daily loss cap');
  const order = checkPct(input.maxOrderPct, 'the largest order');

  return inTransaction(async (tx) => {
    try {
      await setLimits(tx, agentId, { dailyLossCapPct: cap, maxOrderPct: order }, actor);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : String(error));
    }
    return controlPanelView(tx);
  });
}

/** Send a test alert, so the owner finds out it works before they need it. */
export async function doTestAlert(): Promise<ControlPanelView> {
  const channel = alertChannel();
  const result = await notify({
    title: 'Vantage Trades: test alert',
    body: 'This is a test. If you can read it, alerts are working.',
  });
  const view = await inTransaction((tx) => controlPanelView(tx));
  const notice =
    result === 'sent'
      ? `Test alert sent by ${channel === 'push' ? 'push notification' : 'email'}. If it has not arrived in a minute, check the setup.`
      : result === 'unconfigured'
        ? 'Alerts are not set up yet, so nothing was sent.'
        : 'The alert could not be sent. The setup looks wrong; the function log says why.';
  return { ...view, notice };
}

/**
 * Record that real cash arrived in the brokerage account.
 *
 * This does not move money — it cannot. Retail broker APIs do not let software
 * deposit or withdraw, which is a deliberate fraud boundary; the transfer
 * happens at your bank and this tells the ledger it happened. Getting that
 * backwards is the difference between bookkeeping and a payment system.
 *
 * The reference is required and unique, so recording the same transfer twice
 * is refused rather than silently doubling the pool.
 */
export async function doRecordDeposit(
  input: { amount: unknown; reference: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const amount = checkAmount(input.amount);
  const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
  if (reference.length < 3) {
    throw new ValidationError(
      'a bank reference is required, so this entry can be matched to the real transfer later',
    );
  }

  return inTransaction(async (tx) => {
    await recordDeposit(tx, amount, new Date(), `deposit:${reference}`);

    // In paper mode the bank transfer is simulated too, so the simulator has
    // to be told the cash arrived. Nothing else will tell it: there is no real
    // bank on the other end. Without this the very first thing the owner does
    // — record cash in — makes the ledger diverge from the broker by exactly
    // that amount, and the app's loudest alarm fires over its own missing
    // wiring. A false alarm on day one is how you learn to ignore the real one.
    //
    // Against a real broker this must not happen: the money moved at the bank
    // and the broker already knows. Same transaction either way, so the ledger
    // and the simulator cannot end up disagreeing through a partial failure.
    if (usingPaperBroker()) {
      await new PaperBroker(tx).fundAccount(amount);
    }

    return controlPanelView(tx);
  });
}

/** Record that real cash left the brokerage account. */
export async function doRecordWithdrawal(
  input: { amount: unknown; reference: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const amount = checkAmount(input.amount);
  const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
  if (reference.length < 3) {
    throw new ValidationError('a bank reference is required');
  }

  return inTransaction(async (tx) => {
    await recordWithdrawal(tx, amount, new Date(), `withdrawal:${reference}`);

    // The mirror of the deposit path. The simulator refuses to overdraw, so
    // withdrawing cash that is tied up in positions fails here rather than
    // producing a paper account the ledger cannot be reconciled against.
    if (usingPaperBroker()) {
      await new PaperBroker(tx).withdrawFunds(amount);
    }

    return controlPanelView(tx);
  });
}

/**
 * Run the reconciliation now, rather than waiting for tonight.
 *
 * Safe to expose as a button: it places no orders and moves no capital. It
 * pulls fills, prices what is held, asserts that the agents' equities plus the
 * unallocated pool equal the broker's own figure, and records the answer.
 *
 * Worth having beyond impatience. After fixing a divergence you need to know
 * whether the fix worked, and "wait until tomorrow night" is long enough that
 * the next divergence can arrive before the last one is confirmed cured.
 *
 * Prices are refreshed first. Reconciling against yesterday's marks compares
 * today's positions with stale valuations, which produces a difference that
 * looks like a divergence and is not one — the exact false alarm this system
 * cannot afford.
 */
export async function doReconcileNow(
  _input: Record<string, unknown>,
  _actor: string,
): Promise<ControlPanelView> {
  const prices = await refreshPrices();

  // Said out loud. A refused symbol writes nothing, which is the safe
  // failure — but it also means a feed that is rejecting everything looks
  // exactly like a ledger with nothing to price, and the reconciliation that
  // follows reports clean either way.
  for (const { symbol, reason } of prices.rejected) {
    console.warn(`no price for ${symbol}: ${reason}`);
  }

  let broker;
  try {
    broker = tradingBroker();
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : String(error));
  }
  await runDailyReconcile(broker);

  // Whatever it decided is now the newest row, and the view reads it back —
  // so the panel shows the result rather than this function's opinion of it.
  return inTransaction((tx) => controlPanelView(tx));
}

export async function doAllocate(
  input: { agentId: unknown; amount: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const agentId = checkAgentId(input.agentId);
  const amount = checkAmount(input.amount);

  return inTransaction(async (tx) => {
    await allocate(tx, agentId, amount);
    return controlPanelView(tx);
  });
}

export async function doReturnCapital(
  input: { agentId: unknown; amount: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const agentId = checkAgentId(input.agentId);
  const amount = checkAmount(input.amount);

  return inTransaction(async (tx) => {
    await deallocate(tx, agentId, amount);
    return controlPanelView(tx);
  });
}

export async function doHalt(
  input: { agentId: unknown; reason?: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const agentId = checkAgentId(input.agentId);
  const reason = typeof input.reason === 'string' ? input.reason : undefined;

  return inTransaction(async (tx) => {
    await halt(tx, agentId, actor, reason);
    return controlPanelView(tx);
  });
}

export async function doStart(
  input: { agentId: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const agentId = checkAgentId(input.agentId);

  return inTransaction(async (tx) => {
    await start(tx, agentId, actor);
    return controlPanelView(tx);
  });
}

export async function doGlobalHalt(
  input: { reason?: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const reason = typeof input.reason === 'string' ? input.reason : undefined;

  return inTransaction(async (tx) => {
    await globalHalt(tx, actor, reason);
    return controlPanelView(tx);
  });
}

export interface KillPreviewView {
  agentId: string;
  positions: {
    symbol: string;
    qty: string;
    costBasisMinor: string;
    lastPriceMinor: string | null;
    others: { agentId: string; qty: string }[];
  }[];
  uninvestedCashMinor: string;
  summary: string;
}

/**
 * What killing this agent would sell.
 *
 * Converted to strings here rather than handed straight out: `KillPreview`
 * carries bigints, and `JSON.stringify` throws on those. Every number that
 * leaves this process does so as a string of minor units.
 */
export async function doPreviewKill(input: { agentId: unknown }): Promise<KillPreviewView> {
  const agentId = checkAgentId(input.agentId);
  const preview: KillPreview = await inTransaction((tx) => previewKill(tx, agentId));

  return {
    agentId: preview.agentId,
    positions: preview.positions.map((p) => ({
      symbol: p.symbol,
      qty: formatQty(p.qty),
      costBasisMinor: p.costBasisMinor.toString(),
      lastPriceMinor: p.lastPriceMinor?.toString() ?? null,
      others: p.others.map((o) => ({ agentId: o.agentId, qty: formatQty(o.qty) })),
    })),
    uninvestedCashMinor: preview.uninvestedCashMinor.toString(),
    summary: preview.summary,
  };
}

/**
 * Kill an agent: sell what it owns, then stand it down.
 *
 * The confirmation is checked here as well as in the browser: a UI check is
 * decoration, and this is the irreversible one.
 *
 * A kill that cannot finish — a holding with no price, a sale refused — is not
 * an error: the agent is left in `killing`, which can only sell, and the reason
 * comes back as `notice` with the view so the panel shows both at once.
 */
export async function doKill(
  input: { agentId: unknown; confirm: unknown },
  actor: string,
): Promise<ControlPanelView> {
  const agentId = checkAgentId(input.agentId);
  if (input.confirm !== agentId) {
    throw new ValidationError(
      `kill must be confirmed by repeating the agent id; expected ${agentId}`,
    );
  }

  const outcome = await Promise.resolve()
    .then(() => kill(tradingBroker(), agentId, actor))
    .catch((error: unknown) => {
      // A refusal from the checks — an open order, an already-killed agent,
      // BROKER=live with no adapter — is the owner's to read, not a fault.
      throw new ValidationError(error instanceof Error ? error.message : String(error));
    });
  const view = await inTransaction((tx) => controlPanelView(tx));
  return { ...view, notice: outcome.summary };
}

export async function doAddSymbol(
  input: { agentId: unknown; symbol: unknown },
  actor: string,
  deps: { check: typeof checkSymbol } = { check: (symbol) => checkSymbol(symbol) },
): Promise<ControlPanelView> {
  const agentId = checkAgentId(input.agentId);
  if (typeof input.symbol !== 'string') throw new ValidationError('symbol is required');
  const code = input.symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.]{1,12}$/.test(code)) throw new ValidationError(`"${input.symbol}" is not a share code`);

  const checked = await deps.check(code);
  if (!checked.ok) {
    throw new ValidationError(
      `${code} could not be priced, so it was not added: ${checked.reason}. ` +
        'Only London-listed shares priced in pounds or pence can be traded here. Check the code on a share-price site.',
    );
  }

  return inTransaction(async (tx) => {
    await addToUniverse(tx, agentId, input.symbol as string, actor);
    return controlPanelView(tx);
  });
}

export async function doRemoveSymbol(
  input: { agentId: unknown; symbol: unknown },
  actor: string,
): Promise<ControlPanelView & { stillHeld: boolean }> {
  const agentId = checkAgentId(input.agentId);
  if (typeof input.symbol !== 'string') throw new ValidationError('symbol is required');

  return inTransaction(async (tx) => {
    const { stillHeld } = await removeFromUniverse(tx, agentId, input.symbol as string);
    const view = await controlPanelView(tx);
    return { ...view, stillHeld };
  });
}

/**
 * Place an order the owner chose by hand, for a "My own picks" agent.
 *
 * Amounts and quantities arrive as exact decimal strings and are parsed here;
 * nothing about a hand order ever passes through a float.
 */
export async function doPlaceOrder(
  input: { agentId: unknown; side: unknown; symbol: unknown; amount?: unknown; qty?: unknown; note?: unknown; key?: unknown },
  actor: string,
  deps: ManualDeps = { priceSymbol: (symbol) => priceSymbol(symbol) },
): Promise<ControlPanelView> {
  const agentId = checkAgentId(input.agentId);
  if (typeof input.symbol !== 'string') throw new ValidationError('a share code is required');
  if (input.side !== 'buy' && input.side !== 'sell') throw new ValidationError('side must be "buy" or "sell"');
  const note = typeof input.note === 'string' ? input.note : undefined;
  const key = typeof input.key === 'string' && /^[0-9a-f-]{36}$/i.test(input.key) ? input.key : undefined;

  let order: ManualOrderInput;
  if (input.side === 'buy') {
    order = { agentId, side: 'buy', symbol: input.symbol, amountMinor: checkAmount(input.amount), ...(note ? { note } : {}), ...(key ? { key } : {}) };
  } else {
    let qty: bigint | 'all';
    if (input.qty === 'all') qty = 'all';
    else if (typeof input.qty === 'string' && /^\d{1,9}(\.\d{1,8})?$/.test(input.qty.trim())) qty = parseQty(input.qty.trim());
    else throw new ValidationError('how many shares to sell must be a number like 3 or 0.5, or "all"');
    order = { agentId, side: 'sell', symbol: input.symbol, qty, ...(note ? { note } : {}), ...(key ? { key } : {}) };
  }

  let broker;
  try {
    broker = tradingBroker();
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : String(error));
  }

  let result;
  try {
    result = await placeManualOrder(broker, order, actor, deps);
  } catch (error) {
    if (error instanceof ManualOrderRefused) throw new ValidationError(error.message);
    throw error;
  }

  const view = await inTransaction((tx) => controlPanelView(tx));
  return { ...view, notice: result.summary };
}
