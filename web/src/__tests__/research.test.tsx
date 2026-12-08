/**
 * The research agent's card section.
 *
 * It shows what an AI read and suggested. The things that must hold: it says
 * plainly when the keys are missing, every figure carries its sign, the
 * benchmark is called by its plain name, and sources open safely.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ResearchSection, runCostUsd } from '../components/panel/Research';
import { nextStep, integrityOf, verdictFor } from '../lib/guidance';
import { setBenchmark } from '../lib/benchmark';
import type { ResearchNoteView, ResearchView } from '../lib/api';
import { agent, view } from './fixtures';

afterEach(cleanup);
setBenchmark('World index fund', 'VWRP');

const note = (over: Partial<ResearchNoteView> = {}): ResearchNoteView => ({
  id: '1',
  agentId: 'reader',
  symbol: 'AZN',
  createdAt: '2026-12-08T08:06:00.000Z',
  summary: 'Results beat what analysts expected.',
  sentiment: 'positive',
  action: 'buy',
  sizePct: 20,
  confidence: 'medium',
  reason: 'Reported higher profits.',
  sources: [{ url: 'https://news.example/azn', title: 'AZN results' }],
  status: 'placed',
  statusReason: null,
  movePct: 2.5,
  benchMovePct: -0.4,
  beatChance: null,
  ...over,
});

const research = (over: Partial<ResearchView> = {}): ResearchView => ({
  ready: { firecrawl: true, anthropic: true },
  runs: [{ agentId: 'reader', startedAt: '2026-12-08T08:05:00.000Z', finishedAt: '2026-12-08T08:06:30.000Z', status: 'ok', detail: 'Read 3 articles about 2 shares; suggested 1 trade.', documents: 3, notes: 2, inputTokens: 20000, outputTokens: 2000, pagesRead: 6, holds: 1, buys: 1, sells: 0 }],
  notes: [note(), note({ id: '2', symbol: 'GSK', action: 'hold', sizePct: 0, status: 'skipped', statusReason: 'the research suggested holding', sources: [] })],
  ...over,
});

describe('the research section', () => {
  it('says plainly that nothing happens until the keys are set, naming only the missing one', () => {
    render(<ResearchSection agentId="reader" research={research({ ready: { firecrawl: true, anthropic: false }, runs: [], notes: [] })} first={false} />);
    expect(screen.getByText(/it reads nothing and trades nothing/)).toBeTruthy();
    expect(screen.getByText(/Add ANTHROPIC_API_KEY in Netlify/)).toBeTruthy();
  });

  it('shows each note with what the share and the index fund did since, both signed', () => {
    render(<ResearchSection agentId="reader" research={research()} first={false} />);
    expect(screen.getByText('Buy 20% of its cash')).toBeTruthy();
    expect(document.querySelector('.since')?.textContent).toMatch(/AZN \+2\.50% · World index fund -0\.40%$/);
    expect(screen.getByText(/not traded: the research suggested holding/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/VWRP/);
  });

  it('opens sources in a new tab without handing them this page', () => {
    render(<ResearchSection agentId="reader" research={research()} first={false} />);
    const link = screen.getByRole('link', { name: 'AZN results' });
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('reports what a run cost in AI, and a failed run in words', () => {
    expect(runCostUsd({ inputTokens: 20000, outputTokens: 2000 })).toBeCloseTo(0.12);
    const failed = research({ runs: [{ ...research().runs[0]!, status: 'error', detail: 'Nothing to read: no articles were found.' }] });
    render(<ResearchSection agentId="reader" research={failed} first={false} />);
    expect(screen.getByText(/Nothing to read: no articles were found\. Nothing was traded because of it\./)).toBeTruthy();
  });

  it('only shows notes for its own agent', () => {
    render(<ResearchSection agentId="other" research={research()} first={false} />);
    expect(screen.queryByText('AZN')).toBeNull();
  });
});

describe('guidance for a research agent', () => {
  it('asks for the keys as the next step, without ever asking to paste them here', () => {
    const reader = agent({ id: 'reader', name: 'Research', strategy: 'research', status: 'running' });
    const v = view({ agents: [reader], research: research({ ready: { firecrawl: false, anthropic: false } }) });
    const step = nextStep(v, integrityOf(v));
    expect(step.title).toBe('Add the research keys for Research');
    expect(step.steps?.join(' ')).toMatch(/Never paste them anywhere else/);
  });

  it('is judged like any other agent: too early before 60 days', () => {
    const reader = agent({ id: 'reader', strategy: 'research' });
    expect(verdictFor(reader, []).title).toMatch(/Too early to judge/);
  });
});
