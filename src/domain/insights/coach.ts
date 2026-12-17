import type {
  CalendarEvent, DailyTarget, DateStr, DayNote, DayReview, EnergyLog, HealthDay, Sprint, Tag, Task,
} from '../../db/models';
import { addDays, dateStrOf, weekdayName } from '../dates';
import { analyzeEnergy, isMit, type Chronotype } from '../focus';
import { resolveAll } from '../target';
import { taskTimeByDay, totalSeconds } from '../timeTracking';
import { dayBlocks, parseHHMM, taskDuration, toHHMM } from '../timeline';
import { inToday } from '../smartLists';
import { median } from './common';
import { plannedMinutes, typicalDoneMinutes, doneMinutesByDay } from './overcommit';
import { sleepPairs } from './sleep';
import type { Insight } from './types';
import type { ChatMessage } from '../../net/ai';

/** The AI coach (Layer 2 in docs/storypad-ai-rea.md). Pure: it builds what is
 *  sent, the prompt, and checks what comes back. The LLM never sees the
 *  database, only a short summary; to-do titles and notes are in it only when
 *  you turn them on. */

export interface CoachPrivacy {
  /** To-do, habit and event titles. */
  titles: boolean;
  /** Notes, reflections and Daily Notes. */
  notes: boolean;
}

/** Kinds whose wording contains a to-do or habit title: left out of the
 *  snapshot unless titles are allowed. */
const TITLE_KINDS = new Set(['postpone', 'repeat', 'throwback', 'habitRisk']);

export interface WeekSnapshot {
  period: { from: DateStr; to: DateStr };
  totals: { completed: number; created: number; trackedMin: number; activeDays: string };
  byWeekday: Record<string, { plannedMin: number; doneMin: number; completed: number }>;
  topTags: { name: string; done: number; estimateRatio: number | null }[];
  targets: { hit: number; partial: number; missed: number; unset: number };
  sprints: { done: number; abandoned: number; focusMin: number };
  energy: { pattern: Chronotype; peakHour: number | null };
  sleep: { nights: number; avgMin: number | null; correlationWithDone: number | null };
  dayImpact: { avg: number | null; days: number };
  insights: { kind: string; title: string; body: string }[];
  /** Only with titles on. */
  finishedTitles?: string[];
  openOverdueTitles?: string[];
  /** Only with notes on. */
  reflections?: string[];
}

