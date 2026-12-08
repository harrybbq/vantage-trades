/**
 * The research agent's forecast record, and its memory.
 *
 * Every note since migration 0014 carries one checkable forecast: the chance
 * that the share beats the World index fund over the next 20 trading days.
 * Once those days have passed, the forecast is scored from prices already in
 * ledger.marks. Nothing here can place or change an order.
 *
 * The score is the Brier score: the average of (chance − outcome)², where the
 * outcome is 1 if the share did beat the fund and 0 if not. Saying 50% every
 * time scores 0.25, the coin toss. Lower is better. It punishes confident
 * misses hardest, which is the point: an analyst that says 80% and is right
 * half the time is worse than one that says 50%.
 *
 * "Came true" counts calls only: a chance above 50 that the share beat the
 * fund, or below 50 that it did not. A 50 is no call.
 */

import type { Sql } from '../db.js';
import { benchmarkSymbol } from '../ledger/snapshots.js';

/** Trading days a forecast covers. */
export const HORIZON_DAYS = 20;
/** Scored forecasts needed before the record says anything. */
export const MIN_SCORED = 30;
/** The Brier score of always saying 50%. */
export const COIN_BRIER = 0.25;

export interface ForecastRecord {
  agentId: string;
  /** Notes with a forecast. */
  made: number;
  /** Of those, how many have had their 20 trading days and a price at both ends. */
  scored: number;
  /** Scored forecasts that were a call (not 50). */
  calls: number;
  /** Calls that came true. */
  cameTrue: number;
  /** Mean Brier score over scored forecasts, or null with none scored. */
  brier: number | null;
  /** Mean distance from a coin toss, as the chance it gave its more likely side (50–100). */
  meanConfidence: number | null;
  /** When the oldest unscored forecast was made, so the panel can say when the first is due. */
  oldestWaitingAt: string | null;
  minScored: number;
  horizonDays: number;
}

interface Row {
  agent_id: string;
  created_at: Date;
  beat_chance: number;
  price_at: string | null;
  bench_at: string | null;
  end_price: string | null;
  bench_end: string | null;
}

/** Each forecast with the prices at its start and, once due, its end. */
async function forecastRows(tx: Sql): Promise<Row[]> {
  const r = await tx.query<Row>(
    `select n.agent_id, n.created_at, n.beat_chance,
            n.price_minor_at::text as price_at, n.bench_price_minor_at::text as bench_at,
            e.price_minor::text as end_price, b.price_minor::text as bench_end
       from research.notes n
       left join lateral (
         -- One price per trading day: the last mark of each date after the note.
         select d.as_of, d.price_minor from (
           select distinct on ((m.as_of at time zone 'UTC')::date) m.as_of, m.price_minor
             from ledger.marks m
            where m.symbol = n.symbol and m.as_of > n.created_at
            order by (m.as_of at time zone 'UTC')::date, m.as_of desc
         ) d
         order by d.as_of offset $1 - 1 limit 1
       ) e on true
       left join lateral (
         select m.price_minor from ledger.marks m
          where m.symbol = $2
            and (m.as_of at time zone 'UTC')::date <= (e.as_of at time zone 'UTC')::date
          order by m.as_of desc limit 1
       ) b on e.as_of is not null
      where n.beat_chance is not null
      order by n.created_at`,
    [HORIZON_DAYS, benchmarkSymbol().toUpperCase()],
  );
  return r.rows;
}

