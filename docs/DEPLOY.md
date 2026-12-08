# Deploying

The order matters. Each step fails in a recognisable way if the one before it
was skipped, which is the point.

## 0. The thing that causes a 404

Netlify builds your **production branch**. All the work is on
`claude/new-session-21dlla`; `main` contains only `README.md`. Netlify finds no
`package.json`, builds nothing, and serves a 404.

**Simplest fix: merge the branch into `main`.** Then it does not matter what
the branch setting says or where Netlify has hidden it this month.

If you would rather point Netlify at the branch, the setting has moved around:
try *Site configuration → Build & deploy → Continuous deployment → Branches and
deploy contexts*. If there is no branch setting at all, the site is probably
not linked to the repository — check *Build & deploy → Continuous deployment*
for a "Link repository" button. A site created without a repo has nothing to
build, which produces exactly this 404.

Nothing else on this list matters until the site actually builds.

## 1. A database for the ledger

Any Postgres. The ledger *is* the app, so this is not optional — but it does
not have to be Supabase.

There are two reasonable choices.

### Option A — Netlify DB (least work)

Add it from the site's dashboard. It provisions a Neon Postgres and injects
`NETLIFY_DATABASE_URL` automatically; `getPool()` falls back to that variable,
so there is nothing to copy across and nothing to go stale when the database
is re-provisioned. Its URL already includes `sslmode=require`.

### Option B — inside Vantage's existing Supabase database

Also fine, and better isolated than it sounds. The ledger lives entirely in
three schemas of its own — `ledger`, `paper`, `research`. It creates no
extensions, no roles, no grants, never changes `search_path`, and never
references `public`. Every one of its tables has row-level security enabled
**and forced** with no policies, so even a leaked anon key reads nothing.

Verified rather than assumed: the first eight migrations applied into a database
that already held other tables, then the full test suite ran against it, and
the other tables and their rows were untouched.

Run [`supabase/preflight.sql`](../supabase/preflight.sql) in the SQL editor
first. It changes nothing and tells you whether the three schema names are
free and whether the Postgres version is new enough.

Two costs you are accepting by sharing:

- **Blast radius.** A wrong `drop schema` in the SQL editor now has Vantage's
  data in the same window. Nothing in the code can cause this; a tired evening
  can.
- **Restore is coupled.** You cannot point-in-time restore the ledger without
  rewinding Vantage too. In practice the ledger is append-only and corrected
  with reversing entries rather than restores, so this is smaller than it
  first appears — but it is real, and it is the reason to prefer Option A if
  you have no preference.

Also check *Supabase → Settings → API → Exposed schemas* lists only `public`
(and `graphql_public`). The ledger's schemas must not be added there. Forced
RLS would still deny everything, but two layers beats one.

### Applying it

Paste [`supabase/install.sql`](../supabase/install.sql) into the SQL editor
and run it once. It is every migration in order inside **one transaction**, so
if anything fails the whole thing rolls back and the database is left exactly
as it was — there is no half-applied state to unpick. Verified by deliberately
breaking it mid-install: zero ledger objects survived, and the other app's
tables were untouched.

It is generated from `supabase/migrations/` by
`scripts/build-install-sql.sh`, so it cannot drift from them. If you prefer,
applying the migration files by hand in numerical order does the same
thing — they are not idempotent and each depends on the last.

**On a database that already has the ledger**, `install.sql` will refuse (its
first `create` fails and the whole thing rolls back, touching nothing). Apply
only the migrations it does not have yet, in order. `0009` adds the price
feed's currency table, `0010` the `killing` status and
`ledger.orders.reject_reason`, and `0011` each agent's `strategy`, a default
daily loss cap and the `set_limits` control event; the code expects all three.

Expect:

```
ledger    13 tables
paper      5
research   2
```

Confirm with:

```sql
select table_schema, count(*)
  from information_schema.tables
 where table_schema in ('ledger','paper','research') and table_type = 'BASE TABLE'
 group by table_schema order by table_schema;
```

## 2. Environment variables

Set these in the Netlify UI. Never in a file, never in a commit.

