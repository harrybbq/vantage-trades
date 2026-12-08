/**
 * Talking to the control API.
 *
 * Every mutating call returns the whole panel view, so the screen is always
 * showing what the server just committed rather than a guess the client
 * patched together. For anything that moves money, an optimistic update is a
 * lie the UI tells until it is contradicted — not a trade worth making here.
 */

export interface HoldingView {
  symbol: string;
  qty: string;
  costBasisMinor: string;
  marketValueMinor: string | null;
}

export interface AgentView {
  id: string;
  name: string;
  status: 'idle' | 'running' | 'halted' | 'killing' | 'killed';
  allocatedMinor: string;
  cashMinor: string;
  deployedMinor: string;
  equityMinor: string | null;
  realisedMinor: string;
  feesMinor: string;
  pnlPctSinceStart: number | null;
  pnlPctToday: number | null;
  universe: string[];
  holdings: HoldingView[];
  unpricedSymbols: string[];
  maxOrderPct: number;
  dailyLossCapPct: number | null;
  startedAt: string | null;
  createdAt: string;
  /** `sma`, `hold` (buys the benchmark and keeps it), `manual` (the owner places every order), or `research` (acts on an AI's reading of the news). */
  strategy: string;
  /** Today's gain or loss with money given or taken back removed. */
  todayMinor: string | null;
}

export interface OwnershipView {
  symbols: {
    symbol: string;
    owners: { agentId: string; qty: string }[];
    ledgerQty: string;
    brokerQty: string | null;
  }[];
  ledgerCashMinor: string;
  brokerCashMinor: string | null;
}

export interface ControlPanelView {
  asOf: string;
  totalEquityMinor: string | null;
  unallocatedMinor: string;
  allocatedMinor: string;
  todayMinor: string | null;
  reconciliation: {
    status: 'ok' | 'diverged' | 'error';
    asOf: string;
    summary: string;
    runAt: string;
    stale: boolean;
  } | null;
  notice?: string;
  agents: AgentView[];
  ownership: OwnershipView;
  alerts: { channel: 'push' | 'email' | null };
  benchmarkSymbol: string;
  benchmarkName: string;
  research: ResearchView;
  /** The close the figures are valued at. Usually the previous trading day. */
  pricesAsOf: string | null;
}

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
  holds: number;
  buys: number;
  sells: number;
}

export interface ResearchWeekView {
  agentId: string;
  runs: number;
  documents: number;
  notes: number;
  inputTokens: number;
  outputTokens: number;
}

/** A research agent's forecasts scored against a coin toss. Display only. */
export interface ForecastRecord {
  agentId: string;
  made: number;
  scored: number;
  calls: number;
  cameTrue: number;
  brier: number | null;
  meanConfidence: number | null;
  oldestWaitingAt: string | null;
  minScored: number;
  horizonDays: number;
}

export interface MemoryNote {
  agentId: string;
  symbol: string;
  at: string;
  action: 'buy' | 'sell' | 'hold';
  sizePct: number;
  beatChance: number | null;
  reason: string;
  sharePct: number | null;
  benchPct: number | null;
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
  movePct: number | null;
  benchMovePct: number | null;
  beatChance: number | null;
}

export interface ResearchView {
  /** Whether each key is set on the server. Never the key. */
  ready: { firecrawl: boolean; anthropic: boolean };
  runs: ResearchRunView[];
  notes: ResearchNoteView[];
  /** Absent from an older server: treat as empty. */
  week?: ResearchWeekView[];
  forecasts?: ForecastRecord[];
  memory?: MemoryNote[];
}

export interface CurvePoint {
  date: string;
  equityMinor: string;
  benchmarkMinor: string | null;
}

export interface AgentCurve {
  agentId: string;
  name: string;
  status: string;
  points: CurvePoint[];
  returnPct: number | null;
}

export interface StatsView {
  benchmarkSymbol: string;
  fund: CurvePoint[];
  fundReturnPct: number | null;
  benchmarkReturnPct: number | null;
  excessPct: number | null;
  agents: AgentCurve[];
  reconciliations: {
    runAt: string;
    asOf: string;
    status: string;
    cashDiffMinor: string;
    equityDiffMinor: string | null;
    summary: string;
  }[];
  totalFeesMinor: string;
  totalTrades: number;
  note: string | null;
}

export interface KillPreview {
  agentId: string;
  positions: {
    symbol: string;
    qty: string;
    costBasisMinor: string;
    lastPriceMinor: string | null;
    others: { agentId: string; qty: string }[];
  }[];
  uninvestedCashMinor: string;
  summary: string;
}

export interface PerformancePoint {
  date: string;
  equityMinor: string;
  shadowMinor: string | null;
  putInMinor: string;
  dayPnlMinor: string | null;
  twrPct: number;
  benchPct: number | null;
  trades: number;
}

export interface PerformanceSeries {
  id: string | null;
  name: string;
  status: string | null;
  points: PerformancePoint[];
}

