/**
 * @vitest-environment happy-dom
 * The accept flow goes through the app layer (toasts, undo), which expects a DOM.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/db';
import { completeTask, createTask, setTaskWhen, trashTask, updateTask } from '../../src/db/mutations';
import { clearUndo, recordUndo, undo } from '../../src/db/undo';
import { forgetLearning, pruneTaskEvents, recordFeedback } from '../../src/db/insightMutations';
import { exportData, importData, validateExport } from '../../src/db/exportImport';
import { acceptInsight, dismissInsight, staleReview, setStaleReview } from '../../src/app/insights';
import { addDays, todayStr } from '../../src/domain/dates';
import { presetRule } from '../../src/domain/repeat';
import type { Insight } from '../../src/domain/insights/types';

const TODAY = todayStr();

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  clearUndo();
  setStaleReview(null);
});

const kinds = async (taskId: string) =>
  (await db.taskEvents.where('taskId').equals(taskId).sortBy('at')).map((e) => e.kind);

describe('task event log', () => {
  it('records what happens to a to-do through the ordinary mutations', async () => {
    const id = await createTask({ title: 'Call the bank', startDate: TODAY, bucket: 'anytime' });
    await setTaskWhen(id, { type: 'date', date: addDays(TODAY, 1) });
    await setTaskWhen(id, { type: 'someday' });
    await updateTask(id, { stage: 'doing' });
    await completeTask(id);
    await trashTask(id);
    expect(await kinds(id)).toEqual(['created', 'rescheduled', 'unscheduled', 'stage', 'completed', 'trashed']);
    const resched = (await db.taskEvents.where('kind').equals('rescheduled').first())!;
    expect(resched).toMatchObject({ taskId: id, from: TODAY, to: addDays(TODAY, 1) });
  });

  it('undo takes back the event with the change, and only then', async () => {
    const id = await createTask({ title: 'Plan', startDate: TODAY, bucket: 'anytime' });
    await recordUndo('Postpone', () => setTaskWhen(id, { type: 'date', date: addDays(TODAY, 2) }));
    expect(await kinds(id)).toEqual(['created', 'rescheduled']);
    const r = await undo();
    expect(r).toEqual({ label: 'Postpone', restored: 1, skipped: 0 }); // events are not counted
    expect(await kinds(id)).toEqual(['created']);

    // Changed since: the to-do stays, so its event stays too
    await recordUndo('Postpone', () => setTaskWhen(id, { type: 'date', date: addDays(TODAY, 2) }));
    await updateTask(id, { title: 'Plan the week' });
    expect(await undo()).toEqual({ label: 'Postpone', restored: 0, skipped: 1 });
    expect(await kinds(id)).toEqual(['created', 'rescheduled']);
  });

  it('prunes events past a year and forgets everything on request', async () => {
    const id = await createTask({ title: 'A' });
    await db.taskEvents.put({ id: 'old', taskId: id, at: Date.now() - 400 * 86_400_000, kind: 'scheduled', from: null, to: TODAY });
    expect(await pruneTaskEvents()).toBe(1);
    expect(await db.taskEvents.count()).toBe(1);

    await recordFeedback({ key: 'stale:open', kind: 'stale' }, 'dismissed');
    await db.aiNotes.put({ key: 'weekly:x', inputHash: 'h', text: 't', provider: 'p', createdAt: 1 });
    await forgetLearning();
    expect(await db.taskEvents.count()).toBe(0);
    expect(await db.insightFeedback.count()).toBe(0);
    expect(await db.aiNotes.count()).toBe(0);
    expect(await db.tasks.count()).toBe(1); // to-dos are untouched
  });

  it('round-trips the v13 tables through a backup, and accepts older backups', async () => {
    const id = await createTask({ title: 'A' });
    await recordFeedback({ key: 'stale:open', kind: 'stale' }, 'snoozed');
    await db.aiNotes.put({ key: 'weekly:x', inputHash: 'h', text: 't', provider: 'p', createdAt: 1 });
    const file = await exportData();
    expect(file.schemaVersion).toBe(14);
    expect(file.data.taskEvents).toHaveLength(1);
    await importData(validateExport(JSON.parse(JSON.stringify(file))));
    expect(await kinds(id)).toEqual(['created']);
    expect((await db.insightFeedback.toArray())[0]!.verdict).toBe('snoozed');
    expect(await db.aiNotes.count()).toBe(1);

    const older = JSON.parse(JSON.stringify(file));
    delete older.data.taskEvents;
    delete older.data.insightFeedback;
    delete older.data.aiNotes;
    await importData(validateExport(older));
    expect(await db.taskEvents.count()).toBe(0);
    expect(() => validateExport({ ...file, data: { ...file.data, taskEvents: 'nope' } })).toThrow();
  });
});

function insight(p: Partial<Insight>): Insight {
  return { key: 'k', kind: 'overcommit', title: '', body: '', basis: '', evidenceIds: [], confidence: 1, impact: 1, action: null, ...p };
}

describe('acting on recommendations', () => {
  it('moves to-dos to tomorrow as one undoable action, feedback included', async () => {
    const a = await createTask({ title: 'A', startDate: TODAY, bucket: 'anytime' });
    const b = await createTask({ title: 'B', startDate: TODAY, bucket: 'anytime' });
    const ins = insight({ key: `overcommit:${TODAY}`, action: { label: 'Move 2 to-dos to tomorrow', op: { type: 'moveToTomorrow', taskIds: [a, b] } } });
    await acceptInsight(ins, TODAY);
    expect((await db.tasks.get(a))!.startDate).toBe(addDays(TODAY, 1));
    expect((await db.insightFeedback.toArray()).map((f) => f.verdict)).toEqual(['accepted']);

    await undo();
    expect((await db.tasks.get(a))!.startDate).toBe(TODAY);
    expect((await db.tasks.get(b))!.startDate).toBe(TODAY);
    expect(await db.insightFeedback.count()).toBe(0); // the advice comes back
  });

  it('scales open estimates to round numbers', async () => {
    const a = await createTask({ title: 'A', timeEstimateMin: 30 });
    const done = await createTask({ title: 'B', timeEstimateMin: 30 });
    await completeTask(done);
    await acceptInsight(insight({ kind: 'estimate', action: { label: 'Adjust', op: { type: 'scaleEstimates', taskIds: [a, done], ratio: 1.6 } } }), TODAY);
    expect((await db.tasks.get(a))!.timeEstimateMin).toBe(50);
    expect((await db.tasks.get(done))!.timeEstimateMin).toBe(30);
  });

  it('turns a finished chore into a repeating one, from a copy or the open one', async () => {
    const src = await createTask({ title: 'Pay rent', tagIds: [] });
    await completeTask(src);
    const rule = presetRule('monthly', addDays(TODAY, 3));
    await acceptInsight(insight({ kind: 'repeat', action: { label: 'Make it repeat', op: { type: 'makeRepeat', taskId: null, templateTaskId: src, rule } } }), TODAY);
    const copies = (await db.tasks.toArray()).filter((t) => t.status === 'open' && t.title === 'Pay rent');
    expect(copies).toHaveLength(1);
    expect(copies[0]!.repeatTemplateId).toBeTruthy();
    expect(await db.repeatCfgs.count()).toBe(1);
  });

  it('opens the review sheet for quiet to-dos, and records dismissals', async () => {
    await acceptInsight(insight({ key: 'stale:open', kind: 'stale', action: { label: 'Review them', op: { type: 'reviewStale', taskIds: ['x', 'y'] } } }), TODAY);
    expect(staleReview()).toEqual(['x', 'y']);
    await dismissInsight(insight({ key: 'repeat:gym', kind: 'repeat' }));
    expect((await db.insightFeedback.where('kind').equals('repeat').toArray())[0]!.verdict).toBe('dismissed');
  });
});

describe('acting on phase 2 recommendations', () => {
  it('parks a postponed to-do in Someday, undoably', async () => {
    const id = await createTask({ title: 'Call the bank', startDate: TODAY, bucket: 'anytime' });
    await acceptInsight(insight({ key: `postpone:${id}`, kind: 'postpone', action: { label: 'Park in Someday', op: { type: 'someday', taskIds: [id] } } }), TODAY);
    expect((await db.tasks.get(id))!.bucket).toBe('someday');
    expect(await kinds(id)).toEqual(['created', 'unscheduled']);
    await undo();
    expect((await db.tasks.get(id))!.startDate).toBe(TODAY);
    expect(await kinds(id)).toEqual(['created']);
    expect(await db.insightFeedback.count()).toBe(0);
  });
});
