/**
 * @vitest-environment happy-dom
 * The coach's app layer talks to fetch, toasts and undo; it needs a DOM.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/db';
import { createTask, newTask } from '../../src/db/mutations';
import { clearUndo, undo } from '../../src/db/undo';
import type { DailyTarget, DateStr, HealthDay, Task } from '../../src/db/models';
import { addDays, todayStr } from '../../src/domain/dates';
import { targetCoaching } from '../../src/domain/insights/target';
import { sleepAndOutput, spearman } from '../../src/domain/insights/sleep';
import {
  buildDaySnapshot, buildWeekSnapshot, hashText, parseCoachReply, parsePlanReply, weeklyCoachMessages,
} from '../../src/domain/insights/coach';
import type { Insight } from '../../src/domain/insights/types';
import {
  applyDayPlan, cachedWeekly, runWeeklyCoach, startCoach, suggestDayPlan, updateCoach, weeklyKey,
} from '../../src/app/coach';
import { updateAiConfig } from '../../src/app/settings';

const TODAY = '2026-12-17';
const at = (d: DateStr, hhmm = '12:00') => new Date(`${d}T${hhmm}:00`).getTime();
const done = (d: DateStr, p: Partial<Task> = {}) =>
  newTask({ status: 'completed', completedAt: at(d), bucket: 'anytime', createdAt: at(d, '08:00'), ...p });

function target(date: DateStr, outcome: DailyTarget['outcome'], linked: boolean): DailyTarget {
  return { date, text: 'x', taskId: linked ? `t-${date}` : null, outcome, reflection: '', setAt: 0, reviewedAt: 1 } as DailyTarget;
}

describe('insights: target coaching', () => {
  it('compares linked and unlinked targets, and needs a clear gap', () => {
    const targets: DailyTarget[] = [];
    for (let i = 1; i <= 6; i++) targets.push(target(addDays(TODAY, -i), 'hit', true));
    for (let i = 7; i <= 12; i++) targets.push(target(addDays(TODAY, -i), i % 3 === 0 ? 'hit' : 'missed', false));
    const [ins] = targetCoaching({ targets, tasks: [], today: TODAY });
    expect(ins!.key).toBe('target:linked');
    expect(ins!.body).toBe('When your Daily Target was linked to a to-do you hit 100% of them; unlinked, 33%. Link tomorrow’s when you set it.');
    // Today's target already linked: nothing to add
    expect(targetCoaching({ targets: [...targets, target(TODAY, 'pending', true)], tasks: [], today: TODAY })).toEqual([]);
    // No gap: no advice
    const even = targets.map((t) => ({ ...t, outcome: 'hit' as const }));
    expect(targetCoaching({ targets: even, tasks: [], today: TODAY })).toEqual([]);
    expect(targetCoaching({ targets: targets.slice(0, 8), tasks: [], today: TODAY })).toEqual([]);
  });
});

function night(date: DateStr, asleepMin: number): HealthDay {
  return { date, sleep: { asleepMin, onset: '23:00', wake: '07:00', awakeMin: 0, wakeups: 0 }, activity: null, source: 'manual', updatedAt: 0 };
}

describe('insights: sleep and output', () => {
  it('spearman: perfect, reversed, flat', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
    expect(spearman([1, 1, 1], [1, 2, 3])).toBeNull();
  });

  it('reports a clear link as a correlation, and stays quiet without one', () => {
    const days: HealthDay[] = [];
    const tasks: Task[] = [];
    for (let i = 1; i <= 16; i++) {
      const d = addDays(TODAY, -i);
      const short = i % 2 === 0;
      days.push(night(d, short ? 330 + i : 470 + i));
      for (let k = 0; k < (short ? 2 : 5); k++) tasks.push(done(d));
    }
    const [ins] = sleepAndOutput({ healthDays: days, tasks, today: TODAY });
    expect(ins!.body).toBe("After nights under 7h you finish about 2 to-dos; after longer nights, about 5 (60% fewer). It's a correlation, not proof, but worth protecting a night before a big day.");
    expect(ins!.basis).toBe('Based on 16 nights of sleep data in the last 60 days');
    expect(sleepAndOutput({ healthDays: days.slice(0, 10), tasks, today: TODAY })).toEqual([]);
    const flat = days.map((d) => done(d.date)); // one a day, whatever the sleep
    expect(sleepAndOutput({ healthDays: days, tasks: flat, today: TODAY })).toEqual([]);
  });
});

const insight = (kind: Insight['kind'], body: string): Insight =>
  ({ key: kind, kind, title: `${kind} title`, body, basis: '', evidenceIds: [], confidence: 1, impact: 1, action: null });

describe('coach: what is sent', () => {
  const data = () => ({
    tasks: [
      done(addDays(TODAY, -1), { title: 'Secret project', tagIds: ['w'], timeEstimateMin: 30, timeSpent: { [addDays(TODAY, -1)]: 45 * 60 } }),
      newTask({ title: 'Overdue thing', deadline: addDays(TODAY, -3), createdAt: at(addDays(TODAY, -10)) }),
    ],
    sprints: [],
    tags: [{ id: 'w', title: 'writing', orderKey: 'a', parentId: null }],
    targets: [{ ...target(addDays(TODAY, -2), 'hit', false), reflection: 'Felt good' }],
    energyLogs: [],
    healthDays: [],
    dayReviews: [{ date: addDays(TODAY, -1), impact: 3, note: 'Long day', trackedSec: 0, completedCount: 1, finishedAt: 0 }],
    dayNotes: [{ key: addDays(TODAY, -1), text: 'Private thoughts', updatedAt: 0 }],
    insights: [insight('overcommit', 'Today has 5h.'), insight('postpone', '“Call the bank” keeps moving')],
  });

  it('sends numbers and tag names only by default', () => {
    const snap = buildWeekSnapshot(data(), TODAY, { titles: false, notes: false });
    const json = JSON.stringify(snap);
    expect(json).not.toContain('Secret project');
    expect(json).not.toContain('Overdue thing');
    expect(json).not.toContain('Call the bank');
    expect(json).not.toContain('Felt good');
    expect(json).not.toContain('Private thoughts');
    expect(snap.totals).toMatchObject({ completed: 1, trackedMin: 45 });
    expect(snap.topTags).toEqual([{ name: 'writing', done: 1, estimateRatio: 1.5 }]);
    expect(snap.targets).toEqual({ hit: 1, partial: 0, missed: 0, unset: 6 });
    expect(snap.dayImpact).toEqual({ avg: 3, days: 1 });
    expect(snap.insights.map((i) => i.kind)).toEqual(['overcommit']);
    expect(snap.finishedTitles).toBeUndefined();
    expect(snap.reflections).toBeUndefined();
  });

  it('adds titles and notes only when each is switched on', () => {
    const titles = buildWeekSnapshot(data(), TODAY, { titles: true, notes: false });
    expect(titles.finishedTitles).toEqual(['Secret project']);
    expect(titles.openOverdueTitles).toEqual(['Overdue thing']);
    expect(titles.insights.map((i) => i.kind)).toEqual(['overcommit', 'postpone']);
    expect(JSON.stringify(titles)).not.toContain('Private thoughts');
    const notes = buildWeekSnapshot(data(), TODAY, { titles: false, notes: true });
    expect(notes.reflections).toEqual([
      `Target ${addDays(TODAY, -2)}: Felt good`, `Day ${addDays(TODAY, -1)}: Long day`, `Note ${addDays(TODAY, -1)}: Private thoughts`,
    ]);
    expect(notes.finishedTitles).toBeUndefined();
  });

  it('day plan: aliases instead of titles by default', () => {
    const t = newTask({ id: 'real-id', title: 'Write the essay', startDate: TODAY, bucket: 'anytime', timeEstimateMin: 45 });
    const { snapshot, ids } = buildDaySnapshot({ tasks: [t], events: [], sprints: [], tags: [], energyLogs: [], today: TODAY, nowMin: 9 * 60 + 5 }, { titles: false, notes: false });
    expect(snapshot.todos).toEqual([{ id: 't1', minutes: 45, mostImportant: false, dueToday: false, tags: [] }]);
    expect(snapshot.nowTime).toBe('09:15');
    expect(ids.get('t1')).toBe('real-id');
    expect(JSON.stringify(snapshot)).not.toContain('Write the essay');
  });
});

describe('coach: what comes back', () => {
  it('reads a reply in fences and chatter, and rejects junk', () => {
    const good = 'Sure!\n```json\n{"recap":"A steady week.","wins":["Shipped"],"pattern":"Mornings work","changes":[{"text":"Plan Monday on Friday"},"Keep sprints short"]}\n```';
    expect(parseCoachReply(good)).toEqual({
      recap: 'A steady week.', wins: ['Shipped'], pattern: 'Mornings work',
      changes: [{ text: 'Plan Monday on Friday' }, { text: 'Keep sprints short' }],
    });
    expect(parseCoachReply('no json here')).toBeNull();
    expect(parseCoachReply('{"recap": "x"')).toBeNull();
    expect(parseCoachReply('{"recap":"x","changes":[]}')).toBeNull();
    expect(parseCoachReply('{"recap":"","changes":[{"text":"y"}]}')).toBeNull();
  });

  it('keeps only plan blocks that follow the rules', () => {
    const snapshot = {
      date: TODAY, nowTime: '09:00', usualDoneMin: null, energy: { pattern: 'flat' as const, peakHour: null },
      fixed: [{ start: '10:00', end: '11:00', what: 'an event' }],
      todos: [{ id: 't1', minutes: 30, mostImportant: false, dueToday: false, tags: [] }, { id: 't2', minutes: 60, mostImportant: false, dueToday: false, tags: [] }],
    };
    const ids = new Map([['t1', 'A'], ['t2', 'B']]);
    const reply = JSON.stringify({
      blocks: [
        { id: 't1', start: '09:00' },
        { id: 't2', start: '09:30' }, // runs into the 10:00 event
        { id: 't9', start: '12:00' }, // unknown
        { id: 't1', start: '13:00' }, // twice
        { id: 't2', start: '08:00' }, // before now
        { id: 't2', start: '11:00' },
      ],
      note: 'Short first.',
    });
    expect(parsePlanReply(reply, snapshot, ids)).toEqual({
      blocks: [
        { taskId: 'A', date: TODAY, startTime: '09:00', durationMin: 30 },
        { taskId: 'B', date: TODAY, startTime: '11:00', durationMin: 60 },
      ],
      note: 'Short first.',
    });
    expect(parsePlanReply('{"blocks":[]}', snapshot, ids)).toBeNull();
    expect(parsePlanReply('nope', snapshot, ids)).toBeNull();
  });

  it('the prompt carries the snapshot and asks for JSON', () => {
    const snap = buildWeekSnapshot({ tasks: [], sprints: [], tags: [], targets: [], energyLogs: [], healthDays: [], dayReviews: [], dayNotes: [], insights: [] }, TODAY, { titles: false, notes: false });
    const [sys, user] = weeklyCoachMessages(snap);
    expect(sys!.content).toContain('JSON');
    expect(sys!.content).toContain('correlate');
    expect(user!.content).toContain(JSON.stringify(snap));
    expect(hashText('a')).toBe(hashText('a'));
    expect(hashText('a')).not.toBe(hashText('b'));
  });
});

describe('coach: asking, caching, applying', () => {
  const reply = { recap: 'Good week.', wins: ['Shipped'], pattern: 'Mornings', changes: [{ text: 'Fewer to-dos on Mondays' }] };
  let calls = 0;

  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    clearUndo();
    calls = 0;
    await updateAiConfig({ provider: 'gemini', geminiKey: 'test-key' });
    await updateCoach({ enabled: true, titles: false, notes: false });
    await startCoach();
  });
  afterEach(() => vi.unstubAllGlobals());

  const stubGemini = (text: string) => vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    calls++;
    const body = JSON.parse(String(init.body));
    expect(JSON.stringify(body)).not.toContain('Secret');
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
  }));

  it('asks once, caches the answer, and notices when the week changes', async () => {
    await createTask({ title: 'Secret', status: 'completed', completedAt: Date.now() });
    stubGemini(JSON.stringify(reply));
    const r = await runWeeklyCoach();
    expect(r!.reply).toEqual(reply);
    expect(calls).toBe(1);
    const cached = await cachedWeekly();
    expect(cached!.reply).toEqual(reply);
    expect(cached!.stale).toBe(false);
    expect((await db.aiNotes.get(weeklyKey()))!.provider).toBe('Gemini 2.5 Flash');
    await createTask({ title: 'Another', status: 'completed', completedAt: Date.now() });
    expect((await cachedWeekly())!.stale).toBe(true);
  });

  it('suggests a plan for today and applies it as one undoable action', async () => {
    const today = todayStr();
    const a = await createTask({ title: 'Secret A', startDate: today, bucket: 'anytime', timeEstimateMin: 30 });
    stubGemini('{"blocks":[{"id":"t1","start":"23:00"}],"note":"Late but fine."}');
    const plan = await suggestDayPlan();
    expect(typeof plan).toBe('object');
    if (typeof plan !== 'object') return;
    expect(plan.blocks).toEqual([{ taskId: a, date: today, startTime: '23:00', durationMin: 30 }]);
    await applyDayPlan(plan);
    expect((await db.tasks.get(a))!.startTime).toBe('23:00');
    await undo();
    expect((await db.tasks.get(a))!.startTime).toBeNull();
  });

  it('with nothing untimed on Today there is nothing to plan', async () => {
    stubGemini('{}');
    expect(await suggestDayPlan()).toBe('empty');
    expect(calls).toBe(0);
  });
});
