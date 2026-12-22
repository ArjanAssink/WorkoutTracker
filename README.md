# Workout Tracker

A private, self-hosted record of every workout, built to answer one question well:
**how much have I actually been training lately?**

Two things feed it:

1. **An Apple Shortcut** that fires when a workout ends and `POST`s it to an HTTPS endpoint.
2. **Your Apple Health `export.xml`**, imported once to backfill everything before that.

Both land in the same table with the same derived identity, so importing the export after the
Shortcut has already been running does not create duplicates.

It runs on Azure Functions' Consumption plan and Table Storage — comfortably inside the
always-free allowances at personal volume.

---

## Endpoints

All but `/api/health` require the shared secret in an `x-api-key` header
(an `Authorization: Bearer <key>` header also works).

Every response — pages, scripts and JSON — leaves compressed (brotli, else gzip) when the
client accepts it: one post-invocation hook, `src/functions/compression.ts`, so a handler
never compresses by itself. Bodies under 1 kB, images and anything already encoded (the
export) pass through untouched. The full workout list and the lifting log's history are
megabytes of JSON; compressed they are a tenth of that.

| Method | Route           | Purpose |
| ------ | --------------- | ------- |
| `POST` | `/api/workouts` | Record one workout. |
| `POST` | `/api/ingest/health-auto-export` | Batch ingest from the Health Auto Export app and the native iOS app (`ios/`). The app also sends workout `heartRateData` and an inline `route` (`[[lat, lon], …]`), and raw Health records under `data.records` in export.xml's `<Record>` shape with a `data.recordsWindow.from`; those go through the export's own converters and only days after the window's first date are written. `x-client: workout-sync-ios` labels the push. |
| `POST` | `/api/sync/check` | Read-only: the same body as the batch ingest; answers per workout `stored`, `merged` (kept under the other recording of the session), `missing` or `rejected`, plus `serverOnly` rows. The app's Sync check screen. |
| `GET`  | `/api/workouts` | The raw record feed for a date range; each row carries its display `label` and, when zoned, `heartRateZones` with the bpm floors (`heartRateZoneBpm`) they were cut at. |
| `GET`  | `/api/summary`  | Per-period totals, per-activity breakdown, active days, longest streak. |
| `GET`  | `/`              | Redirects to the dashboard, query string included. |
| `GET`  | `/api/dashboard` | The web dashboard. Unauthenticated shell; it asks for the key in the browser. |
| `GET`  | `/api/weekly`   | Each ISO week reviewed against your goals, plus the typical week and streak. |
| `GET`/`POST` | `/api/bodyweight` | One body-weight reading per day; `POST` a manual one. |
| `GET`/`POST` | `/api/notify/weekly` | Preview the Monday summary as text, or post it to the notifications now. |
| `GET`/`POST` | `/api/notify/milestones` | What the week in progress has earned and what was already announced; `POST` sends what is due. |
| `GET`/`POST` | `/api/notify/checkin` | Preview the Thursday check-in, or send it now. |
| `GET`  | `/api/notify/stale` | When the phone last pushed data, and whether the three-day silence alert would fire. |
| `GET`  | `/api/notifications` | The same as data, newest first (`?limit=&after=`): composed `html`, portable `spans`, plain `text`, `title`, `link`, per-channel `deliveries`; `unread` (capped at 100) against the shared `readThrough` marker; `next` is the cursor. Every page's header has a bell with that count, opening them in a panel (`?notifications`, or `?notification=<id>` for one). |
| `POST` | `/api/notifications/read` | `{ "through": "<id>" }` — everything up to that one is read. The marker only moves forward. |
| `GET`  | `/api/history`   | Every workout, filterable and sortable; click a row to open its detail: tags, pace, heart rate over the session, zones, effort against that activity's previous ten. `#<id>` opens one; the dashboard's recent list links there. |
| `GET`  | `/api/workouts/heartrate?id=&startedAt=` | Heart rate over one workout (`stepSeconds`, `bpm[]` with `null` gaps); 404 when no stream was stored. |
| `GET`/`POST` | `/api/workouts/tags` | Every workout's tags (`{ tags: { <id>: [...] } }`), or replace one workout's: `{ id, startedAt, tags }`; an empty list clears them. |
| `GET`  | `/api/strength`  | The Strength page: PRs over time, rep-max board, block tracker. `?lift=<slug>` opens on one lift. |
| `GET`  | `/api/log`       | The lifting log: every logged session, filterable by range, program, session name and lift; open one for every exercise, set and note. `?session=<date>&lift=<slug>` opens a session with that lift marked. See "The lifting log". |
| `GET`  | `/api/lifts/evaluation?session=<id>` | One session against everything before it: per exercise the last time and the 6-month, 12-month and all-time bests at the same weight, a rating, standouts, and duration / heart rate / recovery read into a diagnosis. Without `session`, the latest. See "Evaluating a session". |
| `GET`  | `/api/lifts/ratings` | Every session's one-word rating against its previous year (`{ ratings: { <id>: { key, label, score, percentile, against } } }`), for the lifting log's list. |
| `GET`  | `/api/lifts/sessions` | Every logged session with its exercises and sets, newest first (`?from=&to=&program=&title=&lift=` narrow it), plus the watch's strength recordings on those days. `?index=1`: only `{ id, date, program, title }` each. |
| `GET`  | `/api/recovery`  | The Recovery page: sleep, resting HR and HRV against training load. |
| `GET`  | `/api/map`       | The Routes page: every GPS track, home as the hero and each place away as a card. |
| `GET`  | `/api/strava/connect` | Start the Strava OAuth flow (`?key=` accepted, it opens in a browser). |
| `GET`/`POST` | `/api/strava/status`, `/api/strava/sync` | Connection state; pull activities and photos since the last sync. |
| `GET`  | `/api/photos`    | Photos from Strava, newest first, each linked to its workout. |
| `GET`  | `/api/routes/data` | Every stored route as an encoded polyline, with home and the away places worked out. |
| `GET`  | `/api/recovery/data` | What it reads: one row per day with 28-day baselines, the weekly join with effort, the 90-day typical night. |
| `GET`  | `/api/recovery/patterns` | The whole history analysed: training against sleep, resting HR, HRV, weight, daylight; readings generated from the numbers. |
| `GET`  | `/api/lifts`     | Everything the Strength page reads, as JSON. |
| `GET`  | `/api/export`    | Everything, as one JSON file: every table's rows as stored plus the derived calculations. Gzipped when asked (`Accept-Encoding: gzip`). See "Exporting your data". |
| `GET`  | `/api/calendar.ics` | iCalendar feed to subscribe to. Token in the query string. |
| `POST` | `/api/mcp/<token>`, `/api/mcp` | MCP server for Claude: read-only tools over the GETs above. Token in the path, or a bearer header. See "Asking Claude". |
| `GET`  | `/api/mcp-url` | The connector URL with its token, for the holder of the ingest key. |
| `GET`  | `/api/health`   | Unauthenticated liveness probe. |

### `POST /api/workouts`

