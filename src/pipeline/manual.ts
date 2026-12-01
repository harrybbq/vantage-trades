/**
 * An order the owner places by hand, for an agent with no rule.
 *
 * It takes the same road as an agent's order — ledger first, then broker, then
 * the fill pulled back and attributed — so a hand trade is charged the same
 * costs and checked by the same triggers. The only thing different is who
 * decided.
 *
 * Hand orders are refused for any agent that runs a rule. An agent's record
 * is only worth reading if every trade in it was made the same way; one
 * helpful nudge from the owner turns a test of the rule into a test of
 * nothing in particular.
 *
 * Buys are placed by amount, in pounds, because that is how a person thinks
 * about a purchase and because it keeps the cost inside the agent's cash by
 * construction: the quantity is worked out from the amount, after commission,
 * at the price the order will actually fill at. A buy that outran the cash
 * would fill at the broker and then be refused by the ledger — the wedge the
 * audit found for rule agents, arrived at by typing.
 */

import { randomUUID } from 'node:crypto';
import { inTransaction } from '../db.js';
import type { BrokerAdapter } from '../broker/types.js';
import { DEFAULT_COSTS, executionPrice } from '../broker/costs.js';
import { agentEquity } from '../ledger/equity.js';
import { addToUniverse } from '../ledger/universe.js';
import { formatGBP, formatQty, notional, parseQty, type Minor, type Qty } from '../money.js';
import { submitOrder } from './submit.js';
import { syncFills } from './sync.js';

const QTY_SCALE = 100_000_000n;

/** Below this a purchase is mostly commission. */
export const MIN_BUY_MINOR = 500n;

export type ManualOrderInput =
  | { agentId: string; side: 'buy'; symbol: string; amountMinor: Minor; note?: string; key?: string }
  | { agentId: string; side: 'sell'; symbol: string; qty: Qty | 'all'; note?: string; key?: string };

export interface ManualOrderResult {
  /** Ready to show the owner. */
  summary: string;
  filled: boolean;
}

/** Thrown for anything the owner can fix: wrong agent, too much, no price. */
export class ManualOrderRefused extends Error {}

export interface ManualDeps {
  /** Fetch a price for a symbol that has none. Returns why not, if it cannot. */
  priceSymbol: (symbol: string) => Promise<{ priced: boolean; reason?: string }>;
}

const shares = (qty: Qty) => formatQty(qty).replace(/\.?0+$/, '');

