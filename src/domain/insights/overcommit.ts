import type { DateStr, EMQuadrant, Task } from '../../db/models';
import { addDays, dateStrOf, weekdayName } from '../dates';
import { inToday, todaySortKey } from '../smartLists';
import { clamp, formatMinutes, median, sampleConfidence, variant } from './common';
import type { Insight } from './types';

/** Overcommitment: today's planned work against how much estimated work you
 *  actually finish on this weekday. Planned and done are measured the same
 *  way (estimates, or block lengths), so the two compare fairly. */

/** Past same weekdays looked at, and how many must have finished work. */
export const OC_WEEKS = 8;
export const OC_MIN_SAME_WEEKDAY = 4;
/** Fallback: any active day in this window, at least this many. */
export const OC_FALLBACK_DAYS = 28;
export const OC_MIN_ACTIVE_DAYS = 8;
/** Speak up only when the plan is clearly over: by a quarter and 45 minutes. */
export const OC_RATIO = 1.25;
export const OC_MIN_EXCESS = 45;

/** The planned size of a to-do, or 0 when it has none. */
export function plannedMinutes(t: Task): number {
  return t.timeEstimateMin ?? t.durationMin ?? 0;
}

/** Estimated minutes of work finished on each day, from completed to-dos. */
export function doneMinutesByDay(tasks: Task[]): Map<DateStr, number> {
  const out = new Map<DateStr, number>();
  for (const t of tasks) {
    if (t.status !== 'completed' || t.trashedAt !== null || !t.completedAt) continue;
    const m = plannedMinutes(t);
    if (m <= 0) continue;
    const d = dateStrOf(t.completedAt);
    out.set(d, (out.get(d) ?? 0) + m);
  }
  return out;
}

/** What you usually finish on a day like `today`, or null without enough
 *  history (StoryPad's rule: no answer beats a guess). */
export function typicalDoneMinutes(
  done: Map<DateStr, number>, today: DateStr,
): { minutes: number; n: number; basis: string } | null {
  const same: number[] = [];
  for (let k = 1; k <= OC_WEEKS; k++) {
    const m = done.get(addDays(today, -7 * k));
    if (m) same.push(m);
  }
  if (same.length >= OC_MIN_SAME_WEEKDAY) {
    return { minutes: median(same)!, n: same.length, basis: `Based on your last ${same.length} ${weekdayName(today)}s` };
  }
  const any: number[] = [];
  for (let k = 1; k <= OC_FALLBACK_DAYS; k++) {
    const m = done.get(addDays(today, -k));
    if (m) any.push(m);
  }
  if (any.length >= OC_MIN_ACTIVE_DAYS) {
    return { minutes: median(any)!, n: any.length, basis: `Based on your last ${any.length} active days` };
  }
  return null;
}

/** Least important first: what to move when the day is too full. */
const QUADRANT_RANK: Record<EMQuadrant, number> = { eliminate: 0, delegate: 1, schedule: 2, do: 4 };

function movable(t: Task, today: DateStr): boolean {
  return plannedMinutes(t) > 0
    && t.mitDate !== today // a Most Important to-do stays
    && !(t.deadline !== null && t.deadline <= today) // so does anything due
    && !t.startTime; // and anything given a time on the clock
}

export function overcommitment(args: { tasks: Task[]; today: DateStr }): Insight[] {
  const { tasks, today } = args;
  const typical = typicalDoneMinutes(doneMinutesByDay(tasks), today);
  if (!typical) return [];

  const openToday = tasks.filter((t) => inToday(t, today));
  const doneToday = tasks.filter((t) =>
    t.status === 'completed' && t.trashedAt === null && t.completedAt && dateStrOf(t.completedAt) === today,
  );
  const planned = [...openToday, ...doneToday].reduce((s, t) => s + plannedMinutes(t), 0);
  if (planned <= typical.minutes * OC_RATIO || planned - typical.minutes < OC_MIN_EXCESS) return [];

  // Move the least important, from the bottom of Today, until it fits.
  const candidates = openToday
    .filter((t) => movable(t, today))
    .sort((a, b) => {
      const qa = QUADRANT_RANK[a.priority ?? 'schedule'] ?? 3;
      const qb = QUADRANT_RANK[b.priority ?? 'schedule'] ?? 3;
      if (qa !== qb) return qa - qb;
      return todaySortKey(a) < todaySortKey(b) ? 1 : -1;
    });
  const move: Task[] = [];
  let left = planned;
  for (const t of candidates) {
    if (left <= typical.minutes) break;
    move.push(t);
    left -= plannedMinutes(t);
  }

  const over = planned - typical.minutes;
  return [{
    key: `overcommit:${today}`,
    kind: 'overcommit',
    title: variant(['Today looks heavy', 'More planned than usual', 'A full day ahead'], today),
    body: `You usually finish about ${formatMinutes(typical.minutes)} of planned work on a day like this. Today has ${formatMinutes(planned)}.`,
    basis: typical.basis,
    evidenceIds: openToday.map((t) => t.id),
    confidence: sampleConfidence(typical.n, OC_MIN_SAME_WEEKDAY),
    impact: clamp(over / Math.max(typical.minutes, 60), 0.3, 1),
    action: move.length > 0
      ? { label: `Move ${move.length} to tomorrow`, op: { type: 'moveToTomorrow', taskIds: move.map((t) => t.id) } }
      : null,
  }];
}
