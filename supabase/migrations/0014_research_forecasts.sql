-- 0014_research_forecasts.sql
--
-- Each research note now makes one forecast that can be checked: the chance,
-- 0 to 100, that the share does better than the World index fund over the
-- next 20 trading days.
--
-- Nothing acts on this number. It exists so the panel can score the AI's
-- calls against a coin toss once their 20 days are up, from prices already
-- stored in ledger.marks. The score is computed when read, not stored, so it
-- cannot drift from the prices it is computed from.
--
-- Notes written before this have no forecast (null) and are never scored.

begin;

alter table research.notes
  add column beat_chance smallint check (beat_chance between 0 and 100);

comment on column research.notes.beat_chance is
  'The analyst''s chance, 0-100, that this share beats the benchmark over the '
  'next 20 trading days. Scored on read against ledger.marks. Never acted on.';

commit;
