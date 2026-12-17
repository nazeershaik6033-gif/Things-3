import { nanoid } from 'nanoid';
import { db } from './db';
import { applyOps } from './mutations';
import type { InsightFeedback, InsightVerdict } from './models';
import { EVENT_RETENTION_DAYS } from '../domain/insights/events';
import { SNOOZE_DAYS } from '../domain/insights/rank';
import type { Insight } from '../domain/insights/types';

/** Writes for the insights engine: your answers to recommendations, pruning
 *  the event log, and forgetting everything it learned. */

export function newFeedback(insight: Pick<Insight, 'key' | 'kind'>, verdict: InsightVerdict, now = Date.now()): InsightFeedback {
  return {
    id: nanoid(),
    insightKey: insight.key,
    kind: insight.kind,
    verdict,
    at: now,
    snoozeUntil: verdict === 'snoozed' ? now + SNOOZE_DAYS * 86_400_000 : null,
  };
}

export async function recordFeedback(
  insight: Pick<Insight, 'key' | 'kind'>, verdict: InsightVerdict, now = Date.now(),
): Promise<void> {
  const f = newFeedback(insight, verdict, now);
  await applyOps([{ table: 'insightFeedback', key: f.id, before: null, after: f }]);
}

/** Drop events past the retention window. Housekeeping, so not undoable. */
export async function pruneTaskEvents(now = Date.now()): Promise<number> {
  const cutoff = now - EVENT_RETENTION_DAYS * 86_400_000;
  return db.taskEvents.where('at').below(cutoff).delete();
}

/** "Forget what Clarity has learned": the event log, your answers and any
 *  cached AI notes. Your to-dos are untouched. */
export async function forgetLearning(): Promise<void> {
  await db.transaction('rw', [db.taskEvents, db.insightFeedback, db.aiNotes], async () => {
    await Promise.all([db.taskEvents.clear(), db.insightFeedback.clear(), db.aiNotes.clear()]);
  });
}
