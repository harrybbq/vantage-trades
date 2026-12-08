/**
 * One research pass for every running research agent.
 *
 * For each agent: gather the week's news about the shares on its list, have
 * the analyst read it, and store one note per share. Nothing here places an
 * order. The notes wait as `pending` until the next agent run, which decides
 * what, if anything, to do with them.
 *
 * Cost is bounded three ways, because this spends real money on two paid
 * services and its endpoint can be reached from the internet:
 *
 *   - at most one run per agent in flight, enforced by a unique index;
 *   - at most one started run per agent per MIN_HOURS_BETWEEN, whoever asks;
 *   - at most MAX_SHARES shares read per run.
 */

import type { Sql } from '../db.js';
import { inTransaction } from '../db.js';
import { agentEquity } from '../ledger/equity.js';
import { listUniverse } from '../ledger/universe.js';
import { benchmarkSymbol } from '../ledger/snapshots.js';
import { formatGBP, formatQty } from '../money.js';
import type { AnalyseFn, Note } from './analyst.js';
import type { NewsDoc, SearchFn } from './news.js';
import { forecastRecord, lastNotes } from './forecasts.js';

export const MIN_HOURS_BETWEEN = 6;
export const MAX_SHARES = 6;
/** A note older than this is out of date and is not acted on. */
export const NOTE_LIFETIME_HOURS = 30;

export interface ResearchDeps {
  search: SearchFn;
  analyse: AnalyseFn;
  now?: () => Date;
}

export interface ResearchOutcome {
  agentId: string;
  status: 'ok' | 'error' | 'skipped';
  detail: string;
}

async function latestPrice(tx: Sql, symbol: string): Promise<bigint | null> {
  const r = await tx.query<{ price_minor: string }>(
    `select price_minor::text from ledger.marks where symbol = $1 order by as_of desc limit 1`,
    [symbol],
  );
  return r.rows[0] ? BigInt(r.rows[0].price_minor) : null;
}

/** Claim a run, or say why not. Returns the run id. */
async function claim(agentId: string, now: Date): Promise<{ runId: string } | { skipped: string }> {
  return inTransaction(async (tx) => {
    const recent = await tx.query<{ started_at: Date }>(
      `select started_at from research.runs
        where agent_id = $1 and started_at > $2::timestamptz - make_interval(hours => $3)
        order by started_at desc limit 1`,
      [agentId, now, MIN_HOURS_BETWEEN],
    );
    if (recent.rows[0]) {
      return { skipped: `already researched at ${recent.rows[0].started_at.toISOString().slice(11, 16)} UTC` };
    }
    try {
      const r = await tx.query<{ id: string }>(
        `insert into research.runs (agent_id, started_at) values ($1, $2) returning id::text`,
        [agentId, now],
      );
      return { runId: r.rows[0]!.id };
    } catch (error) {
      if (/runs_one_running/.test(String(error))) return { skipped: 'a research run is already in progress' };
      throw error;
    }
  });
}

async function finish(runId: string, status: 'ok' | 'error', detail: string, extra: Partial<Record<'documents' | 'notes' | 'input_tokens' | 'output_tokens' | 'pages_read', number>> = {}) {
  await inTransaction((tx) =>
    tx.query(
      `update research.runs
          set status = $2, finished_at = now(), detail = $3,
              documents = $4, notes = $5, input_tokens = $6, output_tokens = $7, pages_read = $8
        where id = $1`,
      [runId, status, detail.slice(0, 2000), extra.documents ?? 0, extra.notes ?? 0, extra.input_tokens ?? 0, extra.output_tokens ?? 0, extra.pages_read ?? 0],
    ),
  );
}

