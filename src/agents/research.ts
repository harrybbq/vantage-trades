/**
 * The research agent: turns the analyst's pending notes into intents.
 *
 * Still a pure strategy. The notes are loaded by the job and handed in; this
 * decides which survive, and the runner then puts every survivor through the
 * same rails as any other agent's order.
 *
 * The filters here are deliberately blunt, because the input is a language
 * model's reading of web pages:
 *
 *   - only shares on the agent's own list (the owner chose them);
 *   - low-confidence notes and holds trade nothing;
 *   - a buy is at most MAX_BUY_PCT of cash, a sell at most what it holds;
 *   - at most MAX_ORDERS_PER_TICK orders a run, sells before buys.
 *
 * Every note that does not become an order is given a reason, so the panel
 * can show what the agent was told and what it did about it.
 */

import type { Intent, Strategy, StrategyInput } from './types.js';

/** The largest buy one note may lead to, as a percent of the agent's cash. */
export const MAX_BUY_PCT = 25;
export const MAX_ORDERS_PER_TICK = 2;
/** Below this a purchase is mostly commission. */
export const MIN_BUY_MINOR = 1_000n;

export interface PendingNote {
  id: string;
  symbol: string;
  action: 'buy' | 'sell' | 'hold';
  sizePct: number;
  confidence: 'low' | 'medium' | 'high';
  reason: string;
}

export class ResearchFollower implements Strategy {
  readonly name = 'research';
  /** Notes that will not become orders, with why. Filled by `decide`. */
  readonly skipped = new Map<string, string>();

  constructor(private readonly notes: readonly PendingNote[]) {}

  decide(input: StrategyInput): Intent[] {
    this.skipped.clear();
    const allowed = new Set(input.universe);
    const sells: Intent[] = [];
    const buys: Intent[] = [];

    for (const note of this.notes) {
      if (!allowed.has(note.symbol)) {
        this.skipped.set(note.id, 'not on its share list');
        continue;
      }
      if (note.action === 'hold') {
        this.skipped.set(note.id, 'the research suggested holding');
        continue;
      }
      if (note.confidence === 'low') {
        this.skipped.set(note.id, 'low confidence, so not traded');
        continue;
      }

      const pct = BigInt(Math.round(Math.min(Math.max(note.sizePct, 0), 100) * 100));
      const why = `research: ${note.reason}`.slice(0, 500);

      if (note.action === 'sell') {
        const held = input.positions.get(note.symbol) ?? 0n;
        if (held <= 0n) {
          this.skipped.set(note.id, 'it holds none to sell');
          continue;
        }
        const qty = pct >= 10000n ? held : (held * pct) / 10000n;
        if (qty <= 0n) {
          this.skipped.set(note.id, 'the sale rounds to nothing');
          continue;
        }
        sells.push({ action: 'sell', symbol: note.symbol, qty, why });
      } else {
        const capped = pct > BigInt(MAX_BUY_PCT * 100) ? BigInt(MAX_BUY_PCT * 100) : pct;
        const notionalMinor = (input.cashMinor * capped) / 10000n;
        if (notionalMinor < MIN_BUY_MINOR) {
          this.skipped.set(note.id, 'too small to be worth the commission');
          continue;
        }
        buys.push({ action: 'buy', symbol: note.symbol, notionalMinor, why });
      }
    }

    const intents = [...sells, ...buys];
    for (const extra of intents.slice(MAX_ORDERS_PER_TICK)) {
      const note = this.notes.find((n) => n.symbol === extra.symbol && n.action === extra.action);
      if (note) this.skipped.set(note.id, `only ${MAX_ORDERS_PER_TICK} orders a run`);
    }
    return intents.slice(0, MAX_ORDERS_PER_TICK);
  }
}