A single workout, in a forgiving shape — useful for scripting, manual entry, or any client
that can make an HTTP request. For automatic capture from Apple Health, see
[Getting workouts in automatically](#getting-workouts-in-automatically).

Only `activityType` and `startedAt` are strictly required, plus *either* `endedAt` or
`duration` so the length is known. Everything else is recorded when present and omitted
when the watch did not capture it.

```json
{
  "activityType": "Outdoor Run",
  "startedAt": "2026-03-14T07:00:00Z",
  "endedAt": "2026-03-14T07:45:30Z",
  "duration": "45 min",
  "distance": "8.2 km",
  "activeEnergy": "512 kcal",
  "averageHeartRate": 148,
  "maxHeartRate": 176,
  "sourceName": "Apple Watch"
}
```

Measurements accept a bare number *or* a string with a unit (`"8.2 km"`, `"5 mi"`,
`"2000 kJ"`, `"8,2 km"` with a locale comma). Key names are forgiving too — `Workout Type`,
`Start Date`, `Total Distance`, `Active Calories` and `Device` are accepted as aliases of
the canonical names.

Returns **201** for a new workout and **200** with `"status": "duplicate"` if the same
workout is posted again, so a Shortcut retrying on a flaky connection is harmless.

### `GET /api/summary`

```
/api/summary?days=90&granularity=week
/api/summary?from=2026-01-01&to=2026-04-01&granularity=month
/api/summary?days=365&granularity=month&activityType=running
```

`granularity` is `day`, `week`, `month` or `year` (default `week`). The range defaults to
the last 90 days; `from`/`to` override `days`.

**Buckets are dense**: every period in the range is returned, including the ones you did not
train. A sparse series makes a rest week vanish instead of showing as a gap, so a chart drawn
from it has an evenly spaced axis that is not evenly spaced in time — and an average over the
buckets quietly becomes "per active week" rather than "per week".

```json
{
  "from": "2026-01-01T00:00:00.000Z",
  "to": "2026-04-01T00:00:00.000Z",
  "granularity": "month",
  "totals": { "workouts": 54, "durationSeconds": 183600, "distanceMeters": 412000,
              "activeEnergyKcal": 31200, "effort": 3980.5, "activeDays": 47 },
  "buckets": [ { "period": "2026-01", "workouts": 18, "activeDays": 16, "effort": 1320.4, "...": "..." } ],
  "byActivity": [ { "activityType": "running", "label": "Running", "workouts": 31, "...": "..." } ],
  "longestStreakDays": 9
}
```

---

## The dashboard

Use your browser’s **Add to Home Screen** or **Install app** option for a standalone window with the Workout Tracker icon. The manifest, Android maskable icons, and iPhone touch icon are served by the Function App. A branded loading screen appears while the app starts, with native portrait launch images for common iPhone sizes. Returning to the app checks for new app files; updates reload automatically unless an editor or text input is active. **Refresh app** at the bottom right clears app-managed caches and loads a fresh page while retaining the saved API key and theme. iOS can retain its home-screen icon or native launch image separately; re-adding the shortcut may be needed to update those. This does not add offline access or cache your health data.

`https://<your-domain>/api/dashboard`

A single page, served by the Function App itself — no second resource, no CORS, nothing to
deploy separately. It asks once for the API key, keeps it in `localStorage`, and calls the
same JSON endpoints you would call by hand.

It shows:

- **Headline numbers** — workouts, active days, total time, distance, effort, longest streak.
- **Effort over time**, **stacked by activity** — switchable to time, distance, workout
  count, or **heart rate**, grouped by day, week or month. Rest periods appear as gaps,
  because the buckets are dense (see below).
- **An activity filter** scoping every panel, for "how often do I actually lift?".
- **Weekly goals** — every week judged against your targets, a verdict strip for progress
  over time, and the current streak. Last cell is the week in progress.
- **Max heart rate** in the range, and which workout it came from.
- The **heart rate** view is per workout rather than per period: a dot at the average with
  a whisker from min to max, on a real time axis, with your configured max HR drawn as a
  reference line. If dots routinely sit above that line, `ATHLETE_MAX_HR` is set too low.
- **Body weight** — daily readings as quiet dots with a 7-day centred trend, the endpoint
  labelled, and a tile with the trend value and its 30-day change.
- **Range presets or a custom from/to**, scoping everything.
- **A training calendar** — one cell per day, shaded by that day's total effort, binned on
  the quartiles of your own active days rather than fixed thresholds.
- **Time by activity** and **recent workouts**, with effort scored from MET-minutes marked
  `*` so an estimate never reads as a measurement.

Every chart has a tooltip on hover *and* keyboard focus, and the trend chart has a
**Show data table** toggle, so no value is reachable only by pointing at it. The page follows
the system light/dark setting and has its own toggle.

### Colour

Activities get a fixed categorical slot, assigned **up front by slug rather than derived
from the data**. Colour has to follow the activity, not its current rank: if slots were
handed out by volume, changing the range or the filter would repaint the survivors and a
reader who learned "strength is blue" would be misled. The same slot is used in the stacked
chart and the activity breakdown, so an activity keeps one identity across the page.

Eight slots are mapped; everything else folds into a grey **Other**. There is no ninth hue
on purpose — a generated one is indistinguishable from an existing slot under colour-vision
deficiency.

The palette is the validated default set, checked against both surfaces before use (worst
adjacent CVD ΔE 9.1 light / 8.4 dark; normal-vision ΔE 19.6 / 19.3). Three light-mode slots
sit below 3:1 contrast, which is why the legend and the table view are mandatory rather than
decorative.

You can pass the key as `?key=…` to open it from a bookmark or a Shortcut; the page strips it
from the URL immediately so it does not linger in history.

### Working on the dashboard

```bash
npm run preview     # http://localhost:7099/api/dashboard — API key: preview
```

The preview server generates a year of synthetic workouts and serves them through the **real**
`summarise`, `scoreEffort` and `buildWorkout`, so the aggregation you see is the aggregation
that ships; only the rows are invented. No Azure account and no Functions host needed.

---

## Weekly goals and the Monday summary

In the dashboard’s weekly listing, select **+ Label week** to add context such as **Rest week**, **Vacation**, **Illness**, **Travel**, or your own label, with an optional note. Labels are saved across devices and can be edited or removed. The Monday summary reports how many weeks ago the last tagged rest week and last lower-effort week occurred, looking back up to 52 completed weeks. Rest labels are Rest/Rest week, Deload/Deload week, or Recovery week; other labels stay informational. A lower-effort week is at least 40% below the preceding 12-week median of recorded effort (at least four prior weeks required). The weekly overview includes a recovery chart: blue bars show completed weeks at or below 60% of their prior typical effort, and circled R markers show manually tagged rest/recovery weeks. Every desktop row and mobile card has an emoji effort badge: 😴 recovery-level (≤60% of typical), 🌿 lighter (>60% and <90%), ⚖️ usual (90–110%), or 🔥 above usual (>110%). Bands use recorded effort only, independent of goals and manual rest tags. In-progress and missing-baseline weeks have separate labels. The current week also shows usual effort by the same Amsterdam weekday/time and an estimated finish: recorded effort plus the median effort remaining at that point in up to 12 prior completed weeks (at least four required). Historical sessions count toward the same-time comparison only once finished. Tagged rest weeks pause projections, and comparisons are context rather than targets. In-progress weeks show their accumulated load as an outlined bar, with percentages marked “so far”; they are not automatically classified until the week ends. The dashboard and push summary also show a general planning guide: consider a lighter/recovery week every 4–8 weeks of sustained hard training, adjusted to fatigue and recovery rather than treated as a fixed requirement. Rest/deload/recovery tags also make check-ins recovery-focused, pause training milestone pushes, and add context to Monday summaries. They do not change the stored goals, verdicts, totals, or streaks.

A week is judged two independent ways, and that is the point:

- **Perfect** — every per-activity target hit.
- **Good** — a total session count reached, however it is composed. Missing jiu-jitsu but
  getting a run in still counts as showing up.
- **Short** — neither.

A single combined score would hide exactly the distinction between those first two.

Targets are app settings, so they change without a deploy:

```bash
az functionapp config appsettings set -g "$AZURE_RESOURCE_GROUP" -n "$AZURE_FUNCTION_APP" \
  --settings WEEKLY_GOALS="strength:3,martialarts:2,taichi:1" GOOD_WEEK_SESSIONS=5
```

**Goals are time-bound.** Each week is judged by the goals in force when it happened, so
changing the goals never rewrites history. `WEEKLY_GOALS` / `GOOD_WEEK_SESSIONS` /
`VERY_GOOD_WEEK_SESSIONS` / `VERY_GOOD_WEEK_MIN` are the current goals, from
`WEEKLY_GOALS_FROM`; earlier periods go in `WEEKLY_GOALS_HISTORY`, a JSON array of
`{from, targets, good, veryGood, veryGoodMin, exclude}` (missing fields inherit the
current values; empty `targets` means the week is judged on counts alone and can never be
perfect; `exclude` names activities that do not count towards the totals — the watch's
auto-detected walks, twenty a week in the early years, would otherwise make every week good):

```bash
az functionapp config appsettings set -g "$AZURE_RESOURCE_GROUP" -n "$AZURE_FUNCTION_APP" --settings \
  WEEKLY_GOALS_FROM=2026-04-27 \
  WEEKLY_GOALS_HISTORY='[{"from":"2022-02-07","targets":"strength:3","good":4,"veryGood":5,"veryGoodMin":"strength:2","exclude":"walking"},
                         {"from":"2023-10-16","targets":"strength:3,martialarts:2","good":5,"exclude":"walking"}]'
```

To change your goals from today: move the current ones into the history with their
`from`, set the new ones, and set `WEEKLY_GOALS_FROM` to this Monday. The dashboard's
table shows a column for every target any shown week had, with — where a week had none.

The ladder has four rungs. **Perfect**: every per-activity target met. **Very good**: at
least `VERY_GOOD_WEEK_SESSIONS` (6) sessions of *any* kind, provided the floors in
`VERY_GOOD_WEEK_MIN` hold (`strength:2`). **Good**: at least `GOOD_WEEK_SESSIONS` (5) of
any kind. Otherwise short. A ride, a hike or a swim counts for good and very good; only the
named targets count for perfect.

```bash
az functionapp config appsettings set -g "$AZURE_RESOURCE_GROUP" -n "$AZURE_FUNCTION_APP" \
  --settings VERY_GOOD_WEEK_SESSIONS=6 VERY_GOOD_WEEK_MIN="strength:2"
```

The keys are the slugs Apple records — `martialarts` for BJJ, `taichi` for Capoeira — and
the defaults above are what ships. `GET /api/weekly?weeks=12` returns each week's review,
the **typical week** (a median over prior weeks, so one huge weekend does not skew it) and
the streak of good-or-better weeks. By default it ends at the last *complete* week, which
on a Monday morning is the week that just finished; add `until=today` to include the one in
progress, which is what the dashboard does.

Each week also carries how its effort compares to the **median of the twelve weeks before
it** — about a quarter, long enough to be a habit, short enough to still be "you lately". The
dashboard table shows it as `312 ▲30%`; the Monday message says *"Effort 312 — 30% above
your typical week (240)"*, and calls a week past ±40% hard or light. The twelve weeks
behind the first returned week are evaluated too (but not returned), so every row has a
comparison; only when your history itself holds fewer than four prior weeks is none made,
since a median of two numbers is not a baseline.

The headline "typical" sessions and duration use the same twelve weeks — not the whole range
on screen, or a year-wide view would call a year ago typical.

When what gets *recorded* changes — an activity that went unlogged for months and is logged
again — set a comparison start (the date field under the recovery chart, or
`POST /api/weekly/comparison` with `{ "from": "YYYY-MM-DD" }`; `null` clears it; stored in
`settings` as `weekly.comparisonFrom`). Weeks from that Monday on compare only with weeks
from then on, so the first four after it show no typical; earlier weeks keep comparing among
themselves. The pace projection and the notification texts honour it too.

### The Monday 10:00 message

Every message the app writes — this one, the milestones, the silence alert and the Thursday
check-in — is stored in the `notifications` table and shown under the bell on every page
(and in the phone app). Nothing is sent anywhere else: the Telegram channel was removed on
2026-12-18. `notify()` in `functions/notifications.ts` is the one place a new channel (a push
to the phone, say) would go.

A timer posts last week's review every Monday at 10:00 Amsterdam time. Flex
Consumption ignores `WEBSITE_TIME_ZONE`, so the schedule fires at both 08:00 and 09:00 UTC
and the handler posts only when the local hour is 10 — that is what keeps it right on both
sides of a DST change.

Test without waiting for Monday:

```bash
# What would it say?
curl -s "$WORKOUTS_URL/api/notify/weekly" -H "x-api-key: $KEY"
# As if run on a given Monday
curl -s "$WORKOUTS_URL/api/notify/weekly?for=2026-09-28" -H "x-api-key: $KEY"
# Post it now (it lands under the bell)
curl -s -X POST "$WORKOUTS_URL/api/notify/weekly" -H "x-api-key: $KEY"
```

### Milestones, the moment they happen

Some things should not wait for Monday. After every ingest — a Shortcut post, the daily
Health Auto Export batch — the week in progress is re-read and anything newly earned goes
to the notifications:

| Key | When |
| --- | --- |
| `good` | The week reaches the good threshold; the message says what very good and perfect still need. |
| `verygood` | The very-good threshold with its minimums met (six sessions, two of them strength). Supersedes `good`. |
| `target:<activity>` | One target ticked off — the third strength session of the week — with what is still open. |
| `perfect` | Every target met. Supersedes everything below it. |
| `volume` | Enough sessions for a very good week, but not its shape — "6 sessions, one strength session missing". |
| `streak:N` | The week is good or perfect and makes it 4, 8, 12, 26 or 52 in a row. |
| `effort-high` | Effort already above every completed week of the past year (needs 12 weeks of history). |
| `max-hr:<bpm>` | A workout that just arrived beat the past year's max heart rate, within 25 bpm of `ATHLETE_MAX_HR`. |
| `longest:<activity>` | Longest session of a target activity in a year — by at least 15 % and 15 minutes, since a class's recorded length is mostly when the strap went on. |

Each key is announced **once per ISO week**; the `milestones` table remembers what went
out, which is what keeps the automation's daily re-post of the same seven days quiet. Only
the two HTTP ingest paths trigger this — the export CLI writes history, not news.

```bash
curl -s "$WORKOUTS_URL/api/notify/milestones" -H "x-api-key: $KEY"           # due + already sent
curl -s -X POST "$WORKOUTS_URL/api/notify/milestones" -H "x-api-key: $KEY"   # send what is due
```

### The silence alert

There are two automations on the phone — the workout export and the health-metrics export
(sleep, heart rate, steps) — and each successful push stamps its own key in the `settings`
table. A timer at 07:30 UTC checks both and, when **either has been silent for three
days**, posts a notification naming which one, when it was last seen, and what to do
(run the shortcut, check its automation). It nags again after a further three days of
silence, not daily. Without this, a dead automation looks exactly like a quiet week — or
a run of nights with no sleep data.
`GET /api/notify/stale` shows the state.

### The Thursday 18:00 check-in

A second timer, same DST trick (16:00 and 17:00 UTC, sends at 18:00 Amsterdam): how many
sessions so far against a typical week, the target rows, what a good week still needs with
the days left, and what a perfect one needs. It stays silent when the week is already
perfect — the milestone message said so.

```bash
curl -s "$WORKOUTS_URL/api/notify/checkin" -H "x-api-key: $KEY"              # preview
curl -s "$WORKOUTS_URL/api/notify/checkin?for=2026-10-08" -H "x-api-key: $KEY"
curl -s -X POST "$WORKOUTS_URL/api/notify/checkin" -H "x-api-key: $KEY"      # send now
```

## Body weight

Weight is its own record, not a workout, and lives in its own table (`bodyweight`, one row
per calendar day). Three ways in:

- **The Health export** — `npm run sync` now also picks `HKQuantityTypeIdentifierBodyMass`
  records off the stream (kg or lb) alongside the workouts.
- **Health Auto Export** — add the **Weight** metric to the automation's export and the
  batch endpoint stores it from `data.metrics`; the response gains `weightsWritten`.
- **By hand** — `POST /api/bodyweight` with `{"date":"2026-10-10","kg":80.2}` (or
  `"weight":"176 lb"`).

Several readings on one day collapse to the **earliest** — the morning weigh-in is the
measurement; averaging it with a post-dinner one gives a number nobody stood on a scale to
see. Readings outside 20–400 kg are dropped as scale glitches or unit mix-ups. The day is the
*local* day Apple wrote, so a 00:30 weigh-in is not filed under yesterday.

## Strength

Lifting is a separate page — `/api/strength`, linked from the dashboard header — because it
asks different questions: per-lift progress, a rep-max board, and whether a training block
is moving week to week. It reads its own table (`lifts`), fed by a spreadsheet importer:

```bash
npm run lifts -- LongTermLiftProgress.xlsx --dry-run
npm run lifts -- LongTermLiftProgress.xlsx --as-of 2025-11-14
```

The workbook's three sheets become three kinds of record: dated top sets per lift with the
program in force ("PRs over time"), a board of best weight per rep count per variation
("rep PRs" — undated, so stamped with `--as-of` or the file's date), and a training block's
week-by-week training maxes ("Sheet1"). Apple Health has no sets-and-reps model, so this is
the only way lifting data gets in. The `.xlsx` is read without a spreadsheet library — it is
a zip of XML, and `sax` was already a dependency.

### The weekly log

The block tracker above is a summary sheet. The raw weekly log is a different shape — one
sheet, a grid per session laid side by side and stacked down, reps typed by hand in a dozen
notations (`100x1,95x10,8,6`, `102,5x5`, `BWx7`, `14,MYO 14`, `~5?`, `-`) — and has its own
importer:

```bash
npm run block -- Cable_Rack_Summer_2025.xlsx --dry-run
npm run block -- Cable_Rack_Summer_2025.xlsx --program "Cable Rack Summer 2025"
npm run block -- Cable_Rack_Summer_2025.xlsx --program "Cable Rack Summer 2025" --prune
```

With the storage string in the shell (`WORKOUTS_STORAGE`), the dry run included, the import
compares the workbook with the stored rows of the same program before writing: each **new**
row with its sets, each **changed** row with the fields that differ (and the sets before and
after), and each row **only in the table** — one the workbook no longer produces because a
date or a name was corrected in the sheet, or a lift rule changed. Only new and changed rows
are written. Leftovers are listed and kept; `--prune` deletes them. A dry run without the
storage string parses and stops there.

Every exercise row is stored as written: date, session, lift, row weight, the stated RIR and
each set. The page derives one point per session and lift from the **top set** — the set
implying the highest 1RM, with reps in reserve counted as reps not done, so 102.5 × 5 at
2 RIR is read as a 7. Those points are drawn as **diamonds**: a block's working sets are not
taken to failure, so they track the trend without competing for the "best" tile, which only
sets taken to failure can win.

**Supersets** come from the formatting: the log marks exercises done back to back with a box
drawn around their result cells. The importer reads cell borders (`readBorders` in
`xlsx.ts`); in a grid's result column a run of cells with left and right lines is one box
until a horizontal line splits it, and a box of two or more exercises is stored as superset
"A", "B", … of that session (`superset` on the row). A box around one exercise is not a
superset. A row's notes are the cells after its result, up to where the next grid's exercise
column starts — without that limit the neighbouring exercise's name was read as a note.
Re-run the import after changing either rule; it upserts the same rows.

A grid whose date repeats another's (a template copied ahead, a date typed twice) puts two
rows under one stored key. The importer keeps the one with more sets — an empty row never
replaces a filled one — and lists every such pair with both result cells; "both filled, fix
the date in the sheet" means only the workbook can say which is right.

Every header ends the grid above it — a session's rows must never be filed under the one
before. A header is a row with "weight" and "sets" labels, or, in a column that already holds
grids, a row with a name, a full date and empty weight and result cells (a session jotted
without the labels; it takes the layout of the grid above). Dates are read as `dd/mm/yyyy`
with stray spaces ignored (`08/1 1/2025`), or as a cell Excel styled as a date. A labelled
header whose date still cannot be read has its rows skipped, and the import names it. The
same exercise twice in one session (rear delts at both ends) is two rows: the later ones
carry `repeat` 2, 3, … and a RowKey suffix, so neither is a clash.

Pull-ups and chin-ups are a family of their own. The log's number is the added load (0 is
bodyweight). The estimate is made on the whole load moved — the weigh-in nearest the session
(within ten days) plus that load — and the page shows that total, with the split beside it:
"100 kg × 5 (75 body + 25)". The tooltip also gives the added load and its e1RM. A session
with no weigh-in nearby is left off, since its total is unknown. The API keeps `kg` and
`e1rm` as the added load and carries the total as `loadKg`. Weight-assisted
variants are stored but never charted; their number is assistance, not load. Accessory
lifts the name rules do not recognise are stored too, but kept off the chart — eighty
series of cable raises would bury the lifts the page is for. The chart has a **Since**
control (all / 5 y / 2 y / 1 y) because weekly points on a thirteen-year axis are a smear;
the tiles stay all-time, since "best" means best ever.

### The program workbooks (SBS / Average to Savage 2.0)

Older blocks were run in the program author's workbooks: one sheet per weekly frequency, a
seven- or eight-column block per week (Weight, reps per set, targets, set goal, the result,
Video, Notes) and a "Day N" row whose Notes cell carries the session's date. They have
their own importer, which takes any number of files; each file is one program:

```bash
npm run sbs -- "SBS Hypertrophy Template June 2021.xlsx" "AtS 2.0 last set RIR March 2020.xlsx" --dry-run --verbose
```

Like the weekly log's import it compares with the live rows of those programs first, writes
only new and changed rows, and lists the stored rows the workbooks no longer produce;
`--prune` deletes those (after a lift rule or a swap reading moved their key).

- **Two layouts**, told apart by the header: *rep-out* (a number of reps on the last set)
  and *last set RIR* (sets completed, RIR on the last set).
- **A bare number** in the rep-out result is the AMRAP last set. The normal sets before it
  are rebuilt from the sheet's prescription and flagged `assumed` — the sheet never recorded
  them, so they must never compete with a written set.
- **A written result** goes through the same notation parser as the weekly log: `16,9,8`
  is reps at the prescribed weight, `105x1,100x9,7, 90x8` explicit weights with bare numbers
  inheriting, `rp:19,5,3` rest-pause, `3 MYO` in the set goal marks match sets, and
  `removed`, `?`, `skipped …` are sets not done. A result left blank with the sets typed in
  the note (`3,3,3,3,2 felt light`) is read from the note.
- **Sessions written by hand below the grid** are read too: a dated row inside a week's
  block, then exercises named in the column left of that week's Weight.
- **A remark after the numbers** (`12, top set, then back-offs`) is a note: only the
  notation before it is sets. A count over 100 is a lost comma and is dropped; `20x50` on a
  100 kg row is twenty reps at 50 kg and is turned round.
- **A swapped exercise**: when the Video or Notes cell holds a short exercise name and no
  remark ("Landmine Press" beside "Incline Bench"), that is what was done. The row is stored
  under it, with `instead of: <programmed name>` in its notes and the cell marked
  `exercise done instead` in its provenance. `--verbose` lists every swap. The name may also
  lead a remark after a comma ("incline reverse band bow bar, single red band") or be what a
  test week tested ("bow bench rep test, …"). A split workbook's earlier sheet can carry the
  programmed name with the swap in its note while the later sheet names the lift directly;
  the later, direct one is kept.
- **Every set written out beside a bare result** (`12` with `60x12,50x8,8,8,40x10` in the
  Video or Notes cell): when the first written set is the result at the row's weight, the
  written sets are stored instead of the prescription rebuilt around the last set.
- **Training-max rows** (`… TM`, `single @8`) are skipped, and so is anything in a week with
  no date: after a block ended the sheet carries accessory numbers forward, which is
  planning, not training.
- Text weights, substitutions in the Video column, notes and session remarks are kept in the
  row's notes, word for word.

### The older logs (2013–2015)

`npm run archive -- <workbook.xlsx> … [--dry-run] [--verbose]` (`src/ingest/archiveLog.ts`,
source `archive-log`) reads two kinds of older log, told apart by their headers, never by
file name. Like the weekly log's import it compares with the live rows first and writes only
what is new or changed.

- **A coached program sheet** ("Training": Session | Exercise | Periodization | Increment)
  is read in full. One block of exercise rows per session letter, a row of dates above each
  block, one column per session, each cell `weight x reps x sets` (`52,5x8x3`, `BWx10x2`)
  or explicit sets (`16x3,14x8,7`). The intake column and any column without a date are
  skipped. A sheet copied forward from the previous block keeps that block's columns on the
  right: a date that goes backwards ends the block, unless changing its year puts it in
  order (`2012-02-18` among 2015 dates), which is fixed and reported. A short text in an
  undated column of a row (`DB BP`) marks the row switching exercise; the values to its
  left are the old exercise's (`BEFORE_SWITCH`). The order label (`1b)`) and a
  `(was eerst …)` aside are dropped from the name.
- **Per-row trackers** are read for their **pull-up and chin-up columns only**
  (`COLUMN_LAYOUTS`): each set's reps and, when it has one, its own weight; a set count ×
  reps at a weight; a name written under a session's row with its reps (`6,5,3`). A text
  weight ("wide grip") or none is bodyweight. `5 (grip failed)` is five reps with a note.
  The rest of those trackers still needs a reader.
- "Chins" and "Weighted Chin" are chin-ups; a dumbbell bench press is `db-bench-press`,
  never the barbell bench.

### Exercise names and variants

Names are stored exactly as written. An `N.` in the name — `2. Incline DB Press`,
`SA crossbody 4. incline DB Lateral Raise` — is the bench notch, and a notch moves the
weight, so every set row carries it as `variant`. The lift itself is resolved without it,
so stored rows keep their identity and the variants of one lift can be grouped or split.
`2)` in a coach's sheet is exercise order and is not a variant.

On the Strength page the chart's lift picker shows one lift at a time; a lift logged at more
than one notch is then split into a line per notch ("Incline DB press · 1."), with tiles and
a rep-max table per notch. Notch n always takes categorical slot n, so a notch keeps its
colour; sets with no notch written are grey. "All lifts" keeps each lift as one line.

### Where every number came from

Every lift record — PR, rep max, training max and set row — carries `sourceFile` (the
workbook's name) and `sourceCells`, the Excel references it was read from, each with its
role: `'4x wk6-20'!A12 exercise · '4x wk6-20'!B12 weight · '4x wk6-20'!F12 result ·
'4x wk6-20'!H3 date`. A set row also points at its notes, and when the sets were written in
the note instead of the result column, the note cell is marked as the result. The xlsx
reader keeps Excel's row numbers (it pads the rows Excel leaves out), so a reference opens
on the cell as Excel shows it. Rows written before this have no provenance; re-running the
importer, which upserts, adds it.

### Rep maxes from the logs

Above the long-term sheet's rep-max board, the Strength page shows one computed from every
logged set and PR: per lift, the heaviest load done for **at least** N reps, for 1–10, 12, 15
and 20. It is performed, not estimated — 100 × 5 proves the 3RM as well, so the board never
rises with N, and such a cell says "×5". Ties go to the first time it was done. Prescribed
sets the sheet never recorded, myo match sets and uncertain counts do not count. A bodyweight
lift counts the body as weighed nearest the session. Each value's tooltip names the set, the
date and the workbook cell (`repMaxesFromSets` in `domain/strength.ts`; `repMaxFromLogs` in
`/api/lifts`).

### Setbacks on the chart

The Strength page shades the periods when training was affected by an injury, a tweak or an
illness, and lists them in a strip under the e1RM chart, one row per body part. A strip mark
is solid when the notes blamed BJJ, hatched when the trouble showed up during (or was blamed
on) a lift, and light when no cause was written. Hovering a mark shows how long it affected
training, the first and last note, and the workbook cell each note came from. The data
table lists every visible setback with all its notes and cells. "This lift" shows only the
body parts that bear on the family (a knee on squats, a shoulder on presses and pulls;
illness, neck, ribs and wrist/hand everywhere); "All" shows everything.

Episodes live in the `setbacks` table (`domain/setbacks.ts`, `storage/setbackRepository.ts`)
and arrive through `npm run setbacks -- episodes.json [--dry-run] [--replace]`. The file is
derived from the training logs' notes by scripts kept with the personal archive, not in
this repository. Each episode is one body part with notes less than three weeks apart.
"Affected" runs from any time off before a "first session back" note to the first logged
session that no longer mentions it; it is left empty when the log has a gap of more than
three weeks after the last note.

### Estimating a one-rep max

The sheet uses Wendler's `w × reps × 0.0333 + w`, which is Epley to 0.1%. It is fine at low
reps and wrong for this lifter at high ones: the rep-max board shows a 10RM at **85%** of the
logged single where Epley assumes 75%, so every "best" e1RM on the sheet came from a 10–14-rep
set and overstated the lifter by 15–25%. Brzycki is worse above 10 reps, not better.

So the comparison estimate is a **personal curve**: the same shape, `1RM = w × (1 + k × reps)`,
with `k` fitted per lift to the lifter's own rep maxes (median of the implied `k` across the
board's points, anchored on the logged single). Wendler stands in where a lift has fewer than
three points. Every point says which estimator produced it, and sets past ten reps are drawn
hollow — extrapolation for any formula.

### Bodyweight

Each PR is matched to the nearest weigh-in within ten days from the body-weight table, so the
page can show **× bodyweight** and **DOTS** (powerlifting's current bodyweight-normalised
score, published male coefficients; a 100 kg lift at 85 kg scores ≈66.6) alongside raw kg.
That answers "stronger pound-for-pound than in 2016?" even ten kilos heavier.

### Block tracker

Per lift in a block: training max by week as a sparkline, first → last, change, the slope over
the last four trained weeks, weeks since the training max last rose, and a verdict —
progressing / holding / regressing. Untrained weeks are skipped, not read as zero.

### The lifting log

`/api/log` (`public/log.html`) lists the sessions the `set` rows came from — one session is
every row sharing a date, program and session label (`domain/liftSessions.ts`). The label is
split into a **session name** and a week: `Week 3 · Day 2` is "Day 2", week 3; a named session
("Full Body A") keeps its name and its week is counted from the program's first session. A
session's id is its date (one per day so far); a second session on the same day would get
`<date>~<label>`.

- **Filters** — range (3 m / 1 y / all / custom dates), program, session name, "sessions with
  this lift", and a text search over exercise names and notes. Each list counts what the other
  filters leave. Picking a program shows all of it, whatever the range said. Every filter and
  the open session live in the URL, so any view is a link. The page opens on **3 m**: with no
  other filter or session in the URL it asks for those months first (`?from=`, about a tenth of
  the full list) and shows them, then loads the whole history behind them for the other ranges,
  the program list and search. A link with a session or another range loads everything at once.
- **A row** shows the session's main-lift top sets, working sets, volume (external load ×
  reps — a pull-up's body is not counted) and the length of the watch's strength recording
  that day, if there was one.
- **Opened**, it lists the exercises in sheet order: the name as written and what it resolved
  to (with the notch), each set as a chip (the top set — the one implying the highest one-rep max, read as reps +
  RIR, with its e1RM beside it; the Strength page's own estimate where it charts the lift —
  outlined, prescribed-but-unwritten sets
  dashed, rest-pause and myo sets marked), RIR, volume, and **last time** — the same exercise
  in the previous session of the same program and name, with ▲ / ▼ on the top set's e1RM.
  Exercises done as a superset sit in one box labelled "Superset A", as in the log. Notes are
  split from the importers' prefixes: `instead of:`, `goal:`, `session:` (shown once for the
  session), `written:` (the raw result cell). A note that starts with a number Excel stored as
  a time (a whole number of minutes as a fraction of a day: `1.0208…`) is shown as typed (`24:30`). Previous / next of the same session name,
  copy link, and the watch recording (linking to it on the Workouts page) sit on top.
- **Deep links** — `/api/log?session=YYYY-MM-DD&lift=<slug>` opens that session and marks the
  lift. The Strength page links there from logged points on the chart (click), the data
  table's dates and the from-the-logs rep-max cells; PR-log entries have no session to open.
  A date with no session opens the nearest one with that lift, and says so. A strength
  workout on the Workouts page links to its day's session at the top of its detail (it reads
  `/api/lifts/sessions?index=1`, the sessions without their sets) and, open, shows the session
  itself — the same view (`public/app-assets/lift-session.js`), fetched for that day only.
  `?evaluate=1` beside `session` opens the session with its evaluation showing.

