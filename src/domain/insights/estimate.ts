import type { DateStr, Project, Sprint, Tag, Task } from '../../db/models';
import { addDays, dateStrOf } from '../dates';
import { taskTimeByDay, totalSeconds } from '../timeTracking';
import { clamp, formatMinutes, median, niceMinutes, plural, sampleConfidence, variant } from './common';
import type { Insight } from './types';

/** Estimate calibration: per tag and per project, how long finished to-dos
 *  actually took against what you estimated. */

export const EST_MIN_SAMPLES = 5;
export const EST_WINDOW_DAYS = 90;
/** With too few in the window, fall back to the latest samples, but never
 *  older than this: last year's pace says little about this week's. */
export const EST_FALLBACK_DAYS = 180;
/** Inside this band the estimates are already good: say nothing. */
export const EST_GOOD_LOW = 0.8;
export const EST_GOOD_HIGH = 1.25;
/** A ratio past these is a forgotten timer or a typo, not a pattern. */
const OUTLIER_LOW = 0.1;
const OUTLIER_HIGH = 10;

interface Sample {
  taskId: string;
  day: DateStr;
  ratio: number;
  estimate: number;
}

interface Group {
  subject: string; // 'tag_<id>' | 'project_<id>'
  label: string; // '#writing' | 'Website Launch'
  samples: Sample[];
}

function samplesOf(tasks: Task[], sprints: Sprint[], since: DateStr): Sample[] {
  const out: Sample[] = [];
  for (const t of tasks) {
    if (t.status !== 'completed' || t.trashedAt !== null || !t.completedAt || !t.timeEstimateMin) continue;
    const day = dateStrOf(t.completedAt);
    if (day < since) continue;
    const spentMin = totalSeconds(taskTimeByDay(t, sprints)) / 60;
    if (spentMin < 1) continue; // never tracked: no evidence either way
    const ratio = spentMin / t.timeEstimateMin;
    if (ratio < OUTLIER_LOW || ratio > OUTLIER_HIGH) continue;
    out.push({ taskId: t.id, day, ratio, estimate: t.timeEstimateMin });
  }
  return out;
}

function groupSamples(
  samples: Sample[], byId: Map<string, Task>, tags: Tag[], projects: Project[],
): Group[] {
  const tagTitle = new Map(tags.map((t) => [t.id, t.title]));
  const projectTitle = new Map(projects.map((p) => [p.id, p.title]));
  const groups = new Map<string, Group>();
  const add = (subject: string, label: string, s: Sample) => {
    const g = groups.get(subject) ?? { subject, label, samples: [] };
    g.samples.push(s);
    groups.set(subject, g);
  };
  for (const s of samples) {
    const t = byId.get(s.taskId)!;
    for (const id of t.tagIds) {
      const title = tagTitle.get(id);
      if (title) add(`tag_${id}`, `#${title}`, s);
    }
    if (t.projectId && projectTitle.has(t.projectId)) {
      add(`project_${t.projectId}`, projectTitle.get(t.projectId) || 'New Project', s);
    }
  }
  return [...groups.values()];
}

/** The to-dos a group covers, among the given ones. */
function inGroup(t: Task, subject: string): boolean {
  if (subject.startsWith('tag_')) return t.tagIds.includes(subject.slice(4));
  return t.projectId === subject.slice(8);
}

