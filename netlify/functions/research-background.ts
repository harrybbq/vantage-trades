/**
 * The research run itself, as a background function.
 *
 * Reading the news and having a model write notes about it takes longer than
 * the 30 seconds a scheduled function is given, so the morning trigger
 * (`research-scheduled`) calls this instead, and Netlify lets it run for up
 * to 15 minutes. The `-background` suffix on the file name is what makes it
 * one: the caller gets 202 straight away and the work carries on.
 *
 * It is reachable from the internet like every function, and it spends money
 * on two paid services. It places no orders and returns nothing but a status,
 * and the run itself refuses to research any agent more than once every
 * MIN_HOURS_BETWEEN hours, so calling it repeatedly costs at most a few extra
 * runs a day. It also does nothing unless agents are switched on and both
 * keys are set.
 */

import { runResearch } from '../../src/research/run.js';
import { firecrawlSearch } from '../../src/research/news.js';
import { claudeAnalyst } from '../../src/research/analyst.js';
import { anthropicKeySet, firecrawlKey } from '../../src/research/keys.js';
import { notify } from '../../src/alerts/notify.js';
import { closePool } from '../../src/db.js';

export default async function researchBackground(): Promise<Response> {
  if (process.env['AGENTS_ENABLED'] !== 'true') return new Response('agents are not enabled', { status: 200 });
  const key = firecrawlKey();
  if (!key || !anthropicKeySet()) {
    return new Response('research is not set up: FIRECRAWL_API_KEY and ANTHROPIC_API_KEY are both needed', { status: 200 });
  }

  try {
    const outcomes = await runResearch({ search: firecrawlSearch(key), analyse: claudeAnalyst() });
    const failed = outcomes.filter((o) => o.status === 'error');
    if (failed.length > 0) {
      await notify({
        title: 'Vantage Trades: the research run had a problem',
        body:
          failed.map((f) => `${f.agentId}: ${f.detail}`).join('\n') +
          '\n\nNo orders are affected: a research agent with no fresh notes simply does nothing today.',
        urgent: false,
      });
    }
    return new Response(outcomes.map((o) => `${o.agentId}: ${o.status}`).join(', ') || 'no research agents', { status: 200 });
  } catch (error) {
    console.error('the research run failed:', error);
    await notify({
      title: 'Vantage Trades: the research run failed',
      body: `${error instanceof Error ? error.message : String(error)}\n\nNo orders are affected.`,
      urgent: false,
    });
    return new Response('the research run failed', { status: 500 });
  } finally {
    await closePool().catch(() => undefined);
  }
}
