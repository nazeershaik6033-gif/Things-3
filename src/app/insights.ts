import { createSignal } from 'solid-js';
import { db } from '../db/db';
import { createTask, getSetting, setSetting, setTaskWhen } from '../db/mutations';
import { makeRepeating, moveToTomorrow, setEstimate } from '../db/superMutations';
import { pruneTaskEvents, recordFeedback } from '../db/insightMutations';
import { niceMinutes, plural } from '../domain/insights/common';
import type { Insight, InsightAction } from '../domain/insights/types';
import { todayStr } from '../domain/dates';
import { runUndo, undoable } from './undo';
import { peekUndo } from '../db/undo';
import { showToast } from './focusState';
import { deliverFile } from './deliverFile';
import { habitReminderCalendar } from '../domain/icsWrite';

/** The app half of the insights engine: the on/off switch, start-up pruning,
 *  and carrying out a recommendation's button as one undoable action. The
 *  detectors themselves are pure, in src/domain/insights. */

const [insightsEnabled, setEnabledSignal] = createSignal(true);
export { insightsEnabled };

/** The stale-review sheet the "For you" card opens. */
const [staleReview, setStaleReview] = createSignal<string[] | null>(null);
export { staleReview, setStaleReview };

export async function startInsights(): Promise<void> {
  setEnabledSignal(await getSetting('insightsEnabled', true));
  try {
    await pruneTaskEvents();
  } catch (e) {
    console.error('pruning task events failed', e);
  }
}

export async function setInsightsEnabled(value: boolean): Promise<void> {
  setEnabledSignal(value);
  await setSetting('insightsEnabled', value);
}

async function runOp(op: InsightAction, today: string): Promise<string> {
  switch (op.type) {
    case 'moveToTomorrow':
      await moveToTomorrow(op.taskIds, today);
      return `Moved ${plural(op.taskIds.length, 'to-do')} to tomorrow`;
    case 'scaleEstimates': {
      const tasks = await db.tasks.bulkGet(op.taskIds);
      let n = 0;
      for (const t of tasks) {
        if (!t || t.status !== 'open' || !t.timeEstimateMin) continue;
        const next = niceMinutes(t.timeEstimateMin * op.ratio);
        if (next === t.timeEstimateMin) continue;
        await setEstimate(t.id, next);
        n++;
      }
      return n ? `Adjusted ${plural(n, 'estimate')}` : 'Estimates already fit';
    }
    case 'makeRepeat': {
      let id = op.taskId;
      if (!id) {
        const src = await db.tasks.get(op.templateTaskId);
        if (!src) return 'That to-do is gone';
        id = await createTask({
          title: src.title,
          notes: src.notes,
          tagIds: [...src.tagIds],
          projectId: src.projectId,
          headingId: src.headingId,
          areaId: src.areaId,
          checklist: src.checklist.map((c) => ({ ...c, completed: false })),
          timeEstimateMin: src.timeEstimateMin,
          energy: src.energy,
          bucket: 'anytime',
          startDate: op.rule.anchor,
        });
      }
      await makeRepeating(id, op.rule, today);
      return 'Now repeating';
    }
    case 'reviewStale':
      setStaleReview(op.taskIds);
      return '';
    case 'someday':
      for (const id of op.taskIds) await setTaskWhen(id, { type: 'someday' });
      return op.taskIds.length === 1 ? 'Parked in Someday' : `Parked ${plural(op.taskIds.length, 'to-do')} in Someday`;
    case 'habitReminder':
      return '';
  }
}

/** Press a recommendation's button. Recorded as accepted inside the same
 *  undoable action, so undoing it also brings the advice back. */
export async function acceptInsight(insight: Insight, today = todayStr()): Promise<void> {
  const action = insight.action;
  if (!action) {
    await recordFeedback(insight, 'accepted');
    return;
  }
  if (action.op.type === 'reviewStale') {
    await recordFeedback(insight, 'accepted');
    await runOp(action.op, today);
    return;
  }
  if (action.op.type === 'habitReminder') {
    // Goes to iOS Calendar through the share sheet, like to-do alerts: nothing
    // in the database changes, so there is nothing to undo.
    const op = action.op;
    const result = await deliverFile(`clarity-habit-${op.itemId}.ics`, habitReminderCalendar(op), 'text/calendar');
    if (result === 'cancelled') return;
    await recordFeedback(insight, 'accepted');
    showToast(result === 'shared' ? 'Open the file and tap Add All' : 'Downloaded · open it to add the reminder', 4000);
    return;
  }
  let message = '';
  await undoable(action.label, async () => {
    message = await runOp(action.op, today);
    await recordFeedback(insight, 'accepted');
  });
  // The toast's Undo is bound to exactly this action
  const entry = peekUndo();
  if (entry && entry.label === action.label) {
    const id = entry.id;
    showToast(message, 5000, { label: 'Undo', run: () => void runUndo(id) });
  } else if (message) {
    showToast(message);
  }
}

export function dismissInsight(insight: Insight): Promise<void> {
  return recordFeedback(insight, 'dismissed');
}

export function snoozeInsight(insight: Insight): Promise<void> {
  return recordFeedback(insight, 'snoozed');
}
