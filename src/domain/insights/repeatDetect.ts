import type { DateStr, RepeatRule, Task } from '../../db/models';
import { addDays, addMonths, addYears, dateStrOf, dayOfMonth, daysBetween, monthName, weekdayOf, yearOf } from '../dates';
import { describeRule, normalizeRule } from '../repeat';
import { clamp, median, normalizeTitle, plural, sampleConfidence } from './common';
import type { Insight } from './types';

/** Repeat detection: the same chore finished at a steady rhythm, without a
 *  repeat rule. The maths is the one StoryPad uses to predict a cycle: group
 *  the dates, take the gaps, trust the median only when the gaps agree and
 *  the latest one is recent. */

export const REP_MIN = 3;
/** Every gap must sit within this share of the median gap (and at least a day). */
export const REP_SPREAD = 0.25;
const MIN_TITLE = 3;

/** The rule a steady gap of `gap` days reads as, anchored on `next`. Calendar
 *  rhythms become calendar rules; anything else repeats after completion. */
export function ruleForGap(gap: number, next: DateStr): RepeatRule {
  const base = { anchor: next, until: null, afterCompletion: false, weekdays: [] as number[], monthMode: 'day' as const };
  const near = (target: number, tol: number) => Math.abs(gap - target) <= tol;
  if (gap <= 1.5) return normalizeRule({ ...base, freq: 'daily', interval: 1 });
  if (near(7, 1)) return normalizeRule({ ...base, freq: 'weekly', interval: 1, weekdays: [weekdayOf(next)] });
  if (near(14, 1.5)) return normalizeRule({ ...base, freq: 'weekly', interval: 2, weekdays: [weekdayOf(next)] });
  if (near(30.4, 3)) return normalizeRule({ ...base, freq: 'monthly', interval: 1 });
  if (near(91, 6)) return normalizeRule({ ...base, freq: 'monthly', interval: 3 });
  if (near(365, 8)) return normalizeRule({ ...base, freq: 'yearly', interval: 1 });
  return normalizeRule({ ...base, freq: 'daily', interval: Math.round(gap), afterCompletion: true });
}

/** "Aug 17", or "Aug 17, 2025" in another year. */
function shortDate(d: DateStr, today: DateStr): string {
  const md = `${monthName(d).slice(0, 3)} ${dayOfMonth(d)}`;
  return yearOf(d) === yearOf(today) ? md : `${md}, ${yearOf(d)}`;
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function nextAfter(rule: RepeatRule, last: DateStr, gap: number): DateStr {
  if (rule.afterCompletion || rule.freq === 'daily' || rule.freq === 'weekly') return addDays(last, Math.round(gap));
  if (rule.freq === 'monthly') return addMonths(last, rule.interval);
  return addYears(last, rule.interval);
}

export function repeatSuggestions(args: { tasks: Task[]; today: DateStr }): Insight[] {
  const { tasks, today } = args;
  const done = new Map<string, Task[]>();
  const openByTitle = new Map<string, Task[]>();
  for (const t of tasks) {
    if (t.trashedAt !== null) continue;
    const key = normalizeTitle(t.title);
    if (key.length < MIN_TITLE) continue;
    if (t.status === 'open') openByTitle.set(key, [...(openByTitle.get(key) ?? []), t]);
    else if (t.status === 'completed' && t.completedAt && !t.repeatTemplateId) {
      done.set(key, [...(done.get(key) ?? []), t]);
    }
  }

  const out: Insight[] = [];
  for (const [key, group] of done) {
    const open = openByTitle.get(key) ?? [];
    if (open.some((t) => t.repeatTemplateId)) continue; // already repeats
    if (tasks.some((t) => t.repeatTemplateId && normalizeTitle(t.title) === key)) continue;

    const days = [...new Set(group.map((t) => dateStrOf(t.completedAt!)))].sort();
    if (days.length < REP_MIN) continue;
    const gaps = days.slice(1).map((d, i) => daysBetween(days[i]!, d));
    const gap = median(gaps)!;
    if (gap < 1 || gap > 400) continue;
    const tolerance = Math.max(1, gap * REP_SPREAD);
    if (!gaps.every((g) => Math.abs(g - gap) <= tolerance)) continue;

    // Stale: the rhythm stopped. Two missed beats and a week's grace.
    const last = days[days.length - 1]!;
    if (daysBetween(last, today) > 2 * gap + 7) continue;

    const probe = ruleForGap(gap, addDays(last, Math.round(gap)));
    let next = nextAfter(probe, last, gap);
    if (next < today) next = today;
    const rule = ruleForGap(gap, next);
    const latest = [...group].sort((a, b) => b.completedAt! - a.completedAt!)[0]!;
    const target = open.find((t) => !t.repeatTemplateId) ?? null;
    const label = latest.title.trim() || 'This to-do';

    out.push({
      key: `repeat:${key}`,
      kind: 'repeat',
      title: `“${label}” looks like a routine`,
      body: `You've done it ${plural(days.length, 'time')}, about every ${plural(Math.round(gap), 'day')}. Make it repeat (${lowerFirst(describeRule(rule))}) so you don't have to remember?`,
      basis: `Based on ${plural(days.length, 'completion')} since ${shortDate(days[0]!, today)}`,
      evidenceIds: group.map((t) => t.id),
      confidence: sampleConfidence(days.length, REP_MIN),
      impact: clamp(0.4 + 0.1 * (days.length - REP_MIN), 0.4, 0.8),
      action: {
        label: 'Make it repeat',
        op: { type: 'makeRepeat', taskId: target?.id ?? null, templateTaskId: latest.id, rule },
      },
    });
  }
  return out;
}
