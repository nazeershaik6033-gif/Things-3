import { createSignal } from 'solid-js';
import { db } from '../db/db';
import { applyOps, getSetting, setSetting, setTaskTimes } from '../db/mutations';
import type { AiNote } from '../db/models';
import { aiChat, digestReady, openInClaude, providerLabel } from '../net/ai';
import { aiConfig } from './settings';
import { undoable } from './undo';
import { showToast } from './focusState';
import { currentDate } from './currentDate';
import { weekKey } from '../domain/workflow';
import { addDays, todayStr } from '../domain/dates';
import { recommendations } from '../domain/insights/rank';
import { minuteOfDay } from '../domain/timeline';
import {
  buildDaySnapshot, buildWeekSnapshot, dayPlanMessages, dayPlanPrompt, hashText, parseCoachReply, parsePlanReply,
  weeklyCoachMessages, weeklyCoachPrompt, type CoachPrivacy, type CoachReply, type DaySnapshot, type PlannedBlock,
  type WeekSnapshot,
} from '../domain/insights/coach';

/** The AI coach, the opt-in half of the insights engine. Off by default; when
 *  on, it sends numbers only unless titles and notes are switched on too.
 *  Answers are cached in `aiNotes`, so a week is asked about once. */

export interface CoachSettings extends CoachPrivacy {
  enabled: boolean;
}

export const DEFAULT_COACH: CoachSettings = { enabled: false, titles: false, notes: false };

const [coach, setCoachSignal] = createSignal<CoachSettings>(DEFAULT_COACH);
export { coach };

export async function startCoach(): Promise<void> {
  setCoachSignal({ ...DEFAULT_COACH, ...(await getSetting<Partial<CoachSettings>>('coach', DEFAULT_COACH)) });
}

export async function updateCoach(patch: Partial<CoachSettings>): Promise<void> {
  const next = { ...coach(), ...patch };
  setCoachSignal(next);
  await setSetting('coach', next);
}

/** Whether answers can appear inside the app (an OpenRouter or Gemini key), as
 *  opposed to the keyless hand-off to the Claude app. */
export function coachInApp(): boolean {
  return digestReady(aiConfig());
}

// ---------------------------------------------------------------- week --

export async function weekSnapshot(today = currentDate()): Promise<WeekSnapshot> {
  const since = addDays(today, -60);
  const [tasks, sprints, tags, projects, targets, energyLogs, healthDays, dayReviews, dayNotes, feedback, events, habits, habitLogs, evidence] =
    await Promise.all([
      db.tasks.toArray(), db.sprints.toArray(), db.tags.toArray(), db.projects.toArray(), db.dailyTargets.toArray(),
      db.energyLogs.toArray(), db.healthDays.toArray(), db.dayReviews.toArray(), db.dayNotes.toArray(),
      db.insightFeedback.toArray(), db.taskEvents.where('at').above(Date.now() - 61 * 86_400_000).toArray(),
      db.routineItems.toArray(), db.routineLogs.toArray(), db.beliefEvidence.toArray(),
    ]);
  const insights = recommendations(
    { tasks, sprints, tags, projects, events, habits, habitLogs, targets, dayNotes, evidence, healthDays },
    feedback, today, Date.now(),
  );
  return buildWeekSnapshot(
    { tasks, sprints, tags, targets, energyLogs: energyLogs.filter((l) => l.date >= since), healthDays, dayReviews, dayNotes, insights },
    today, coach(),
  );
}

export const weeklyKey = (today = currentDate()) => `weekly:${weekKey(today)}`;

export interface WeeklyResult {
  note: AiNote;
  reply: CoachReply | null;
  /** The data has changed since this answer was written. */
  stale: boolean;
}

/** The cached answer for this week, if any, and whether it is out of date. */
export async function cachedWeekly(today = currentDate()): Promise<WeeklyResult | null> {
  const note = await db.aiNotes.get(weeklyKey(today));
  if (!note) return null;
  const hash = hashText(JSON.stringify(await weekSnapshot(today)));
  return { note, reply: parseCoachReply(note.text), stale: hash !== note.inputHash };
}

/** Ask for this week's coaching (or hand it to the Claude app). */
export async function runWeeklyCoach(onStatus?: (s: string) => void): Promise<WeeklyResult | null> {
  const today = currentDate();
  const snapshot = await weekSnapshot(today);
  if (!coachInApp()) {
    await openInClaude(weeklyCoachPrompt(snapshot));
    showToast('Summary copied — opening Claude');
    return null;
  }
  const text = await aiChat(aiConfig(), weeklyCoachMessages(snapshot), 900, onStatus);
  const note: AiNote = {
    key: weeklyKey(today),
    inputHash: hashText(JSON.stringify(snapshot)),
    text,
    provider: providerLabel(aiConfig()),
    createdAt: Date.now(),
  };
  const before = (await db.aiNotes.get(note.key)) ?? null;
  await applyOps([{ table: 'aiNotes', key: note.key, before, after: note }]);
  return { note, reply: parseCoachReply(text), stale: false };
}

// ----------------------------------------------------------------- day --

export async function daySnapshot(today = currentDate()): Promise<{ snapshot: DaySnapshot; ids: Map<string, string> }> {
  const [tasks, events, sprints, tags, energyLogs] = await Promise.all([
    db.tasks.toArray(), db.calendarEvents.toArray(), db.sprints.toArray(), db.tags.toArray(), db.energyLogs.toArray(),
  ]);
  return buildDaySnapshot(
    { tasks, events, sprints, tags, energyLogs, today, nowMin: today === todayStr() ? minuteOfDay(Date.now(), today) : 0 },
    coach(),
  );
}

export interface DayPlan {
  blocks: PlannedBlock[];
  note: string;
}

/** Ask for a plan for today. In-app only returns something to apply; the hand-off opens Claude. */
export async function suggestDayPlan(onStatus?: (s: string) => void): Promise<DayPlan | 'empty' | 'handoff' | 'unusable'> {
  const { snapshot, ids } = await daySnapshot();
  if (snapshot.todos.length === 0) return 'empty';
  if (!coachInApp()) {
    await openInClaude(dayPlanPrompt(snapshot));
    showToast('Your day copied — opening Claude');
    return 'handoff';
  }
  const text = await aiChat(aiConfig(), dayPlanMessages(snapshot), 900, onStatus);
  return parsePlanReply(text, snapshot, ids) ?? 'unusable';
}

/** Put a plan on the clock as one undoable action. */
export async function applyDayPlan(plan: DayPlan): Promise<void> {
  await undoable('Plan the day', () => setTaskTimes(plan.blocks.map((b) => ({ id: b.taskId, date: b.date, startTime: b.startTime, durationMin: b.durationMin }))),
    `Planned ${plan.blocks.length} to-do${plan.blocks.length === 1 ? '' : 's'}`);
}
