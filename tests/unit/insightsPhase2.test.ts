import { describe, expect, it } from 'vitest';
import { newTask } from '../../src/db/mutations';
import type {
  DailyTarget, DateStr, EnergyLog, RoutineItem, RoutineLog, Sprint, Task, TaskEvent,
} from '../../src/db/models';
import { addDays, addMonths, addYears, weekdayOf } from '../../src/domain/dates';
import { chronicPostpones, POSTPONE_MIN } from '../../src/domain/insights/postpone';
import { habitRiskDays, usualTime, weekdayStats } from '../../src/domain/insights/habitRisk';
import { throwback } from '../../src/domain/insights/throwback';
import { bestWindow, buildSlotModel, suggestStart, windowFor } from '../../src/domain/insights/slot';
import { typicalMinutesForTags } from '../../src/domain/insights/estimate';
import { detectAll } from '../../src/domain/insights/rank';
import { habitReminderCalendar } from '../../src/domain/icsWrite';
import type { TimeBlock } from '../../src/domain/timeline';

const TODAY = '2026-12-17'; // a Thursday
const at = (d: DateStr, hhmm = '12:00') => new Date(`${d}T${hhmm}:00`).getTime();

function open(p: Partial<Task> = {}): Task {
  return newTask({ bucket: 'anytime', createdAt: at(addDays(TODAY, -40)), modifiedAt: at(TODAY), ...p });
}
function done(d: DateStr, hhmm: string, p: Partial<Task> = {}): Task {
  return newTask({ status: 'completed', completedAt: at(d, hhmm), bucket: 'anytime', ...p });
}

let n = 0;
function moved(taskId: string, day: DateStr, from: DateStr, to: DateStr): TaskEvent {
  return { id: `e${n++}`, taskId, at: at(day), kind: 'rescheduled', from, to };
}

describe('insights: chronic postponing', () => {
  const t = open({ id: 'bank', title: 'Call the bank', startDate: addDays(TODAY, 1) });

  it(`needs ${POSTPONE_MIN} recent pushes to a later day`, () => {
    const two = [moved('bank', addDays(TODAY, -5), '2026-12-12', '2026-12-13'), moved('bank', addDays(TODAY, -2), '2026-12-15', '2026-12-16')];
    expect(chronicPostpones({ tasks: [t], events: two, today: TODAY })).toEqual([]);
    // Pulling it earlier is not postponing
    const earlier = [...two, moved('bank', addDays(TODAY, -1), '2026-12-20', '2026-12-18')];
    expect(chronicPostpones({ tasks: [t], events: earlier, today: TODAY })).toEqual([]);
  });

  it('flags a to-do pushed back again and again, with Someday as the way out', () => {
    const events = [
      moved('bank', '2026-12-01', '2026-12-01', '2026-12-02'),
      moved('bank', '2026-12-05', '2026-12-05', '2026-12-08'),
      moved('bank', '2026-12-15', '2026-12-15', '2026-12-18'),
    ];
    const [ins] = chronicPostpones({ tasks: [t], events, today: TODAY });
    expect(ins!.key).toBe('postpone:bank');
    expect(ins!.title).toContain('Call the bank');
    expect(ins!.body).toMatch(/^Moved to a later day 3 times since Dec 1\./);
    expect(ins!.action!.op).toEqual({ type: 'someday', taskIds: ['bank'] });
  });

  it('ignores old patterns, finished to-dos and ones already parked', () => {
    const old = [0, 1, 2].map((i) => moved('bank', addDays(TODAY, -40 + i), '2026-11-01', '2026-11-02'));
    expect(chronicPostpones({ tasks: [t], events: old, today: TODAY })).toEqual([]);
    const recent = [0, 1, 2].map((i) => moved('bank', addDays(TODAY, -3 + i), '2026-12-01', '2026-12-02'));
    expect(chronicPostpones({ tasks: [{ ...t, status: 'completed' }], events: recent, today: TODAY })).toEqual([]);
    expect(chronicPostpones({ tasks: [{ ...t, bucket: 'someday' }], events: recent, today: TODAY })).toEqual([]);
  });
});

const habit: RoutineItem = {
  id: 'med', title: 'Meditate', note: '', orderKey: 'a', active: true, createdAt: at(addDays(TODAY, -60)), modifiedAt: 0,
};

/** A log for every day of the last 6 weeks except on the `skip` weekdays. */
function logsExcept(skip: number[], hhmm = '07:40'): RoutineLog[] {
  const out: RoutineLog[] = [];
  for (let k = 1; k <= 42; k++) {
    const d = addDays(TODAY, -k);
    if (skip.includes(weekdayOf(d))) continue;
    out.push({ id: `${d}:med`, date: d, itemId: 'med', completedAt: at(d, hhmm) });
  }
  return out;
}

