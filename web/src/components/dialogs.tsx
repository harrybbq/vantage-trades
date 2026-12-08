import { useEffect, useState } from 'react';
import type { AgentView, KillPreview } from '../lib/api';
import * as api from '../lib/api';
import { formatGBP, formatQtyShort } from '../lib/format';
import { buyAdvice, capitalAdvice, isManual, limitsAdvice, sellAdvice } from '../lib/guidance';
import { bench, benchLabel, benchSymbol } from '../lib/benchmark';
import { Modal } from './Modal';

interface Common {
  onClose: () => void;
  onDone: (view: api.ControlPanelView) => void;
  onError: (message: string) => void;
}

/* -------------------------------------------------------------------------
   Kill

   The destructive one. It names every position it is about to sell and makes
   you retype the agent id, because the point of the confirmation is that you
   can notice it is about to liquidate the wrong agent. The server re-checks
   the same confirmation — a UI check is decoration.
   ------------------------------------------------------------------------- */

export function KillDialog({
  agent,
  onClose,
  onDone,
  onError,
  onHaltInstead,
}: Common & { agent: AgentView; onHaltInstead?: () => void }) {
  const [preview, setPreview] = useState<KillPreview | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .previewKill(agent.id)
      .then((p) => {
        if (!cancelled) setPreview(p);
      })
      .catch((error: unknown) => onError(error instanceof Error ? error.message : 'preview failed'));
    return () => {
      cancelled = true;
    };
  }, [agent.id, onError]);

  const confirm = async () => {
    setBusy(true);
    try {
      onDone(await api.kill(agent.id, typed.trim()));
      onClose();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'kill failed');
      setBusy(false);
    }
  };

  const positions = preview?.positions ?? [];

  return (
    <Modal
      kicker="Destructive · irreversible"
      title={`Kill ${agent.name}?`}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            className="btn-danger-solid"
            onClick={() => void confirm()}
            disabled={busy || preview === null || typed.trim() !== agent.id}
          >
            {busy
              ? 'Selling…'
              : positions.length === 0
                ? 'Stand down'
                : `Sell ${positions.length} and stand down`}
          </button>
        </>
      }
    >
      {onHaltInstead && (
        <div className="halt-instead-box">
          <span>
            <b>Not sure?</b> Halt stops it without selling anything, and you can Resume later.
          </span>
          <button
            onClick={() => {
              onHaltInstead();
              onClose();
            }}
            disabled={busy}
          >
            ❚❚ Halt instead
          </button>
        </div>
      )}
      {preview === null ? (
        <p className="hint">Working out what would be sold…</p>
      ) : (
        <>
          <p className="warn">
            This sells every position at market now, then stands the agent down. It cannot be
            undone, and any loss becomes real.
          </p>
          <table className="kill-table">
            <thead>
              <tr>
                <th>Sell</th>
                <th>Qty</th>
                <th>Last price</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {positions.length === 0 ? (
                <tr>
                  <td colSpan={4}>Nothing held</td>
                </tr>
              ) : (
                positions.map((p) => (
                  <tr key={p.symbol}>
                    <td>
                      {p.symbol}
                      {p.others.length > 0 && (
                        <small>
                          Only its own {formatQtyShort(p.qty)}.{' '}
                          {p.others.map((o) => `${o.agentId} keeps its ${formatQtyShort(o.qty)}`).join('; ')}.
                        </small>
                      )}
                    </td>
                    <td className="num">{formatQtyShort(p.qty)}</td>
                    <td className="num">{p.lastPriceMinor === null ? '—' : formatGBP(p.lastPriceMinor)}</td>
                    <td className="num">{formatGBP(p.costBasisMinor)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {/* Unknown is said as unknown. Showing the cash alone here understated
              the return by the value of every unpriced holding. */}
          <p>
            {agent.equityMinor === null ? (
              <>
                At least <strong>{formatGBP(agent.cashMinor)}</strong> returns to the unallocated
                pool, plus whatever {agent.unpricedSymbols.join(', ')} sell for. They have no
                price, so they are left unsold, and the agent stays "being killed", until they
                have one.
              </>
            ) : (
              <>
                Roughly <strong>{formatGBP(agent.equityMinor)}</strong> returns to the unallocated
                pool. An estimate at the last price; the actual sales will differ by the spread.
              </>
            )}
          </p>
          <label className="field">
            <span className="label">
              Type <span className="num">{agent.id}</span> to confirm
            </span>
            <input
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={agent.id}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        </>
      )}
    </Modal>
  );
}

/* -------------------------------------------------------------------------
   Capital
   ------------------------------------------------------------------------- */

export function CapitalDialog({
  agent,
  poolMinor,
  view,
  onClose,
  onDone,
  onError,
}: Common & { agent: AgentView; poolMinor: string; view: api.ControlPanelView }) {
  const [amount, setAmount] = useState('250.00');
  const [busy, setBusy] = useState(false);
  const give = capitalAdvice(agent, view, amount, true);
  const back = capitalAdvice(agent, view, amount, false);

  const run = async (direction: 'allocate' | 'return') => {
    setBusy(true);
    try {
      const view =
        direction === 'allocate'
          ? await api.allocate(agent.id, amount.trim())
          : await api.returnCapital(agent.id, amount.trim());
      onDone(view);
      onClose();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'could not change allocation');
      setBusy(false);
    }
  };

  return (
    <Modal
      kicker="Capital allocation"
      title={`Capital for ${agent.name}`}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button onClick={() => void run('return')} disabled={busy || back.level === 'stop'}>
            Return to pool
          </button>
          <button
            className="btn-primary"
            onClick={() => void run('allocate')}
            disabled={busy || give.level === 'stop'}
          >
            Give capital
          </button>
        </>
      }
    >
      <p>
        Allocation is a <strong>budget cap</strong>, not a transfer. It moves no real money — it
        sets how much of the account this agent may deploy.
      </p>
      <label className="field">
        <span className="label">Amount (£)</span>
        <input
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="500.00"
        />
      </label>
      <div className={`advice advice-${give.level}`} role="status">
        <b>{give.title}</b>
        {give.detail}
      </div>
      <p className="hint">
        Unallocated pool: <span className="num">{formatGBP(poolMinor)}</span>. Returning capital
        only moves uninvested cash — anything already in shares has to be sold first.
      </p>
    </Modal>
  );
}

/* -------------------------------------------------------------------------
   Universe
   ------------------------------------------------------------------------- */

export function UniverseDialog({
  agent,
  onClose,
  onDone,
  onError,
}: Common & { agent: AgentView }) {
  const [symbol, setSymbol] = useState('');
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);

  const add = async () => {
    const value = symbol.trim();
    if (!value) return;
    setBusy(true);
    try {
      onDone(await api.addSymbol(agent.id, value));
      setSymbol('');
      setWarning(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'could not add symbol');
    }
    setBusy(false);
  };

  const remove = async (value: string) => {
    setBusy(true);
    try {
      const result = await api.removeSymbol(agent.id, value);
      onDone(result);
      // Removing a symbol the agent still holds is allowed and sometimes
      // exactly what you want — but it should say so, because the position
      // does not disappear with it.
      setWarning(
        result.stillHeld
          ? `${agent.name} still holds ${value}. It can no longer buy more, but it can still sell what it has.`
          : null,
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : 'could not remove symbol');
    }
    setBusy(false);
  };

  return (
    <Modal
      kicker="Trading universe"
      title={`What ${agent.name} may trade`}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} disabled={busy}>
            Close
          </button>
          <button className="btn-primary" onClick={() => void add()} disabled={busy || !symbol.trim()}>
            Add symbol
          </button>
        </>
      }
    >
      <p>
        The agent decides <em>when</em> and <em>how much</em>. You decide <em>what it may touch at
        all</em> — this list is a hard boundary enforced in the database, not a suggestion the
        strategy can talk itself out of.
      </p>

      <div className="universe-editor">
        {agent.universe.length === 0 ? (
          <span className="hint">Empty — this agent cannot open a position in anything.</span>
        ) : (
          agent.universe.map((s) => (
            <button
              key={s}
              className="chip-remove"
              onClick={() => void remove(s)}
              disabled={busy}
              aria-label={`Remove ${s}`}
            >
              {s} ✕
            </button>
          ))
        )}
      </div>

      {warning && <p className="hint warn">{warning}</p>}

      <label className="field">
        <span className="label">Add a symbol</span>
        <input
          type="text"
          value={symbol}
          onChange={(e) => setSymbol(e.target.value.toUpperCase())}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void add();
          }}
          placeholder="VWRP"
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <p className="hint">
        An empty universe means the agent can place nothing, whatever its strategy decides. That is
        the safe default for a new agent.
      </p>
    </Modal>
  );
}

