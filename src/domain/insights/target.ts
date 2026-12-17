import type { DailyTarget, DateStr, Task } from '../../db/models';
import { addDays } from '../dates';
import { resolveAll } from '../target';
import { plural, sampleConfidence } from './common';
import type { Insight } from './types';

/** Target coaching: which of your Daily Targets you actually hit. The one
 *  lever the data shows clearly is linking a target to a to-do, so that is the
 *  comparison made, and only when it is big and well supported. */

export const TARGET_WINDOW_DAYS = 60;
export const TARGET_MIN_JUDGED = 10;
export const TARGET_MIN_GROUP = 4;
/** Hit rates must differ by at least this many points. */
export const TARGET_MIN_GAP = 0.2;

/** A hit counts 1, partial a half, missed 0; pending targets are not judged yet. */
function score(t: DailyTarget): number | null {
  if (t.outcome === 'hit') return 1;
  if (t.outcome === 'partial') return 0.5;
  if (t.outcome === 'missed') return 0;
  return null;
}

export function targetCoaching(args: { targets: DailyTarget[]; tasks: Task[]; today: DateStr }): Insight[] {
  const { today } = args;
  const since = addDays(today, -TARGET_WINDOW_DAYS);
  const judged = resolveAll(args.targets, args.tasks)
    .filter((t) => t.date >= since && t.date < today && score(t) !== null);
  if (judged.length < TARGET_MIN_JUDGED) return [];
  const linked = judged.filter((t) => t.taskId !== null);
  const unlinked = judged.filter((t) => t.taskId === null);
  if (linked.length < TARGET_MIN_GROUP || unlinked.length < TARGET_MIN_GROUP) return [];
  const rate = (xs: DailyTarget[]) => xs.reduce((s, t) => s + score(t)!, 0) / xs.length;
  const l = rate(linked);
  const u = rate(unlinked);
  if (l - u < TARGET_MIN_GAP) return []; // only advice that points one way: link it

  // Today's target already linked: nothing to say today
  const todays = args.targets.find((t) => t.date === today);
  if (todays?.taskId) return [];

  const pct = (x: number) => `${Math.round(x * 100)}%`;
  return [{
    key: 'target:linked',
    kind: 'target',
    title: 'Targets tied to a to-do land more often',
    body: `When your Daily Target was linked to a to-do you hit ${pct(l)} of them; unlinked, ${pct(u)}. `
      + (todays ? 'Link today’s to the to-do that would make it true.' : 'Link tomorrow’s when you set it.'),
    basis: `Based on ${plural(judged.length, 'judged target')} in the last ${TARGET_WINDOW_DAYS} days`,
    evidenceIds: [],
    confidence: sampleConfidence(Math.min(linked.length, unlinked.length), TARGET_MIN_GROUP),
    impact: Math.min(0.8, 0.3 + (l - u)),
    action: null,
  }];
}
