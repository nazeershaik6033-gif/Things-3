import type { DateStr, Task } from '../../db/models';
import { addDays, dateStrOf, monthName, yearOf } from '../dates';
import { clamp, plural, variant } from './common';
import type { Insight } from './types';

/** Stale clean-up: open to-dos nobody has touched in two months. They make
 *  every list longer and every review slower; deciding once is kinder. */

export const STALE_DAYS = 60;
/** One forgotten to-do isn't worth a card. */
export const STALE_MIN = 3;

export function staleTasks(tasks: Task[], today: DateStr): Task[] {
  const cutoff = addDays(today, -STALE_DAYS);
  return tasks.filter((t) =>
    t.status === 'open'
    && t.trashedAt === null
    && t.bucket !== 'someday' // already parked on purpose
    && !t.repeatTemplateId // a repeat's next occurrence isn't neglect
    && !(t.startDate !== null && t.startDate > today) // waiting for its day
    && !(t.deadline !== null && t.deadline >= today) // still has a reason to exist
    && dateStrOf(t.modifiedAt) < cutoff,
  ).sort((a, b) => a.modifiedAt - b.modifiedAt);
}

export function staleCleanup(args: { tasks: Task[]; today: DateStr }): Insight[] {
  const stale = staleTasks(args.tasks, args.today);
  if (stale.length < STALE_MIN) return [];
  const oldest = dateStrOf(stale[0]!.modifiedAt);
  const since = yearOf(oldest) === yearOf(args.today) ? monthName(oldest) : `${monthName(oldest)} ${yearOf(oldest)}`;
  return [{
    key: 'stale:open',
    kind: 'stale',
    title: variant(['Some to-dos have gone quiet', 'Time for a tidy-up?', 'A few to-dos are gathering dust'], args.today),
    body: `${plural(stale.length, 'to-do')} haven't been touched since ${since}. Keep them, park them in Someday, or let them go.`,
    basis: `Open to-dos unchanged for more than ${STALE_DAYS} days`,
    evidenceIds: stale.map((t) => t.id),
    confidence: 1, // a count, not an estimate
    impact: clamp(stale.length / 20, 0.25, 0.8),
    action: { label: 'Review them', op: { type: 'reviewStale', taskIds: stale.map((t) => t.id) } },
  }];
}
