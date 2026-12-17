import type { DateStr, HealthDay, Task } from '../../db/models';
import { addDays, dateStrOf } from '../dates';
import { GOOD_NIGHT_MIN } from '../health';
import { formatMinutes, plural, sampleConfidence } from './common';
import type { Insight } from './types';

/** Sleep and output: how the night's sleep lines up with the to-dos you finish
 *  that day. Said as a correlation and only when it is clear: enough nights,
 *  enough of each kind, a real rank correlation and a real difference. */

export const SLEEP_WINDOW_DAYS = 60;
export const SLEEP_MIN_NIGHTS = 14;
export const SLEEP_MIN_GROUP = 5;
export const SLEEP_MIN_R = 0.3;
/** Short nights must line up with at least this much less done. */
export const SLEEP_MIN_DROP = 0.2;

/** Ranks with ties averaged, for Spearman's correlation. */
function ranks(xs: number[]): number[] {
  const order = xs.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(xs.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]![1]] = r;
    i = j + 1;
  }
  return out;
}

/** Spearman's rank correlation, or null when either side doesn't vary. */
export function spearman(a: number[], b: number[]): number | null {
  if (a.length !== b.length || a.length < 3) return null;
  const ra = ranks(a);
  const rb = ranks(b);
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const ma = mean(ra);
  const mb = mean(rb);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < ra.length; i++) {
    num += (ra[i]! - ma) * (rb[i]! - mb);
    da += (ra[i]! - ma) ** 2;
    db += (rb[i]! - mb) ** 2;
  }
  return da === 0 || db === 0 ? null : num / Math.sqrt(da * db);
}

export interface SleepPairs {
  nights: { date: DateStr; asleepMin: number; done: number }[];
  r: number | null;
}

/** Each night (keyed by the day you woke) paired with to-dos finished that day. */
export function sleepPairs(days: HealthDay[], tasks: Task[], today: DateStr): SleepPairs {
  const since = addDays(today, -SLEEP_WINDOW_DAYS);
  const doneOn = new Map<DateStr, number>();
  for (const t of tasks) {
    if (t.status !== 'completed' || t.trashedAt !== null || !t.completedAt) continue;
    const d = dateStrOf(t.completedAt);
    doneOn.set(d, (doneOn.get(d) ?? 0) + 1);
  }
  const nights = days
    .filter((d) => d.sleep && d.date >= since && d.date < today)
    .map((d) => ({ date: d.date, asleepMin: d.sleep!.asleepMin, done: doneOn.get(d.date) ?? 0 }));
  return { nights, r: spearman(nights.map((n) => n.asleepMin), nights.map((n) => n.done)) };
}

export function sleepAndOutput(args: { healthDays: HealthDay[]; tasks: Task[]; today: DateStr }): Insight[] {
  const { nights, r } = sleepPairs(args.healthDays, args.tasks, args.today);
  if (nights.length < SLEEP_MIN_NIGHTS || r === null || r < SLEEP_MIN_R) return [];
  const short = nights.filter((n) => n.asleepMin < GOOD_NIGHT_MIN);
  const long = nights.filter((n) => n.asleepMin >= GOOD_NIGHT_MIN);
  if (short.length < SLEEP_MIN_GROUP || long.length < SLEEP_MIN_GROUP) return [];
  const avg = (xs: { done: number }[]) => xs.reduce((s, n) => s + n.done, 0) / xs.length;
  const a = avg(short);
  const b = avg(long);
  if (b <= 0 || (b - a) / b < SLEEP_MIN_DROP) return [];
  const one = (x: number) => (Math.round(x * 10) / 10).toString();
  return [{
    key: 'sleep:done',
    kind: 'sleep',
    title: 'Your sleep shows up in your lists',
    body: `After nights under ${formatMinutes(GOOD_NIGHT_MIN)} you finish about ${one(a)} to-dos; after longer nights, about ${one(b)} `
      + `(${Math.round(((b - a) / b) * 100)}% fewer). It's a correlation, not proof, but worth protecting a night before a big day.`,
    basis: `Based on ${plural(nights.length, 'night')} of sleep data in the last ${SLEEP_WINDOW_DAYS} days`,
    evidenceIds: [],
    confidence: sampleConfidence(nights.length, SLEEP_MIN_NIGHTS) * Math.min(1, r / 0.5),
    impact: 0.45,
    action: null,
  }];
}