/* -------------------------------------------------------------------------
   Funds

   Recording a bank transfer, not making one. Retail broker APIs cannot move
   cash — that is a deliberate fraud boundary — so the money arrives at your
   bank and this tells the ledger it did. The wording has to make that
   unmistakable, or the first mistake is someone expecting a transfer to
   happen because they typed a number here.
   ------------------------------------------------------------------------- */

export function FundsDialog({
  poolMinor,
  onClose,
  onDone,
  onError,
}: Common & { poolMinor: string }) {
  const [amount, setAmount] = useState('1000.00');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (direction: 'in' | 'out') => {
    setBusy(true);
    try {
      const view =
        direction === 'in'
          ? await api.recordDeposit(amount.trim(), reference.trim())
          : await api.recordWithdrawal(amount.trim(), reference.trim());
      onDone(view);
      onClose();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'could not record that');
      setBusy(false);
    }
  };

  return (
    <Modal
      kicker="Bank transfer"
      title="Record cash in or out"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button onClick={() => void run('out')} disabled={busy || !reference.trim()}>
            Record money out
          </button>
          <button
            className="btn-primary"
            onClick={() => void run('in')}
            disabled={busy || !reference.trim()}
          >
            Record money in
          </button>
        </>
      }
    >
      <p>
        This <strong>records</strong> a transfer you have already made at your bank. It does not
        move any money — no broker API can, which is deliberate.
      </p>
      <label className="field">
        <span className="label">Amount (£)</span>
        <input
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="1000.00"
        />
      </label>
      <label className="field">
        <span className="label">Bank reference</span>
        <input
          type="text"
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          placeholder="e.g. 2026-08-02 faster payment"
          autoComplete="off"
        />
      </label>
      <p className="hint">
        The reference is required and must be unique — recording the same transfer twice is
        refused rather than silently doubling the pool. Unallocated pool is currently{' '}
        <span className="num">{formatGBP(poolMinor)}</span>.
      </p>
    </Modal>
  );
}

