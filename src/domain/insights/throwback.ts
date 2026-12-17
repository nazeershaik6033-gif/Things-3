import type { BeliefEvidence, DailyTarget, DateStr, DayNote, Task } from '../../db/models';
import { addMonths, addYears, dateStrOf, dayOfMonth, monthName, yearOf } from '../dates';
import type { Insight } from './types';

/** Throwback: what you did and wrote a month and a year ago today. StoryPad's
 *  "on this day" idea, shown only on days that have something to show. A year
 *  ago wins over a month ago: one look back a day is plenty. */

const quote = (s: string) => `“${s.trim()}”`;

function firstLine(text: string, max = 90): string {
  const line = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export interface ThrowbackDay {
  date: DateStr;
  finished: Task[];
  target: DailyTarget | null;
  note: string;
  evidence: BeliefEvidence[];
}

export function throwbackFor(
  date: DateStr,
  data: { tasks: Task[]; targets: DailyTarget[]; dayNotes: DayNote[]; evidence: BeliefEvidence[] },
): ThrowbackDay | null {
  const finished = data.tasks
    .filter((t) => t.status === 'completed' && t.trashedAt === null && t.completedAt && dateStrOf(t.completedAt) === date)
    .sort((a, b) => a.completedAt! - b.completedAt!);
  const target = data.targets.find((t) => t.date === date && t.text.trim()) ?? null;
  const note = firstLine(data.dayNotes.find((n) => n.key === date)?.text ?? '');
  const evidence = data.evidence.filter((e) => e.date === date && e.text.trim());
  if (finished.length === 0 && !target && !note && evidence.length === 0) return null;
  return { date, finished, target, note, evidence };
}

function describe(day: ThrowbackDay): string {
  const parts: string[] = [];
  if (day.finished.length) {
    const names = day.finished.slice(0, 2).map((t) => quote(t.title || 'New To-Do'));
    const more = day.finished.length - names.length;
    parts.push(`You finished ${names.join(more ? ', ' : ' and ')}${more ? ` and ${more} more` : ''}.`);
  }
  if (day.target) {
    const verdict = day.target.outcome === 'hit' ? ' and hit it' : day.target.outcome === 'partial' ? ' and got partway' : '';
    parts.push(`Your target was ${quote(day.target.text)}${verdict}.`);
  }
  if (day.note) parts.push(`You wrote: ${quote(day.note)}`);
  if (day.evidence.length) parts.push(`Evidence you logged: ${quote(day.evidence[0]!.text)}`);
  return parts.join(' ');
}

export function throwback(args: {
  tasks: Task[];
  targets: DailyTarget[];
  dayNotes: DayNote[];
  evidence: BeliefEvidence[];
  today: DateStr;
}): Insight[] {
  const { today } = args;
  const candidates: [DateStr, string][] = [
    [addYears(today, -1), 'A year ago today'],
    [addMonths(today, -1), 'A month ago today'],
  ];
  for (const [date, title] of candidates) {
    // Feb 29 and the 31st have no twin in shorter months: the date shifts, so skip it
    if (dayOfMonth(date) !== dayOfMonth(today)) continue;
    const day = throwbackFor(date, args);
    if (!day) continue;
    const label = `${monthName(date).slice(0, 3)} ${dayOfMonth(date)}${yearOf(date) !== yearOf(today) ? `, ${yearOf(date)}` : ''}`;
    return [{
      key: `throwback:${date}`,
      kind: 'throwback',
      title,
      body: describe(day),
      basis: `From your Logbook and notes on ${label}`,
      evidenceIds: day.finished.map((t) => t.id),
      confidence: 1,
      impact: 0.3, // nice to see, never more urgent than advice
      action: null,
    }];
  }
  return [];
}
