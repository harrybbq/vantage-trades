/**
 * The parts of the panel that change through the day: each agent's live
 * strip, a trade that just happened, the "what happened" feed, and the
 * research agent's forecast record and memory.
 *
 * All read-only. They show what the records already say, in plain words.
 */

import type { ActivityItem, AgentView, ResearchView } from '../../lib/api';
import { bench, benchLabel } from '../../lib/benchmark';
import { signedPct } from '../../lib/glance';
import { brierPosition, clock, comingUp, countdown, forecastVerdict, whenLabel, type Living } from '../../lib/living';

export function LiveStrip({ living }: { living: Living }) {
  return (
    <div className="live" aria-label="What it is doing">
      <div className="live-top">
        <span className="live-badge" data-tone={living.badge.tone}>
          {living.badge.tone === 'live' && <span className="live-dot" aria-hidden="true" />}
          {living.badge.label}
        </span>
        <span className="live-next">
          <b>Next:</b> {living.next}
        </span>
      </div>

      <div className="live-week" aria-label="This week so far">
        {living.week.map((w) => (
          <div key={w.label}>
            <b>{w.value}</b>
            <span>{w.label}</span>
          </div>
        ))}
      </div>

      {living.timeline.length > 0 && (
        <div>
          <div className="live-label">{living.dayLabel}</div>
          <ol className="live-tl">
            {living.timeline.map((e) => (
              <li key={`${e.at}${e.text}`} data-tone={e.tone}>
                <span className="t">{e.tone === 'live' ? 'now' : clock(new Date(e.at))}</span>
                <span className="d" aria-hidden="true" />
                <span>{e.text}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <p className="live-diary">{living.diary}</p>
    </div>
  );
}

/** A trade in the last hour, with the agent's own reason when it left one. */
export function Moment({ item, agents, research, now }: { item: ActivityItem; agents: AgentView[]; research: ResearchView; now: Date }) {
  const agent = agents.find((a) => a.id === item.agentId);
  const symbol = /^(?:Bought|Sold) [\d.]+ (\S+)/.exec(item.title)?.[1];
  const note = research.notes.find((n) => n.agentId === item.agentId && n.symbol === symbol && n.status === 'placed');
  const mins = Math.max(0, Math.round((now.getTime() - new Date(item.at).getTime()) / 60_000));
  const verb = item.title.startsWith('Bought') ? 'bought' : 'sold';
  return (
    <section className="moment" role="status" aria-live="polite">
      <span className="moment-ic" aria-hidden="true">
        {verb === 'bought' ? '▲' : '▼'}
      </span>
      <div>
        <div>
          <b>
            {agent?.name ?? item.agentId} just {verb} {symbol}
          </b>{' '}
          · {item.title.replace(/^(Bought|Sold) /, '')}
        </div>
        <div className="why">
          {clock(new Date(item.at))}, {mins === 0 ? 'just now' : `${mins} minute${mins === 1 ? '' : 's'} ago`}
          {note ? <> · its note: “{note.reason.length > 160 ? `${note.reason.slice(0, 157)}…` : note.reason}”</> : item.tags.length ? ` · ${item.tags.join(' · ')}` : ''}
        </div>
      </div>
    </section>
  );
}

const glyphOf = (i: ActivityItem) =>
  i.kind === 'fill' ? (i.title.startsWith('Bought') ? '▲' : '▼') : i.kind === 'control' ? '❚❚' : i.kind === 'money' ? '£' : i.kind === 'research' ? '✎' : '✓';

export function WhatHappened({
  items,
  agents,
  colors,
  now,
  onAll,
}: {
  items: ActivityItem[] | null;
  agents: AgentView[];
  colors: Map<string, string>;
  now: Date;
  onAll: () => void;
}) {
  const next = comingUp(agents, now);
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const shown = (items ?? []).slice(0, 8);
  return (
    <section className="card happened" aria-label="What happened">
      <div className="happened-h">
        <h3>What happened</h3>
        <button className="btn v-xs" onClick={onAll}>
          All activity
        </button>
      </div>
      <div className="coming">
        <span className="live-dot" aria-hidden="true" />
        <span>
          <b>Coming up</b> · {next.map((n) => `${n.what} ${whenLabel(n.at, now)} (in ${countdown(now, n.at)})`).join(' · ')}
        </span>
      </div>
      {items === null ? (
        <div className="loading">Loading…</div>
      ) : shown.length === 0 ? (
        <div className="why">Nothing yet.</div>
      ) : (
        <ol className="live-tl happened-list">
          {shown.map((i) => (
            <li key={`${i.at}${i.title}${i.agentId}`} data-k={i.kind}>
              <span className="t">{whenLabel(new Date(i.at), now)}</span>
              <span className="d" style={{ background: i.agentId ? colors.get(i.agentId) : undefined }} aria-hidden="true" />
              <span>
                {i.agentId && <b>{names.get(i.agentId) ?? i.agentId} </b>}
                <span className="g" aria-hidden="true">
                  {glyphOf(i)}{' '}
                </span>
                {i.agentId ? i.title.charAt(0).toLowerCase() + i.title.slice(1) : i.title}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** The forecast record and memory of each research agent. */
export function ForecastCard({ research, agents, guide }: { research: ResearchView; agents: AgentView[]; guide: boolean }) {
  const readers = agents.filter((a) => a.strategy === 'research' && a.status !== 'killed');
  if (readers.length === 0) return null;
  return (
    <>
      {readers.map((a) => {
        const record = research.forecasts?.find((f) => f.agentId === a.id);
        const v = forecastVerdict(record);
        const memory = (research.memory ?? []).filter((m) => m.agentId === a.id);
        return (
          <section className="card forecast" key={a.id} aria-label={`${a.name}: forecast record`}>
            <h3>{a.name}: forecast record</h3>
            <div className="fc-title">{v.title}</div>
            <div className="why">{v.body}</div>
            <div className="fc-meter" role="img" aria-label={record?.brier == null ? 'Not scored yet' : `Brier score ${record.brier}; a coin toss is 0.25`}>
              <span className="fc-coin" />
              {record?.brier != null && record.scored > 0 && <span className="fc-dot" style={{ left: `${brierPosition(record.brier) * 100}%` }} />}
            </div>
            <div className="fc-scale">
              <span>Worse than a coin</span>
              <span>Coin toss</span>
              <span>Better</span>
            </div>
            {guide && (
              <div className="explain" style={{ marginTop: 0 }}>
                Each note gives a chance that the share does better than {bench()} over the next 20 trading days. When the 20 days are up it is scored against what happened. Always saying 50% scores like a coin toss; being confidently wrong scores worse. Nothing acts on these forecasts: they are here so you can see whether the AI knows anything.
              </div>
            )}
            {memory.length > 0 && (
              <>
                <h4>What it said last time</h4>
                <div className="tbl-x">
                  <table className="memory">
                    <thead>
                      <tr>
                        <th>Share</th>
                        <th>Last note</th>
                        <th className="r">Share since</th>
                        <th className="r">{benchLabel()}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {memory.map((m) => (
                        <tr key={m.symbol}>
                          <td className="mono">{m.symbol}</td>
                          <td>
                            {m.action === 'hold' ? 'Hold' : `${m.action === 'buy' ? 'Buy' : 'Sell'} ${m.sizePct}%`}
                            {m.beatChance !== null && <span className="why"> · {m.beatChance}% to beat</span>}
                            <span className="why"> · {new Date(m.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
                          </td>
                          <td className={`r mono ${m.sharePct === null ? '' : m.sharePct > 0 ? 'up' : m.sharePct < 0 ? 'down' : ''}`}>{signedPct(m.sharePct, 1)}</td>
                          <td className={`r mono ${m.benchPct === null ? '' : m.benchPct > 0 ? 'up' : m.benchPct < 0 ? 'down' : ''}`}>{signedPct(m.benchPct, 1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {guide && <div className="why">The AI is shown this table each morning before it reads, so it sees its own record. A move over days or weeks is mostly noise.</div>}
              </>
            )}
          </section>
        );
      })}
    </>
  );
}