/* -------------------------------------------------------------------------
   Global halt
   ------------------------------------------------------------------------- */

export function GlobalHaltDialog({
  running,
  onClose,
  onDone,
  onError,
}: Common & { running: number }) {
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    setBusy(true);
    try {
      onDone(await api.globalHalt('global halt from the control panel'));
      onClose();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'global halt failed');
      setBusy(false);
    }
  };

  return (
    <Modal
      kicker="Kill switch"
      title="Halt every agent?"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn-danger-solid" onClick={() => void confirm()} disabled={busy}>
            {busy ? 'Halting…' : 'Halt everything'}
          </button>
        </>
      }
    >
      <p>
        This freezes <strong>{running} running agent{running === 1 ? '' : 's'}</strong> immediately.
      </p>
      <p>
        Nothing is sold. Every position is left exactly as it is and capital stays allocated. Agents
        resume only when you start them individually.
      </p>
    </Modal>
  );
}

/* -------------------------------------------------------------------------
   Add agent
   ------------------------------------------------------------------------- */

export function AddAgentDialog({ onClose, onDone, onError }: Common) {
  const [kind, setKind] = useState<'hold' | 'sma' | 'manual' | 'research'>('hold');
  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);

  const shownName = name.trim() || (kind === 'hold' ? benchLabel() : kind === 'manual' ? 'My own picks' : kind === 'research' ? 'Research' : '');
  const suggestion = shownName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const create = async () => {
    setBusy(true);
    try {
      onDone(await api.createAgent((id.trim() || suggestion).trim(), shownName, kind));
      onClose();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'could not create agent');
      setBusy(false);
    }
  };

  return (
    <Modal
      kicker="New agent"
      title="Add an agent"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn-primary" onClick={() => void create()} disabled={busy || !shownName}>
            Create
          </button>
        </>
      }
    >
      <fieldset className="kind-choice">
        <legend className="label">What it does</legend>
        <label>
          <input type="radio" name="kind" checked={kind === 'hold'} onChange={() => setKind('hold')} />
          <span>
            <b>{benchLabel()}</b>
            Buys one fund holding thousands of companies worldwide (its stock-market code is{' '}
            {benchSymbol()}) and keeps it. Makes no decisions. This is the result every other agent
            has to beat, so it is the sensible place for most of the money.
          </span>
        </label>
        <label>
          <input type="radio" name="kind" checked={kind === 'sma'} onChange={() => setKind('sma')} />
          <span>
            <b>Moving-average rule</b>
            Buys a share when its price is above its 20-day average and sells when it falls below.
            A simple test rule, not expected to beat {bench()} after costs. Useful for proving the
            machinery with a small amount.
          </span>
        </label>
        <label>
          <input type="radio" name="kind" checked={kind === 'manual'} onChange={() => setKind('manual')} />
          <span>
            <b>My own picks</b>
            Does nothing on its own. You choose what it buys and sells, one order at a time, and it
            is measured against {bench()} like any other agent. This is how to find out whether
            picking shares yourself beats simply holding the fund, without risking anything.
          </span>
        </label>
        <label>
          <input type="radio" name="kind" checked={kind === 'research'} onChange={() => setKind('research')} />
          <span>
            <b>AI research agent</b>
            Each weekday an AI reads the past week’s news about the shares you put on its list and
            suggests buying, selling or holding; the agent then trades within its limits. AI is good
            at reading and bad at predicting prices, so expect it to trail {bench()} after costs.
            Needs two paid keys on the server, and costs roughly a few dollars a month.
          </span>
        </label>
      </fieldset>
      <label className="field">
        <span className="label">Name</span>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={kind === 'hold' ? benchLabel() : kind === 'manual' ? 'My own picks' : kind === 'research' ? 'Research' : 'Momentum'}
          autoComplete="off"
        />
      </label>
      <label className="field">
        <span className="label">Identifier</span>
        <input
          type="text"
          value={id}
          onChange={(e) => setId(e.target.value)}
          placeholder={suggestion || 'momentum-2'}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <p className="hint">
        It starts <strong>idle</strong> with no capital, so it places nothing until you give it some
        and start it.
        {kind === 'sma' || kind === 'research' ? ' It also needs a list of shares it may trade.' : ''}
        {kind === 'manual' ? ' Once started, its card has a Buy button.' : ''}
      </p>
    </Modal>
  );
}

