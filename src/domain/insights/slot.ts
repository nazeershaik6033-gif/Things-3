import type { DateStr, EnergyLog, Sprint, Task } from '../../db/models';
import { addDays, dateStrOf } from '../dates';
import { analyzeEnergy } from '../focus';
import { DAY_MIN, taskDuration, type TimeBlock } from '../timeline';
import { plural } from './common';

/** Best time slot: when you actually get a kind of to-do done. Learned from
 *  the hour you finish to-dos of each tag (and the hour focus sprints on them
 *  start), falling back to all your to-dos, then to your energy peak. */

export const SLOT_WINDOW_DAYS = 90;
export const SLOT_MIN_TAG = 8;
export const SLOT_MIN_ALL = 12;
/** A window must hold at least this share of the samples to beat chance
 *  (two hours of a ~16-hour waking day is 12%). */
export const SLOT_MIN_SHARE = 0.35;
export const SLOT_LEN_MIN = 120;
/** Windows start between 5:00 and 21:00. */
const FIRST_HOUR = 5;
const LAST_HOUR = 21;
const STEP = 15;

export interface SlotWindow {
  startMin: number;
  endMin: number;
  basis: string;
}

export interface SlotModel {
  byTag: Map<string, SlotWindow>;
  overall: SlotWindow | null;
}

function minuteOf(ms: number): number {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes();
}

/** The two-hour window holding the most samples, if it holds enough of them. */
export function bestWindow(minutes: number[], min: number): { startMin: number; endMin: number; n: number } | null {
  if (minutes.length < min) return null;
  let best = { start: -1, count: 0, lead: 0 };
  for (let h = FIRST_HOUR; h <= LAST_HOUR; h++) {
    const s = h * 60;
    const count = minutes.filter((m) => m >= s && m < s + SLOT_LEN_MIN).length;
    // On a tie, the window whose first hour has the work in it: 9–11 rather
    // than 8–10 when nothing happens before 9.
    const lead = minutes.filter((m) => m >= s && m < s + 60).length;
    if (count > best.count || (count === best.count && lead > best.lead)) best = { start: s, count, lead };
  }
  if (best.start < 0 || best.count / minutes.length < SLOT_MIN_SHARE) return null;
  return { startMin: best.start, endMin: best.start + SLOT_LEN_MIN, n: minutes.length };
}

function hourLabel(min: number): string {
  const h = Math.floor(min / 60) % 24;
  return `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'am' : 'pm'}`;
}

export function buildSlotModel(args: {
  tasks: Task[];
  sprints: Sprint[];
  energyLogs: EnergyLog[];
  tagTitle: (id: string) => string | undefined;
  today: DateStr;
}): SlotModel {
  const since = addDays(args.today, -SLOT_WINDOW_DAYS);
  const byTagMinutes = new Map<string, number[]>();
  const all: number[] = [];
  const byId = new Map(args.tasks.map((t) => [t.id, t]));
  const add = (t: Task, at: number) => {
    const m = minuteOf(at);
    all.push(m);
    for (const tag of t.tagIds) byTagMinutes.set(tag, [...(byTagMinutes.get(tag) ?? []), m]);
  };
  for (const t of args.tasks) {
    if (t.status !== 'completed' || t.trashedAt !== null || !t.completedAt) continue;
    if (dateStrOf(t.completedAt) < since) continue;
    add(t, t.completedAt);
  }
  // A sprint on a to-do says when the work happened, not just when it was ticked
  for (const s of args.sprints) {
    if (s.status !== 'done' || !s.startedAt || !s.taskId || s.date < since) continue;
    const t = byId.get(s.taskId);
    if (t) add(t, s.startedAt);
  }

  const byTag = new Map<string, SlotWindow>();
  for (const [tag, minutes] of byTagMinutes) {
    const w = bestWindow(minutes, SLOT_MIN_TAG);
    const title = args.tagTitle(tag);
    if (w && title) {
      byTag.set(tag, { ...w, basis: `You get #${title} done most often ${hourLabel(w.startMin)}–${hourLabel(w.endMin)} (${plural(w.n, 'time')} in ${SLOT_WINDOW_DAYS} days)` });
    }
  }

  let overall: SlotWindow | null = null;
  const w = bestWindow(all, SLOT_MIN_ALL);
  if (w) {
    overall = { ...w, basis: `You get most done ${hourLabel(w.startMin)}–${hourLabel(w.endMin)} (${plural(w.n, 'to-do')} in ${SLOT_WINDOW_DAYS} days)` };
  } else {
    const energy = analyzeEnergy(args.energyLogs);
    if (energy.kind !== 'insufficient' && energy.peakHour !== null) {
      const s = Math.min(Math.max(energy.peakHour, FIRST_HOUR), LAST_HOUR) * 60;
      overall = { startMin: s, endMin: s + SLOT_LEN_MIN, basis: `Your energy peaks around ${hourLabel(s)}` };
    }
  }
  return { byTag, overall };
}

/** The window for one to-do: its best-known tag, else the overall one. */
export function windowFor(t: Task, model: SlotModel): SlotWindow | null {
  let best: SlotWindow | null = null;
  for (const tag of t.tagIds) {
    const w = model.byTag.get(tag);
    if (w && (!best || w.startMin < best.startMin)) best = w;
  }
  return best ?? model.overall;
}

/** The first free start inside the window where the whole to-do fits, on a
 *  quarter hour, not before `notBefore` (now, on today). Null when the window
 *  is full or over. */
export function suggestStart(
  t: Task, window: SlotWindow, blocks: TimeBlock[], notBefore = 0,
): number | null {
  const len = taskDuration(t);
  const busy = blocks.filter((b) => !(b.kind === 'task' && b.refId === t.id));
  let start = Math.max(window.startMin, Math.ceil(notBefore / STEP) * STEP);
  for (; start < window.endMin && start + len <= DAY_MIN; start += STEP) {
    const end = start + len;
    if (!busy.some((b) => b.startMin < end && start < b.endMin)) return start;
  }
  return null;
}