export interface Readiness {
  tradingDays: number;
  cleanStreak: number;
  killTested: boolean;
  agentsWithLimits: number;
  agentsActive: number;
  minTradingDays: number;
  minCleanNights: number;
}

export interface PerformanceResponse {
  performance: { benchmarkSymbol: string; fund: PerformanceSeries; agents: PerformanceSeries[] };
  readiness: Readiness;
}

export interface ActivityItem {
  at: string;
  kind: 'fill' | 'control' | 'check' | 'money' | 'research';
  agentId: string | null;
  title: string;
  tags: string[];
  amountMinor: string | null;
}

import { accessToken } from './auth';

const BASE = import.meta.env['VITE_API_URL'] ?? '/api/control';

/**
 * Carries the server's own message. Halt, budget caps, the universe and the
 * kill guards all produce messages written to be read by the owner, and
 * replacing them with "something went wrong" would throw away the only
 * explanation of why the thing they just clicked did not happen.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(init?: RequestInit): Promise<T> {
  // Read the token per request. The client refreshes in the background, and a
  // cached token goes stale mid-session and produces a 401 that looks like a
  // permissions problem rather than an expiry.
  const token = await accessToken();

  let response: Response;
  try {
    response = await fetch(BASE, {
      // A request that never answers used to hold the panel's busy flag
      // forever, and with it every control. 30s is past the serverless
      // function's own limit, so anything still waiting has already failed.
      signal: AbortSignal.timeout(30_000),
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError('Could not reach the control API. Is the server running?', 0);
  }

  const payload = (await response.json().catch(() => ({}))) as { error?: string };

  if (!response.ok) {
    throw new ApiError(payload.error ?? `Request failed (${response.status})`, response.status);
  }

  return payload as T;
}

export const fetchPanel = (): Promise<ControlPanelView> => request<ControlPanelView>();

export const fetchStats = (): Promise<StatsView> =>
  request<StatsView>({ method: 'POST', body: JSON.stringify({ action: 'stats' }) });

const post = <T>(body: Record<string, unknown>): Promise<T> =>
  request<T>({ method: 'POST', body: JSON.stringify(body) });

export const fetchPerformance = () => post<PerformanceResponse>({ action: 'performance' });

export const fetchActivity = () => post<{ items: ActivityItem[] }>({ action: 'activity' });

/**
 * Run the reconciliation now.
 *
 * Slower than every other call here — it talks to the price feed and the
 * broker before it answers — so callers should expect seconds, not the
 * milliseconds the rest of these take.
 */
export const reconcileNow = () => post<ControlPanelView>({ action: 'reconcileNow' });

export const createAgent = (id: string, name: string, strategy: 'sma' | 'hold' | 'manual' | 'research' = 'sma') =>
  post<ControlPanelView>({ action: 'createAgent', id, name, strategy });

export const setLimits = (agentId: string, dailyLossCapPct: string | null, maxOrderPct: string) =>
  post<ControlPanelView>({ action: 'setLimits', agentId, dailyLossCapPct, maxOrderPct });

/**
 * A hand order, for a "My own picks" agent only.
 *
 * `key` is one per dialog, made in the browser. A second press, or a retry
 * after a timeout, carries the same key and is the same order to the server.
 */
export const placeOrder = (
  agentId: string,
  order: { side: 'buy'; symbol: string; amount: string } | { side: 'sell'; symbol: string; qty: string },
  note: string,
  key: string,
) => post<ControlPanelView>({ action: 'placeOrder', agentId, ...order, note, key });

export const testAlert = () => post<ControlPanelView>({ action: 'testAlert' });

export const recordDeposit = (amount: string, reference: string) =>
  post<ControlPanelView>({ action: 'recordDeposit', amount, reference });

export const recordWithdrawal = (amount: string, reference: string) =>
  post<ControlPanelView>({ action: 'recordWithdrawal', amount, reference });

export const allocate = (agentId: string, amount: string) =>
  post<ControlPanelView>({ action: 'allocate', agentId, amount });

export const returnCapital = (agentId: string, amount: string) =>
  post<ControlPanelView>({ action: 'returnCapital', agentId, amount });

export const halt = (agentId: string, reason?: string) =>
  post<ControlPanelView>({ action: 'halt', agentId, reason });

export const start = (agentId: string) => post<ControlPanelView>({ action: 'start', agentId });

export const globalHalt = (reason?: string) =>
  post<ControlPanelView>({ action: 'globalHalt', reason });

export const previewKill = (agentId: string) =>
  post<KillPreview>({ action: 'previewKill', agentId });

export const kill = (agentId: string, confirm: string) =>
  post<ControlPanelView>({ action: 'kill', agentId, confirm });

export const addSymbol = (agentId: string, symbol: string) =>
  post<ControlPanelView>({ action: 'addSymbol', agentId, symbol });

export const removeSymbol = (agentId: string, symbol: string) =>
  post<ControlPanelView & { stillHeld: boolean }>({ action: 'removeSymbol', agentId, symbol });