export async function placeManualOrder(
  broker: BrokerAdapter,
  input: ManualOrderInput,
  actor: string,
  deps: ManualDeps,
): Promise<ManualOrderResult> {
  const symbol = input.symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.]{1,12}$/.test(symbol)) throw new ManualOrderRefused(`"${input.symbol}" is not a share code`);

  const agent = await inTransaction(async (tx) => {
    const r = await tx.query<{ status: string; strategy: string; name: string; max_order_pct: string }>(
      `select status::text as status, strategy, name, max_order_pct::text as max_order_pct from ledger.agents where id = $1`,
      [input.agentId],
    );
    return r.rows[0];
  });
  if (!agent) throw new ManualOrderRefused(`no such agent: ${input.agentId}`);
  if (agent.strategy !== 'manual') {
    throw new ManualOrderRefused(
      `${agent.name} follows a rule, so its trades are its own. A hand trade would make its record meaningless. ` +
        'Use an agent of the "My own picks" kind for your own trades.',
    );
  }
  if (agent.status !== 'running') {
    throw new ManualOrderRefused(`${agent.name} is ${agent.status}, not running. Start or Resume it before trading.`);
  }

  // What it has, read first: selling something it does not hold is refused
  // before a request to the price feed is spent finding that out.
  const equity = await inTransaction((tx) => agentEquity(tx, input.agentId));
  const held = equity.holdings.find((h) => h.symbol === symbol)?.qty ?? 0n;
  if (input.side === 'sell' && held <= 0n) throw new ManualOrderRefused(`${agent.name} holds no ${symbol} to sell.`);

  // A price to fill at. The simulator fills at the last stored price, so a
  // share nobody has asked about yet has to be priced first.
  let quote = (await broker.getQuotes([symbol]))[0];
  const fiveDays = 5 * 86_400_000;
  if (!quote || Date.now() - quote.asOf.getTime() > fiveDays) {
    const fetched = await deps.priceSymbol(symbol);
    quote = (await broker.getQuotes([symbol]))[0];
    if (!quote) {
      throw new ManualOrderRefused(
        `There is no price for ${symbol}, so it cannot be traded: ${fetched.reason ?? 'the price feed returned nothing'}. ` +
          'Check it is the share’s London stock-market code, not the company’s name.',
      );
    }
  }

  let qty: Qty;

  if (input.side === 'buy') {
    const amount = input.amountMinor;
    if (amount < MIN_BUY_MINOR) {
      throw new ManualOrderRefused(`The smallest purchase is ${formatGBP(MIN_BUY_MINOR)}; below that it is mostly commission.`);
    }
    if (amount > equity.cashMinor) {
      throw new ManualOrderRefused(
        `${agent.name} has ${formatGBP(equity.cashMinor)} in cash, so it cannot spend ${formatGBP(amount)}. ` +
          'Give it more capital, or sell something first.',
      );
    }
    const budget = equity.cashMinor + (equity.positionsMarketMinor ?? equity.positionsBookMinor);
    const maxOrder = (budget * BigInt(Math.round(Number(agent.max_order_pct) * 100))) / 10000n;
    if (amount > maxOrder) {
      throw new ManualOrderRefused(
        `Its largest single order is ${formatGBP(maxOrder)} (${Number(agent.max_order_pct)}% of what it has). ` +
          'Change that with Limits if you mean to.',
      );
    }

    // Quantity from the amount: after commission, at the price it will fill
    // at, less a penny for rounding. The whole cost then fits in the amount.
    const fillAt = executionPrice(quote.pricePerUnitMinor, 'buy', DEFAULT_COSTS);
    qty = ((amount - DEFAULT_COSTS.commissionMinor - 1n) * QTY_SCALE) / fillAt;
    if (qty <= 0n || notional(qty, fillAt) + DEFAULT_COSTS.commissionMinor > equity.cashMinor) {
      throw new ManualOrderRefused(`${formatGBP(amount)} is not enough to buy any ${symbol} after commission.`);
    }

    // Placing the order is the owner's permission to hold it.
    await inTransaction((tx) => addToUniverse(tx, input.agentId, symbol, actor));
  } else {
    qty = input.qty === 'all' ? held : input.qty;
    if (qty <= 0n) throw new ManualOrderRefused('Enter how many shares to sell.');
    if (qty > held) throw new ManualOrderRefused(`${agent.name} holds ${shares(held)} ${symbol}; it cannot sell ${shares(qty)}.`);
  }

  // The key is the owner's click. The panel sends one per dialog, so pressing
  // the button twice, or a retry after a timeout, is the same order.
  const key = `manual:${input.agentId}:${input.key ?? randomUUID()}`;
  const note = input.note?.trim().slice(0, 280) || undefined;

  let orderId: string;
  try {
    const submitted = await submitOrder(broker, {
      agentId: input.agentId,
      symbol,
      side: input.side,
      qty,
      idempotencyKey: key,
      ...(note ? { note } : {}),
    });
    if (submitted.rejectedReason !== undefined) {
      throw new ManualOrderRefused(`The broker refused the order: ${submitted.rejectedReason}`);
    }
    orderId = submitted.orderId;
  } catch (error) {
    if (error instanceof ManualOrderRefused) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (!/idempotency_key|duplicate key/.test(message)) throw new ManualOrderRefused(message);

    // The same click arriving twice: a double press, or a retry after a
    // timeout. Nothing is placed again; say what became of the first one.
    const earlier = await inTransaction(async (tx) => {
      const r = await tx.query<{ id: string; status: string; broker_order_id: string | null; reject_reason: string | null }>(
        `select id, status::text as status, broker_order_id, reject_reason from ledger.orders where idempotency_key = $1`,
        [key],
      );
      return r.rows[0];
    });
    if (!earlier) throw new ManualOrderRefused(message);
    if (earlier.status === 'rejected') {
      throw new ManualOrderRefused(`The broker refused that order: ${earlier.reject_reason ?? 'no reason given'}. Nothing was traded.`);
    }
    if (earlier.broker_order_id === null) {
      return {
        filled: false,
        summary:
          'An earlier attempt at this order was recorded but may not have reached the broker. It has not been placed again. ' +
          'Press Check now; the top of the page will say if anything needs sorting out.',
      };
    }
    orderId = earlier.id;
  }

  const synced = await syncFills(broker);
  const fill = await inTransaction(async (tx) => {
    const r = await tx.query<{ qty: string; price_minor: bigint; fee_minor: bigint }>(
      `select qty::text as qty, price_minor, fee_minor from ledger.fills where order_id = $1 order by filled_at`,
      [orderId],
    );
    return r.rows[0];
  });

  if (!fill) {
    const why = synced.failed[0]?.reason;
    return {
      filled: false,
      summary: why
        ? `The order was placed but the ledger could not record it: ${why}. Press Check now; the top of the page will say what to do.`
        : 'The order was placed and has not filled yet. It will show in Activity when it does.',
    };
  }

  const gross = notional(parseQty(fill.qty), fill.price_minor);
  return {
    filled: true,
    summary:
      input.side === 'buy'
        ? `Bought ${shares(parseQty(fill.qty))} ${symbol} at ${formatGBP(fill.price_minor)} a share: ${formatGBP(gross + fill.fee_minor)} in all, including ${formatGBP(fill.fee_minor)} commission.`
        : `Sold ${shares(parseQty(fill.qty))} ${symbol} at ${formatGBP(fill.price_minor)} a share: ${formatGBP(gross - fill.fee_minor)} back as cash, after ${formatGBP(fill.fee_minor)} commission.`,
  };
}
