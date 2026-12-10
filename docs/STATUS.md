---
project: Vantage: Trades
repo: harrybbq/vantage-trades
live_url: https://vantagetrader.netlify.app
status: paper-trading
paper_run_started: 2026-12-01
first_fill: 2026-12-03
last_updated: 2026-12-10
last_deploy: 2026-12-08
sibling: Vantage
stack: [React 18, Vite 5, TypeScript, Supabase Postgres, Netlify Functions]
---

# Vantage: Trades — status

Kept current with every deployed change (see "Keeping this note current" in
`CLAUDE.md`). Written to be copied or synced into the owner's Obsidian vault.
Anything uncertain is marked (?).

## What it is

A control panel for trading agents, paper money only for now. The owner gives
each agent a slice of capital, starts, halts or kills it, and sees how each
does against the same money put into a world index fund. Sibling of
**Vantage**, which has priority: nothing here may hold up Vantage's launch or
its app-store review.

- One brokerage account, with this app's own double-entry ledger in pence
  recording which agent owns what; a nightly check confirms the ledger
  matches the broker.
- Built for a beginner: plain-English explanations, one next step at a time,
  no verdict on any agent before 60 trading days, and never a suggestion of
  which share to buy.
- The comparison is three-way: the index fund, rule and AI agents, and the
  owner's own picks.

## Where the paper run is

As of 8 Dec 2026, valued at the 7 Dec close:

| | Put in | Worth | Change |
|---|---|---|---|
| World index fund | £300 | £293.37 | −£6.63 |
| My own picks | £100 | £100.00 | no trades yet |
| Research (AI) | £100 | £100.00 | no trades yet |
| **Total** | **£500** | **£493.37** | **−£6.63 (−1.32%)** |

- Day 5 of 60 trading days; verdicts around late February.
- Ledger and broker matched every weeknight since the run began.
- `momentum-1` (moving-average rule) is parked: no money, empty share list.
- AI research agent: started on 8 Dec with £100 and six London shares on
  its list (AZN, HSBA, REL, RIO, SHEL, ULVR, all priced). First run 9 Dec at
  08:05 UTC: read 12 articles about the 6 shares in about a minute, for
  roughly $0.17 of AI, and wrote 6 notes, all hold (mostly price pages,
  market wraps and analyst opinions, nothing it judged concrete). Its
  forecasts were all about 50%, as instructed. The 09:11 and 13:11 runs
  placed nothing, as expected; its £100 is still cash.
- Ledger cash matched the paper broker (£207.79) after that day's check.
- The pool is empty: all £500 is with agents.
- Alerts: not confirmed set up (?).

## What's built and working

- **Ledger and controls:** per-agent attribution, nightly reconciliation,
  Halt (freeze), Kill (sells only that agent's own shares), Start, Halt all.
- **Agents:** World index fund (buys and holds VWRP), moving-average rule,
  My own picks (the owner trades by hand, with a reason saved per trade), AI
  research agent (reads the week's news with Firecrawl, Claude writes one
  note per share, trades through the same limits).
- **Dashboard:** a ten-second summary at the top (total, change, books match,
  day N of 60, next step, one line per agent); gain or loss as bars, day by
  day or week by week; performance against the index fund with luck bands;
  agent cards; real-money checklist; activity log.
- **Wide screens:** three columns from 1440px wide (where you stand, the
  agents, what happened), so the main picture fits without scrolling; the
  detail sits below. Narrower screens stack the same three in that order.
- **Living cards:** each agent shows what it is doing now (reading the news,
  notes ready, acted today, holding, waiting for you, halted, parked), a
  countdown to its next scheduled run, today's timeline, a one-line diary
  and its week in four numbers. A trade in the last hour shows as a banner;
  a "What happened" feed shows the latest events and what is coming up.
  Limits, calendar and research notes fold away under each card.
- **Research memory and forecast record:** each note now also gives the
  chance the share beats the index fund over 20 trading days. Once the 20
  days pass it is scored against a coin toss (Brier score), and the panel
  says "too few to tell" until 30 are scored. Before each run the AI is shown
  its last note on each share, what the share and the fund did since, and its
  score. Nothing acts on the forecasts.
- **Prices:** Alpha Vantage, London listings in pounds, twice each weekday.
  Figures run one trading day behind, and the summary says which close.
- **Identity:** Vantage's family — cream tile, phthalo green, a block at top
  right — with a tick V and a teal block for Trades.
- **Sign-in:** with the Vantage account, by Google or Apple (with their own
  logos, as on Vantage's sign-in) or email and password. Trades' address is
  in Supabase's allowed redirect URLs (added by the owner, 8 Dec).

## Next steps

From the owner's own requests, `CLAUDE.md` and `docs/KNOWN-GAPS.md`:

- Leave the run to 60 trading days; add capital only as an agent earns it.
- Watch whether the news search keeps returning quote pages and market
  wraps rather than company news (?). If most notes say "nothing relevant",
  the search query may need tightening.
- First forecasts are scored around 7 Jan; the record says nothing useful
  until 30 are scored, around February at six notes a day (?).
- Optional: place a first My own picks trade; set up alerts
  (`ALERT_NTFY_TOPIC`).
- Choose a broker (Alpaca: US shares in dollars; IBKR: holds pounds). Before
  any real money: a live broker adapter, broker-side limits, whole-share
  fills and the broker's real costs.
- A solicitor before anything that handles anyone else's money.

## Decisions, and changes of mind

- Money travels as pence in strings, never floating-point numbers.
- One account and an in-app ledger, rather than a broker account per agent.
- The benchmark is the index fund, compared on the same money on the same
  days; shown as "World index fund", since the code VWRP meant nothing at a
  glance.
- Kill sells only the killed agent's shares.
- Prices from Alpha Vantage after Twelve Data's free plan turned out not to
  cover London.
- £500 to start, most of it in the index fund agent.
- The owner's own trades are their own agent, so a rule's record is never
  mixed with the owner's judgement.
- From a suggested "research bot, suggester, trader, reviewer, supervisor"
  setup: one AI research agent inside this app; Composio and an assistant
  placing orders directly were not adopted; Alpaca stays an open decision.
- The record's day count starts when money is first given to an agent.
- Logo: Vantage's stair V first chosen with a teal step, then changed to a
  tick V with a teal block; teal rather than burgundy because deep red means
  Halt and Kill in this panel.
- "Make it predict": built as a forecast record that scores the AI against a
  coin toss, and a memory of its own last notes, rather than a prediction
  engine. Prices are not predictable from news; the record shows whether
  the AI's calls are any better than chance, and nothing trades on them.
- "Login with Vantage" is Vantage's own Google and Apple sign-in on the same
  account, not a handover from a signed-in Vantage session, which would need
  changes in Vantage before its store review.

## Recent changes

| Date | Change |
|---|---|
| 9 Dec | First research run: 12 articles, 6 notes, all hold; no orders |
| 8 Dec | Wide three-column layout; living agent cards; "What happened" feed; research forecast record and memory |
| 8 Dec | Research agent given £100 and six shares |
| 8 Dec | Research keys added; site redeployed; research agent created |
| 8 Dec | Google and Apple logos on the sign-in buttons, matching Vantage |
| 8 Dec | Sign in with Google or Apple, on the Vantage account |
| 8 Dec | New identity: tick V with a teal block |
| 8 Dec | Gain or loss as bars, day by day or week by week |
| 8 Dec | Ten-second summary at the top; one day count; APPL typo removed |
| 8 Dec | AI research agent |
| 2 Dec | Agents switched on; first fill 3 Dec |
| 1 Dec | My own picks; £500 paper run begun |
