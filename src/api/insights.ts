/**
 * Two read models the panel guides from: the real-money checklist, and the
 * activity feed. Neither can move money or change anything.
 */

import type { Sql } from '../db.js';
import { formatQty, parseQty } from '../money.js';

/** The days the checklist asks for. Mirrored in CLAUDE.md. */
export const MIN_TRADING_DAYS = 60;
export const MIN_CLEAN_NIGHTS = 20;

export interface Readiness {
  /**
   * Days, since the first trade, on which the ledger agreed with the broker.
   * Days before anything traded do not count: an empty ledger reconciles
   * clean every night and proves nothing.
   */
  tradingDays: number;
  /** Consecutive weekdays since the first trade, back from the latest, whose last check was clean. */
  cleanStreak: number;
  /** A kill has sold shares on paper at least once. */
  killTested: boolean;
  agentsWithLimits: number;
  agentsActive: number;
  minTradingDays: number;
  minCleanNights: number;
}

export async function readiness(tx: Sql, now = new Date()): Promise<Readiness> {
  // The record starts the day money was first given to an agent, which is
  // also when each agent's own record and its index-fund comparison start, so
  // the panel shows one day count rather than two. Counting from the first
  // snapshot ticked "60 trading days" and "20 clean nights" for a fund that
  // had never held anything — months of an empty ledger agreeing with an
  // empty broker. An agent holding cash is not empty: cash against the index
  // fund is a real result, and usually a losing one.
  const first = await tx.query<{ day: string | null }>(
    `select min((occurred_at at time zone 'UTC')::date)::text as day
       from ledger.journal_entries where kind = 'allocation'`,
  );
  const firstDay = first.rows[0]?.day ?? null;

  const days = await tx.query<{ n: string }>(
    `select count(distinct as_of)::text as n from ledger.equity_snapshots
      where agent_id is null and as_of >= $1::date`,
    [firstDay],
  );

  // The latest check of each day decides that day. A clean run followed by an
  // error that evening is an error night, which is why the error rows written
  // since the audit matter here.
  const nights = await tx.query<{ day: string; status: string }>(
    `select distinct on (day) day, status from (
       select (run_at at time zone 'UTC')::date::text as day, status, run_at
         from ledger.reconciliations
        where run_at > now() - interval '120 days'
     ) r
     order by day desc, run_at desc`,
  );
  const byDay = new Map(nights.rows.map((r) => [r.day, r.status]));

  // Walk back over weekdays. A weekday with no check at all breaks the streak:
  // a night nothing looked is not a clean night.
  let streak = 0;
  const d = new Date(now);
  if (!byDay.has(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() - 1);
  for (let i = 0; i < 200 && firstDay !== null; i++) {
    const day = d.toISOString().slice(0, 10);
    if (day < firstDay) break;
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
      if (byDay.get(day) !== 'ok') break;
      streak += 1;
    }
    d.setUTCDate(d.getUTCDate() - 1);
  }

  const kill = await tx.query<{ tested: boolean }>(
    `select exists (
       select 1 from ledger.orders o
        where o.side = 'sell' and o.idempotency_key like 'kill:%'
          and exists (select 1 from ledger.fills f where f.order_id = o.id)
     ) as tested`,
  );

  // Agents that follow a rule. A hold agent has no cap on purpose, and a
  // hand-traded one has no rule for a cap to stop.
  const limits = await tx.query<{ active: string; limited: string }>(
    `select count(*)::text as active,
            count(*) filter (where daily_loss_cap_pct is not null)::text as limited
       from ledger.agents where status <> 'killed' and strategy not in ('hold', 'manual')`,
  );

  return {
    tradingDays: Number(days.rows[0]?.n ?? 0),
    cleanStreak: streak,
    killTested: kill.rows[0]?.tested ?? false,
    agentsWithLimits: Number(limits.rows[0]?.limited ?? 0),
    agentsActive: Number(limits.rows[0]?.active ?? 0),
    minTradingDays: MIN_TRADING_DAYS,
    minCleanNights: MIN_CLEAN_NIGHTS,
  };
}

export type ActivityKind = 'fill' | 'control' | 'check' | 'money' | 'research';

export interface ActivityItem {
  at: string;
  kind: ActivityKind;
  agentId: string | null;
  /** One line, written to be read by the owner. */
  title: string;
  /** Short labels: the reason given, who did it, the order's purpose. */
  tags: string[];
  /** Money in or out of the agent's cash, signed. Null when nothing moved. */
  amountMinor: string | null;
}

const pounds = (minor: bigint) => {
  const sign = minor < 0n ? '−' : '';
  const abs = minor < 0n ? -minor : minor;
  return `${sign}£${(abs / 100n).toLocaleString('en-GB')}.${(abs % 100n).toString().padStart(2, '0')}`;
};
const shares = (qty: string) => formatQty(parseQty(qty)).replace(/\.?0+$/, '');

