/**
 * What the panel shows about research agents: the latest run, and each note
 * with what has happened to the share since.
 *
 * "Since" is the end-of-day review. A note that said buy is only worth
 * anything if the share then did better than the World index fund over the
 * same days, so both moves are shown side by side, from the prices stored
 * when the note was written to the latest ones. It is a single note's story,
 * not a verdict: the verdict is the agent's whole record against the index
 * fund, after 60 trading days.
 */

import type { Sql } from '../db.js';
import { benchmarkSymbol } from '../ledger/snapshots.js';
import { anthropicKeySet, firecrawlKey } from './keys.js';
import { forecastRecords, lastNotes, type ForecastRecord, type MemoryNote } from './forecasts.js';

export interface ResearchRunView {
  agentId: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'ok' | 'error';
  detail: string | null;
  documents: number;
  notes: number;
  inputTokens: number;
  outputTokens: number;
  pagesRead: number;
  /** What the run's notes said, by action. */
  holds: number;
  buys: number;
  sells: number;
}

/** A research agent's week so far, Monday 00:00 UTC onwards. */
export interface ResearchWeekView {
  agentId: string;
  runs: number;
  documents: number;
  notes: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ResearchNoteView {
  id: string;
  agentId: string;
  symbol: string;
  createdAt: string;
  summary: string;
  sentiment: 'positive' | 'negative' | 'mixed' | 'none';
  action: 'buy' | 'sell' | 'hold';
  sizePct: number;
  confidence: 'low' | 'medium' | 'high';
  reason: string;
  sources: { url: string; title: string }[];
  status: 'pending' | 'placed' | 'refused' | 'skipped' | 'expired';
  statusReason: string | null;
  /** Percent move of the share since the note, or null with no price either side. */
  movePct: number | null;
  /** The World index fund's move over the same days. */
  benchMovePct: number | null;
  /** Its chance that the share beats the fund over 20 trading days; null on older notes. */
  beatChance: number | null;
}

export interface ResearchView {
  /** Whether each key is set. Never the key. */
  ready: { firecrawl: boolean; anthropic: boolean };
  runs: ResearchRunView[];
  notes: ResearchNoteView[];
  week: ResearchWeekView[];
  /** Each research agent's forecast record. Display only: nothing acts on it. */
  forecasts: ForecastRecord[];
  /** The latest note on each share, per agent, with moves since: what it is shown before it reads. */
  memory: (MemoryNote & { agentId: string })[];
}

/** Notes shown per agent. */
const NOTES_SHOWN = 12;

const pct = (from: string | null, to: string | null) =>
  from === null || to === null || Number(from) <= 0 ? null : Math.round(((Number(to) - Number(from)) / Number(from)) * 10000) / 100;

export async function researchView(tx: Sql): Promise<ResearchView> {
  const runs = await tx.query<{
    agent_id: string; started_at: Date; finished_at: Date | null; status: ResearchRunView['status']; detail: string | null;
    documents: number; notes: number; input_tokens: number; output_tokens: number; pages_read: number;
    holds: number; buys: number; sells: number;
  }>(
    `select distinct on (r.agent_id) r.agent_id, r.started_at, r.finished_at, r.status, r.detail,
            r.documents, r.notes, r.input_tokens, r.output_tokens, r.pages_read,
            (select count(*)::int from research.notes n where n.run_id = r.id and n.action = 'hold') as holds,
            (select count(*)::int from research.notes n where n.run_id = r.id and n.action = 'buy') as buys,
            (select count(*)::int from research.notes n where n.run_id = r.id and n.action = 'sell') as sells
       from research.runs r order by r.agent_id, r.started_at desc`,
  );

  const week = await tx.query<{ agent_id: string; runs: number; documents: number; notes: number; input_tokens: number; output_tokens: number }>(
    `select agent_id, count(*)::int as runs, coalesce(sum(documents), 0)::int as documents,
            coalesce(sum(notes), 0)::int as notes, coalesce(sum(input_tokens), 0)::int as input_tokens,
            coalesce(sum(output_tokens), 0)::int as output_tokens
       from research.runs
      where started_at >= date_trunc('week', now() at time zone 'UTC') at time zone 'UTC'
      group by agent_id order by agent_id`,
  );

  const notes = await tx.query<{
    id: string; agent_id: string; symbol: string; created_at: Date; summary: string; sentiment: ResearchNoteView['sentiment'];
    action: ResearchNoteView['action']; size_pct: string; confidence: ResearchNoteView['confidence']; reason: string;
    sources: { url: string; title: string }[]; status: ResearchNoteView['status']; status_reason: string | null;
    price_at: string | null; bench_at: string | null; price_now: string | null; bench_now: string | null;
    beat_chance: number | null;
  }>(
    `with ranked as (
       select n.*, row_number() over (partition by agent_id order by created_at desc, id desc) as rn
         from research.notes n
     ),
     latest as (
       select distinct on (symbol) symbol, price_minor from ledger.marks order by symbol, as_of desc
     )
     select r.id::text, r.agent_id, r.symbol, r.created_at, r.summary, r.sentiment, r.action, r.size_pct::text,
            r.confidence, r.reason, r.sources, r.status, r.status_reason,
            r.price_minor_at::text as price_at, r.bench_price_minor_at::text as bench_at, r.beat_chance,
            p.price_minor::text as price_now, b.price_minor::text as bench_now
       from ranked r
       left join latest p on p.symbol = r.symbol
       left join latest b on b.symbol = $2
      where r.rn <= $1
      order by r.agent_id, r.created_at desc, r.id desc`,
    [NOTES_SHOWN, benchmarkSymbol().toUpperCase()],
  );

  return {
    ready: { firecrawl: firecrawlKey() !== null, anthropic: anthropicKeySet() },
    runs: runs.rows.map((r) => ({
      agentId: r.agent_id,
      startedAt: r.started_at.toISOString(),
      finishedAt: r.finished_at?.toISOString() ?? null,
      status: r.status,
      detail: r.detail,
      documents: r.documents,
      notes: r.notes,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      pagesRead: r.pages_read,
      holds: r.holds,
      buys: r.buys,
      sells: r.sells,
    })),
    notes: notes.rows.map((n) => ({
      id: n.id,
      agentId: n.agent_id,
      symbol: n.symbol,
      createdAt: n.created_at.toISOString(),
      summary: n.summary,
      sentiment: n.sentiment,
      action: n.action,
      sizePct: Number(n.size_pct),
      confidence: n.confidence,
      reason: n.reason,
      sources: Array.isArray(n.sources) ? n.sources : [],
      status: n.status,
      statusReason: n.status_reason,
      movePct: pct(n.price_at, n.price_now),
      benchMovePct: pct(n.bench_at, n.bench_now),
      beatChance: n.beat_chance,
    })),
    week: week.rows.map((w) => ({
      agentId: w.agent_id,
      runs: w.runs,
      documents: w.documents,
      notes: w.notes,
      inputTokens: w.input_tokens,
      outputTokens: w.output_tokens,
    })),
    forecasts: await forecastRecords(tx),
    memory: await lastNotes(tx),
  };
}
