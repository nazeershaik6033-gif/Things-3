import type { DateStr, RoutineItem, RoutineLog } from '../../db/models';
import { addDays, dateStrOf, weekdayOf } from '../dates';
import { clamp, median, variant } from './common';
import type { Insight } from './types';

/** Habit risk days: a habit kept most days but missed on one or two weekdays.
 *  A reminder every day is noise; a reminder on the days it slips is help.
 *  (StoryPad sends its "on this day" notification only on days that have a
 *  memory, for the same reason.) */

/** Past occurrences of each weekday looked at. */
export const RISK_WEEKS = 6;
/** Of those, at least this many must exist since the habit was added. */
export const RISK_MIN_SAMPLES = 4;
/** A weekday is risky when it is missed at least this often… */
export const RISK_MISS_RATE = 0.5;
/** …while the other days are kept at least this often. */
export const RISK_OTHER_KEPT = 0.7;
const DEFAULT_TIME = '09:00';

const LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function dayList(days: number[]): string {
  const names = days.map((d) => `${LONG_DAYS[d]}s`);
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** When you usually tick it, to the quarter hour: the natural time to be
 *  reminded. Falls back to 9:00. */
export function usualTime(logs: RoutineLog[]): string {
  const mins = logs.map((l) => {
    const d = new Date(l.completedAt);
    return d.getHours() * 60 + d.getMinutes();
  });
  const m = median(mins.slice(-30));
  if (m === null) return DEFAULT_TIME;
  const q = Math.round(m / 15) * 15;
  return `${String(Math.floor(q / 60) % 24).padStart(2, '0')}:${String(q % 60).padStart(2, '0')}`;
}

export interface WeekdayStats {
  weekday: number;
  samples: number;
  misses: number;
}

/** Per weekday, over the last RISK_WEEKS weeks before today (today itself is
 *  still in play), the days the habit existed and the days it was missed. */
export function weekdayStats(item: RoutineItem, logs: RoutineLog[], today: DateStr): WeekdayStats[] {
  const created = dateStrOf(item.createdAt);
  const done = new Set(logs.filter((l) => l.itemId === item.id).map((l) => l.date));
  const stats: WeekdayStats[] = Array.from({ length: 7 }, (_, weekday) => ({ weekday, samples: 0, misses: 0 }));
  for (let k = 1; k <= RISK_WEEKS * 7; k++) {
    const d = addDays(today, -k);
    if (d < created) break;
    const s = stats[weekdayOf(d)]!;
    s.samples++;
    if (!done.has(d)) s.misses++;
  }
  return stats;
}

export function habitRiskDays(args: { items: RoutineItem[]; logs: RoutineLog[]; today: DateStr }): Insight[] {
  const { items, logs, today } = args;
  const out: Insight[] = [];
  for (const item of items) {
    if (!item.active) continue;
    const stats = weekdayStats(item, logs, today);
    const risky = stats.filter((s) => s.samples >= RISK_MIN_SAMPLES && s.misses / s.samples >= RISK_MISS_RATE);
    if (risky.length === 0 || risky.length > 2) continue; // missed most days is a different problem
    const others = stats.filter((s) => !risky.includes(s));
    const otherSamples = others.reduce((n, s) => n + s.samples, 0);
    const otherKept = otherSamples ? 1 - others.reduce((n, s) => n + s.misses, 0) / otherSamples : 0;
    if (otherSamples < RISK_MIN_SAMPLES * 2 || otherKept < RISK_OTHER_KEPT) continue;

    const mine = logs.filter((l) => l.itemId === item.id).sort((a, b) => a.completedAt - b.completedAt);
    const time = usualTime(mine);
    const weekdays = risky.map((s) => s.weekday).sort();
    const worst = risky.reduce((a, b) => (b.misses / b.samples > a.misses / a.samples ? b : a));
    const name = item.title.trim() || 'This habit';
    const [hh, mm] = time.split(':').map(Number) as [number, number];
    const clock = `${hh % 12 === 0 ? 12 : hh % 12}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${hh < 12 ? 'AM' : 'PM'}`;
    // The reminder series starts on the next risky day, today included
    let from = today;
    while (!weekdays.includes(weekdayOf(from))) from = addDays(from, 1);

    out.push({
      key: `habitRisk:${item.id}`,
      kind: 'habitRisk',
      title: variant([`“${name}” slips on ${dayList(weekdays)}`, `${dayList(weekdays)} are hard for “${name}”`], `${today}:${item.id}`),
      body: `You missed it on ${worst.misses} of the last ${worst.samples} ${LONG_DAYS[worst.weekday]}s, `
        + `but keep it on ${Math.round(otherKept * 100)}% of other days. A Calendar reminder at ${clock}, on ${dayList(weekdays)} only?`,
      basis: `Based on the last ${RISK_WEEKS} weeks of this habit`,
      evidenceIds: [item.id],
      confidence: clamp(worst.samples / RISK_WEEKS, 0.5, 1),
      impact: clamp(worst.misses / worst.samples, 0.4, 0.9),
      action: {
        label: 'Add the reminder',
        op: { type: 'habitReminder', itemId: item.id, title: name, weekdays, time, from },
      },
    });
  }
  return out;
}
