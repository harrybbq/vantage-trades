/**
 * What a research agent read, what it suggested, and how each suggestion has
 * done since against the World index fund.
 *
 * The notes are the AI's reading of other people's articles. The panel shows
 * them so the owner can see why the agent did what it did, never as advice:
 * the agent is judged on its whole record against the index fund, and a
 * single note that "worked" is as likely luck as anything else.
 */

import type { ResearchNoteView, ResearchRunView, ResearchView } from '../../lib/api';
import { bench, benchLabel } from '../../lib/benchmark';
import { formatPct } from '../../lib/format';
import { aiCostUsd } from '../../lib/living';

/** Rough AI cost of a run, from the model's published per-token prices. */
export function runCostUsd(run: Pick<ResearchRunView, 'inputTokens' | 'outputTokens'>): number {
  return aiCostUsd(run);
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const STATUS: Record<ResearchNoteView['status'], string> = {
  pending: 'waiting for the next agent run',
  placed: 'order placed',
  refused: 'refused by the limits',
  skipped: 'not traded',
  expired: 'expired unused',
};

function actionLabel(n: ResearchNoteView): string {
  if (n.action === 'hold') return 'Hold';
  return n.action === 'buy' ? `Buy ${n.sizePct}% of its cash` : `Sell ${n.sizePct}% of the holding`;
}

export function ResearchSection({
  agentId,
  research,
  first,
}: {
  agentId: string;
  research: ResearchView;
  first: boolean;
}) {
  const run = research.runs.find((r) => r.agentId === agentId);
  const notes = research.notes.filter((n) => n.agentId === agentId);
  const missing = [!research.ready.firecrawl && 'FIRECRAWL_API_KEY', !research.ready.anthropic && 'ANTHROPIC_API_KEY'].filter(Boolean);

  return (
    <div className="research" aria-label="Research">
      <div className="row">
        <b>Research</b>
        {run && (
          <span className="why">
            {when(run.startedAt)}
            {run.status === 'ok' && ` · about $${runCostUsd(run).toFixed(2)} of AI, ${run.pagesRead} page${run.pagesRead === 1 ? '' : 's'} read`}
          </span>
        )}
      </div>

      {missing.length > 0 ? (
        <div className="advice advice-warn" role="status">
          <b>Not set up yet: it reads nothing and trades nothing.</b>
          Add {missing.join(' and ')} in Netlify’s environment variables, then redeploy. The keys stay on the server; this page only learns whether they are set.
        </div>
      ) : !run ? (
        <div className="why">No research yet. It runs at 08:05 UTC on weekdays once the agent is started, and the agent acts on it at 09:11.</div>
      ) : run.status === 'error' ? (
        <div className="advice advice-warn" role="status">
          <b>The last research run had a problem.</b>
          {run.detail ?? 'No detail recorded.'} Nothing was traded because of it.
        </div>
      ) : run.status === 'running' ? (
        <div className="why">Reading the news now.</div>
      ) : (
        <div className="why">{run.detail}</div>
      )}

      {notes.length > 0 && (
        <ul className="notes">
          {notes.map((n) => (
            <li key={n.id} data-status={n.status}>
              <div className="row">
                <span className="sym mono">{n.symbol}</span>
                <span className={`act act-${n.action}`}>{actionLabel(n)}</span>
                <span className="why">
                  {n.confidence} confidence{n.beatChance !== null && ` · ${n.beatChance}% chance to beat ${benchLabel().toLowerCase()}`} · {STATUS[n.status]}
                  {n.statusReason && n.status !== 'pending' ? `: ${n.statusReason}` : ''}
                </span>
              </div>
              <p>{n.summary}</p>
              {n.action !== 'hold' && <p className="why">Why: {n.reason}</p>}
              {n.action !== 'hold' && n.movePct !== null && n.benchMovePct !== null && (n.movePct !== 0 || n.benchMovePct !== 0) && (
                <p className="since">
                  Since {when(n.createdAt)}: {n.symbol} {formatPct(n.movePct)} · {benchLabel()} {formatPct(n.benchMovePct)}
                </p>
              )}
              {n.sources.length > 0 && (
                <p className="srcs">
                  {n.sources.map((s) => (
                    <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer">
                      {s.title}
                    </a>
                  ))}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      {first && (
        <div className="explain" style={{ marginTop: 0 }}>
          Each weekday morning an AI reads the past week’s news about the shares on this agent’s list and writes a note on each. It can tell you what the articles say; <b>it cannot predict prices</b>, and most news is already in the price. A note is only a suggestion: the agent acts on at most two a run, never spends more than a quarter of its cash on one, and only trades shares on its list. Judge it on its whole record against {bench()}, not on any single note.
        </div>
      )}
    </div>
  );
}