describe('insights: habit risk days', () => {
  it('counts each weekday since the habit began', () => {
    const stats = weekdayStats(habit, logsExcept([6]), TODAY);
    expect(stats[6]).toEqual({ weekday: 6, samples: 6, misses: 6 });
    expect(stats[1]).toEqual({ weekday: 1, samples: 6, misses: 0 });
  });

  it('finds the weekday a habit slips and offers a reminder at the usual time', () => {
    const [ins] = habitRiskDays({ items: [habit], logs: logsExcept([6]), today: TODAY });
    expect(ins!.key).toBe('habitRisk:med');
    expect(ins!.title).toContain('Saturdays');
    expect(ins!.body).toBe('You missed it on 6 of the last 6 Saturdays, but keep it on 100% of other days. A Calendar reminder at 7:45 AM, on Saturdays only?');
    expect(ins!.action!.op).toEqual({ type: 'habitReminder', itemId: 'med', title: 'Meditate', weekdays: [6], time: '07:45', from: '2026-12-19' });
  });

  it('stays quiet for a habit kept every day, missed most days, or too new', () => {
    expect(habitRiskDays({ items: [habit], logs: logsExcept([]), today: TODAY })).toEqual([]);
    expect(habitRiskDays({ items: [habit], logs: logsExcept([1, 2, 3, 4, 5]), today: TODAY })).toEqual([]);
    const fresh = { ...habit, createdAt: at(addDays(TODAY, -20)) };
    expect(habitRiskDays({ items: [fresh], logs: logsExcept([6]), today: TODAY })).toEqual([]);
    expect(habitRiskDays({ items: [{ ...habit, active: false }], logs: logsExcept([6]), today: TODAY })).toEqual([]);
  });

  it('usual time rounds to the quarter hour, 9:00 without history', () => {
    expect(usualTime([])).toBe('09:00');
    expect(usualTime(logsExcept([], '21:52'))).toBe('21:45');
  });

  it('writes a weekly Calendar reminder on just those weekdays', () => {
    const ics = habitReminderCalendar({ itemId: 'med', title: 'Meditate', weekdays: [6, 0], time: '07:45', from: '2026-12-19' });
    expect(ics).toContain('DTSTART:20261219T074500');
    expect(ics).toContain('RRULE:FREQ=WEEKLY;BYDAY=SU,SA');
    expect(ics).toContain('BEGIN:VALARM');
    expect(ics).toContain('SUMMARY:Meditate');
  });
});

describe('insights: throwback', () => {
  const target = (date: DateStr, text: string, outcome: DailyTarget['outcome']): DailyTarget =>
    ({ date, text, taskId: null, outcome, reflection: '', setAt: 0, reviewedAt: null } as DailyTarget);

  it('says nothing on a day with nothing to look back on', () => {
    expect(throwback({ tasks: [], targets: [], dayNotes: [], evidence: [], today: TODAY })).toEqual([]);
  });

  it('prefers a year ago, and says what you did and wrote', () => {
    const yearAgo = addYears(TODAY, -1);
    const [ins] = throwback({
      tasks: [done(yearAgo, '10:00', { title: 'Launch v1' }), done(yearAgo, '11:00', { title: 'Thank the team' }), done(yearAgo, '15:00', { title: 'Sleep' }),
        done(addMonths(TODAY, -1), '10:00', { title: 'Month-old thing' })],
      targets: [target(yearAgo, 'Ship it', 'hit')],
      dayNotes: [{ key: yearAgo, text: '# Big day\nWe shipped.', updatedAt: 0 }],
      evidence: [],
      today: TODAY,
    });
    expect(ins!.key).toBe(`throwback:${yearAgo}`);
    expect(ins!.title).toBe('A year ago today');
    expect(ins!.body).toBe('You finished “Launch v1”, “Thank the team” and 1 more. Your target was “Ship it” and hit it. You wrote: “Big day”');
    expect(ins!.basis).toBe('From your Logbook and notes on Dec 17, 2025');
    expect(ins!.action).toBeNull();
  });

  it('falls back to a month ago, and skips dates that shifted', () => {
    const [ins] = throwback({ tasks: [done(addMonths(TODAY, -1), '10:00', { title: 'Book flights' })], targets: [], dayNotes: [], evidence: [], today: TODAY });
    expect(ins!.title).toBe('A month ago today');
    expect(ins!.body).toBe('You finished “Book flights”.');
    // Mar 31 → "a month ago" lands on Mar 3 (no Feb 31): not the same day, so nothing
    const mar31 = '2026-03-31';
    const shifted = addMonths(mar31, -1);
    expect(throwback({ tasks: [done(shifted, '10:00')], targets: [], dayNotes: [], evidence: [], today: mar31 })).toEqual([]);
  });
});