/** Fills, controls, checks and money movements, newest first. */
export async function activity(tx: Sql, limit = 100): Promise<ActivityItem[]> {
  const fills = await tx.query<{
    at: Date; agent_id: string; symbol: string; side: string; qty: string; price_minor: bigint; fee_minor: bigint; key: string; note: string | null;
  }>(
    `select f.filled_at as at, f.agent_id, f.symbol, f.side::text as side, f.qty::text as qty,
            f.price_minor, f.fee_minor, o.idempotency_key as key, o.note
       from ledger.fills f join ledger.orders o on o.id = f.order_id
      order by f.filled_at desc limit $1`,
    [limit],
  );
  const controls = await tx.query<{
    at: Date; agent_id: string | null; action: string; to_status: string | null; actor: string; reason: string | null;
  }>(
    `select created_at as at, agent_id, action, to_status::text as to_status, actor, reason
       from ledger.agent_control_events order by created_at desc limit $1`,
    [limit],
  );
  const checks = await tx.query<{ at: Date; status: string; summary: string | null }>(
    `select run_at as at, status, detail->>'summary' as summary
       from ledger.reconciliations order by run_at desc limit $1`,
    [limit],
  );
  const money = await tx.query<{ at: Date; kind: string; agent_id: string | null; amount: bigint; memo: string | null }>(
    `select e.occurred_at as at, e.kind::text as kind, a.agent_id, p.amount_minor as amount, e.memo
       from ledger.journal_entries e
       join ledger.postings p on p.entry_id = e.id
       join ledger.accounts a on a.id = p.account_id
      where (e.kind in ('allocation', 'deallocation') and a.kind = 'agent_cash')
         or (e.kind in ('deposit', 'withdrawal') and a.kind = 'pool')
      order by e.occurred_at desc limit $1`,
    [limit],
  );

  // Finished research runs: what the AI read and what its notes said. A run
  // still going is shown live on the agent's card, not here.
  const research = await tx.query<{
    at: Date; agent_id: string; status: string; detail: string | null; documents: number; shares: number;
    holds: number; buys: number; sells: number;
  }>(
    `select coalesce(r.finished_at, r.started_at) as at, r.agent_id, r.status, r.detail, r.documents,
            (select count(distinct n.symbol)::int from research.notes n where n.run_id = r.id) as shares,
            (select count(*)::int from research.notes n where n.run_id = r.id and n.action = 'hold') as holds,
            (select count(*)::int from research.notes n where n.run_id = r.id and n.action = 'buy') as buys,
            (select count(*)::int from research.notes n where n.run_id = r.id and n.action = 'sell') as sells
       from research.runs r where r.status <> 'running'
      order by r.started_at desc limit $1`,
    [limit],
  );

  const items: ActivityItem[] = [
    ...research.rows.map((r) => {
      const notes = r.holds + r.buys + r.sells;
      const split = [r.holds && `${r.holds} hold`, r.buys && `${r.buys} buy`, r.sells && `${r.sells} sell`].filter(Boolean).join(', ');
      return {
        at: r.at.toISOString(),
        kind: 'research' as const,
        agentId: r.agent_id,
        title:
          r.status === 'ok'
            ? `Read ${r.documents} article${r.documents === 1 ? '' : 's'} on ${r.shares} share${r.shares === 1 ? '' : 's'} and wrote ${notes} note${notes === 1 ? '' : 's'}${split ? `: ${split}` : ''}`
            : 'The research run had a problem',
        tags: r.status === 'ok' ? [] : [r.detail?.slice(0, 200) ?? 'no detail recorded'],
        amountMinor: null,
      };
    }),
    ...fills.rows.map((f) => {
      const gross = (parseQty(f.qty) * f.price_minor) / 100_000_000n;
      const tags = [f.key.startsWith('kill:') ? 'sold by Kill' : f.key.startsWith('manual:') ? 'placed by you' : 'placed by the agent'];
      if (f.note) tags.push(`“${f.note}”`);
      if (f.fee_minor > 0n) tags.push(`fee ${pounds(f.fee_minor)}`);
      return {
        at: f.at.toISOString(),
        kind: 'fill' as const,
        agentId: f.agent_id,
        title: `${f.side === 'buy' ? 'Bought' : 'Sold'} ${shares(f.qty)} ${f.symbol} at ${pounds(f.price_minor)}`,
        tags,
        amountMinor: (f.side === 'buy' ? -gross - f.fee_minor : gross - f.fee_minor).toString(),
      };
    }),
    ...controls.rows.map((c) => {
      const what =
        c.action === 'global_halt' ? 'Halted every agent'
        : c.action === 'kill' && c.to_status === 'killing' ? 'Started killing'
        : c.action === 'kill' ? 'Stood down'
        : c.action === 'halt' ? 'Halted'
        : c.action === 'set_limits' ? 'Changed its limits'
        : 'Started';
      const tags = [c.actor.startsWith('runner:') ? 'the agent itself' : c.actor];
      if (c.reason) tags.push(`“${c.reason}”`);
      return { at: c.at.toISOString(), kind: 'control' as const, agentId: c.agent_id, title: what, tags, amountMinor: null };
    }),
    ...checks.rows.map((c) => ({
      at: c.at.toISOString(),
      kind: 'check' as const,
      agentId: null,
      title:
        c.status === 'ok' ? 'Ledger matched the broker'
        : c.status === 'diverged' ? 'Ledger and broker disagreed'
        : 'The check found a problem',
      tags: c.summary ? [c.summary] : [],
      amountMinor: null,
    })),
    ...money.rows.map((m) => ({
      at: m.at.toISOString(),
      kind: 'money' as const,
      agentId: m.agent_id,
      title:
        m.kind === 'deposit' ? `Recorded a bank transfer in of ${pounds(m.amount)}`
        : m.kind === 'withdrawal' ? `Recorded a bank transfer out of ${pounds(-m.amount)}`
        : m.kind === 'allocation' ? `Gave it ${pounds(m.amount)} from the pool`
        : `Took ${pounds(-m.amount)} back to the pool`,
      tags: m.memo ? [m.memo] : [],
      amountMinor: m.amount.toString(),
    })),
  ];

  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit);
}