/* -------------------------------------------------------------------------
   Limits

   The two numbers that bound a mistake. The dialog says what each means in
   pounds for this agent, because a percentage of an allocation is not a
   quantity anyone has a feel for.
   ------------------------------------------------------------------------- */

export function LimitsDialog({ agent, onClose, onDone, onError }: Common & { agent: AgentView }) {
  const [capOn, setCapOn] = useState(agent.dailyLossCapPct !== null);
  const [cap, setCap] = useState(String(agent.dailyLossCapPct ?? 3));
  const [order, setOrder] = useState(String(agent.maxOrderPct));
  const [busy, setBusy] = useState(false);
  const advice = limitsAdvice(agent, capOn ? cap.trim() : null, order.trim());

  const save = async () => {
    setBusy(true);
    try {
      onDone(await api.setLimits(agent.id, capOn ? cap.trim() : null, order.trim()));
      onClose();
    } catch (error) {
      onError(error instanceof Error ? error.message : 'could not change the limits');
      setBusy(false);
    }
  };

  return (
    <Modal
      kicker="Limits"
      title={`Limits for ${agent.name}`}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn-primary" onClick={() => void save()} disabled={busy || advice.level === 'stop'}>
            Save limits
          </button>
        </>
      }
    >
      <label className="limit-row" hidden={isManual(agent)}>
        <input type="checkbox" checked={capOn} onChange={(e) => setCapOn(e.target.checked)} />
        <span>Stop trading for the day after a loss of</span>
        <input
          type="text"
          inputMode="decimal"
          value={cap}
          onChange={(e) => setCap(e.target.value)}
          disabled={!capOn}
          aria-label="Daily loss cap, percent"
          style={{ width: 70 }}
        />
        <span>%</span>
      </label>
      <label className="limit-row">
        <span>Largest single order:</span>
        <input
          type="text"
          inputMode="decimal"
          value={order}
          onChange={(e) => setOrder(e.target.value)}
          aria-label="Largest single order, percent of allocation"
          style={{ width: 70 }}
        />
        <span>% of its allocation</span>
      </label>
      <div className={`advice advice-${advice.level}`} role="status">
        <b>{advice.title}</b>
        {advice.detail}
      </div>
      <p className="hint">
        Changes apply from its next run and are recorded in Activity. These limits live in this
        app; before real money, the same limits must also be set at the broker.
      </p>
    </Modal>
  );
}

