import type { DateStr, Task, TaskEvent } from '../../db/models';
import { addDays, dateStrOf, dayOfMonth, monthName } from '../dates';
import { clamp, variant } from './common';
import { isPostpone } from './events';
import type { Insight } from './types';

/** Chronic postponing: a to-do that keeps being pushed to a later day. The
 *  event log (schema v13) is what makes this visible at all. */

/** Postponements that make a pattern. */
export const POSTPONE_MIN = 3;
/** Only postponements this recent count. */
export const POSTPONE_WINDOW_DAYS = 60;
/** And the latest must be this recent: a to-do pushed often last month but
 *  left alone since isn't being postponed now. */
export const POSTPONE_ACTIVE_DAYS = 14;

export function postponeCounts(events: TaskEvent[], today: DateStr): Map<string, { n: number; first: number; last: number }> {
  const since = addDays(today, -POSTPONE_WINDOW_DAYS);
  const out = new Map<string, { n: number; first: number; last: number }>();
  for (const e of events) {
    if (!isPostpone(e) || dateStrOf(e.at) < since) continue;
    const c = out.get(e.taskId) ?? { n: 0, first: e.at, last: e.at };
    c.n++;
    c.first = Math.min(c.first, e.at);
    c.last = Math.max(c.last, e.at);
    out.set(e.taskId, c);
  }
  return out;
}

export function chronicPostpones(args: { tasks: Task[]; events: TaskEvent[]; today: DateStr }): Insight[] {
  const { tasks, events, today } = args;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out: Insight[] = [];
  for (const [taskId, c] of postponeCounts(events, today)) {
    const t = byId.get(taskId);
    if (!t || t.status !== 'open' || t.trashedAt !== null || t.bucket === 'someday') continue;
    if (c.n < POSTPONE_MIN) continue;
    if (dateStrOf(c.last) < addDays(today, -POSTPONE_ACTIVE_DAYS)) continue;
    const name = t.title.trim() || 'This to-do';
    const first = dateStrOf(c.first);
    out.push({
      key: `postpone:${taskId}`,
      kind: 'postpone',
      title: variant([`“${name}” keeps moving`, `“${name}” keeps getting pushed back`], `${today}:${taskId}`),
      body: `Moved to a later day ${c.n} times since ${monthName(first).slice(0, 3)} ${dayOfMonth(first)}. Break it into a smaller first step, give it a focus sprint, or park it in Someday.`,
      basis: `From the history of this to-do over the last ${POSTPONE_WINDOW_DAYS} days`,
      evidenceIds: [taskId],
      confidence: 1, // a count of what happened, not an estimate
      impact: clamp(c.n / 6, 0.4, 0.9),
      action: { label: 'Park in Someday', op: { type: 'someday', taskIds: [taskId] } },
    });
  }
  return out;
}
