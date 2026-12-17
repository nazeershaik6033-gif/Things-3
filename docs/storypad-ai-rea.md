# StoryPad → Clarity: AI recommendations, a reverse-engineering analysis

A reverse-engineering analysis (REA) done the same way as
[the Super Productivity one](super-productivity-rea.md) and
[the Obsidian planners one](obsidian-planners-rea.md): read the source, data
models and services; map every relevant feature onto Clarity; decide what to
add, change or skip; and plan how to rebuild it in Clarity's own architecture.

**StoryPad is GPL-3.0. Clarity must not copy its code.** Everything below is
ideas and behaviour, re-expressed for SolidJS + Dexie. Code sketches here are
written for Clarity from scratch.

| App | Version studied | Stack |
|---|---|---|
| [storypad](https://github.com/theachoem/storypad) (theachoem) | 2.34.0+858, `cb29023` (Dec 2026) | Flutter, ObjectBox, Provider/MVVM |

## The goal

You asked for AI that **studies your history and gives recommendations**.
StoryPad was chosen as a reference because it is a privacy-first app that turns
years of personal entries into memories, stats and well-timed nudges.

## The finding

**StoryPad has no LLM at all.** A search of `lib/` and `packages/` for
Gemini, OpenAI, Anthropic, GPT or any ML library finds nothing apart from a
test fixture that mentions "Ask ChatGPT". Everything in StoryPad that feels as
if it "knows you" comes from small, pure, unit-tested services that read your
history and work out one thing each:

| StoryPad service | What it learns from history | Why it feels smart |
|---|---|---|
| `StoryStatsService` | Counts and top-N lists (feelings, activities, tags, people, places) for a month or year | Every ranked item carries the ids behind it, so tapping it opens those exact entries |
| `MonthlyStoryStatsService` | Active days out of elapsed days, per month | The current month is scored against days *so far*, not the whole month |
| `PeriodPredictionService` | Next date from the average gap between past cycles | Needs at least 2 data points, uses only the last 6 months, falls back to the last 2 when the window is sparse, and **gives no answer** when the history is stale |
| `OnThisDayPredictionService` | Which of the next 30 days have past entries | Notifications go out **only on days that have something to show**, so they never become noise |
| Throwback view | Entries from this month and day in every year | Old entries come back while you can still answer them |
| `ReminderNotificationCopyService` / `WelcomeMessageService` | — | Several title and body pairs, picked at random, so the same nudge doesn't repeat every day |
| Mood calendar + feeling/activity tag categories | One feeling per entry, several activities | The tags are structured, so stats can correlate them |

Clarity already works this way in one place: `analyzeEnergy()` in
`src/domain/focus.ts` (`MIN_DAYS`, `MIN_LOGS`, an `insufficient` state, plain
text advice). The lesson is to **build a deterministic insights engine first
and put an optional LLM on top of it**, not the other way round:

1. A deterministic engine is free, works offline, can be tested and gives the
   same answer every time. It keeps "your data never leaves your device" true.
2. An LLM does well with a short summary of numbers and poorly with 3,000 raw
   rows. The engine produces that summary.
3. The LLM layer then adds what statistics can't: the weekly story, priorities,
   and wording.

### The data gap

Clarity stores **current state**, not **what happened**. A to-do keeps one
`startDate` and one `modifiedAt`, so the app can't tell that "Call the bank"
has been moved from Today to tomorrow six times. That pattern is the most
useful one to spot in a to-do app, so the first thing to build is a small
**event log** (schema v13, below). StoryPad doesn't need one because a diary
entry is itself an event; a to-do list does.

## What Clarity already records (the history to learn from)

| Table | History it holds | Good for |
|---|---|---|
| `tasks` | `createdAt`, `completedAt`, `timeEstimateMin`, `timeSpent{day→sec}`, `startTime`, `durationMin`, `energy`, `priority`, tags, project, area, `repeatTemplateId` | Estimate accuracy, time-of-day patterns, stale items, repeat detection |
| `sprints` | Planned vs started vs done vs abandoned, duration, time | Best focus windows, best sprint length |
| `energyLogs` | 1–5 ratings with the minute of the day | Chronotype (already analysed) |
| `dailyTargets` | Outcome hit/partial/missed, linked to-do, reflection | Which kinds of target you hit |
| `dayReviews` | Impact 1–4, tracked time, completed count | Productivity per day of the week |
| `healthDays` | Sleep and activity rings | Links between sleep and output |
| `routineLogs`, `routineChecks`, `routineDays` | Habit and routine check-offs per day | Days a streak is at risk |
| `beliefRatings`, `beliefEvidence` | Conviction scores, evidence | Momentum, evidence prompts |
| `counterDays` | Daily tallies against goals | Goal-hit patterns |
| `dayNotes` | Daily and weekly notes | Throwback, LLM context |

## Feature inventory and mapping

| StoryPad feature | Verdict for Clarity | Phase |
|---|---|---|
| Pure stats service → ranked items with drill-down ids | **Port the pattern**: `buildHistoryStats()` returns ranked items, each with `taskIds` that open a filtered list | 1 |
| Prediction with a minimum sample, a recency window, a fallback and a stale bail-out | **Port the pattern** for every insight (see "Guardrails") | 1 |
| Notify only on days that have content | **Port**: habit risk alerts and the throwback card appear only when there is something real to show | 2 |
| Throwback ("on this day") | **Add**: "A month ago / a year ago" card from the Logbook, Daily Notes and belief evidence | 2 |
| Varied notification copy | **Add** to the recommendation card and reminders: several phrasings per insight kind | 1 |
| Active days of elapsed days | **Modify**: Weekly Review shows "active 5 of 6 days so far" | 1 |
| Year trend bars | Already covered by Worklog and Counters; reuse for a Planned vs Done trend | 3 |
| Feeling/activity emoji tags on entries | **Optional**: a mood tap in Finish Day (one emoji) so the engine can correlate mood with workload | 3 |
| Templates with prompts per page | Already have project templates; the LLM can *suggest* a template from history | 3 |
| Period prediction | Skip as a feature; reuse its maths for "repeat detection" | 1 |
| Firebase template-usage analytics | **Skip**: Clarity sends no telemetry | — |

## The recommendations Clarity should give

Each entry lists what it learns, the minimum data it needs, the text you'd see,
and where it appears. All of them are deterministic (Layer 1) unless marked LLM.

| # | Recommendation | Learns from | Minimum | Example | Where |
|---|---|---|---|---|---|
| 1 | **Estimate calibration** | `timeEstimateMin` vs total `timeSpent`, per tag/project | 5 finished to-dos with both, last 90 days | "Your **#writing** to-dos take 1.6× your estimate. Use 50m instead of 30m?" | Quick Entry estimate hint; "For you" card |
| 2 | **Overcommitment check** | Today's planned minutes vs the minutes you actually finish on this weekday | 4 past same-weekdays with a Finish Day | "You usually finish about 3h of planned work on Mondays. Today has 5h 20m. Move 2 to-dos to tomorrow?" (one tap) | Today header chip; Planner |
| 3 | **Chronic postponing** | Event log: number of reschedules | 3 moves of the same to-do | "'Call the bank' has moved 6 times. Break it down, give it a sprint, or put it in Someday?" | "For you" card; Finish Day |
| 4 | **Best time slot** | `completedAt` hour per tag + `analyzeEnergy` + sprint completion by hour | 8 completions in the tag | "You finish #deep-work to-dos most often 9–11. Schedule it at 9:30?" | Planner Unscheduled drawer (ghost block) |
| 5 | **Turn it into a repeat** | Similar titles finished at regular gaps without a repeat rule | 3 occurrences, gap spread ≤ 25% of the median | "You 'Pay rent' about every 30 days. Make it repeat monthly?" | "For you" card |
| 6 | **Habit risk days** | Check-offs by weekday | 4 weeks of the habit | "You miss *Meditate* on 3 of 4 Saturdays. Remind you at 9:00 on Saturdays?" | Reminder only on risky days |
| 7 | **Target coaching** | `dailyTargets` outcome by linked/unlinked, size, weekday | 10 reviewed targets | "Targets linked to a to-do hit 72% of the time, unlinked ones 40%. Link today's?" | Target screen |
| 8 | **Stale clean-up** | Open to-dos untouched for more than 60 days | — | "12 to-dos haven't been touched since October. Review them?" (a batch sheet: Someday / Trash / keep) | "For you" card, at most once a week |
| 9 | **Sleep and output** | `healthDays` vs `dayReviews` | 14 paired days, \|r\| ≥ 0.3 | "On nights under 6h of sleep you finish about 40% fewer to-dos the next day." (always said as a correlation, never as a cause) | Weekly Review |
| 10 | **Throwback** | Logbook, Daily Notes, belief evidence from 30/365 days ago | Something must exist | "A year ago today you finished 'Launch v1' and wrote…" | Home card on matching days only |
| 11 | **Weekly coach** (LLM) | Layer 1 snapshot for the week | 1 week of use | A short recap: wins, slips, one pattern, three concrete changes for next week | Weekly Review → "Coach me" |
| 12 | **Plan my day** (LLM) | Snapshot + today's open to-dos + calendar | — | A proposed order and time slots that you accept or edit, block by block | Planner → "Suggest a plan" |
| 13 | **Ask your history** (LLM) | Local search for the question → top matching rows | — | "When did I last work on the tax return, and how long did it take?" | Quick Find → "Ask" |

## Architecture

```
            ┌─────────────────────────────────────────────────────────┐
 Dexie ───▶ │ Layer 1: src/domain/insights/*.ts (pure, offline, free) │
 tables     │  buildHistoryStats() → HistoryStats                     │
 + taskEvents│  detectors: estimate, overcommit, postpone, slot, …    │
            │  → Insight[] (ranked, with evidence ids)                │
            └──────────────┬──────────────────────────────────────────┘
                           │ insights + compact snapshot (no raw rows)
            ┌──────────────▼──────────────────────────────────────────┐
            │ Layer 2: src/app/coach.ts (opt-in)                      │
            │  prompt → aiChat() (OpenRouter/Gemini key)              │
            │        or openInClaude() (keyless hand-off)             │
            │  → JSON validated → cached in aiNotes                   │
            └──────────────┬──────────────────────────────────────────┘
                           ▼
         UI: "For you" Home card · Today chip · Planner ghost blocks ·
             Quick Entry hint · Weekly Review coach · Finish Day
                           │ accept / dismiss / snooze
                           ▼
                  insightFeedback → ranking (the "learning" loop)
```

### Data (schema v13)

Additive, the same as earlier versions, with a fixture test.

```ts
// models.ts
export type TaskEventKind =
  | 'created' | 'scheduled' | 'rescheduled' | 'unscheduled'
  | 'completed' | 'canceled' | 'reopened' | 'trashed' | 'stage';

/** Append-only: what happened to a to-do, for the insights engine. */
export interface TaskEvent {
  id: string;
  taskId: string;
  at: number;             // epoch ms
  kind: TaskEventKind;
  from: string | null;    // e.g. the old startDate, or the old stage
  to: string | null;
}

export type InsightVerdict = 'accepted' | 'dismissed' | 'snoozed';

/** Your answer to a recommendation. This is what lets the engine adapt. */
export interface InsightFeedback {
  id: string;
  insightKey: string;     // `${kind}:${subject}`, e.g. 'estimate:tag_writing'
  kind: string;
  verdict: InsightVerdict;
  at: number;
  snoozeUntil: number | null;
}

/** A cached LLM answer, so it is asked once and read offline afterwards
 *  (the same idea as QuoteNote). */
export interface AiNote {
  key: string;            // e.g. 'weekly:2026-W51'
  inputHash: string;      // a hash of the snapshot; a new hash means stale
  text: string;           // markdown or JSON
  provider: string;
  createdAt: number;
}
```

```ts
// db.ts
this.version(13).stores({
  taskEvents: 'id, taskId, at, kind',
  insightFeedback: 'id, insightKey, kind, at',
  aiNotes: 'key, createdAt',
});
```

- Write events inside the existing mutations (`createTask`, `setTaskWhen`,
  `setTaskTimes`, `completeTask`, `reopenTask`, `trashTask`, stage changes) in
  the **same transaction**, so undo (`src/db/undo.ts`) removes the event along
  with the change.
- Keep events for 365 days; prune on start-up (a single index range delete on
  `at`).
- Add all three tables to `TABLES` in `src/db/exportImport.ts`, and make them
  optional when importing (missing is fine, wrong type is not), like the v12
  tables.
- Older to-dos have no events. Detectors that need events (#3) only count
  events after the upgrade. Others (#1, #5, #8) work on existing data from
  the first day.

### Layer 1: the insights engine (`src/domain/insights/`)

Pure functions only, like `focus.ts` and StoryPad's services: rows in, results
out, `today` and `now` passed in so tests are deterministic.

```ts
// src/domain/insights/types.ts
export type InsightKind =
  | 'estimate' | 'overcommit' | 'postpone' | 'slot' | 'repeat'
  | 'habitRisk' | 'target' | 'stale' | 'sleep' | 'throwback';

export interface InsightAction {
  label: string;                      // "Move 2 to tomorrow"
  op: { type: 'moveToTomorrow'; taskIds: string[] }
    | { type: 'setEstimate'; tagId: string; minutes: number }
    | { type: 'schedule'; taskId: string; date: DateStr; startTime: string }
    | { type: 'makeRepeat'; taskId: string; rule: RepeatRule }
    | { type: 'openList'; taskIds: string[] }
    | { type: 'someday'; taskIds: string[] };
}

export interface Insight {
  key: string;            // stable: `${kind}:${subject}`, used for feedback
  kind: InsightKind;
  title: string;
  body: string;
  basis: string;          // "Based on your last 12 weeks", always shown
  evidenceIds: string[];  // drill-down, as StoryPad's tagId/storyIds do
  confidence: number;     // 0..1, from sample size and effect size
  impact: number;         // 0..1, roughly how many minutes it would save
  action: InsightAction | null;
}
```

```ts
// src/domain/insights/estimate.ts — the shape every detector follows
export const EST_MIN_SAMPLES = 5;
export const EST_WINDOW_DAYS = 90;

export function estimateCalibration(
  tasks: Task[], tags: Tag[], today: DateStr,
): Insight[] {
  const since = addDays(today, -EST_WINDOW_DAYS);
  const byTag = new Map<string, number[]>();          // tagId → ratios
  for (const t of tasks) {
    if (t.status !== 'completed' || !t.timeEstimateMin || !t.completedAt) continue;
    if (dateOf(t.completedAt) < since) continue;
    const spentMin = Object.values(t.timeSpent).reduce((a, b) => a + b, 0) / 60;
    if (spentMin < 1) continue;
    for (const tag of t.tagIds) {
      byTag.set(tag, [...(byTag.get(tag) ?? []), spentMin / t.timeEstimateMin]);
    }
  }
  const out: Insight[] = [];
  for (const [tagId, ratios] of byTag) {
    if (ratios.length < EST_MIN_SAMPLES) continue;    // too little data: say nothing
    const r = median(ratios);                          // median, so one outlier doesn't swing it
    if (r > 0.8 && r < 1.25) continue;                 // already accurate
    // …build Insight with title, basis `Based on ${ratios.length} to-dos in the last 90 days`,
    //    confidence from ratios.length and spread, action setEstimate
  }
  return out;
}
```

#### Guardrails taken from `PeriodPredictionService`

Every detector:

1. **Has a minimum sample** (a named constant) and returns nothing below it,
   not a guess.
2. **Uses a recency window** (usually 90 days, or 4–8 same weekdays), so last
   year's habits don't decide this week's advice.
3. **Falls back** to the last N points when the window is sparse.
4. **Bails out when the data is stale.** If the newest data point is older than
   the window, it says nothing.
5. **States its basis** in plain words ("Based on your last 6 Mondays").
6. **Uses medians and rates, not means**, and never states cause for a
   correlation.

#### Ranking and the "learning" loop

```ts
// src/domain/insights/rank.ts
export function rankInsights(all: Insight[], feedback: InsightFeedback[], now: number): Insight[] {
  return all
    .filter((i) => !isSnoozed(i.key, feedback, now))
    .filter((i) => !cooledDown(i.key, feedback, now))   // the same key at most once every 7 days
    .map((i) => ({ i, score: i.confidence * i.impact * kindWeight(i.kind, feedback) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)                                         // at most 3 a day, so it stays calm
    .map((x) => x.i);
}

/** Kinds you keep dismissing fade; kinds you accept rise. Smoothed, bounded to 0.2–1.5. */
function kindWeight(kind: string, fb: InsightFeedback[]): number {
  const recent = fb.filter((f) => f.kind === kind).slice(-20);
  const acc = recent.filter((f) => f.verdict === 'accepted').length;
  const dis = recent.filter((f) => f.verdict === 'dismissed').length;
  return clamp((acc + 1) / (dis + 1), 0.2, 1.5);
}
```

This is all the "learning" a personal app needs: the engine studies your data
(the detectors) and studies how you react (the feedback weights). No model
training and no new dependency, so the 75 KB budget stays intact.

### Layer 2: the AI coach (`src/app/coach.ts`)

It reuses `src/net/ai.ts` unchanged: `aiChat()` for the OpenRouter or Gemini
key, and `openInClaude()` for the keyless hand-off. Those are the same two
paths My Routine and Brain Food already offer.

**What gets sent:** a compact **snapshot**, never the database.

```ts
export interface CoachSnapshot {
  week: string;                         // '2026-W51'
  totals: { completed: number; created: number; trackedMin: number; activeDays: string };
  byWeekday: Record<string, { plannedMin: number; doneMin: number }>;
  topTags: { name: string; done: number; estRatio: number | null }[];
  targets: { hit: number; partial: number; missed: number };
  sprints: { done: number; abandoned: number; bestHour: number | null };
  energy: { kind: Chronotype; peakHour: number | null };
  sleep: { avgMin: number | null; corrWithDone: number | null };
  insights: { title: string; body: string }[];  // Layer 1 output
  openTitles?: string[];                // only if "Include to-do titles" is on
  reflections?: string[];               // only if "Include notes" is on
}
```

**Prompt (weekly coach):**

```ts
const system =
  'You are a calm, practical productivity coach inside a to-do app. ' +
  'You only use the numbers given. Never invent data. Say "correlates", never "causes". ' +
  'Reply as JSON: {"recap": string, "wins": string[], "pattern": string, ' +
  '"changes": [{"text": string, "action": null | {"type": string, ...}}]} ' +
  'with at most 3 changes, each small enough to try next week.';
const user = `My week as a summary:\n${JSON.stringify(snapshot)}`;
```

- **Validate** the JSON (parse it, check the shape, drop unknown action types)
  and show plain text if it doesn't parse. Free models drift.
- **Cache** in `aiNotes` under `weekly:<isoWeek>` with `inputHash`, so it is
  asked once per week. Show "Updated data, refresh?" when the hash changes.
- **The hand-off path** builds the same prompt as text and calls
  `openInClaude()`. The snapshot is short enough to stay under the 1,500
  character prefill limit when titles are off.
- **Ask your history (#13)** is retrieval without embeddings: run the
  question through the existing `src/domain/search.ts`, take the top 30 rows
  plus their events, and send them as context. No vector store is needed at
  this size.

#### Privacy rules (Clarity's promise is "your data never leaves your device")

- Layer 2 is **off by default** and has its own switch in Settings → AI →
  Recommendations. Layer 1 stays on device and is on by default.
- **"Include to-do titles"** and **"Include notes and reflections"** are
  separate toggles, both off. With them off, only numbers, tag names and
  project names are sent.
- A **"See what will be sent"** sheet shows the exact JSON before the first
  call and from a link under every coach answer.
- **"Forget what Clarity has learned"** clears `taskEvents`,
  `insightFeedback` and `aiNotes`.

### UI

| Surface | What appears |
|---|---|
| **Home → "For you" card** (Overview deck) | The top 1–3 ranked insights. Each has its action button, "Not useful" (dismiss), "Later" (snooze 3 days) and a basis line. It folds away when there is nothing, like the deck does on a quiet day |
| **Today header** | A chip such as "Heavy day · 5h 20m planned" that opens the overcommit sheet |
| **Quick Entry** | A dim hint beside the estimate: "#writing usually takes 50m" |
| **Planner, Unscheduled drawer** | A ghost block at the suggested slot. Tap to accept, or drag it anywhere |
| **Finish Day** | "For tomorrow": postponed to-dos and a suggestion to carry over fewer |
| **Weekly Review** | Stats (active days so far, planned vs done), the correlation cards, and "Coach me" (LLM) |
| **Settings → AI → Recommendations** | Layer 1 on/off, Layer 2 on/off, the two include toggles, "See what will be sent", "Forget learning" |

Wording: borrow StoryPad's varied-copy idea. Give each kind 3–5 phrasings
and pick one by a hash of the day, so the same advice doesn't read the same
way every morning.

## Phases

One change set per phase, as before.

### Phase 1: the foundation and four detectors
- Schema v13 (`taskEvents`, `insightFeedback`, `aiNotes`), event writes inside
  mutations, pruning, backup/import, fixture test.
- `src/domain/insights/`: `stats.ts`, `estimate.ts`, `overcommit.ts`,
  `stale.ts`, `repeatDetect.ts`, `rank.ts`.
- The Home "For you" card with actions and feedback; the Today overcommit chip.
- Settings → AI → Recommendations (the Layer 1 switch, Forget learning).
- Unit tests for each detector: below the minimum → `[]`, stale → `[]`,
  a clear pattern → one insight with the right numbers, and ranking with
  dismissals.

### Phase 2: timing
- `postpone.ts` (now that events exist), `slot.ts` (with `analyzeEnergy` and
  sprints), `habitRisk.ts`, `throwback.ts`.
- Planner ghost blocks; Quick Entry estimate hint; habit risk alerts only on
  risky days (calendar alerts, the same path as `src/app/taskAlerts.ts`).
- E2E: seed a month of history, check the card, accept an action, check undo.

### Phase 3: the coach (LLM)
- `src/app/coach.ts`: snapshot builder, prompt, JSON validation, cache.
- Weekly Review "Coach me"; Planner "Suggest a plan" (#12); the privacy sheet.
- `target.ts` and `sleep.ts` detectors; the optional Finish Day mood emoji.
- Unit tests: the snapshot excludes titles and notes when the toggles are off;
  the validator rejects bad JSON; the cache hit and stale hash.

### Phase 4: ask your history
- Quick Find → "Ask": local search → context → LLM answer with links to the
  rows it used.

## Phase 1 as built

You confirmed the plan and asked for Phase 1. Decisions taken with the
recommended defaults: the event log is on, at most 3 suggestions show, and
nothing leaves the device (Layer 2 starts in Phase 3).

### Data (schema v13)

- `taskEvents`, `insightFeedback` and `aiNotes`, as designed above. No
  backfill: the log starts at the upgrade.
- **Logging is automatic.** `applyOps` diffs every task op's before and after
  image (`diffTaskEvents` in `src/domain/insights/events.ts`) and appends the
  events as ops in the same transaction. No mutation had to change, and code
  added later logs without remembering to.
- What counts: created, scheduled, rescheduled, unscheduled (to no date or
  Someday), completed, canceled, reopened, trashed, restored, stage. A date
  change on a finished to-do is not logged: completing a repeat occurrence is
  not postponing.
- **Undo** (`src/db/undo.ts`) removes an action's events only if it actually
  restored the to-do they describe, and never counts them, so "Undid…" and
  "Undid part of…" toasts are unchanged.
- Pruned after 365 days on start-up; backed up and restored with everything
  else; older backups without the tables import fine.

### Detectors (`src/domain/insights/`)

| File | Rule | Minimum | Recency / fallback |
|---|---|---|---|
| `estimate.ts` | Median of tracked ÷ estimated per tag and project; quiet inside 0.8–1.25×; ratios past 0.1–10× are dropped as forgotten timers | 5 finished, tracked to-dos | 90 days; else the latest 5 within 180 days; else nothing |
| `overcommit.ts` | Today's planned minutes (estimate, else block length, open and done today) against the median finished on past same weekdays; speaks at > 1.25× and 45 min over. Moves the least important first (Eisenhower, then bottom of Today), never an MIT, a due to-do or a timed block | 4 of the last 8 same weekdays | else 8 active days in the last 28; else nothing |
| `stale.ts` | Open, untouched for 60 days; not Someday, not a repeat, not waiting for a future date, not due ahead | 3 to-dos | — |
| `repeatDetect.ts` | Same normalised title (dates, numbers and punctuation stripped) finished at gaps within 25% of their median; mapped to daily / weekly / fortnightly / monthly / quarterly / yearly, else "every N days after completion" | 3 completions | Silent once two beats are missed |
| `rank.ts` | `confidence × impact × kindWeight`; top 3. Same advice hidden 7 days after acting, 30 after "Not useful", 3 after "Later". `kindWeight = (accepted + 1) / (dismissed + 1)` over the last 20 answers, bounded 0.2–1.5 | — | — |

Every insight carries a `basis` line ("Based on your last 5 Mondays") and the
ids of the to-dos behind it.

### UI

<img src="for-you.png" alt="The For you card on Home: a heavy day, a chore that looks like a routine, and to-dos that have gone quiet" width="320">

- **Home → For you** (`forYou` Home item, under the widgets on Tasks; can be
  moved or hidden like any other). Up to three suggestions, each with its
  action, **Later** and **Not useful**. Absent when there is nothing to say.
- A saved Home layout from before this version gets the card right under
  the widgets, not under the Trash: `normalizeLayout` now slots an item it
  doesn't know in after the item it follows by default.
- **Today**: a heavy-day chip under the plan strip, with **Lighten** and ×.
- **Quiet to-dos** sheet: Keep (counts as touched), Someday, Trash, or move
  all to Someday.
- Actions run as one undoable action with the "accepted" answer inside it, so
  Undo in the toast also brings the advice back.
- **Settings → AI → Recommendations**: the on/off switch, what it does, and
  **Forget what Clarity has learned** (clears the log, the answers and AI notes).

### Tests

- `tests/unit/insights.test.ts`: the event diff, helpers, and each detector
  below its minimum, inside the "already fine" band, on stale data, on its
  fallback, and on a clear pattern with exact wording and actions; ranking,
  hiding and weighting.
- `tests/unit/insightMutations.test.ts`: logging through real mutations,
  undo with and without a conflicting edit, pruning, forgetting, the v13
  backup round-trip and older backups, and each action.
- `tests/unit/homeLayout.test.ts`: where a new item lands in an older layout.
- `tests/e2e/insights.spec.ts`: history injected into IndexedDB; lighten a
  heavy day, undo, review quiet to-dos; the Today chip; Later / Not useful;
  forget; the switch.

## Phase 2 as built

Timing: when to remind, when to schedule, and what to look back on. All on the
device, all behind the same Recommendations switch.

### Detectors

| File | Rule | Minimum | Recency |
|---|---|---|---|
| `postpone.ts` | Open to-do moved to a *later* day (from the event log; pulling it earlier doesn't count). Action: park it in Someday, undoable | 3 postponements | Within 60 days, the latest within 14 |
| `habitRisk.ts` | Per weekday over the last 6 weeks since the habit began: a weekday missed at least half the time while the other days are kept at least 70%. One or two such weekdays at most (missed most days is a different problem) | 4 of that weekday, 8 others | Last 6 weeks |
| `throwback.ts` | What you finished, your Daily Target, the first line of your Daily Note and belief evidence a year ago today, else a month ago. Skipped when the date has no twin (Feb 29, the 31st) | Something must exist | — |
| `slot.ts` | The two-hour window holding the most finishes of a tag (plus focus sprints on those to-dos, which say when the work happened), if it holds at least 35% of them; ties go to the window whose first hour has the work. Else all your to-dos; else your energy peak (`analyzeEnergy`) | 8 per tag, 12 overall | 90 days |
| `estimate.ts` → `typicalMinutesForTags` | Median tracked time of finished to-dos with the tag | 5 | 90 days |

### Where it shows

- **For you** gains three kinds: *“Call the bank” keeps moving* (Park in
  Someday), *“Meditate” slips on Saturdays* (Add the reminder), and *A year
  ago today* (no button; just a look back, ranked below any advice).
- **Habit reminders** are a weekly recurring Calendar event on only the risky
  weekdays, at the time you usually tick the habit (to the quarter hour),
  with an alert at its start. It goes through the share sheet like to-do
  alerts (`habitReminderCalendar` in `src/domain/icsWrite.ts`).
- **Planner → Unscheduled**: a to-do with a known window gets a purple time
  button (e.g. *9 AM*) at the first free quarter hour that fits it, not
  before now on today. One tap schedules it (undoable); the button's label says why.
  The plan called for a ghost block on the grid; a button in the drawer
  does the same job without adding a new kind of block to the drag code.
- **Quick Entry**: with a tag chosen or typed (`#writing`) and no estimate,
  *#writing usually takes about 50m · Use*. Use sets the estimate (a chip you
  can tap away); a typed `~45m` still wins.

### Changed from phase 1

- Event timestamps are now strictly increasing, so the log has one order even
  when several writes land in the same millisecond. A phase 1 test that read
  events back in order failed about one run in five because of this.

### Tests

- `tests/unit/insightsPhase2.test.ts`: each detector below its minimum, on old
  data, on a clear pattern with exact wording and actions; the habit ICS; the
  slot window, its fallbacks and free-spot search; the Quick Entry median;
  all of them through `detectAll`.
- `tests/unit/insightMutations.test.ts`: Park in Someday and its undo.
- `tests/e2e/insightsPhase2.spec.ts`: postponing (accept, undo), a year ago
  and a habit reminder download, a Planner suggestion scheduling a to-do,
  and the Quick Entry hint saving an estimate.

## Phase 3 as built

The coach: Layer 2, opt-in. You confirmed the privacy defaults: numbers only,
with to-do titles and notes each behind their own switch, both off.

### Two more detectors

| File | Rule | Minimum |
|---|---|---|
| `target.ts` | Hit rate of Daily Targets linked to a to-do against unlinked ones (hit 1, partial ½, missed 0), last 60 days. Speaks only when linking wins by 20+ points; silent on a day whose target is already linked | 10 judged, 4 in each group |
| `sleep.ts` | Each night (by the day you woke) against to-dos finished that day: Spearman's rank correlation ≥ 0.3, and nights under 7h (the Health card's line) average 20%+ fewer. Always worded as a correlation | 14 nights, 5 of each kind |

### The coach (`src/domain/insights/coach.ts`, `src/app/coach.ts`)

- **What is sent** (`buildWeekSnapshot`): the last 7 days as numbers.
  - Totals, per weekday planned against done minutes, top tags with their
    estimate ratio, Daily Target outcomes, sprints, the energy pattern,
    sleep, Finish Day impact, and the For you insights.
  - Insights whose wording names a to-do or habit (postpone, repeat,
    throwback, habit risk) are left out unless titles are on.
  - Titles add finished and overdue to-do titles. Notes add target
    reflections, Finish Day notes and Daily Notes.
- **Day plan** (`buildDaySnapshot`): today's untimed to-dos as aliases (`t1`, `t2`, …)
  with minutes, Most Important, due today and tag names; titles only when
  allowed. The alias map stays on the device.
- **Replies are checked, not trusted.**
  - `parseCoachReply` digs the JSON out of fences and chatter and needs a
    recap and 1–3 changes; otherwise the raw text is shown.
  - `parsePlanReply` keeps only blocks for known to-dos, once each, after now,
    before midnight, and clear of fixed blocks and of each other. It drops
    the rest rather than fixing them.
- **Cached** in `aiNotes` under `weekly:<ISO week>` with a hash of what was
  sent: reopening shows the answer without asking again, and says *your week
  has changed since* when the data no longer matches.
- **Providers**: through your OpenRouter or Gemini key, the answer appears in
  the app. With the Claude app (no key), the same summary is copied and Claude
  opens with it; nothing is sent until you send it there.

### Where it shows

- **Settings → AI → Recommendations**: *AI coach* (off), then *Include to-do
  titles* (off), *Include notes and reflections* (off) and *See what will be
  sent*, which shows the exact JSON.
- **Weekly Review**: a new step, *Hear from your coach*: a recap, wins, a
  pattern and up to three things to try; *What's sent?* opens the same preview.
  With the coach off, one line points to the setting.
- **Planner**: a *Plan* button. The proposed timetable opens in a sheet to look
  over; *Put it on the clock* applies it as one undoable action.

### Left out

- The **Finish Day mood emoji** (planned as optional). It needs a new field and
  a new detector to be worth anything, and the coach doesn't need it. It can
  come later with a mood detector.

### Tests

- `tests/unit/coach.test.ts`: both detectors at and below their bars; the
  snapshot without titles or notes (checked by searching the JSON for them),
  and with each switch on; aliases in the day plan; reply parsing with
  fences, chatter and junk; every plan rule; the cache and the stale hash; a
  plan applied and undone (with `fetch` stubbed, and a check that no title
  reaches it).
- `tests/e2e/coach.spec.ts`: off by default; turn on, preview, ask in Weekly
  Review, reload to the cached answer with no second request; Planner plan
  applied. Gemini is stubbed and every request body checked for titles.

## Phase 4 as built

Ask your history, in Quick Find. Retrieval without embeddings, as planned: at a
few thousand rows, words and dates find the right to-dos, on the device.

### How it works (`src/domain/insights/ask.ts`, `src/app/ask.ts`)

- **When it appears**: a query ending in "?" or of four words or more gets an
  *Ask your history* row above the search results; a short query stays plain
  search. With the coach off, the row points to the setting instead.
- **Finding the rows**:
  - The question's words lose stop words and month names, and are lightly
    stemmed.
  - A to-do scores 3 for a word in its title, 2 in its tags, project or area,
    and 1 in its notes. The top 25 are kept, most relevant then most recent.
  - Dates the question names ("yesterday", "last week", "this month", "the
    last 10 days", "in November") narrow the rows to to-dos created, worked
    on, scheduled or finished then.
  - A question that is only about a time ("what did I get done last week?")
    brings everything from then.
- **What is sent**, only on pressing **Ask**, and the row says how many items
  and to which provider first (with a Preview of the exact JSON):
  - Each matching to-do under a ref (`r1`, `r2`…) with its title, status,
    created, finished, scheduled and due dates, project or area, tags,
    estimate, tracked minutes, the days it was worked on, and how often it was
    postponed.
  - Its notes, and matching Daily Notes (`n1`…), only with *Include notes*
    on. Nothing else is sent.
  - Titles only with *Include to-do titles* on, as everywhere else. Without
    them the rows still answer "when" and "how long", because they were picked
    on the device for matching the question. The model cites refs, and the
    links show the titles, filled in locally. The row says *(no titles)* when
    that is the case.
- **The answer must cite.** The prompt asks for `[r3]`-style refs and says to
  admit when the rows don't answer. `parseAnswer` turns refs into links to the
  to-do (or Daily Note), drops refs that were never sent, and closes the gap
  they leave. A link can only ever point at a row that was asked about.
- With the Claude app, the question and rows are copied and Claude opens.

### Tests

- `tests/unit/ask.test.ts`: keywords and stemming; every date phrase; what
  counts as a question; ranking (title over project over notes); time-only
  questions; what each row carries, with and without notes; the prompt; citation
  parsing with unknown refs; and the whole path with `fetch` stubbed, checking
  that non-matching to-dos and notes never leave.
- `tests/e2e/ask.spec.ts`: the setup row with the coach off and no row for a
  plain search; with Gemini stubbed: the scope line, the preview, the answer, the
  request body, and the citation opening the to-do's project.

## Decisions to confirm

These change the plan. Phase 1 went ahead with the recommended answers; the
rest still need a decision before Phase 3:

1. **The event log.** It is the only way to learn postponing patterns. It
   adds a small table and a write per change. Recommended: yes.
2. **Is Layer 2 allowed to send to-do titles at all**, even behind a toggle?
   Recommended: yes behind a toggle that is off by default; numbers-only
   otherwise.
3. **How many recommendations a day.** Recommended: at most 3, and each key at
   most once a week.
4. **Mood capture.** A one-tap emoji at Finish Day gives the engine
   something new to correlate. Recommended: optional, Phase 3.
5. **Default LLM.** Keep the current choice (the Claude hand-off by default,
   with OpenRouter/Gemini via your own key).

## What not to do

- Don't send whole tables to an LLM and ask it to "find patterns". It is
  slow, costs money on every open, and the answer changes each time. The
  numbers come from Layer 1; the LLM only explains and prioritises them.
- Don't add an ML library or embeddings for this. The data is a few thousand
  rows; medians and counts do the job, keep the bundle small and work offline.
- Don't nag. StoryPad schedules a memory notification only on days that have
  memories. Do the same: no insight beats a weak one.