### Evaluating a session

**Speed.** An evaluation needs every set row and every session's score, and scoring the
whole history takes about half a second. Both are kept between requests: the lift rows as
one snapshot in `LiftRepository` (`snapshot()`), the sessions, curves and scores beside it
(`loadLiftHistory`). The `lifts` table carries a version marker (PartitionKey `<user>|meta`,
RowKey `version`) that `upsertMany` and `deleteSets` move on every write, the importers
included; each request reads that one row and rebuilds only when it moved, or after an
hour. An edit made in the table by hand shows within the hour — or write through the
repository.

Every session — in the lifting log, under a strength workout on the Workouts page, and the
newest on the dashboard's "Last lift" card — has an **Evaluate workout** button. It asks
`/api/lifts/evaluation` (`src/domain/sessionEvaluation.ts`) to compare the session with
everything logged before it.

- **What is one lift.** `slug|notch`: notch 1 and notch 2 of the incline are two lifts, never
  compared with each other. Accessories resolve to a slug of their own name, so they match
  by name. The PR log (no notches) joins the plain lift's history; every imported program
  back to 2011 is in the sessions.
- **Four windows.** The last time the lift was done (whatever the session was called), and
  the best of the previous 6 months, 12 months and all time.
- **Compared as done.** First, reps at the day's working weight (its heaviest): the best
  single set, and the total over the first *N* sets where *N* is today's number of sets there,
  so three sets are never weighed against two. Then the estimated 1RM from the written sets,
  as a percentage of the window's best. Reps in reserve are mentioned, never added. Rest-pause
  and myo mini-sets are left out. Weighted pull-ups compare on added load and get no 1RM;
  assisted ones, where less is better, are never called heavier.