/* -------------------------------------------------------------------------
   A hand trade

   Only for an agent of the "My own picks" kind; the server refuses it for any
   agent that follows a rule. The dialog explains size and cost at the moment
   of choice and has no opinion on the share itself.
   ------------------------------------------------------------------------- */

export function TradeDialog({
  agent,
  side,
  symbol: fixedSymbol,
  onClose,
  onDone,
}: Omit<Common, 'onError'> & { agent: AgentView; side: 'buy' | 'sell'; symbol?: string }) {
  const [symbol, setSymbol] = useState(fixedSymbol ?? '');
  const [amount, setAmount] = useState('');
  const [all, setAll] = useState(true);
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  // One key per dialog: a double press, or a retry after a timeout, is the
  // same order to the server.
  const [key, setKey] = useState(() => crypto.randomUUID());

  const code = symbol.trim().toUpperCase();
  const holding = agent.holdings.find((h) => h.symbol === code);
  const advice = side === 'buy' ? buyAdvice(agent, code, amount) : sellAdvice(agent, code, all ? 'all' : qty.trim());

  const place = async () => {
    setBusy(true);
    setRefused(null);
    try {
      const order =
        side === 'buy'
          ? ({ side: 'buy', symbol: code, amount: amount.trim() } as const)
          : ({ side: 'sell', symbol: code, qty: all ? 'all' : qty.trim() } as const);
      onDone(await api.placeOrder(agent.id, order, note.trim(), key));
      onClose();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'could not place the order';
      // The server answered and said no, so nothing was placed and the next
      // attempt is a new order. With no answer (a timeout) the key is kept,
      // so trying again cannot place it twice.
      const answered = error instanceof api.ApiError && error.status >= 400 && error.status < 500;
      if (answered) setKey(crypto.randomUUID());
      setRefused(answered ? message : `${message} Nothing has been placed twice: pressing the button again repeats this same order, not a second one.`);
      setBusy(false);
    }
  };

  return (
    <Modal
      kicker={side === 'buy' ? 'Buy' : 'Sell'}
      title={side === 'buy' ? `Buy for ${agent.name}` : `Sell ${code} from ${agent.name}`}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn-primary" onClick={() => void place()} disabled={busy || advice.level === 'stop'}>
            {busy ? 'Placing…' : side === 'buy' ? 'Place paper buy' : 'Place paper sell'}
          </button>
        </>
      }
    >
      {side === 'buy' ? (
        <>
          <label className="field">
            <span className="label">Share code (London)</span>
            <input
              type="text"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              placeholder="A few letters"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={12}
            />
          </label>
          <label className="field">
            <span className="label">Amount to spend, £ (it has {formatGBP(agent.cashMinor)} in cash)</span>
            <input type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="50.00" autoComplete="off" />
          </label>
        </>
      ) : (
        <fieldset className="kind-choice">
          <legend className="label">How much</legend>
          <label>
            <input type="radio" name="howmuch" checked={all} onChange={() => setAll(true)} />
            <span>
              <b>All of it</b>
              {holding ? `${formatQtyShort(holding.qty)} shares` : 'Everything it holds'}
            </span>
          </label>
          <label>
            <input type="radio" name="howmuch" checked={!all} onChange={() => setAll(false)} />
            <span>
              <b>Some of it</b>
              <input
                type="text"
                inputMode="decimal"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                onFocus={() => setAll(false)}
                placeholder="Number of shares"
                aria-label="Number of shares to sell"
                autoComplete="off"
              />
            </span>
          </label>
        </fieldset>
      )}
      <label className="field">
        <span className="label">Why? (optional, for you to read later)</span>
        <input type="text" value={note} onChange={(e) => setNote(e.target.value)} maxLength={280} placeholder="Your reason, in your own words" autoComplete="off" />
      </label>
      <div className={`advice advice-${advice.level}`} role="status">
        <b>{advice.title}</b>
        {advice.detail}
      </div>
      {refused && (
        <div className="advice advice-stop" role="alert">
          <b>Not placed.</b>
          {refused}
        </div>
      )}
      <p className="hint">
        This is a paper order: no real money moves. Writing down why you traded is the only way to
        tell later whether a good result was judgement or luck. This panel will never suggest what
        to buy.
      </p>
    </Modal>
  );
}