| Variable | Value |
|---|---|
| `DATABASE_URL` | Vantage's **transaction pooler** URI + `?sslmode=require`. Omit entirely if using Netlify DB, which injects `NETLIFY_DATABASE_URL` |
| `SUPABASE_URL` | Vantage's `https://<ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | Vantage's anon key |
| `OWNER_USER_ID` | your Supabase user UUID — the only account allowed in |
| `VITE_SUPABASE_URL` | the same URL again, for the sign-in screen |
| `VITE_SUPABASE_ANON_KEY` | the same anon key again, for the sign-in screen |
| `BENCHMARK_SYMBOL` | optional, defaults to `VWRP` |
| `MARKET_DATA_API_KEY` | an Alpha Vantage key (free). Without it nothing is priced — see below |
| `BENCHMARK_NAME` | optional. What the panel and alerts call the benchmark. Default `World index fund` |
| `ALERT_NTFY_TOPIC` | optional. A long random topic name (20–64 letters, digits, `-`, `_`) for push alerts through ntfy.sh — see *Alerts* |
| `RESEND_API_KEY`, `ALERT_EMAIL` | optional. Email alerts through Resend instead of push |
| `FIRECRAWL_API_KEY` | only for an **AI research agent**. Firecrawl searches and reads the news. Paid per page read |
| `ANTHROPIC_API_KEY` | only for an **AI research agent**. The model that reads the news and writes notes (`claude-opus-5-5`). Paid per token; a run is about $0.10–0.20 |

**The two `VITE_` ones are deliberate and safe.** A Supabase project URL and
its anon key are designed to be public — the anon key identifies the project
and grants nothing on its own, and every permission decision is made
server-side against your user token. They are the only values in this app
allowed that prefix. The database URL, the broker credentials and the report
token must never carry it; that prefix bundles a value into JavaScript anyone
can read.

`VITE_` values are read **at build time**, so changing them requires a
redeploy, not just a save. A build without them has no sign-in screen at all
and every request 401s — the panel says so explicitly rather than leaving you
to guess.

The `SUPABASE_*` variables and the database URL are read in completely
separate places and do not have to point at the same project. Pointing auth at
Vantage's existing Supabase means your current login works and your user id
already exists, while the ledger lives somewhere Vantage cannot be affected by.

Two things that will bite:

- **Use the transaction pooler (port 6543), not the direct connection.**
  Serverless functions open a connection per invocation and the direct limit is
  small. The pool is capped at one connection per invocation when a serverless
  environment is detected. Nothing in this app uses named prepared statements,
  session variables or advisory locks, so transaction-mode pooling is safe for
  it.
- **`sslmode=require` is mandatory for anything remote.** `getPool()` refuses
  a non-loopback URL without it rather than connecting in plaintext, and
  rather than silently adding it — you should be able to tell from the
  connection string whether a given deploy was encrypted. Netlify DB and Neon
  include it already.

**Never set `AUTH_MODE`.** It is a local-development bypass that skips the
owner check entirely. The handler refuses to start with it on a hosted
platform, but the safest version of that rule is not setting it.

Nothing here may be prefixed `VITE_`. That prefix bundles a value into public
JavaScript.

### Netlify's secrets scanner will fail the build if you let it

Netlify scans the build output for the value of every environment variable and
fails the build when it finds one. `VITE_SUPABASE_URL` and
`VITE_SUPABASE_ANON_KEY` are *supposed* to be in the output — that is what the
prefix means — so both are listed in `SECRETS_SCAN_OMIT_KEYS` in
`netlify.toml`.

This matters more than it sounds. When the build fails, Netlify keeps serving
the last deploy that succeeded. Every environment variable you then correct
appears to change nothing, because the site being served was compiled before
you corrected anything. If a fix seems to have no effect, look at **Deploys**
before you touch the variables again — the answer is usually that nothing has
been built since.

Never add a real secret to that list. It exists to stop the scanner flagging
two values that are public by design, not to silence it.

## 3. What "working" looks like

Start with `https://<site>/api/health`. It needs no sign-in — deliberately,
because what it diagnoses is usually the reason you cannot sign in — and it
names each thing that is wrong:

```json
{
  "ok": false,
  "checks": [
    { "name": "SUPABASE_URL", "ok": true, "detail": "project abcdefgh" },
    { "name": "SUPABASE_ANON_KEY matches SUPABASE_URL", "ok": false,
      "detail": "the key is for project zyxwvuts but the URL points at abcdefgh. That is exactly what \"Invalid API key\" means." }
  ],
  "advice": ["Fix the variable named above, then redeploy. …"]
}
```

It returns 200 when everything passes and 503 when it does not, and it reports
project refs and booleans only — never a key, a password, a connection string
or a user id. Signed in, it adds one line saying whether *you* are the owner.

It checks the server's variables. It cannot see the browser's: those are
compiled into the bundle. So `"ok": true` with a panel that still fails means
the bundle is stale or was built with the wrong `VITE_` values — rebuild. The
build itself now refuses to compile a mismatched or non-public key in, so a
successful build rules most of that out.