- **A weight not used before** is compared with the nearest weight: the lift's rep curve
  (personal where the rep-max board supports one, else Wendler) says how many reps the
  earlier set predicts at today's weight. A heavier weight that beats the prediction at all
  is up (28 × 13 where the curve expects 12.9); a lighter one has to beat it by a full rep,
  and a loss is a full rep short either way. Heavier than anything in six months is said so.
- **Outcome per lift**, against last time: up, held, down, or a record when it beats every
  earlier set of a window at that weight (and no heavier set had as many reps), beats the
  window's best 1RM, or is the heaviest yet.
- **The other way round.** Each window also names the heaviest weight done for at least
  today's reps when it beats today's ("100 × 5 today; 115 × 5 in July"), shown as ▲ in red.
- **Rating** is performance only: the weighted mean of the per-lift scores (record +2, up +1,
  held 0, down −1, down by 15% or more −2; first times left out). Main lifts (squat, bench,
  deadlift, press, pull-up and row families) count three times an accessory
  (`COMPOUND_WEIGHT`), and a main lift within 3% of its 12-month best estimated 1RM scores at
  least as up (`NEAR_BEST_PCT`, tagged "Near best", or "Matched best" when it ties that best) — a heavy bench near its best outweighs a
  few reps lost on rear delt flyes at the end. Standouts list main lifts first. Only a 12-month or all-time record
  scores as one; a 6-month best is named but scores as up. The **word** places that score among
  your sessions of the year before (at least 20 of them): top 15% Excellent, next 25% Good,
  middle 30% Average, next 20% Below average, bottom 10% Poor — a program that sets records
  every week would otherwise make every session excellent. With fewer than 20 earlier
  sessions it is read from the score itself (≥0.9, ≥0.35, >−0.35, >−0.9). The lifting log
  shows the word for every session in its list (`GET /api/lifts/ratings`, one request, every
  session scored from one shared history); the diagnosis reads the same band.
- **Against the year before** is drawn under the rating: a dot plot of the previous year's
  session scores (one dot per session, stacked in bins of 0.1 on the −2 … +2 scale) over the
  five bands, this session in the series colour; a dot opens its session, and a table under
  it lists every value. Not a bell curve on purpose — the scores are skewed (a ceiling at +2,
  a long tail of bad days), which is why the word is a percentile and not a z-score. The
  evaluation carries the data as `distribution` (`ratingDistribution`): the sessions, and each
  band's span with its edges halfway between the neighbouring sessions of two bands, so every
  dot sits in the band it is rated as. Absent under 20 earlier sessions.
- **Context is kept apart** and read by rules (`diagnose`), never blended into the rating:
  the watch's duration and average heart rate against the median of the last six recordings
  of the same session name (else of the last 90 days), and that morning's recovery band from
  readiness. Numbers down, shorter than 85% of usual and heart rate 5 bpm lower or more →
  "looks rushed"; down with recovery below usual → "off day"; down while longer or harder on
  the heart → "hard work for less"; same numbers in less time → "efficient".
- **Blocks.** Notes that start with an elapsed time (`8:55`, `44:30 -a`, `1:02:30`) cut the
  session into blocks; each lift shows how long its block took, beside last time's. A drop
  in a block much shorter than last time's says "less rest?".

## Recovery

A third page — `/api/recovery`, linked from the dashboard header — puts the overnight
signals the watch records next to the training load: sleep by night with its stages,
resting heart rate and HRV against their own 28-day baselines, a week-by-week table of
effort beside sleep, deep/REM share, wake-ups, bedtime consistency and the heart figures,
and small multiples for respiratory rate, SpO₂, sleeping wrist temperature, breathing
disturbances and time in daylight.

The data comes from the same two paths as everything else. The export import reads the
`SleepAnalysis`, `RestingHeartRate`, `HeartRateVariabilitySDNN`, `RespiratoryRate`,
`OxygenSaturation`, `AppleSleepingWristTemperature`, `AppleSleepingBreathingDisturbances`
and `TimeInDaylight` records as they stream past; the Health Auto Export batch reads the
matching metrics (`sleep_analysis`, `resting_heart_rate`, `heart_rate_variability`, …).
Both reduce to **one row per day** in the `recovery` table, and rows **merge** on write, so
a batch carrying only resting heart rate does not erase the night already stored.

Decisions worth knowing:

- **A night belongs to the morning it ended on.** A sleep that starts after 15:00 is the
  next day's night; a nap stays with its day. "Last night" on the 11th is the row dated the 11th.
- **One source per night.** The watch records stages; the phone records in-bed time for
  the same hours. The source with stages wins outright — summing both would double-count.
  Before the watch (2016–2021) there is only in-bed time, stored as such and never shown
  as sleep.
- **Wake-ups** are awake segments of a minute or more between falling asleep and the final
  wake-up. **Bedtime consistency** is the circular standard deviation of bedtimes, so
  23:50 and 00:10 are twenty minutes apart, not twenty-three hours.
- **Baselines are personal**: the median of the previous 28 days with a value, shown once
  a week of them exists. The page reads today against that, not against a population norm.
- HRV is the day's mean of Apple's SDNN samples (several a day, most overnight);
  respiratory rate, wrist temperature and breathing disturbances file under the morning.
- **Steps** are the largest single source's total for the day. The watch and the phone both
  count the same walk; summing them would double it, and the largest source is within a
  few percent of what the Health app shows.

### Patterns

A card at the bottom of the Recovery page, computed from everything stored — kept for a
day, recomputed the moment a push writes something (a Shortcut post, a Health Auto Export
batch, a weigh-in) and after `npm run sync`; `?fresh=1` forces it:
the next morning by what the day held (nothing / walks only / one session / two or more /
≥ 90 min), by activity, late vs early sessions, day of the week, training load against
resting HR in the same week and the week after, sleep against resting HR, year by year,
season and daylight (sunrise, sunset and day length at your home latitude against sleep,
bedtime and wake time), weight within each year, and **steps** — all movement, not just
logged workouts: the next morning after a low / typical / high step day (tertiles of your
own distribution), steps on training days vs days with nothing, and step-heavy weeks
against resting HR, HRV, sleep and weight, same week and next.

Three habits keep it honest, in `src/domain/patterns.ts`: walks are kept apart from
training (the watch auto-detects them, twenty a week in some years); weekly correlations
are taken on deviations from the surrounding quarter, because weight, resting HR and
walking drift together across the years; and "a day with nothing" is reported with its
caveat, since nobody trains when ill. The **readings** at the top are sentences produced
by thresholds over those numbers — a pattern that stops holding stops being claimed, and
each one carries its n.

### The recovery rating

A 0–100 rating per day and per week, built only from how the signals sit against *your
own* baselines, with the breakdown shown wherever the number is:

| Component | Against | Scale | Weight |
| --- | --- | --- | --- |
| Sleep | 90-day typical night | 100 at typical, 0 at half of it | 30 |
| HRV | 60-day normal, ln(ms), in your own sd | 100 within ±0.5 sd, −40 per sd beyond | 25 |
| Resting HR | 60-day normal, in your own sd | the same | 25 |
| Wake-ups | typical count | −12 per extra wake-up | 10 |
| Respiratory rate | 90-day typical | −25 per breath/min above | 5 |
| Wrist temperature | 28-day baseline | −40 per +0.5 °C | 5 |

The method, why it is built this way and the research behind it (HRV on the log scale,
the smallest worthwhile change, why load is never blended in, what the acute:chronic
ratio can and cannot say) are in [docs/readiness.md](docs/readiness.md), shared with the
Coach.local app.

A missing component drops out and the rest are renormalised; a day needs sleep plus one
heart signal to be rated at all. Better than baseline never scores above 100 — rested is
the ceiling, not a bonus. Labels: **80+ recovered · 65 okay · 50 under-recovered · below
50 run down.** The week is the mean of its rated days with a seventh component, **bedtime
consistency** (100 at ±30 min, 0 at ±120), because the same hours slept at random times
recover less. "Recovery now" is the latest rated day.

The weekly table's note gives the same-week correlation between effort and resting heart
rate, and between effort and sleep. With a year of weeks it is a real number; under about
0.3 either way it is noise, and it says so.


### Readiness — the dashboard's "Today" card

Two numbers side by side, and a verdict that reads both (`src/domain/readiness.ts`,
`GET /api/recovery/readiness?asOf=YYYY-MM-DD`). They stay separate on purpose, the same
way Whoop keeps Recovery apart from Strain: HRV and resting heart rate already react to hard
training, so adding load into the recovery score would count it twice.

- **Recovery**: the latest rated night (the rating above, against the same 90-day typical
  night as the Recovery page with a range ending today), compared with the ratings of the
  60 days before it. **Above / about / below your usual** at ±0.5 standard deviations, with
  the spread floored at 6 points so a flat history doesn't turn a 2-point move into
  "above". There is no band with under 14 nights of history. A rating more than 2 days old
  is shown but marked stale, and the verdict ignores it.
- **Training load**: acute:chronic ratio, the 7-day exponentially weighted average of daily
  effort over the 42-day one (ATL/CTL, seeded over 180 days). Bands are Gabbett's: **under
  0.8 fresh · 0.8–1.3 balanced · 1.3–1.5 building · over 1.5 spiking**. No ratio with
  fewer than 10 training days in the last 42.