export interface WeekData {
  tasks: Task[];
  sprints: Sprint[];
  tags: Tag[];
  targets: DailyTarget[];
  energyLogs: EnergyLog[];
  healthDays: HealthDay[];
  dayReviews: DayReview[];
  dayNotes: DayNote[];
  insights: Insight[];
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/** The last 7 days, today included, as a summary of numbers. */
export function buildWeekSnapshot(data: WeekData, today: DateStr, privacy: CoachPrivacy): WeekSnapshot {
  const from = addDays(today, -6);
  const inWeek = (d: DateStr) => d >= from && d <= today;
  const doneTasks = data.tasks.filter((t) =>
    t.status === 'completed' && t.trashedAt === null && t.completedAt && inWeek(dateStrOf(t.completedAt)));
  const created = data.tasks.filter((t) => inWeek(dateStrOf(t.createdAt))).length;

  let trackedSec = 0;
  const active = new Set<DateStr>();
  for (const t of data.tasks) {
    for (const [d, sec] of Object.entries(taskTimeByDay(t, data.sprints))) {
      if (inWeek(d) && sec > 0) { trackedSec += sec; active.add(d); }
    }
  }
  for (const t of doneTasks) active.add(dateStrOf(t.completedAt!));

  const byWeekday: WeekSnapshot['byWeekday'] = {};
  for (let i = 0; i < 7; i++) {
    const d = addDays(from, i);
    const done = doneTasks.filter((t) => dateStrOf(t.completedAt!) === d);
    const planned = data.tasks.filter((t) => t.trashedAt === null && t.status !== 'canceled'
      && (t.startDate === d || (t.completedAt && dateStrOf(t.completedAt) === d)));
    byWeekday[`${weekdayName(d)} ${d}`] = {
      plannedMin: planned.reduce((s, t) => s + plannedMinutes(t), 0),
      doneMin: done.reduce((s, t) => s + plannedMinutes(t), 0),
      completed: done.length,
    };
  }

  const tagName = new Map(data.tags.map((t) => [t.id, t.title]));
  const tagStats = new Map<string, { done: number; ratios: number[] }>();
  for (const t of doneTasks) {
    const spent = totalSeconds(taskTimeByDay(t, data.sprints)) / 60;
    for (const id of t.tagIds) {
      const s = tagStats.get(id) ?? { done: 0, ratios: [] };
      s.done++;
      if (t.timeEstimateMin && spent >= 1) s.ratios.push(spent / t.timeEstimateMin);
      tagStats.set(id, s);
    }
  }
  const topTags = [...tagStats.entries()]
    .filter(([id]) => tagName.has(id))
    .sort((a, b) => b[1].done - a[1].done)
    .slice(0, 6)
    .map(([id, s]) => ({ name: tagName.get(id)!, done: s.done, estimateRatio: s.ratios.length ? round1(median(s.ratios)!) : null }));

  const targets = { hit: 0, partial: 0, missed: 0, unset: 0 };
  const resolved = resolveAll(data.targets, data.tasks);
  for (let i = 0; i < 7; i++) {
    const d = addDays(from, i);
    const t = resolved.find((x) => x.date === d);
    if (!t) targets.unset++;
    else if (t.outcome === 'hit') targets.hit++;
    else if (t.outcome === 'partial') targets.partial++;
    else if (t.outcome === 'missed') targets.missed++;
  }

  const weekSprints = data.sprints.filter((s) => inWeek(s.date));
  const focusMin = weekSprints
    .filter((s) => s.status === 'done' && s.startedAt && s.endedAt)
    .reduce((m, s) => m + (s.endedAt! - s.startedAt!) / 60_000, 0);

  const energy = analyzeEnergy(data.energyLogs.filter((l) => l.date >= addDays(today, -27)));
  const pairs = sleepPairs(data.healthDays, data.tasks, addDays(today, 1));
  const weekNights = data.healthDays.filter((d) => d.sleep && inWeek(d.date));
  const reviews = data.dayReviews.filter((r) => inWeek(r.date) && r.impact !== null);

  const snap: WeekSnapshot = {
    period: { from, to: today },
    totals: { completed: doneTasks.length, created, trackedMin: Math.round(trackedSec / 60), activeDays: `${active.size} of 7` },
    byWeekday,
    topTags,
    targets,
    sprints: { done: weekSprints.filter((s) => s.status === 'done').length, abandoned: weekSprints.filter((s) => s.status === 'abandoned').length, focusMin: Math.round(focusMin) },
    energy: { pattern: energy.kind, peakHour: energy.peakHour },
    sleep: {
      nights: weekNights.length,
      avgMin: weekNights.length ? Math.round(weekNights.reduce((s, d) => s + d.sleep!.asleepMin, 0) / weekNights.length) : null,
      correlationWithDone: pairs.r === null || pairs.nights.length < 10 ? null : round1(pairs.r),
    },
    dayImpact: { avg: reviews.length ? round1(reviews.reduce((s, r) => s + r.impact!, 0) / reviews.length) : null, days: reviews.length },
    insights: data.insights
      .filter((i) => privacy.titles || !TITLE_KINDS.has(i.kind))
      .map((i) => ({ kind: i.kind, title: i.title, body: i.body })),
  };
  if (privacy.titles) {
    snap.finishedTitles = doneTasks.map((t) => t.title).filter(Boolean).slice(0, 40);
    snap.openOverdueTitles = data.tasks
      .filter((t) => t.status === 'open' && t.trashedAt === null && t.deadline !== null && t.deadline < today)
      .map((t) => t.title).filter(Boolean).slice(0, 20);
  }
  if (privacy.notes) {
    const out: string[] = [];
    for (const t of resolved) if (inWeek(t.date) && t.reflection.trim()) out.push(`Target ${t.date}: ${t.reflection.trim()}`);
    for (const r of data.dayReviews) if (inWeek(r.date) && r.note.trim()) out.push(`Day ${r.date}: ${r.note.trim()}`);
    for (const n of data.dayNotes) if (inWeek(n.key) && n.text.trim()) out.push(`Note ${n.key}: ${n.text.trim().slice(0, 400)}`);
    snap.reflections = out.slice(0, 20);
  }
  return snap;
}

export const COACH_SYSTEM =
  'You are a calm, practical productivity coach inside a to-do app. Use only the numbers and text given; never invent data. '
  + 'When two things move together, say they correlate, never that one causes the other. Be warm and brief. '
  + 'Reply with JSON only, no prose around it: {"recap": string, "wins": string[], "pattern": string, '
  + '"changes": [{"text": string}]}. At most 3 wins and exactly 1–3 changes, each small and concrete enough to try next week.';

export function weeklyCoachMessages(snapshot: WeekSnapshot): ChatMessage[] {
  return [
    { role: 'system', content: COACH_SYSTEM },
    { role: 'user', content: `My last 7 days, as a summary:\n${JSON.stringify(snapshot)}` },
  ];
}

/** The same request as one block of text, for the keyless Claude hand-off. */
export function weeklyCoachPrompt(snapshot: WeekSnapshot): string {
  return 'You are my calm, practical productivity coach. Here is a summary of my last 7 days from my to-do app. '
    + 'Using only these numbers, give me: a two-sentence recap, up to 3 wins, the one pattern worth noticing '
    + '(correlations are not causes), and 1–3 small, concrete changes to try next week.\n\n'
    + JSON.stringify(snapshot);
}

export interface CoachReply {
  recap: string;
  wins: string[];
  pattern: string;
  changes: { text: string }[];
}

/** Pull the JSON object out of a model's answer (code fences and chatter
 *  happen, especially on free models) and check its shape. Null when it
 *  isn't usable; the caller then shows the raw text. */
export function parseCoachReply(text: string): CoachReply | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let j: unknown;
  try {
    j = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const o = j as Partial<Record<keyof CoachReply, unknown>>;
  const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
  const recap = str(o.recap);
  const pattern = str(o.pattern);
  const wins = Array.isArray(o.wins) ? o.wins.map(str).filter(Boolean).slice(0, 3) : [];
  const changes = Array.isArray(o.changes)
    ? o.changes.map((c) => str(typeof c === 'string' ? c : (c as { text?: unknown })?.text)).filter(Boolean).slice(0, 3).map((text) => ({ text }))
    : [];
  if (!recap || changes.length === 0) return null;
  return { recap, wins, pattern, changes };
}

// ------------------------------------------------------------ day plan --

export interface DaySnapshot {
  date: DateStr;
  nowTime: string | null;
  /** What usually gets finished on a day like this, in planned minutes. */
  usualDoneMin: number | null;
  energy: { pattern: Chronotype; peakHour: number | null };
  /** Already on the clock: events, sprints and timed to-dos. Titles only with titles on. */
  fixed: { start: string; end: string; what: string }[];
  /** To place. `id` is a short alias (t1, t2, …); titles only with titles on. */
  todos: { id: string; title?: string; minutes: number; mostImportant: boolean; dueToday: boolean; tags: string[] }[];
}

export interface DayPlanInput {
  tasks: Task[];
  events: CalendarEvent[];
  sprints: Sprint[];
  tags: Tag[];
  energyLogs: EnergyLog[];
  today: DateStr;
  nowMin: number;
}

/** Today's open, untimed to-dos and what is already fixed, with aliases so the
 *  model can name to-dos without seeing their titles. Returns the alias map
 *  alongside, which never leaves the device. */
export function buildDaySnapshot(input: DayPlanInput, privacy: CoachPrivacy): { snapshot: DaySnapshot; ids: Map<string, string> } {
  const { today } = input;
  const tagName = new Map(input.tags.map((t) => [t.id, t.title]));
  const fixed = dayBlocks(today, input.tasks, input.events, input.sprints)
    .filter((b) => !b.done && b.endMin > input.nowMin)
    .map((b) => ({ start: toHHMM(b.startMin), end: toHHMM(b.endMin), what: privacy.titles ? b.title || b.kind : b.kind === 'task' ? 'a to-do' : b.kind === 'event' ? 'an event' : 'a focus sprint' }));
  const ids = new Map<string, string>();
  const todos = input.tasks
    .filter((t) => inToday(t, today) && parseHHMM(t.startTime) === null)
    .slice(0, 25)
    .map((t, i) => {
      const alias = `t${i + 1}`;
      ids.set(alias, t.id);
      return {
        id: alias,
        ...(privacy.titles ? { title: t.title || 'Untitled' } : {}),
        minutes: taskDuration(t),
        mostImportant: isMit(t, today),
        dueToday: t.deadline !== null && t.deadline <= today,
        tags: t.tagIds.map((id) => tagName.get(id)).filter((x): x is string => !!x),
      };
    });
  const usual = typicalDoneMinutes(doneMinutesByDay(input.tasks), today);
  const energy = analyzeEnergy(input.energyLogs.filter((l) => l.date >= addDays(today, -27)));
  return {
    snapshot: {
      date: today,
      nowTime: toHHMM(Math.ceil(input.nowMin / 15) * 15),
      usualDoneMin: usual ? Math.round(usual.minutes) : null,
      energy: { pattern: energy.kind, peakHour: energy.peakHour },
      fixed,
      todos,
    },
    ids,
  };
}

export const PLAN_SYSTEM =
  'You plan a single day for someone, inside their to-do app. Place to-dos on the clock between nowTime and 22:00, '
  + 'never overlapping the fixed blocks or each other, each for its given minutes, with short gaps. Put mostImportant and '
  + 'dueToday to-dos first and in the energy peak if there is one. If the to-dos add up to much more than usualDoneMin, '
  + 'leave the least important ones out rather than overfilling. Reply with JSON only: '
  + '{"blocks": [{"id": string, "start": "HH:MM"}], "note": string} where note is one sentence on the reasoning.';

export function dayPlanMessages(snapshot: DaySnapshot): ChatMessage[] {
  return [
    { role: 'system', content: PLAN_SYSTEM },
    { role: 'user', content: JSON.stringify(snapshot) },
  ];
}

export function dayPlanPrompt(snapshot: DaySnapshot): string {
  return 'Plan the rest of my day. Place each to-do on the clock from nowTime, around the fixed blocks, most important and due '
    + 'first, in my energy peak if I have one, and leave things out if it is more than I usually finish (usualDoneMin). '
    + 'Give me a simple timetable and one sentence on why.\n\n' + JSON.stringify(snapshot);
}

export interface PlannedBlock {
  taskId: string;
  date: DateStr;
  startTime: string;
  durationMin: number;
}

/** Check a proposed plan against what was asked: known to-dos only, each once,
 *  on today, after now, before midnight, and clear of the fixed blocks and of
 *  each other. Anything that breaks a rule is dropped, not "fixed". */
export function parsePlanReply(
  text: string, snapshot: DaySnapshot, ids: Map<string, string>,
): { blocks: PlannedBlock[]; note: string } | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let j: { blocks?: unknown; note?: unknown };
  try {
    j = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(j.blocks)) return null;
  const lengths = new Map(snapshot.todos.map((t) => [t.id, t.minutes]));
  const busy = snapshot.fixed.map((f) => [parseHHMM(f.start)!, parseHHMM(f.end)!] as const);
  const notBefore = snapshot.nowTime ? parseHHMM(snapshot.nowTime)! : 0;
  const used = new Set<string>();
  const taken: (readonly [number, number])[] = [...busy];
  const blocks: PlannedBlock[] = [];
  for (const b of j.blocks as { id?: unknown; start?: unknown }[]) {
    const alias = typeof b?.id === 'string' ? b.id : '';
    const taskId = ids.get(alias);
    const s = typeof b?.start === 'string' ? parseHHMM(b.start) : null;
    if (!taskId || s === null || used.has(alias)) continue;
    const len = lengths.get(alias)!;
    if (s < notBefore || s + len > 24 * 60) continue;
    if (taken.some(([a, z]) => s < z && a < s + len)) continue;
    used.add(alias);
    taken.push([s, s + len]);
    blocks.push({ taskId, date: snapshot.date, startTime: toHHMM(s), durationMin: len });
  }
  if (blocks.length === 0) return null;
  blocks.sort((a, b) => (a.startTime < b.startTime ? -1 : 1));
  return { blocks, note: typeof j.note === 'string' ? j.note.trim() : '' };
}

/** A short stable hash of what was sent, so a cached answer knows it is stale. */
export function hashText(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