export async function researchAgent(agentId: string, deps: ResearchDeps): Promise<ResearchOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const claimed = await claim(agentId, now);
  if ('skipped' in claimed) return { agentId, status: 'skipped', detail: claimed.skipped };
  const { runId } = claimed;

  try {
    const setup = await inTransaction(async (tx) => {
      const agent = await tx.query<{ name: string }>(`select name from ledger.agents where id = $1`, [agentId]);
      return {
        name: agent.rows[0]?.name ?? agentId,
        universe: await listUniverse(tx, agentId),
        equity: await agentEquity(tx, agentId),
        memory: await lastNotes(tx, agentId),
        record: await forecastRecord(tx, agentId),
      };
    });

    if (setup.universe.length === 0) {
      await finish(runId, 'error', 'It has no shares on its list, so there was nothing to research. Add some with Universe.');
      return { agentId, status: 'error', detail: 'empty share list' };
    }

    // What it holds first: a holding with bad news is the note that matters.
    const held = setup.equity.holdings.map((h) => h.symbol);
    const symbols = [...new Set([...held.filter((s) => setup.universe.includes(s)), ...setup.universe])].slice(0, MAX_SHARES);

    const docs = new Map<string, NewsDoc[]>();
    const problems: string[] = [];
    let pagesRead = 0;
    for (const symbol of symbols) {
      try {
        const found = await deps.search(symbol);
        docs.set(symbol, found.docs);
        pagesRead += found.pagesRead;
      } catch (error) {
        docs.set(symbol, []);
        problems.push(`${symbol}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const documents = [...docs.values()].reduce((n, d) => n + d.length, 0);
    if (documents === 0) {
      const why = problems.length > 0 ? `the news search failed (${problems.join('; ')})` : 'no articles were found';
      await finish(runId, 'error', `Nothing to read: ${why}.`, { pages_read: pagesRead });
      return { agentId, status: 'error', detail: why };
    }

    const result = await deps.analyse({
      agentName: setup.name,
      symbols,
      docs,
      holdings: setup.equity.holdings.map((h) => ({ symbol: h.symbol, qty: formatQty(h.qty).replace(/\.?0+$/, '') })),
      cashPounds: formatGBP(setup.equity.cashMinor).replace('£', ''),
      today: now.toISOString().slice(0, 10),
      memory: setup.memory,
      record: setup.record,
    });

    await inTransaction(async (tx) => {
      // Older notes are superseded by this reading, whether or not acted on.
      await tx.query(
        `update research.notes set status = 'expired', status_reason = 'replaced by newer research', acted_at = now()
          where agent_id = $1 and status = 'pending'`,
        [agentId],
      );
      const bench = await latestPrice(tx, benchmarkSymbol().toUpperCase());
      for (const note of result.notes) await insertNote(tx, runId, agentId, note, await latestPrice(tx, note.symbol), bench);
    });

    const trades = result.notes.filter((n) => n.action !== 'hold').length;
    const detail =
      `Read ${documents} article${documents === 1 ? '' : 's'} about ${symbols.length} share${symbols.length === 1 ? '' : 's'}; ` +
      `${trades === 0 ? 'suggested no trades' : `suggested ${trades} trade${trades === 1 ? '' : 's'}`}.` +
      (result.corrections.length > 0 ? ` Checks changed: ${result.corrections.join('; ')}.` : '') +
      (problems.length > 0 ? ` Search problems: ${problems.join('; ')}.` : '');
    await finish(runId, 'ok', detail, {
      documents,
      notes: result.notes.length,
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
      pages_read: pagesRead,
    });
    return { agentId, status: 'ok', detail };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await finish(runId, 'error', `The research run failed: ${message}`).catch(() => undefined);
    return { agentId, status: 'error', detail: message };
  }
}

async function insertNote(tx: Sql, runId: string, agentId: string, note: Note, price: bigint | null, bench: bigint | null) {
  await tx.query(
    `insert into research.notes
       (run_id, agent_id, symbol, summary, sentiment, action, size_pct, confidence, reason, sources,
        status, status_reason, price_minor_at, bench_price_minor_at, beat_chance)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15)`,
    [
      runId, agentId, note.symbol, note.summary, note.sentiment, note.action, note.sizePct, note.confidence,
      note.reason, JSON.stringify(note.sources),
      // A hold is a reading, not a request: nothing waits on it.
      note.action === 'hold' ? 'skipped' : 'pending',
      note.action === 'hold' ? 'the research suggested holding' : null,
      price?.toString() ?? null, bench?.toString() ?? null, note.beatChance,
    ],
  );
}

/** Every running research agent, one after another. */
export async function runResearch(deps: ResearchDeps): Promise<ResearchOutcome[]> {
  const agents = await inTransaction(async (tx) => {
    const r = await tx.query<{ id: string }>(
      `select id from ledger.agents where status = 'running' and strategy = 'research' order by id`,
    );
    return r.rows.map((row) => row.id);
  });
  const out: ResearchOutcome[] = [];
  for (const id of agents) out.push(await researchAgent(id, deps));
  return out;
}

/** Notes the next agent run may act on, oldest expired first. */
export async function pendingNotes(tx: Sql, agentId: string, now = new Date()) {
  await tx.query(
    `update research.notes set status = 'expired', status_reason = 'too old to act on', acted_at = now()
      where agent_id = $1 and status = 'pending'
        and created_at < $2::timestamptz - make_interval(hours => $3)`,
    [agentId, now, NOTE_LIFETIME_HOURS],
  );
  const r = await tx.query<{ id: string; symbol: string; action: 'buy' | 'sell' | 'hold'; size_pct: string; confidence: 'low' | 'medium' | 'high'; reason: string }>(
    `select id::text, symbol, action, size_pct::text, confidence, reason
       from research.notes where agent_id = $1 and status = 'pending' order by created_at, id`,
    [agentId],
  );
  return r.rows.map((n) => ({ id: n.id, symbol: n.symbol, action: n.action, sizePct: Number(n.size_pct), confidence: n.confidence, reason: n.reason }));
}

/** Record what became of each note after an agent run. */
export async function settleNotes(
  tx: Sql,
  notes: { id: string; symbol: string }[],
  skipped: Map<string, string>,
  outcome: { ran: boolean; submitted: { symbol: string }[]; refused: { symbol: string; reason: string }[] },
): Promise<void> {
  if (!outcome.ran) return; // Did not run (halted, too soon): the notes wait.
  for (const note of notes) {
    const skip = skipped.get(note.id);
    const placed = outcome.submitted.some((s) => s.symbol === note.symbol);
    const refused = outcome.refused.find((r) => r.symbol === note.symbol);
    const [status, reason] = skip
      ? ['skipped', skip]
      : placed
        ? ['placed', null]
        : refused
          ? ['refused', refused.reason]
          : ['skipped', 'not acted on'];
    await tx.query(
      `update research.notes set status = $2, status_reason = $3, acted_at = now() where id = $1 and status = 'pending'`,
      [note.id, status, reason],
    );
  }
}

/**
 * Running research agents with no run started in the last 26 hours.
 *
 * The watchdog asks this at 07:10 the morning after a weekday; the run is at
 * 08:05, so 26 hours covers yesterday's with an hour to spare. An agent
 * started within that window has not had its first chance yet.
 */
export async function silentResearchAgents(tx: Sql, now = new Date()): Promise<string[]> {
  const r = await tx.query<{ id: string }>(
    `select a.id from ledger.agents a
      where a.status = 'running' and a.strategy = 'research'
        and a.started_at < $1::timestamptz - interval '26 hours'
        and not exists (
          select 1 from research.runs r
           where r.agent_id = a.id and r.started_at > $1::timestamptz - interval '26 hours')
      order by a.id`,
    [now],
  );
  return r.rows.map((row) => row.id);
}