- **Verdict**: one rule per cell of recovery × load (for example, below + building → "Ease
  off"; above + balanced → "Good day to push"; anything + spiking → "Hold back"). A
  respiratory-rate or wrist-temperature component under 50 overrides everything with the
  illness caution. With no usable night, the verdict rests on load alone. Every verdict
  lists the facts it rests on.

Change the thresholds here and in the code together.

## Routes

Walks, rides, runs and hikes carry a GPS track; the export ships them as one GPX file per
workout in `workout-routes/`, referenced from each `<Workout>`. `npm run sync` unpacks the
folder beside `export.xml` and the importer reads it (`--routes <dir>` to point elsewhere).
Each track is simplified (Douglas–Peucker, 12 m) and stored as a Google-encoded polyline on
a row in the `routes` table — a few kilobytes per workout, so three years is one response.

The page (`/api/map`, linked from the dashboard) draws everything on a canvas with additive
blending, so brightness is how often a street has been walked. **Home** is where most
routes *start*; a route is a home route if it starts within 15 km of that point — a ride
from the front door that ends sixty kilometres away is still a home ride. Everything else
is **away**, grouped into places (starts within 40 km of each other), each a card; click
one and it becomes the hero. Colour is one warm hue by default or the activity's fixed
colour; activities toggle; the range cuts by date; hover lights a route and names its day.
Place names come from Nominatim one request a second, remembered in the browser; until
then a card shows its coordinates.

**Privacy zone.** `ROUTE_PRIVACY_ZONE=lat,lon,metres` in `.env` (or `--privacy` on the
import) drops every point within that radius before anything is stored, so the glow starts
a street away from the front door. Off by default; the page is behind the API key either way.

## Strava

Strava adds what Apple Health lacks: the name you gave a session, its photos, kudos, its
own "relative effort" and training load, the gear, the weather, and GPX for anything
recorded in the Strava app. Nothing is created on the workout side; Strava only decorates,
matched to the Apple Health workout that starts within five minutes.

Two ways in. The **archive** needs no subscription and is the one that works for a free
account; the **API** route is wired but Strava now only lets subscribers create API
applications.

### The archive (free)

Settings → My Account → *Download or Delete Your Account* → **Request Your Archive**. The
zip arrives by email within an hour or two: `activities.csv` (one row per activity with
~100 columns), `media/` (the photos at full size), `media.csv` (captions), `reactions.csv`
(every kudos), `privacy_zones.csv`, GPX/FIT files, planned routes, gear. Then:

```bash
npm run strava -- ~/Downloads/export_123.zip --dry-run
npm run strava -- ~/Downloads/export_123.zip            # needs WORKOUTS_STORAGE
```

The importer matches activities to workouts by start time (the CSV's dates are UTC,
written the American way — checked against the same workout in the Apple data), stores
them beside the workouts, copies the photos into a private **Blob container** in the same
storage account (served to the pages through day-long signed URLs, never through the
function), reads the GPX files as routes for workouts the export had none for, and uses
your Strava privacy zone as the route privacy zone. FIT files are skipped — they are the
watch's own recording, which the Apple export already carries. Videos are skipped.
Re-runs are idempotent (photos already in the container are not re-uploaded).

### The API (subscribers)

1. At [strava.com/settings/api](https://www.strava.com/settings/api) create an application
   with **Authorization Callback Domain** = your app's host. Note the Client ID and Secret.
2. Store them, and the public URL the callback should use:

```bash
az functionapp config appsettings set -g "$AZURE_RESOURCE_GROUP" -n "$AZURE_FUNCTION_APP" \
  --settings STRAVA_CLIENT_ID="<id>" STRAVA_CLIENT_SECRET="<secret>" PUBLIC_URL="$WORKOUTS_URL"
```

3. Open `$WORKOUTS_URL/api/strava/connect?key=<INGEST_API_KEY>` in a browser and approve.
   Tokens go to the `settings` table (Strava rotates the refresh token). Then
   `POST /api/strava/sync?since=2022-01-01` for the backfill — a few rounds, since Strava
   allows 200 requests per 15 minutes and a sync stops cleanly at the limit — and a timer
   syncs daily at 03:20 UTC from the stored cursor.

What else the API offers, not wired: per-second **streams** (heart rate, pace, altitude,
cadence, power); **best efforts** and **segment efforts** with PRs; **laps** and
**splits**; athlete **zones** and **FTP**; **webhooks** for a push on every new activity.

## Exporting your data

`GET /api/export` returns one JSON document with everything the app stores and the numbers
it works out from it. The **Export data** item in every page's header menu (the "⋯" on a
wide screen, the hamburger on a phone) downloads it with the key saved in the browser, as
`workout-tracker-export-YYYY-MM-DD.json`.

```
{
  "format": "workout-tracker-export", "version": 1, "exportedAt": "…",
  "counts":   { "workouts": …, "bodyweight": …, … },
  "redacted": ["strava.tokens"],
  "notes":    [ … ],
  "tables":   { "workouts": [...], "bodyweight": [...], "lifts": [...], "recovery": [...],
                "routes": [...], "heartrate": [...], "tags": [...], "strava": [...],
                "milestones": [...], "notifications": [...], "settings": [...] },
  "derived":  { "workouts", "weeks", "summary", "recovery", "readiness", "patterns",
                "strength", "heartRateZoneModel" }
}
```

- **`tables`** is the backup: every row of every table exactly as stored — PartitionKey,
  RowKey, the service timestamp, and JSON-in-string columns (lift sets, tags, settings
  values) left as strings — so it could be written back one-for-one.
- **`derived`** is what the pages show, computed from the same rows over the whole history:
  each workout's display name and seconds per heart-rate zone; every ISO week judged
  against the goals in force that week, with its typical week and the streak; monthly and
  yearly totals with the per-activity split; each recovery day with baselines and rating
  plus the weekly join (rated against the typical night of the last 90 days, as the page
  shows today); today's readiness; the patterns; and the Strength page's report (PRs with
  every estimate, rep-max curves, blocks). If a calculation fails it is named in
  `derivedErrors` and the export still returns the rows.
- **Left out:** settings whose key names a token or secret (the Strava OAuth tokens, listed
  in `redacted`), and photo image files — their records are in `tables.strava`, the images
  stay in blob storage.

### Scheduled download (e.g. a Synology NAS)

In DSM: Control Panel → Task Scheduler → Create → Scheduled Task → User-defined script.
A script that keeps a dated, gzip-compressed copy and prunes after 90 days:

```bash
#!/bin/sh
KEY='<INGEST_API_KEY>'
URL='https://<your domain>/api/export'
DIR=/volume1/backups/workout-tracker
mkdir -p "$DIR"
OUT="$DIR/workout-tracker-$(date +%Y-%m-%d).json.gz"
# Asking for gzip without --compressed stores the compressed bytes as they arrive.
curl -fsS --retry 3 --max-time 600 -H "x-api-key: $KEY" -H 'Accept-Encoding: gzip' \
  -o "$OUT.part" "$URL" && mv "$OUT.part" "$OUT"
find "$DIR" -name 'workout-tracker-*.json.gz' -mtime +90 -delete
```

`-f` makes a 401/500 fail the task instead of saving the error as a backup. For plain JSON
instead, use `curl --compressed … -o file.json`. The export reads every table, so it takes
a few seconds; once a day or a week is plenty.

## One session, two recordings

A ride tracked on a Wahoo reaches Health through Strava while the watch runs its own
cycling workout; Apple keeps both, and their ids differ because the start times and
durations differ by seconds. Two workouts of the same activity whose starts are within
15 minutes and which overlap for at least 60 % of the shorter one are treated as one
session: the copy with heart rate wins, then the longer, then the one recorded first. The
rule runs in the export import, in both HTTP ingest paths (where a losing arrival is
answered with the stored copy, and a winning one replaces it), and as a cleanup:

```bash
npm run dedupe -- --dry-run     # list what would go
npm run dedupe                  # delete the losing copies
```

## Rescoring history

When the scoring model changes — a new max-HR reference, a corrected resting rate — the
stored efforts are stale until recomputed. No export is needed: every row already holds its
own heart rates.

```bash
npm run rescore -- --dry-run   # what would change, and which reference max each row gets
npm run rescore
```

It reads the whole table, sorts by date, scores each workout against the peaks recorded
before it, and rewrites only the rows whose score changed. MET estimates (no heart rate) are
untouched. A second run is a no-op. Needs `WORKOUTS_STORAGE` and the `ATHLETE_*` settings
from `.env`, as the import does.

## Backfilling sessions by hand

For workouts that never reached Apple Health — a class logged nowhere, a watch left at home:

```bash
npm run add -- bjj.csv --dry-run   # look first
npm run add -- bjj.csv
```

```
start,            duration, activity,  notes
2026-09-02 19:00, 90m,      bjj,       open mat
2026-09-04 19:00, 1h30,     bjj
2026-09-06 10:00, 1h,       capoeira
```

`start` is Amsterdam local time (an offset or `Z` overrides that), durations are `90m`,
`1h30` or `1h 30m`, and `bjj` / `capoeira` are accepted alongside the slugs. Rows are stored
as `source: manual` with the note. Re-running is safe — a row already present reports
`duplicate`. These rows exist only here, not in Apple Health: if you later log the same
session there with a different start time, it will not dedupe.

## Subscribing in your calendar

`GET /api/calendar.ics?token=…` is an [RFC 5545][ics] feed. Subscribe to it and every
workout appears as a calendar event.

```
https://<your-domain>/api/calendar.ics?token=<CALENDAR_TOKEN>
```

- **iOS/macOS**: Calendar → File → New Calendar Subscription (or paste the URL in Safari).
- **Google Calendar**: Other calendars → From URL.
- Replace `https` with `webcal` if an app wants that scheme.

Events default to the last 365 days and are capped at 5,000; `days`, `from`, `to` and
`activityType` all work as they do on the other read endpoints.

Each event carries the duration, distance, energy, heart rates and effort in its
description, and is marked `TRANSP:TRANSPARENT` so a past workout never makes you look busy
to anyone checking your availability. The `UID` is the workout's derived id, so a refresh
updates events in place instead of accumulating duplicates.

### Emoji and colour

Summaries are prefixed with the activity's glyph, which is what makes a month view scannable:

```
🏃 Running · 46m · 8.2 km       🤸 Capoeira · 2h 4m
🏋️ Strength Training · 57m       🥋 BJJ · 1h 30m
🚴 Cycling · 1h 12m · 32 km      🤿 Underwater Diving · 1h 10m
```

Append `&emoji=0` for plain labels.

**Per-event colour mostly does not work.** Each event carries an RFC 7986 `COLOR`, but
Apple Calendar and Google Calendar both ignore it on a subscribed feed — they colour by
*calendar*, not by event. The property is emitted for clients that do honour it; do not
count on it.

What genuinely works is **subscribing to several filtered feeds** and colouring each one in
your client:

```
…/api/calendar.ics?token=…&activityType=running
…/api/calendar.ics?token=…&activityType=strength
…/api/calendar.ics?token=…&activityType=taichi      → shows as "Workouts · Capoeira"
```

Each feed names itself after its filter, so they are distinguishable in the sidebar. Note
that `activityType` takes the **slug Apple recorded**, not the relabelled name — `taichi`
for Capoeira, `martialarts` for BJJ. `GET /api/summary` lists every slug in your data.

### Why a separate token

Calendar clients **cannot send custom headers**, so the credential has to travel in the
URL — and that URL is then stored by the calendar app and synced between your devices.
`CALENDAR_TOKEN` is therefore distinct from `INGEST_API_KEY` and grants read access only.
Leaking a subscription link exposes your workout history; it does not let anyone write to it.

Rotate it, which immediately breaks existing subscriptions:

```bash
az functionapp config appsettings set -g "$AZURE_RESOURCE_GROUP" -n "$AZURE_FUNCTION_APP" \
  --settings CALENDAR_TOKEN="$(openssl rand -hex 24)"
```

Leave `CALENDAR_TOKEN` unset and the endpoint returns 404 — the feed is off by default.

[ics]: https://datatracker.ietf.org/doc/html/rfc5545

## Asking Claude (MCP)

`/api/mcp` is a [Model Context Protocol][mcp] server, so Claude can answer questions
about the data directly — "how did my BJJ volume this autumn compare with last year?",
"what does my sleep look like the night after a hard session?". It speaks Streamable HTTP,
stateless, with plain JSON responses (no SSE, no sessions), which suits Flex Consumption:
any instance can answer any request.

Thirteen tools, every one read-only and each a thin wrapper that runs an existing GET
handler in-process, so the numbers match the dashboard's:

| Tool | Endpoint it runs |
| ---- | ---------------- |
| `get_training_summary` | `/api/summary` |
| `list_workouts` | `/api/workouts` — keeps the *newest* `limit` rows (default 200) |
| `get_weekly_goals` | `/api/weekly` |
| `get_body_weight` | `/api/bodyweight` |
| `get_lifts` | `/api/lifts`, narrowed by `lift` / `since` (the full response is ~130 KB); top sets only |
| `get_lift_sessions` | `/api/lifts/sessions` — every set of every block-log session, with its source cells; `lift` is a substring here, newest 10 by default |
| `evaluate_lift_session` | `/api/lifts/evaluation` (`session`, default the latest) — see "Evaluating a session" |
| `get_recovery` | `/api/recovery/data` (default 30 days) |
| `get_readiness` | `/api/recovery/readiness` |
| `get_patterns` | `/api/recovery/patterns` |
| `get_workout_heart_rate` | `/api/workouts/heartrate` |
| `get_workout_tags` | `/api/workouts/tags` |
| `list_notifications` | `/api/notifications` (reading does not mark anything read) |

To add a tool, add a GET handler to `HANDLERS` in `src/functions/inProcessApi.ts` and its
definition to `src/mcp/tools.ts`. Never wire a write path: the token is read-only by design.

### Connecting

The connector URL carries its own token, because claude.ai's custom connectors cannot
send a header. Fetch it with the ingest key:

```bash
curl -s -H "x-api-key: $INGEST_API_KEY" "$WORKOUTS_URL/api/mcp-url"
# { "url": "https://…/api/mcp/<token>", "headerUrl": "https://…/api/mcp" }
```

- **claude.ai / Claude Desktop / mobile:** Settings → Connectors → *Add custom connector*,
  paste `url`, leave the OAuth fields empty. Connectors added on claude.ai follow the
  account to the desktop and mobile apps.
- **Claude Code:** `claude mcp add --transport http workouts "<url>"`, or with the header
  form: `claude mcp add --transport http workouts "$WORKOUTS_URL/api/mcp" --header "Authorization: Bearer <token>"`.

The header form also accepts the ingest key itself, for local tooling that already has it.

### The token

`MCP_TOKEN` if that app setting is set; otherwise HMAC-SHA256 of the ingest key
(`deriveMcpToken`), so it works with no setup and rotates when the key does. It is
separate from the key for the calendar's reason: the URL is stored by a third party
(Anthropic's connector settings), so it must grant reads only. It does expose the whole
history — sleep and heart rate included — to anyone holding it. To revoke it without
rotating the ingest key, set `MCP_TOKEN` to something new:

```bash
az functionapp config appsettings set -g "$AZURE_RESOURCE_GROUP" -n "$AZURE_FUNCTION_APP" \
  --settings MCP_TOKEN="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
```

[mcp]: https://modelcontextprotocol.io

## Asking the phone (on-device model)

The iOS app's **Ask** button answers the same kind of question without Claude: you speak it
(`SpeechAnalyzer` + `SpeechTranscriber`, on the phone) and Apple's on-device model (the
Foundation Models framework, iOS 26, Apple Intelligence) answers it. Only the data comes over
the network, from the endpoints below; the audio and the reasoning stay on the phone.

That model reads about **4,000 tokens in total** — instructions, tool definitions, the
question, every tool result and its own answer. One MCP tool result is often bigger than
that on its own, and a 3B model is poor at arithmetic. So the phone does not use the MCP
tools. It uses **briefs**: `GET /api/brief/{topic}` (`x-api-key`) answers
`{ topic, text }`, a few lines of plain text in which the server has already done the
selecting and the maths. The model only picks a brief and phrases the answer. Briefs read
through the same in-process handlers as the MCP tools (`inProcessApi.ts`), so the numbers are
the dashboard's. `src/mcp/briefs.ts`; at most 40 lines each.

| Topic | Parameters | What it says |
| ----- | ---------- | ------------ |
| `lift` | `lift` (required; spoken forms work: "pull ups", "squats") | best e1RM ever and in the last 12 months, latest 8 top sets with RIR, % of best, the 3-month change, other matching lifts |
| `lift-sessions` | `lift`, `limit` (≤12), `from`, `to` | sessions newest first with sets (identical runs collapsed) and each session's relative rating |
| `session` | `session` (YYYY-MM-DD, default latest) | the evaluation: rating, diagnosis, one headline per exercise |
| `readiness` | `date` | verdict, last night's rating and its parts, acute:chronic load |
| `weeks` | `weeks` (≤26, default 4) | verdicts per week incl. the one in progress; the streak over complete weeks, as the dashboard counts it |
| `training` | `days` (default 28), `activity` | totals and the split by activity |
| `workouts` | `days` (≤365, default 14), `activity`, `limit` | individual workouts, local time |
| `weight` | `days` (default 30) | latest, 7-day averages at both ends, the change, low and high |
| `recovery` | `days` (≤30, default 7) | per night: rating, sleep, HRV, resting HR, steps; the typical night |

On the phone each topic is one Foundation Models `Tool` (`ios/WorkoutSync/AskAssistant.swift`).
Every answer lists the briefs it read under "Data used", so a misread number shows; an answer
that read none is flagged. To add a question type: a brief here with a test, then a tool there.
Keep a brief short — every line costs the model room to think.


## How effort is scored

Each workout gets a single `effort` number so sessions of different types and lengths are
comparable, plus an `effortModel` saying how it was derived.

- **`trimp`** — used whenever an average heart rate is present. Banister's TRIMP:
  minutes × heart-rate reserve × an exponential weighting, so time near threshold counts far
  more than the same time spent easy. Resting heart rate comes from `ATHLETE_RESTING_HR`;
  **set it or the numbers are meaningless.**

  The **maximum** is not a fixed setting. Each workout is scored against the highest heart
  rate observed in the **trailing year as of that workout's date**, and records which value
  it used (`maxHeartRateReference`). `ATHLETE_MAX_HR` is only the fallback for when the
  window holds no heart-rate data, or the observation is implausibly low.

  Why a year and not the month: max HR is a slowly drifting ceiling, not a monthly
  statistic. The highest value recorded in a *month* reflects what you did that month — an
  easy month would lower the ceiling and inflate every effort in it. A year nearly always
  contains one genuine hard effort, a new peak raises the ceiling from that day forward, and
  old peaks age out as the body changes.
- **`met-minutes`** — the fallback when the watch recorded no heart rate. Duration × the
  activity's MET value, scaled onto roughly the same range as TRIMP so a chart mixing the two
  does not show a cliff wherever HR data is missing.

A workout scored with `met-minutes` is an estimate. Filter on `effortModel` if you want to
exclude them from an analysis.

**BJJ's MET is calibrated, not looked up.** 57 classes with a chest-strap recording scored a
median 0.69 TRIMP per minute; the compendium's 10.3 for "martial arts, vigorous" would put a
no-heart-rate session at nearly double that. The personal MET (5.8) is the value that makes
the estimate land on the measured median, so a class logged with only its duration gets
≈62 effort for 90 minutes, not 111. A class is mostly drilling with short bursts of rolling —
average heart rate ~120 — which is why the generic figure overshoots.

### Personal activity corrections

Apple Watch has no Capoeira or Brazilian Jiu-Jitsu workout type, so those sessions are
logged as the nearest thing it offers. `PERSONAL_OVERRIDES` in `src/domain/activityType.ts`
corrects them on the way out:

| Apple records | Shown as |
| --- | --- |
| Tai Chi | Capoeira |
| Martial Arts | BJJ |

The **slug is deliberately unchanged** — workout ids are derived from it, so renaming it
would orphan every row already stored. Only the label and the MET value are overridden.
Labels resolve at read time, so existing workouts show the corrected name immediately; MET
values apply at write time, so previously-imported sessions keep their old effort until
re-imported, and only those with no heart rate.

Clear that map if the data ever belongs to someone else.

---

## Getting workouts in

**The Health app does not expose workouts to Shortcuts.** There is no native action that
returns a workout's type, duration, distance or heart rate. The "when I end any workout"
automation trigger exists, so a Shortcut can fire at the right moment — it just cannot read
what you did. Any guide promising otherwise is describing an API that is not there.

So this project syncs from Apple's **Health export**, on whatever cadence suits you. The
questions it answers — how much did I train this month, how does that compare to last — are
retrospective, so a monthly refresh loses nothing.

### The routine

On the iPhone: **Health → your avatar (top right) → Export All Health Data**. AirDrop the zip
to this machine. Then:

```bash
npm run sync
```

That finds the newest `apple_health_export*.zip` in `~/Downloads`, unzips it to a temp
directory, fetches the storage connection string from Azure, imports, and deletes the
extracted copy. Re-importing is an idempotent overwrite, so overlapping exports never
duplicate — just run it and let it reconcile.

```bash
npm run sync -- --dry-run          # parse and report, write nothing, no credentials needed
npm run sync -- ~/path/export.zip  # a specific file
npm run sync -- --since 2024-01-01 # only from a date forward
npm run sync -- --max-hr           # read your true max heart rate out of the export
```

Delete the zip when you are done. It is your complete medical history.

### Set your heart rates first, in `.env`

Effort is computed **at write time**, so importing before setting these scores every workout
against the defaults.

```bash
cp .env.example .env     # then edit; .env is gitignored
```

The import loads it automatically and prints what it is using, so a wrong value is visible
rather than silent:

```
Effort profile: resting 60 bpm, max 190 bpm
```

Resting heart rate is in Health under **Browse → Heart → Resting Heart Rate** — use the
monthly average. Health has no maximum-heart-rate field; `npm run sync -- --max-hr` reads the
highest per-workout maximum out of your export instead. Compare the top few values, because a
single sensor spike would otherwise become your max and flatten every score.

Changed your mind about the numbers later? Set them and re-run `npm run sync` on the same
export — every workout is rescored and replaced in place. The import scores in date order so
each row sees only the peaks recorded before it; `--since` limits what is written, not what
informs the reference. The same re-run is how a newly
captured field reaches old rows: minimum heart rate, for instance, was added after the
first import and is empty on rows written before it until the export is run through again.

### Automatic capture with a Shortcut

[Health Auto Export][hae]'s **Premium** tier does background REST API sync — that is the €30
one. You do not need it. Its **Basic** tier (one-time purchase) includes an
**`Export Workouts` Shortcuts action**, and a scheduled Shortcut does the triggering.

#### Schedule it daily; do not trigger on workout end

Shortcuts offers a **Workout → When I end any workout** trigger, but a **Time of Day**
automation exporting the *last 7 days* is strictly better:

- **Self-healing.** A failed run, a phone that was off, a workout the Watch synced late —
  the next six runs pick it up. The workout-end trigger gets one attempt and no retry.
- **One automation** instead of one firing per workout.
- **Overlap is free.** Ids are derived from the workout itself, so re-sending the same week
  costs nothing. Verified against the deployment: nine workouts across three overlapping
  daily runs produced exactly four rows.

Widen the window if you like — 30 days is still a trivial payload and survives a longer gap.

#### Build it

Install Health Auto Export and grant it read access to **Workouts** on first launch. Then in
**Shortcuts → Automation → + → Time of Day**:

| | |
| --- | --- |
| When | **02:00**, **Daily** — a time the phone is on and charging |
| Run | **Run Immediately** (turn *Notify When Run* off once you trust it) |

Choose **New Blank Automation** and add two actions.

**Action 1 — Health Auto Export → `Export Workouts`**

| Parameter | Value |
| --- | --- |
| Format | `JSON` |
| Period / date range | last **7 days** |
| Aggregation | none — one entry per workout |

**Action 2 — `Get Contents of URL`**

| Parameter | Value |
| --- | --- |
| URL | `https://<your-domain>/api/ingest/health-auto-export` |
| Method | `POST` |
| Headers | `x-api-key` → your `INGEST_API_KEY` |
| Request Body | `File` → the output variable of action 1 |

If action 1 yields text rather than a file, pass it anyway — the endpoint accepts JSON sent
as `application/json`, `text/plain`, `application/octet-stream`, or wrapped in
`multipart/form-data`, and takes either the full `{"data":{"workouts":[…]}}` envelope or a
single bare workout object. All five shapes are tested against the deployment.

#### Run it once by hand first

Tap **▶** in the editor and read the response. Add a **Quick Look** action after
`Get Contents of URL` while testing, then delete it — this is the only way to see what the
Shortcut actually sent.

```json
{ "received": 4, "written": 4, "skipped": 0, "details": [] }
```

`written` counts rows upserted, not new workouts, so re-running the same week reports the
same number every time. That is correct, not a bug.

#### When it goes wrong

The endpoint is built to be diagnosable from a phone: every failure says what arrived.

| Response | Cause | Fix |
| --- | --- | --- |
| `401 Invalid or missing API key` | header missing, misspelled, or stale | Header name is exactly `x-api-key`. Watch for a trailing space or newline pasted into the value. |
| `400 Request body is not valid JSON` with `received: …` | the body was not JSON; the excerpt shows what arrived | If the excerpt looks like a filename or `null`, action 1 produced nothing — check its date range and that Health granted Workouts access. |
| `400 Expected a workouts array …` | the export contained metrics but no workouts | Set action 1 to export **Workouts**, not Health Metrics. |
| `400 Batch of N exceeds the 5000 limit` | window far too wide | Narrow the range, or enable **Batch Requests** in the app. |
| `200` with `skipped > 0` | some workouts failed validation; `details` carries the first ten reasons | Usually workouts under 30 seconds. Harmless. |
| `500 Failed to store workouts` | the storage write failed | Check the Function App is running and the storage account is reachable. |

A malformed *envelope* returns 400, but **individual bad workouts still return 200**. That
asymmetry is deliberate: a non-2xx makes the app retry the identical batch, and a workout
that failed validation would fail identically forever, wedging the automation.

#### Alongside the manual import

Both paths derive the same ids, so a scheduled Shortcut and an occasional `npm run sync`
reconcile instead of duplicating. Running both is a reasonable belt-and-braces setup: the
Shortcut for currency, a full export now and then to catch whatever the rolling window
missed.

> **Not verified end to end.** The endpoint is tested against the live deployment in every
> body shape Shortcuts is known to produce. The Shortcut side is written from Health Auto
> Export's documented export format and tier descriptions, not from a running iPhone, so
> action 1's parameter names may differ from those above. If Basic turns out not to include
> `Export Workouts`, [Toolbox Pro][tbp]'s `Get Workouts` action ($5.99 one-time) is an
> equivalent source — post its output to `/api/workouts` one workout at a time instead.

[tbp]: https://apps.apple.com/app/toolbox-pro-for-shortcuts/id1476205977

### Heart rate from loose samples

Third-party apps — Polar Flow, Strava — write a workout and its heart-rate stream as two
separate things, and Apple attaches `WorkoutStatistics` only to workouts it recorded itself.
So a chest-strap session can arrive with a second-by-second heart-rate trace and *no*
average on the workout. The import keeps every heart-rate sample it streams past (a
million is ~16 MB) and, for a workout with no statistics of its own, derives the average,
minimum and maximum from the samples inside its span. A workout's own statistics always
win; a handful of stray readings across an hour is a watch glance, not a recording, and
is ignored (fewer than ten samples, or under one every two minutes).

### Time in heart-rate zones

The same sample stream gives every workout a **per-bpm histogram** — seconds spent at each
whole bpm — stored on the row as `heartRateHistogram` (`"<first bpm>:<s>,<s>,…"`). Each
sample counts for the time until the next, capped at two minutes so a dropout is not
smeared over; the same glance rule as above applies. Apple's own workouts get one too:
their summary statistics are on the workout, but the samples are still loose records.

### Heart rate over the session

The same stream is also kept as a **downsampled series** for the history page's chart:
fixed steps from the workout's start (5 s for an hour, coarser so no workout passes 720
steps), each the mean of its readings, a reading carried across empty steps for up to 60 s
and a gap after that. It lives in its own `heartrate` table (PK `<user>|YYYY-MM`, RK the
workout id), never on the row, which every list reads thousands at a time; the page fetches
one when a workout is opened. The export import and the Health Auto Export batch write it;
workouts imported before this existed need a re-import (`npm run sync`) to get one.