export function estimateCalibration(args: {
  tasks: Task[];
  sprints: Sprint[];
  tags: Tag[];
  projects: Project[];
  today: DateStr;
}): Insight[] {
  const { tasks, sprints, tags, projects, today } = args;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const recent = groupSamples(samplesOf(tasks, sprints, addDays(today, -EST_WINDOW_DAYS)), byId, tags, projects);
  const older = groupSamples(samplesOf(tasks, sprints, addDays(today, -EST_FALLBACK_DAYS)), byId, tags, projects);
  const olderBySubject = new Map(older.map((g) => [g.subject, g]));

  const out: Insight[] = [];
  const subjects = new Set([...recent.map((g) => g.subject), ...older.map((g) => g.subject)]);
  for (const subject of subjects) {
    let group = recent.find((g) => g.subject === subject);
    let basis: string;
    if (group && group.samples.length >= EST_MIN_SAMPLES) {
      basis = `Based on ${plural(group.samples.length, 'finished to-do')} in the last ${EST_WINDOW_DAYS} days`;
    } else {
      // Fallback: the latest few, as long as they are not stale
      const g = olderBySubject.get(subject);
      if (!g || g.samples.length < EST_MIN_SAMPLES) continue;
      const latest = [...g.samples].sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, EST_MIN_SAMPLES);
      group = { ...g, samples: latest };
      basis = `Based on your last ${plural(latest.length, 'finished to-do')}`;
    }

    const ratios = group.samples.map((s) => s.ratio);
    const r = median(ratios)!;
    if (r >= EST_GOOD_LOW && r <= EST_GOOD_HIGH) continue;

    const slow = r > 1;
    const agreeing = ratios.filter((x) => (slow ? x > 1 : x < 1)).length / ratios.length;
    const typical = median(group.samples.map((s) => s.estimate))!;
    const suggested = niceMinutes(typical * r);
    if (suggested === niceMinutes(typical)) continue;

    const open = tasks.filter((t) =>
      t.status === 'open' && t.trashedAt === null && !!t.timeEstimateMin && inGroup(t, subject),
    );
    const times = r >= 2 ? `${r.toFixed(1)}×` : slow ? `${Math.round((r - 1) * 100)}% longer than` : `${Math.round((1 - r) * 100)}% less than`;
    const title = slow
      ? variant([`${group.label} takes longer than you plan`, `${group.label} runs over its estimates`], `${today}:${subject}`)
      : variant([`${group.label} goes faster than you plan`, `${group.label} beats its estimates`], `${today}:${subject}`);
    const body = `These to-dos took ${times} your estimate. A ${formatMinutes(typical)} estimate is closer to ${formatMinutes(suggested)}.`;

    out.push({
      key: `estimate:${subject}`,
      kind: 'estimate',
      title,
      body,
      basis,
      evidenceIds: group.samples.map((s) => s.taskId),
      confidence: sampleConfidence(ratios.length, EST_MIN_SAMPLES) * agreeing,
      impact: clamp(Math.abs(Math.log2(r)), 0.2, 1) * (open.length > 0 ? 1 : 0.6),
      action: open.length > 0
        ? {
          label: `Adjust ${plural(open.length, 'open estimate')}`,
          op: { type: 'scaleEstimates', taskIds: open.map((t) => t.id), ratio: r },
        }
        : null,
    });
  }
  return out;
}

/** Quick Entry's hint: how long to-dos with one of these tags actually took
 *  (tracked time of finished ones in the last 90 days, median, rounded to a
 *  number people type). Picks the tag with the most history. Null below the
 *  minimum, or when nothing was tracked. */
export function typicalMinutesForTags(args: {
  tasks: Task[];
  sprints: Sprint[];
  tagIds: string[];
  today: DateStr;
}): { minutes: number; n: number; tagId: string } | null {
  if (args.tagIds.length === 0) return null;
  const since = addDays(args.today, -EST_WINDOW_DAYS);
  let best: { minutes: number; n: number; tagId: string } | null = null;
  for (const tagId of args.tagIds) {
    const spent: number[] = [];
    for (const t of args.tasks) {
      if (t.status !== 'completed' || t.trashedAt !== null || !t.completedAt || !t.tagIds.includes(tagId)) continue;
      if (dateStrOf(t.completedAt) < since) continue;
      const min = totalSeconds(taskTimeByDay(t, args.sprints)) / 60;
      if (min >= 1 && min <= 12 * 60) spent.push(min);
    }
    if (spent.length < EST_MIN_SAMPLES) continue;
    if (!best || spent.length > best.n) best = { minutes: niceMinutes(median(spent)!), n: spent.length, tagId };
  }
  return best;
}