describe('insights: best time slot', () => {
  it('needs enough samples bunched into a window', () => {
    expect(bestWindow([540, 560], 8)).toBeNull();
    const spread = Array.from({ length: 16 }, (_, i) => 300 + i * 60);
    expect(bestWindow(spread, 8)).toBeNull();
    const bunched = [540, 550, 560, 600, 610, 620, 630, 900, 1000];
    expect(bestWindow(bunched, 8)).toEqual({ startMin: 540, endMin: 660, n: 9 });
  });

  const deep = { id: 'deep', title: 'deep-work', orderKey: 'a', parentId: null };

  it('learns per tag from finishes and sprints, then falls back to energy', () => {
    const tasks = [
      ...[0, 1, 2, 3, 4, 5].map((i) => done(addDays(TODAY, -i - 1), '09:20', { tagIds: ['deep'] })),
      ...[0, 1].map((i) => done(addDays(TODAY, -i - 10), '17:00', { tagIds: ['deep'] })),
    ];
    const withSprint = [...tasks, done(addDays(TODAY, -20), '18:00', { id: 'sp-task', tagIds: ['deep'] })];
    const sprints = [{ id: 's', taskId: 'sp-task', status: 'done', startedAt: at(addDays(TODAY, -20), '09:05'), date: addDays(TODAY, -20) } as Sprint];
    const model = buildSlotModel({ tasks: withSprint, sprints, energyLogs: [], tagTitle: (id) => (id === 'deep' ? deep.title : undefined), today: TODAY });
    const w = model.byTag.get('deep')!;
    expect([w.startMin, w.endMin]).toEqual([540, 660]);
    expect(w.basis).toBe('You get #deep-work done most often 9am–11am (10 times in 90 days)');

    const logs: EnergyLog[] = [];
    for (let d = 1; d <= 4; d++) {
      for (const [m, level] of [[480, 5], [500, 5], [780, 2], [800, 2], [1200, 3], [1220, 3]] as const) {
        logs.push({ id: `${d}-${m}`, at: 0, date: addDays(TODAY, -d), minuteOfDay: m, level });
      }
    }
    const energyOnly = buildSlotModel({ tasks: [], sprints: [], energyLogs: logs, tagTitle: () => undefined, today: TODAY });
    expect(energyOnly.overall).toMatchObject({ startMin: 480, basis: 'Your energy peaks around 8am' });
    expect(windowFor(open({ tagIds: ['other'] }), energyOnly)!.startMin).toBe(480);
    expect(buildSlotModel({ tasks: [], sprints: [], energyLogs: [], tagTitle: () => undefined, today: TODAY }).overall).toBeNull();
  });

  it('suggests the first free quarter hour inside the window that fits', () => {
    const w = { startMin: 540, endMin: 660, basis: '' };
    const t = open({ id: 't', timeEstimateMin: 45 });
    const block = (s: number, e: number, refId = 'x'): TimeBlock =>
      ({ key: `task:${refId}`, kind: 'task', refId, date: TODAY, title: '', startMin: s, endMin: e, done: false, editable: true });
    expect(suggestStart(t, w, [])).toBe(540);
    expect(suggestStart(t, w, [block(540, 600)])).toBe(600);
    expect(suggestStart(t, w, [block(540, 600)], 607)).toBe(615); // not before now, on a quarter hour
    expect(suggestStart(t, w, [block(540, 660)])).toBeNull();
    expect(suggestStart(t, w, [block(540, 600, 't')])).toBe(540); // its own old block doesn't count
  });
});

describe('insights: usual length for Quick Entry', () => {
  it('takes the median tracked time of the tag with most history', () => {
    const tracked = (d: DateStr, min: number, tags: string[]) => done(d, '10:00', { tagIds: tags, timeSpent: { [d]: min * 60 } });
    const tasks = [
      ...[40, 50, 55, 60, 70].map((m, i) => tracked(addDays(TODAY, -i - 1), m, ['w'])),
      ...[10, 10, 10, 10].map((m, i) => tracked(addDays(TODAY, -i - 1), m, ['x'])),
    ];
    expect(typicalMinutesForTags({ tasks, sprints: [], tagIds: ['w', 'x'], today: TODAY })).toEqual({ minutes: 55, n: 5, tagId: 'w' });
    expect(typicalMinutesForTags({ tasks, sprints: [], tagIds: ['x'], today: TODAY })).toBeNull();
    expect(typicalMinutesForTags({ tasks, sprints: [], tagIds: [], today: TODAY })).toBeNull();
  });
});

describe('insights: phase 2 detectors join the rest', () => {
  it('runs them through detectAll', () => {
    const t = open({ id: 'bank', title: 'Call the bank', startDate: TODAY });
    const events = [0, 1, 2].map((i) => moved('bank', addDays(TODAY, -i), '2026-12-01', '2026-12-09'));
    const kinds = detectAll({
      tasks: [t, done(addYears(TODAY, -1), '10:00', { title: 'Old win' })],
      sprints: [], tags: [], projects: [], events, habits: [habit], habitLogs: logsExcept([6]),
    }, TODAY).map((i) => i.kind).sort();
    expect(kinds).toEqual(['habitRisk', 'postpone', 'throwback']);
  });
});
