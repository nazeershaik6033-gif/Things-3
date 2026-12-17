import type { Task, TaskEvent, TaskEventKind } from '../../db/models';

/** The to-do event log, derived from the write path.
 *
 *  Clarity stores what a to-do *is*, not what *happened* to it, so it can't
 *  tell that "Call the bank" has been moved to tomorrow six times. Every
 *  write already carries a before and an after image (`applyOps`), so the
 *  log is the difference between the two. Pure: no ids or clocks of its own;
 *  the caller passes both in. */

/** How long events are kept. Older ones are pruned on start-up. */
export const EVENT_RETENTION_DAYS = 365;

type EventDraft = Omit<TaskEvent, 'id' | 'taskId' | 'at'>;

function draft(kind: TaskEventKind, from: string | null = null, to: string | null = null): EventDraft {
  return { kind, from, to };
}

/** What a when-change looks like: Someday is a place, not a date. */
function whenOf(t: Pick<Task, 'startDate' | 'bucket'>): string | null {
  return t.startDate ?? (t.bucket === 'someday' ? 'someday' : null);
}

/** The events one task write implies. `before` null = created; `after` null =
 *  deleted for good (nothing is logged: the to-do and its history are gone
 *  from every list, and the events are pruned with time). */
export function diffTaskEvents(before: Task | null, after: Task | null): EventDraft[] {
  if (!after) return [];
  if (!before) return [draft('created', null, whenOf(after))];

  const out: EventDraft[] = [];

  if (before.trashedAt === null && after.trashedAt !== null) out.push(draft('trashed'));
  else if (before.trashedAt !== null && after.trashedAt === null) out.push(draft('restored'));

  if (before.status !== after.status) {
    if (after.status === 'completed') out.push(draft('completed', before.status, 'completed'));
    else if (after.status === 'canceled') out.push(draft('canceled', before.status, 'canceled'));
    else out.push(draft('reopened', before.status, 'open'));
  }

  // When-changes only mean something for a to-do that is still to be done:
  // completing a repeat occurrence or restoring from the Logbook can touch
  // dates without anyone deciding to postpone anything.
  const was = whenOf(before);
  const now = whenOf(after);
  if (was !== now && after.status === 'open' && before.status === 'open' && after.trashedAt === null) {
    const isDate = (x: string | null) => x !== null && x !== 'someday';
    if (isDate(now)) out.push(draft(isDate(was) ? 'rescheduled' : 'scheduled', was, now));
    else if (isDate(was) || now === 'someday') out.push(draft('unscheduled', was, now));
    // Someday → Anytime is neither: no date was set or taken away.
  }

  if ((before.stage ?? null) !== (after.stage ?? null)) {
    out.push(draft('stage', before.stage ?? null, after.stage ?? null));
  }

  return out;
}

/** A reschedule that pushed the date later: the signal for chronic postponing. */
export function isPostpone(e: Pick<TaskEvent, 'kind' | 'from' | 'to'>): boolean {
  return e.kind === 'rescheduled' && e.from !== null && e.to !== null && e.to > e.from;
}
