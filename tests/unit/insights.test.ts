import { describe, expect, it } from 'vitest';
import { newTask } from '../../src/db/mutations';
import type { DateStr, InsightFeedback, Tag, Task } from '../../src/db/models';
import { addDays } from '../../src/domain/dates';
import { diffTaskEvents, isPostpone } from '../../src/domain/insights/events';
import { median, normalizeTitle, niceMinutes, variant } from '../../src/domain/insights/common';
import { estimateCalibration, EST_MIN_SAMPLES } from '../../src/domain/insights/estimate';
import { overcommitment, typicalDoneMinutes, doneMinutesByDay } from '../../src/domain/insights/overcommit';
import { staleCleanup, staleTasks, STALE_MIN } from '../../src/domain/insights/stale';
import { repeatSuggestions, ruleForGap } from '../../src/domain/insights/repeatDetect';
import { isHidden, kindWeight, rankInsights, recommendations } from '../../src/domain/insights/rank';
import type { Insight } from '../../src/domain/insights/types';

const TODAY = '2026-12-14'; // a Monday
const NOW = new Date(`${TODAY}T09:00:00`).getTime();
const DAY = 86_400_000;

const at = (d: DateStr, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00`).getTime();

function done(d: DateStr, p: Partial<Task> = {}): Task {
  return newTask({ status: 'completed', completedAt: at(d), createdAt: at(d, 8), modifiedAt: at(d), bucket: 'anytime', ...p });
}

function open(p: Partial<Task> = {}): Task {
  return newTask({ createdAt: NOW, modifiedAt: NOW, bucket: 'anytime', ...p });
}

const writing: Tag = { id: 'tw', title: 'writing', orderKey: 'a', parentId: null };

describe('insights: event diff', () => {
  const base = open({ id: 't', startDate: '2026-12-14' });

  it('logs creation with where it went', () => {
    expect(diffTaskEvents(null, base)).toEqual([{ kind: 'created', from: null, to: '2026-12-14' }]);
    expect(diffTaskEvents(base, null)).toEqual([]);
  });

  it('tells scheduling, rescheduling and unscheduling apart', () => {
    const noDate = { ...base, startDate: null };
    expect(diffTaskEvents(noDate, base).map((e) => e.kind)).toEqual(['scheduled']);
    const later = { ...base, startDate: '2026-12-15' };
    const ev = diffTaskEvents(base, later);
    expect(ev).toEqual([{ kind: 'rescheduled', from: '2026-12-14', to: '2026-12-15' }]);
    expect(isPostpone(ev[0]!)).toBe(true);
    expect(isPostpone({ kind: 'rescheduled', from: '2026-12-15', to: '2026-12-14' })).toBe(false);
    expect(diffTaskEvents(base, { ...base, startDate: null, bucket: 'someday' }))
      .toEqual([{ kind: 'unscheduled', from: '2026-12-14', to: 'someday' }]);
    // Someday → Anytime sets no date and takes none away
    expect(diffTaskEvents({ ...noDate, bucket: 'someday' }, noDate)).toEqual([]);
  });

  it('logs completion, cancel, reopen, trash, restore and stage', () => {
    const c = { ...base, status: 'completed' as const, completedAt: NOW };
    expect(diffTaskEvents(base, c).map((e) => e.kind)).toEqual(['completed']);
    expect(diffTaskEvents(c, base).map((e) => e.kind)).toEqual(['reopened']);
    expect(diffTaskEvents(base, { ...base, status: 'canceled' }).map((e) => e.kind)).toEqual(['canceled']);
    expect(diffTaskEvents(base, { ...base, trashedAt: NOW }).map((e) => e.kind)).toEqual(['trashed']);
    expect(diffTaskEvents({ ...base, trashedAt: NOW }, base).map((e) => e.kind)).toEqual(['restored']);
    expect(diffTaskEvents(base, { ...base, stage: 'doing' })).toEqual([{ kind: 'stage', from: null, to: 'doing' }]);
  });

  it('does not call a date change on a finished to-do a postponement', () => {
    const c = { ...base, status: 'completed' as const, completedAt: NOW };
    expect(diffTaskEvents(c, { ...c, startDate: '2026-12-20' })).toEqual([]);
  });

  it('logs nothing for an edit that changes no tracked field', () => {
    expect(diffTaskEvents(base, { ...base, title: 'Renamed', notes: 'x' })).toEqual([]);
  });
});

describe('insights: helpers', () => {
  it('median, nice minutes, titles, variants', () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(niceMinutes(47)).toBe(45);
    expect(niceMinutes(83)).toBe(90);
    expect(niceMinutes(3)).toBe(5);
    expect(normalizeTitle('Pay rent (March 2026)')).toBe('pay rent');
    expect(normalizeTitle('pay RENT - april')).toBe('pay rent');
    expect(normalizeTitle('Weekly review: Monday')).toBe('weekly review');
    expect(variant(['a', 'b', 'c'], 'x')).toBe(variant(['a', 'b', 'c'], 'x'));
  });
});

/** n finished #writing to-dos, each estimated `est` minutes and tracked `spent`. */
function writingHistory(n: number, est: number, spent: number, startDaysAgo = 1): Task[] {
  return Array.from({ length: n }, (_, i) => {
    const d = addDays(TODAY, -(startDaysAgo + i * 3));
    return done(d, { tagIds: ['tw'], timeEstimateMin: est, timeSpent: { [d]: spent * 60 } });
  });
}

describe('insights: estimate calibration', () => {
  it('says nothing below the minimum sample', () => {
    const tasks = writingHistory(EST_MIN_SAMPLES - 1, 30, 60);
    expect(estimateCalibration({ tasks, sprints: [], tags: [writing], projects: [], today: TODAY })).toEqual([]);
  });

  it('says nothing when estimates are already about right', () => {
    const tasks = writingHistory(8, 30, 33);
    expect(estimateCalibration({ tasks, sprints: [], tags: [writing], projects: [], today: TODAY })).toEqual([]);
  });

  it('finds a tag that runs long and offers to fix the open estimates', () => {
    const openOne = open({ id: 'o1', tagIds: ['tw'], timeEstimateMin: 30 });
    const tasks = [...writingHistory(6, 30, 48), openOne];
    const [ins] = estimateCalibration({ tasks, sprints: [], tags: [writing], projects: [], today: TODAY });
    expect(ins!.key).toBe('estimate:tag_tw');
    expect(ins!.title).toContain('#writing');
    expect(ins!.body).toBe('These to-dos took 60% longer than your estimate. A 30m estimate is closer to 50m.');
    expect(ins!.basis).toBe('Based on 6 finished to-dos in the last 90 days');
    expect(ins!.action!.op).toEqual({ type: 'scaleEstimates', taskIds: ['o1'], ratio: 1.6 });
    expect(ins!.evidenceIds).toHaveLength(6);
  });

  it('notices to-dos that go faster, with no action when nothing is open', () => {
    const [ins] = estimateCalibration({ tasks: writingHistory(5, 60, 30), sprints: [], tags: [writing], projects: [], today: TODAY });
    expect(ins!.body).toContain('50% less than');
    expect(ins!.action).toBeNull();
  });

  it('ignores forgotten timers and to-dos never tracked', () => {
    const tasks = [...writingHistory(4, 30, 48), ...writingHistory(3, 30, 600, 20), ...writingHistory(3, 30, 0, 40)];
    expect(estimateCalibration({ tasks, sprints: [], tags: [writing], projects: [], today: TODAY })).toEqual([]);
  });

  it('falls back to the latest samples, but not to stale ones', () => {
    // 5 samples 100–112 days ago: outside 90 days, inside the 180-day fallback
    const fallback = writingHistory(5, 30, 60, 100);
    const [ins] = estimateCalibration({ tasks: fallback, sprints: [], tags: [writing], projects: [], today: TODAY });
    expect(ins!.basis).toBe('Based on your last 5 finished to-dos');
    const stale = writingHistory(5, 30, 60, 200);
    expect(estimateCalibration({ tasks: stale, sprints: [], tags: [writing], projects: [], today: TODAY })).toEqual([]);
  });
});

/** Finished estimated work on past Mondays: `minutes` each, for `weeks` weeks. */
function mondays(weeks: number, minutes: number): Task[] {
  return Array.from({ length: weeks }, (_, i) => done(addDays(TODAY, -7 * (i + 1)), { timeEstimateMin: minutes }));
}

describe('insights: overcommitment', () => {
  it('needs enough history of this weekday, or enough active days', () => {
    expect(typicalDoneMinutes(doneMinutesByDay(mondays(3, 120)), TODAY)).toBeNull();
    expect(typicalDoneMinutes(doneMinutesByDay(mondays(4, 120)), TODAY))
      .toEqual({ minutes: 120, n: 4, basis: 'Based on your last 4 Mondays' });
    const daily = Array.from({ length: 8 }, (_, i) => done(addDays(TODAY, -(i * 2 + 1)), { timeEstimateMin: 90 }));
    expect(typicalDoneMinutes(doneMinutesByDay(daily), TODAY)!.basis).toBe('Based on your last 8 active days');
  });

  it('stays quiet when today fits', () => {
    const tasks = [...mondays(4, 180), open({ startDate: TODAY, timeEstimateMin: 200 })];
    expect(overcommitment({ tasks, today: TODAY })).toEqual([]);
  });

  it('flags a heavy day and moves the least important, keeping MITs, deadlines and timed blocks', () => {
    const tasks = [
      ...mondays(5, 180),
      open({ id: 'mit', startDate: TODAY, timeEstimateMin: 120, mitDate: TODAY, todayOrderKey: 'a0' }),
      open({ id: 'due', startDate: TODAY, timeEstimateMin: 60, deadline: TODAY, todayOrderKey: 'a1' }),
      open({ id: 'timed', startDate: TODAY, timeEstimateMin: 60, startTime: '14:00', todayOrderKey: 'a2' }),
      open({ id: 'do', startDate: TODAY, timeEstimateMin: 60, priority: 'do', todayOrderKey: 'a3' }),
      open({ id: 'meh', startDate: TODAY, timeEstimateMin: 45, priority: 'eliminate', todayOrderKey: 'a4' }),
      open({ id: 'last', startDate: TODAY, timeEstimateMin: 30, todayOrderKey: 'a5' }),
    ];
    const [ins] = overcommitment({ tasks, today: TODAY });
    expect(ins!.key).toBe(`overcommit:${TODAY}`);
    expect(ins!.body).toBe('You usually finish about 3h of planned work on a day like this. Today has 6h 15m.');
    expect(ins!.basis).toBe('Based on your last 5 Mondays');
    // 375 planned vs 180: move "meh" (eliminate), then "last", then "do"
    expect(ins!.action!.op).toEqual({ type: 'moveToTomorrow', taskIds: ['meh', 'last', 'do'] });
  });
});

describe('insights: stale clean-up', () => {
  const old = (p: Partial<Task> = {}) => open({ modifiedAt: at(addDays(TODAY, -90)), ...p });

  it('finds quiet to-dos but not parked, repeating, waiting or due ones', () => {
    const tasks = [
      old({ id: 'a' }), old({ id: 'b' }), old({ id: 'c' }),
      old({ id: 'someday', bucket: 'someday' }),
      old({ id: 'rep', repeatTemplateId: 'r1' }),
      old({ id: 'future', startDate: addDays(TODAY, 3) }),
      old({ id: 'due', deadline: addDays(TODAY, 3) }),
      open({ id: 'fresh' }),
    ];
    expect(staleTasks(tasks, TODAY).map((t) => t.id).sort()).toEqual(['a', 'b', 'c']);
    const [ins] = staleCleanup({ tasks, today: TODAY });
    expect(ins!.body).toBe("3 to-dos haven't been touched since September. Keep them, park them in Someday, or let them go.");
    expect(ins!.action!.op.type).toBe('reviewStale');
  });

  it(`needs at least ${STALE_MIN}`, () => {
    expect(staleCleanup({ tasks: [old(), old()], today: TODAY })).toEqual([]);
  });
});

describe('insights: repeat detection', () => {
  it('maps steady gaps to calendar rules', () => {
    expect(ruleForGap(1, TODAY).freq).toBe('daily');
    expect(ruleForGap(7, TODAY)).toMatchObject({ freq: 'weekly', interval: 1, weekdays: [1] });
    expect(ruleForGap(14, TODAY)).toMatchObject({ freq: 'weekly', interval: 2 });
    expect(ruleForGap(31, TODAY)).toMatchObject({ freq: 'monthly', interval: 1 });
    expect(ruleForGap(365, TODAY)).toMatchObject({ freq: 'yearly' });
    expect(ruleForGap(10, TODAY)).toMatchObject({ freq: 'daily', interval: 10, afterCompletion: true });
  });

  it('suggests a repeat for a steady chore', () => {
    const tasks = [
      done('2026-09-01', { title: 'Pay rent (Sept)' }),
      done('2026-10-01', { title: 'Pay rent (Oct)' }),
      done('2026-11-02', { title: 'pay rent - Nov' }),
      done('2026-12-01', { title: 'Pay rent' }),
    ];
    const [ins] = repeatSuggestions({ tasks, today: TODAY });
    expect(ins!.key).toBe('repeat:pay rent');
    expect(ins!.title).toBe('“Pay rent” looks like a routine');
    expect(ins!.body).toContain('about every 30 days');
    expect(ins!.body).toContain('every month on the 1st');
    expect(ins!.basis).toBe('Based on 4 completions since Sep 1');
    const op = ins!.action!.op;
    expect(op.type === 'makeRepeat' && op.rule).toMatchObject({ freq: 'monthly', anchor: '2027-01-01' });
    expect(op.type === 'makeRepeat' && op.taskId).toBeNull();
  });

  it('targets an open copy when there is one, and skips chores that already repeat', () => {
    const history = [done('2026-11-23', { title: 'Water plants' }), done('2026-11-30', { title: 'Water plants' }), done('2026-12-07', { title: 'Water plants' })];
    const copy = open({ id: 'copy', title: 'Water plants' });
    const [ins] = repeatSuggestions({ tasks: [...history, copy], today: TODAY });
    const op = ins!.action!.op;
    expect(op.type === 'makeRepeat' && op.taskId).toBe('copy');
    expect(op.type === 'makeRepeat' && op.rule).toMatchObject({ freq: 'weekly', anchor: TODAY });
    const repeating = open({ title: 'Water plants', repeatTemplateId: 'r1' });
    expect(repeatSuggestions({ tasks: [...history, repeating], today: TODAY })).toEqual([]);
  });

  it('ignores irregular gaps, too few completions, and rhythms that stopped', () => {
    const irregular = ['2026-10-01', '2026-10-03', '2026-11-20', '2026-12-10'].map((d) => done(d, { title: 'Call mum' }));
    expect(repeatSuggestions({ tasks: irregular, today: TODAY })).toEqual([]);
    const two = ['2026-12-01', '2026-12-08'].map((d) => done(d, { title: 'Gym session' }));
    expect(repeatSuggestions({ tasks: two, today: TODAY })).toEqual([]);
    const stopped = ['2026-08-03', '2026-08-10', '2026-08-17'].map((d) => done(d, { title: 'Swim lesson' }));
    expect(repeatSuggestions({ tasks: stopped, today: TODAY })).toEqual([]);
  });
});

function insight(p: Partial<Insight>): Insight {
  return {
    key: 'k', kind: 'stale', title: '', body: '', basis: '', evidenceIds: [], confidence: 1, impact: 0.5, action: null, ...p,
  };
}

function fb(p: Partial<InsightFeedback>): InsightFeedback {
  return { id: Math.random().toString(36), insightKey: 'k', kind: 'stale', verdict: 'dismissed', at: NOW, snoozeUntil: null, ...p };
}

describe('insights: ranking and learning', () => {
  it('hides advice you answered, for as long as the answer says', () => {
    expect(isHidden('k', [], NOW)).toBe(false);
    expect(isHidden('k', [fb({ verdict: 'snoozed', snoozeUntil: NOW + 3 * DAY })], NOW + 2 * DAY)).toBe(true);
    expect(isHidden('k', [fb({ verdict: 'snoozed', snoozeUntil: NOW + 3 * DAY })], NOW + 4 * DAY)).toBe(false);
    expect(isHidden('k', [fb({ verdict: 'accepted' })], NOW + 6 * DAY)).toBe(true);
    expect(isHidden('k', [fb({ verdict: 'accepted' })], NOW + 8 * DAY)).toBe(false);
    expect(isHidden('k', [fb({ verdict: 'dismissed' })], NOW + 29 * DAY)).toBe(true);
    expect(isHidden('other', [fb({ verdict: 'dismissed' })], NOW)).toBe(false);
  });

  it('weights kinds by how you answer them, within bounds', () => {
    expect(kindWeight('stale', [])).toBe(1);
    const dismissals = Array.from({ length: 10 }, (_, i) => fb({ at: NOW + i }));
    expect(kindWeight('stale', dismissals)).toBe(0.2);
    expect(kindWeight('stale', [fb({ verdict: 'accepted' }), fb({ verdict: 'accepted' })])).toBe(1.5);
    expect(kindWeight('stale', [fb({ verdict: 'snoozed' })])).toBe(1);
  });

  it('orders by confidence × impact × weight and shows at most three', () => {
    const all = [
      insight({ key: 'a', impact: 0.3 }),
      insight({ key: 'b', impact: 0.9 }),
      insight({ key: 'c', kind: 'repeat', impact: 0.6 }),
      insight({ key: 'd', impact: 0.5 }),
      insight({ key: 'e', impact: 0.4, confidence: 0 }),
    ];
    expect(rankInsights(all, [], NOW).map((i) => i.key)).toEqual(['b', 'c', 'd']);
    // Dismissing stale advice twice lets the repeat kind lead
    const feedback = [fb({ insightKey: 'x' }), fb({ insightKey: 'y' })];
    expect(rankInsights(all, feedback, NOW)[0]!.key).toBe('c');
  });

  it('runs every detector end to end', () => {
    const tasks = [
      ...mondays(5, 120),
      open({ startDate: TODAY, timeEstimateMin: 300 }),
      ...['a', 'b', 'c'].map((id) => open({ id, modifiedAt: at(addDays(TODAY, -100)) })),
    ];
    const kinds = recommendations({ tasks, sprints: [], tags: [], projects: [] }, [], TODAY, NOW).map((i) => i.kind);
    expect(kinds).toEqual(['overcommit', 'stale']);
  });
});