/** Pure scoring, so it can be tested without a database. */
export function scoreRows(agentId: string, rows: readonly Omit<Row, 'agent_id'>[]): ForecastRecord {
  let scored = 0;
  let calls = 0;
  let cameTrue = 0;
  let brierSum = 0;
  let confSum = 0;
  let oldestWaiting: Date | null = null;

  for (const r of rows) {
    const ok = [r.price_at, r.bench_at, r.end_price, r.bench_end].every((v) => v !== null && Number(v) > 0);
    if (!ok) {
      if (r.end_price === null && (oldestWaiting === null || r.created_at < oldestWaiting)) oldestWaiting = r.created_at;
      continue;
    }
    const shareRet = Number(r.end_price) / Number(r.price_at) - 1;
    const benchRet = Number(r.bench_end) / Number(r.bench_at) - 1;
    const beat = shareRet > benchRet ? 1 : 0;
    const p = r.beat_chance / 100;
    scored += 1;
    brierSum += (p - beat) ** 2;
    confSum += Math.max(r.beat_chance, 100 - r.beat_chance);
    if (r.beat_chance !== 50) {
      calls += 1;
      if ((r.beat_chance > 50) === (beat === 1)) cameTrue += 1;
    }
  }

  return {
    agentId,
    made: rows.length,
    scored,
    calls,
    cameTrue,
    brier: scored === 0 ? null : Math.round((brierSum / scored) * 1000) / 1000,
    meanConfidence: scored === 0 ? null : Math.round(confSum / scored),
    oldestWaitingAt: oldestWaiting?.toISOString() ?? null,
    minScored: MIN_SCORED,
    horizonDays: HORIZON_DAYS,
  };
}

/** The record of every agent that has made a forecast. */
export async function forecastRecords(tx: Sql): Promise<ForecastRecord[]> {
  const rows = await forecastRows(tx);
  const byAgent = new Map<string, Row[]>();
  for (const r of rows) byAgent.set(r.agent_id, [...(byAgent.get(r.agent_id) ?? []), r]);
  return [...byAgent.entries()].map(([id, rs]) => scoreRows(id, rs));
}

export async function forecastRecord(tx: Sql, agentId: string): Promise<ForecastRecord | null> {
  return (await forecastRecords(tx)).find((r) => r.agentId === agentId) ?? null;
}

export interface MemoryNote {
  symbol: string;
  /** ISO time the note was written. */
  at: string;
  action: 'buy' | 'sell' | 'hold';
  sizePct: number;
  beatChance: number | null;
  reason: string;
  /** Percent move of the share since the note, or null with no price either side. */
  sharePct: number | null;
  /** The World index fund's move over the same days. */
  benchPct: number | null;
}

const pct = (from: string | null, to: string | null) =>
  from === null || to === null || Number(from) <= 0 ? null : Math.round(((Number(to) - Number(from)) / Number(from)) * 10000) / 100;

/**
 * The latest note on each share for one agent, with what the share and the
 * fund have done since. Shown to the analyst before it reads, and on the panel.
 */
export async function lastNotes(tx: Sql, agentId?: string): Promise<(MemoryNote & { agentId: string })[]> {
  const r = await tx.query<{
    agent_id: string; symbol: string; created_at: Date; action: MemoryNote['action']; size_pct: string; beat_chance: number | null;
    reason: string; price_at: string | null; bench_at: string | null; price_now: string | null; bench_now: string | null;
  }>(
    `with last as (
       select distinct on (agent_id, symbol) *
         from research.notes
        where ($1::text is null or agent_id = $1)
        order by agent_id, symbol, created_at desc, id desc
     ),
     latest as (
       select distinct on (symbol) symbol, price_minor from ledger.marks order by symbol, as_of desc
     )
     select l.agent_id, l.symbol, l.created_at, l.action, l.size_pct::text, l.beat_chance, l.reason,
            l.price_minor_at::text as price_at, l.bench_price_minor_at::text as bench_at,
            p.price_minor::text as price_now, b.price_minor::text as bench_now
       from last l
       left join latest p on p.symbol = l.symbol
       left join latest b on b.symbol = $2
      order by l.agent_id, l.symbol`,
    [agentId ?? null, benchmarkSymbol().toUpperCase()],
  );
  return r.rows.map((n) => ({
    agentId: n.agent_id,
    symbol: n.symbol,
    at: n.created_at.toISOString(),
    action: n.action,
    sizePct: Number(n.size_pct),
    beatChance: n.beat_chance,
    reason: n.reason,
    sharePct: pct(n.price_at, n.price_now),
    benchPct: pct(n.bench_at, n.bench_now),
  }));
}