Then:

- `https://<site>/` → a sign-in screen
- Sign in with your Vantage account → the control panel
- Signed in as anyone else → "this account is not the owner"
- `https://<site>/api/report` with no token → `401 {"error":"not authorised"}`

Then, from an empty database, the first run is:

1. **Record cash in** — the amber bar. This records a bank transfer you have
   already made; it does not move money, because no broker API can.
2. **Add an agent** — starts idle, with no capital and an empty universe, so
   it can place nothing.
3. **Capital** — allocate from the pool. A budget cap, not a transfer.
4. **Universe** — the symbols it may open a position in.
5. **Start**.

Nothing will trade: no broker is connected and the agent runner is not
scheduled. Everything else — allocation, halt, kill, the ledger — is live.

If functions return 500, check `/api/health` first, then the function log: a
missing or non-SSL database URL throws with a message saying exactly that.

### "Invalid API key"

One message, four causes, and they need telling apart:

| Where you see it | What it means |
|---|---|
| On the sign-in card | The browser bundle's `VITE_SUPABASE_ANON_KEY` does not match `VITE_SUPABASE_URL`. Both are compiled in, so fix them **and rebuild** |
| In the panel after signing in | The server's `SUPABASE_ANON_KEY` and `SUPABASE_URL` disagree. `/api/health` will say so outright |
| Neither, but nothing you change helps | The build is failing and Netlify is serving an older deploy. See secrets scanning above |
| `/api/health` says everything is fine | A stale bundle. Trigger a rebuild with the cache cleared |

The fastest confirmation of which project the site is actually talking to is
the Supabase dashboard: **Logs → API**. If your site's requests are not there
at all, its compiled-in URL points somewhere else.

### Prices need a key, and that is not laziness

The keyless price endpoints that serve a browser refuse server traffic:
Yahoo answers **429** from a datacenter address and Stooq **404**. Netlify's
functions run from exactly such an address, so a keyless feed would have
priced nothing in production while working perfectly on a laptop.

So `MARKET_DATA_API_KEY` is required, and without it the price job fetches
nothing and says so. It does not fall back to another source and it never
invents a mark — an unpriced holding shows as unpriced everywhere, which is
recoverable, while a wrong price is invisible and is not.

