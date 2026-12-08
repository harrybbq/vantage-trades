/**
 * Start the morning research, on a schedule.
 *
 * Only a trigger: the work happens in `research-background`, which may run
 * for up to 15 minutes. This returns as soon as Netlify has accepted the job.
 *
 * 08:05 UTC on weekdays: after the 07:42 price run, so notes are written
 * against today's prices, and an hour before the 09:11 agent run that acts on
 * them.
 */

export default async function researchScheduled(request: Request): Promise<Response> {
  if (process.env['AGENTS_ENABLED'] !== 'true') {
    return new Response('agents are not enabled (set AGENTS_ENABLED=true)', { status: 200 });
  }
  const base = process.env['URL'] ?? new URL(request.url).origin;
  try {
    const response = await fetch(`${base}/.netlify/functions/research-background`, {
      method: 'POST',
      signal: AbortSignal.timeout(20_000),
    });
    // A background function answers 202 the moment it is queued.
    if (response.status !== 202) {
      console.error(`research-background answered ${response.status}, expected 202`);
      return new Response(`research did not start (${response.status})`, { status: 500 });
    }
    return new Response('research started', { status: 200 });
  } catch (error) {
    console.error('could not start research:', error);
    return new Response('could not start research', { status: 500 });
  }
}

export const config = { schedule: '5 8 * * 1-5' };
