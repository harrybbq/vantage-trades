-- 0012_manual_agent.sql
--
-- An agent the owner trades by hand.
--
-- The question the owner asked is whether software does better than learning
-- the market and trading it themselves. The honest way to answer is to run
-- both on the same terms: a slice of the fund the owner trades by hand, kept
-- in the same ledger, charged the same costs, and measured against the same
-- benchmark as the rule-driven agents.
--
-- `manual` is that agent. No rule ever runs for it; every order comes from
-- the panel, placed by the owner. `note` is the owner's reason for a trade,
-- written at the time — the only honest record of what they were thinking,
-- and most of what there is to learn from afterwards.

begin;

alter table ledger.agents drop constraint agents_strategy_check;

alter table ledger.agents
  add constraint agents_strategy_check
  check (strategy in ('sma', 'hold', 'manual'));

comment on column ledger.agents.strategy is
  'Which rule the agent runs. sma: moving-average crossover. hold: buy the '
  'benchmark and keep it. manual: no rule; the owner places every order.';

alter table ledger.orders
  add column note text check (note is null or length(note) <= 280);

comment on column ledger.orders.note is
  'Why the owner placed a hand order, in their words, at the time.';

commit;