The provider is [Alpha Vantage](https://www.alphavantage.co/support/#api-key).
Its free key covers London listings (`VWRP.LON`) at end-of-day frequency,
which is what this system needs. Twelve Data was tried first; its free plan
does not include the London exchange.

Three things about the free plan shape the code:

- **25 requests a day.** Prices are fetched once a day after the close, and
  "Check now" only asks about symbols not yet priced since the last close. A
  run that hits the limit stops asking at once rather than spending the rest
  of the day's allowance learning the same thing.
- **About one request a second.** Requests are made one at a time, 1.1 s apart.
- **A quote has no currency.** London quotes some instruments in pounds and
  others in pence, a factor of a hundred apart. The currency comes from the
  provider's symbol search, asked once per symbol and kept in
  `paper.feed_instruments`. A symbol it cannot find is refused rather than
  assumed to be pounds, and a new price more than 3× away from the last one is
  refused as a likely pounds/pence mix-up. If a price ever looks a hundred
  times off, delete that symbol's row from `paper.feed_instruments` and the
  next run asks again.

`/api/health?feed=1`, opened while signed in, prices VWRP and shows the result.
VWRP should read roughly £140–£150; if it reads around £1.45, the currency is
wrong.

### Scheduled jobs

Four scheduled functions ship with the site. Netlify picks them up from their
`config.schedule` export; nothing needs configuring for them to start.

| Function | When | What it does |
|---|---|---|
| `reconcile-scheduled` | 22:37 UTC, weekdays | The mandatory daily reconciliation, then the equity snapshot |
| `agents-scheduled` | 09:11 and 13:11 UTC, weekdays | Ticks every running agent, inside London hours — **off unless `AGENTS_ENABLED=true`** |
| `prices-scheduled` | 21:42 and 07:42 UTC, weekdays | Fetches the day's closing prices; the morning run only asks for what the evening missed |
| `watch-scheduled` | 07:10 UTC, Tuesday–Saturday | Alerts if last night's check did not run; sends the weekly summary on Saturday |

### Alerts

The panel shows everything, but only to someone who opens it. With an alert
channel set, the owner is told when the nightly check fails or does not run,
when an agent halts itself or cannot run, and when prices stop arriving, and
gets a summary each Saturday. With none set, all of that is only logged.

Push is the simplest: install the ntfy app, subscribe to a topic with a long
random name, and set `ALERT_NTFY_TOPIC` to the same name. There is no account;
**the topic name is the only secret**, so anyone who learns it can read the
alerts, and a short one is refused. Alerts pass through ntfy.sh in plain text
and the weekly summary includes amounts. For email instead, set
`RESEND_API_KEY` and `ALERT_EMAIL`.

"Send a test alert" at the bottom of the panel confirms it works. An alert
that cannot be sent never fails the job that raised it; it is logged.

`agents-scheduled` is the only thing in the codebase that can place an order
with no human present, so it ships switched off and stays that way until that
variable is set. Deploying it off is deliberate: the schedule and its failure
modes get exercised while the worst outcome is a log line.

Reconciliation answers non-2xx on divergence, so a bad day shows as a failed
run rather than a successful one that logged a disaster. Until it has run at
least once, `/api/report` reports `reconciliation: {"status":"never"}` and
Vantage shows the alarm — correctly, because nothing has been checked.

## 4. The report token for Vantage

Mint it against the deployed database, not your local one:

```bash
DATABASE_URL='<the deployed database URL>' npm run token:mint -- "vantage hub widget"
```

With Netlify DB, copy the URL from the Neon console for this one command. It
is the only time you need it by hand.

Printed once. Put it in Vantage's Netlify environment as
`TRADING_REPORT_TOKEN` — server-side, never `VITE_`-prefixed.

To rotate: mint a new one, update Vantage, then
`npm run token:revoke -- <old-id>`. Both work during the swap, so there is no
window where the widget is broken.

## 5. Scheduled jobs

Neither runs automatically yet. Reconciliation is **mandatory** once anything
real is connected — the equity curve only records a point on a clean
reconciliation, so without it the performance view stays empty and drift goes
unnoticed.

```bash
npm run job:reconcile   # daily, exits non-zero on divergence
npm run job:agents      # one tick per running agent
```

Netlify scheduled functions or an external cron both work. Until a real broker
exists there is nothing for either to do.

## Still true after all of this

- **No real broker is connected.** Deploying this deploys a control panel for a
  simulator.
- The Supabase auth path has never executed against a real Supabase — this
  deploy is the first time it runs anywhere.
- Corporate actions are unhandled, and the daily loss cap and max order size
  are app-side only. Both must be set broker-side before live money.

## AI research agent

Optional. An agent of the "AI research agent" kind reads the past week's news
about the shares on its list and writes a note on each: what the articles
say, and whether to buy, sell or hold. The agent then trades on those notes
through the same limits as every other agent.

1. Set `FIRECRAWL_API_KEY` and `ANTHROPIC_API_KEY` in Netlify, then redeploy.
   The panel shows whether each is set, never the value. Never paste either
   key anywhere else.
2. Add the agent, give it a small amount of capital and a short share list
   (each share costs Firecrawl pages and model tokens every morning; at most
   six are read per run), then start it.

Schedule, weekdays, UTC: prices 07:42, research 08:05, agent run 09:11.

`research-scheduled` only starts the work; `research-background` does it,
because reading and writing take longer than the 30 seconds a scheduled
function is allowed. Background functions run for up to 15 minutes. If the
morning after a weekday shows no research run, the watchdog says so, and the
function log for `research-background` says why.

Cost is bounded in the code: one run per agent at a time, at most one started
run per agent every six hours however often the function is called, and at
most six shares read per run.

## Sign in with your Vantage account (Google and Apple)

Trades signs in against Vantage's Supabase project, so a Vantage account is a
Trades account. The sign-in screen offers the same Google and Apple buttons
as Vantage, which need one setting in Supabase:

1. Supabase dashboard → Vantage's project → **Authentication → URL
   Configuration → Redirect URLs**.
2. Add `https://vantagetrader.netlify.app` (Trades' address). Leave the
   **Site URL** as Vantage's address.
3. Save. No redeploy is needed.

Without step 2, Google and Apple still sign you in, but Supabase sends the
browser back to the Site URL (Vantage) rather than to Trades.

Google and Apple must already be enabled under **Authentication →
Providers**, which they are for Vantage. Signing in with Google using the
same email as an email-and-password account normally joins the two into one
account, so the owner check still passes; if the panel says it refused the
account it names which one, and **Sign out** lets you pick another.

An account first created through Trades is a Vantage account. Vantage asks
any account that has only ever used Google or Apple to accept its Terms on
its first visit, so nothing it requires is skipped.