### Tags

Free-form tags per workout, added in the history page's detail view and searchable from its
search box. Lower-cased, at most 12 of 32 characters each. They live in the `tags` table
(one partition, RK the workout id), not on the workout row, because every import
Replace-upserts the row and would erase them.

Zones are resolved **at read time**, never stored: five Karvonen zones on heart-rate reserve
(below 60%, 60–70, 70–80, 80–90, 90%+), the reserve TRIMP uses — resting from
`ATHLETE_RESTING_HR`, max from the reference each workout was scored with. A rescore or a
change to the zone floors (`ZONE_FLOORS` in `domain/heartRateZones.ts`) therefore needs no
re-import. `/api/workouts` returns `heartRateZones` (seconds, Z1–Z5) per workout;
`/api/summary` returns `heartRateZones` and `zonedWorkouts` per bucket and in the totals,
plus `heartRateZoneModel` for labels. On the dashboard: the **Zones** metric (stacked per
period — pick Week), its data table, zone columns in the heart-rate table, and a bar per
row in Recent workouts. Zones use the heatmap's validated ramp (zone 1 grey), not a new one.

Rows imported before this have no histogram: run `npm run sync` (or `npm run import`) once to
backfill. Health Auto Export fills it from a dated `heartRateData` series if one arrives —
that field name is from the app's docs, unverified. Shortcut posts and the Strava archive
carry no stream and show no zones.

### Personal relabels at parse time

`relabelActivity` in `src/domain/activityType.ts` corrects the *stored* type for cases
the data itself made unambiguous: Strava sessions typed "Other" of an hour or more are
BJJ (47 of them, all Monday and Friday evenings, filling exactly the gap in the BJJ
history), and "Wrestling" is BJJ. Unlike the display overrides this changes identity —
a relabelled row has a different derived id — which is why it happens before the row is
written, so every import agrees.

## Importing by hand

`npm run sync` wraps all of this. Reach for the underlying CLI when you want to control the
steps — a file somewhere unusual, a different storage account, debugging a parse failure.

The import runs **from your machine, not through the API**: the export is far too large for an
HTTP trigger, and the parser streams, so memory stays flat regardless of file size.

The import compiles the project first, so a fresh clone needs dev dependencies —
`npm install`, not `npm ci --omit=dev`. Without them the build fails with
`sh: tsc: command not found`.

```bash
npm install
unzip apple_health_export.zip

# See what would be imported. Needs no configuration at all — not even an
# Azure account — because it writes nothing.
npm run import -- apple_health_export/export.xml --dry-run

# Import everything
npm run import -- apple_health_export/export.xml

# Or only from a date forward
npm run import -- apple_health_export/export.xml --since 2024-01-01
```

The CLI reads the same settings as the Functions app, so point `AzureWebJobsStorage` (or
`WORKOUTS_STORAGE`) at the deployed storage account first:

```bash
export WORKOUTS_STORAGE="$(az storage account show-connection-string \
  -g <resource-group> -n <storage-account> --query connectionString -o tsv)"
npm run import -- apple_health_export/export.xml
```

The athlete profile comes from `.env` (or the shell), **not** from the Function App's
settings — those two are configured separately.

Effort is computed at write time and the import is an idempotent overwrite, so if you
later learn your true max heart rate you can set it and re-run the same file — every
workout is rescored and replaced in place.

`export.xml` is your complete medical history. `.gitignore` excludes `*.xml` for that reason —
keep it that way.

---

## Running locally

Prerequisites: Node 22+, [Azure Functions Core Tools v4][core-tools], and
[Azurite][azurite] for local storage.

```bash
npm install
cp local.settings.json.example local.settings.json   # then set INGEST_API_KEY
npx azurite --silent &                               # local storage emulator
npm start
```

```bash
curl -X POST http://localhost:7071/api/workouts \
  -H 'x-api-key: change-me-before-deploying' \
  -H 'content-type: application/json' \
  -d '{"activityType":"Outdoor Run","startedAt":"2026-03-14T07:00:00Z","duration":"45 min","distance":"8.2 km","averageHeartRate":148}'

curl 'http://localhost:7071/api/summary?days=30&granularity=week' \
  -H 'x-api-key: change-me-before-deploying'
```

```bash
npm test          # unit tests
npm run typecheck # tsc --noEmit
```

[core-tools]: https://learn.microsoft.com/azure/azure-functions/functions-run-local
[azurite]: https://learn.microsoft.com/azure/storage/common/storage-use-azurite

---

## Deploying to Azure

All production deployments, including infrastructure provisioning, must execute through GitHub Actions. The commands below describe setup requirements; they are not a local-deployment fallback. Extend the repository workflow if infrastructure changes need automation.

Four resource providers must be registered on the subscription first; this is a one-time,
subscription-wide step and takes a couple of minutes:

```bash
for p in Microsoft.Web Microsoft.Storage Microsoft.Insights Microsoft.OperationalInsights; do
  az provider register -n $p
done
```

Then:

```bash
KEY=$(openssl rand -base64 32)
az group create -n workout-tracker -l westeurope

az deployment group create \
  -g workout-tracker \
  -f infra/main.bicep \
  -p namePrefix=workouts ingestApiKey="$KEY" restingHeartRate=60 maxHeartRate=185
```

Keep `$KEY` — it is the Shortcut's credential and is not readable back from the portal.

The deployment takes a few minutes and prints the app name, the ingest endpoint and the
dashboard URL. Deploy application code only through the GitHub Actions Deploy workflow
below, from committed and pushed source. Direct deployment from a local machine or agent
workspace is not supported by this project's deployment policy; see `AGENTS.md`.

### Wiring up GitHub Actions

Flex Consumption has no publish profile — `az functionapp deployment list-publishing-profiles`
refuses outright for that SKU — so CI authenticates with **OIDC**: GitHub mints a short-lived
token per run and Azure trusts it through a federated credential. Nothing long-lived is stored
in the repository.

```bash
./scripts/setup-github-oidc.sh
```

That creates the app registration, the federated credential scoped to
`repo:<owner>/<repo>:environment:production`, a Contributor role assignment on the
*resource group only*, and the four repository secrets plus `DEPLOY_ENABLED=true`. It needs
permission to create an app registration in the tenant, and it is safe to re-run.

The script sets `DEPLOY_ENABLED=true` as its last step, so deploys begin only once the
credentials exist. Until then the job **skips** — it is off by default precisely so a
workflow that cannot possibly succeed does not sit red on every push and train you to
ignore CI.

After setup, push committed changes to `main` or use the Deploy workflow's **Run workflow**
action. Verify the run succeeded for the intended commit, then check the live app. If the
job is skipped or fails, resolve that blocker; do not deploy directly to Azure instead.

### Custom domain

The app serves on a custom domain with a free App Service Managed Certificate, and the
bare domain redirects to the dashboard. The Functions host otherwise
serves its own landing page at the root; claiming it means `host.json` sets `routePrefix`
to `""`, so every function declares its full `api/…` path itself and a `{*path}` catch-all
handles `/` (and 404s everything else unmatched). External URLs are unchanged.
At the DNS provider:

| Name | Type | Value |
| --- | --- | --- |
| `workouts` | `CNAME` | `<function-app>.azurewebsites.net.` |
| `asuid.workouts` | `TXT` | the app's `customDomainVerificationId` |

The `asuid` TXT record is Azure's ownership proof; without it the hostname is rejected with
an error that does not explain itself. An explicit `CNAME` takes precedence over the
wildcard record if the zone has one.

**Flex Consumption uses site-scoped certificates**, so `az webapp config ssl create` fails
with *"not supported for Flex Consumption plans"* — it targets the resource-group-scoped
`Microsoft.Web/certificates`. Create the certificate under
`Microsoft.Web/sites/<app>/certificates` instead, with `domainValidationMethod:
cname-delegation`, then bind it by PATCHing `hostNameSslStates` with the thumbprint and
`sslState: SniEnabled`. A certificate can sit **issued but unbound** — which looks exactly
like a failure, since HTTPS gives a TLS verification error while plain HTTP still redirects
correctly. Check `hostNameSslStates` before assuming issuance failed. Site-scoped
certificates are capped at 3 private + 3 public per app.

### Plan choice, and why this stays free

The app runs on **Flex Consumption (FC1)**, Azure's current Linux serverless plan: it scales
to zero and bills per execution and GB-second beyond a monthly free grant. At roughly sixty
executions a month — one per workout — it sits orders of magnitude below that.

The legacy **Linux Consumption (Y1/Dynamic)** plan is deliberately not used. A new Linux Y1
function app would not start at all on this subscription: the site and its SCM endpoint both
served `503 The service is unavailable` indefinitely, so no code could ever be deployed to
it. Flex is the supported replacement and comes up healthy from the same template.

| Resource | Plan | Cost at this volume |
| -------- | ---- | ------------------- |
| Functions | Flex Consumption (FC1) | Within the monthly free grant; no always-ready instances, which would bill continuously |
| Table + Blob Storage | Standard_LRS | A few cents/month at ~400 rows/year |
| App Insights | Workspace-based | 5 GB/month ingest free, and capped at 0.1 GB/day in Bicep |

The storage account is the only line item that is not literally zero, and at this volume it
rounds to pennies.

### Known hardening gaps

- The storage connection string is injected as an app setting, which puts the account key in
  the deployment history, and Flex's deployment container reads the same key. The Function
  App already has a system-assigned managed identity; moving `AzureWebJobsStorage` to
  `__accountName` form and the deployment storage to `SystemAssignedIdentity`, each with the
  matching data-plane role assignment, would remove the key entirely.
- Authentication is a single shared secret with no rotation mechanism and no rate limiting.
  Adequate for one user; not a multi-tenant design.

---

## Data model

Every ingest path produces the same canonical record. One unit per dimension — seconds,
metres, kilocalories — converted at the edges, so nothing downstream has to ask which unit
it is looking at.

```ts
interface Workout {
  id: string;                 // sha256(activityType|startedAt|duration), truncated
  activityType: string;       // normalised slug: "running", "strength", "cycling"
  startedAt: string;          // ISO-8601 UTC
  endedAt: string;            // ISO-8601 UTC
  durationSeconds: number;
  distanceMeters?: number;
  activeEnergyKcal?: number;
  totalEnergyKcal?: number;
  averageHeartRate?: number;
  minHeartRate?: number;
  maxHeartRate?: number;
  effort: number;
  effortModel: "trimp" | "met-minutes";
  source: "shortcut" | "health-export" | "manual";
  sourceName?: string;        // "Apple Watch"
  notes?: string;
  recordedAt: string;         // when the row was written, not when you trained
}
```

`id` is **derived, not assigned**. The same workout seen by the Shortcut and later by the
export produces the same id, so re-importing is an idempotent upsert.

Table Storage layout:

```
PartitionKey: <userId>|<YYYY-MM>
RowKey:       <startedAt ISO>|<id>
```

Monthly partitions stay small and bounded, and because ISO-8601 sorts chronologically, a date
range query is a key range scan over a handful of partitions with no client-side sorting —
rather than a full table scan that gets slower every month you keep using the app.

---

## Layout

```
src/
  domain/        activityType, workout, effort, summary — pure, no Azure, no I/O
  ingest/        shortcutPayload, healthExport, units — parsing the two input formats
  storage/       workoutRepository — the only module that knows about Table Storage
  http/          auth, responses, dateRange — HTTP concerns
  functions/     the Azure Function entry points; thin wiring over the above
public/          index.html — the dashboard, served by the dashboard function
scripts/         sync.sh (the monthly routine), import-health-export CLI,
                 import-lifts (the long-term sheet), import-block-log (the weekly log),
                 rescore (recompute effort in place),
                 add-workouts CLI (manual backfill), preview-dashboard dev server,
                 setup-github-oidc.sh (CI wiring)
public/          index.html (dashboard) and strength.html, each served by its own function
infra/           main.bicep
test/            unit tests (no Azure account needed)
```

The domain and ingest layers are pure functions over plain data, which is why the test suite
runs in under a second with nothing provisioned.
