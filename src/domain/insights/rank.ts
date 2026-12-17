import type {
  BeliefEvidence, DailyTarget, DateStr, DayNote, HealthDay, InsightFeedback, InsightVerdict, Project, RoutineItem, RoutineLog,
  Sprint, Tag, Task, TaskEvent,
} from '../../db/models';
import { clamp } from './common';
import { estimateCalibration } from './estimate';
import { habitRiskDays } from './habitRisk';
import { chronicPostpones } from './postpone';
import { throwback } from './throwback';
import { targetCoaching } from './target';
import { sleepAndOutput } from './sleep';
import { overcommitment } from './overcommit';
import { repeatSuggestions } from './repeatDetect';
import { staleCleanup } from './stale';
import type { Insight } from './types';

/** Ranking and the learning loop. The detectors study your data; this studies
 *  how you answer them. A kind you keep dismissing fades, a kind you act on
 *  rises, and nothing is said twice in a row. No model, no training. */

/** At most this many a day, so the card stays calm. */
export const MAX_SHOWN = 3;
/** After you act on one, the same advice waits this long. */
export const ACCEPT_COOLDOWN_DAYS = 7;
/** After "Not useful", the same advice waits this long. */
export const DISMISS_COOLDOWN_DAYS = 30;
/** "Later" hides it for this long. */
export const SNOOZE_DAYS = 3;
/** How many recent answers per kind decide its weight. */
const WEIGHT_WINDOW = 20;
const DAY = 86_400_000;

function latestFor(key: string, feedback: InsightFeedback[]): InsightFeedback | null {
  let best: InsightFeedback | null = null;
  for (const f of feedback) if (f.insightKey === key && (!best || f.at > best.at)) best = f;
  return best;
}

/** Whether your last answer to this exact advice still keeps it hidden. */
export function isHidden(key: string, feedback: InsightFeedback[], now: number): boolean {
  const f = latestFor(key, feedback);
  if (!f) return false;
  const wait: Record<InsightVerdict, number> = {
    snoozed: f.snoozeUntil !== null ? f.snoozeUntil - f.at : SNOOZE_DAYS * DAY,
    accepted: ACCEPT_COOLDOWN_DAYS * DAY,
    dismissed: DISMISS_COOLDOWN_DAYS * DAY,
  };
  return now < f.at + wait[f.verdict];
}

/** Acted-on kinds rise, dismissed kinds fade; smoothed and bounded so one
 *  answer never silences a kind for good. Snoozes are neutral. */
export function kindWeight(kind: string, feedback: InsightFeedback[]): number {
  const recent = feedback
    .filter((f) => f.kind === kind && f.verdict !== 'snoozed')
    .sort((a, b) => a.at - b.at)
    .slice(-WEIGHT_WINDOW);
  const acc = recent.filter((f) => f.verdict === 'accepted').length;
  const dis = recent.filter((f) => f.verdict === 'dismissed').length;
  return clamp((acc + 1) / (dis + 1), 0.2, 1.5);
}

export function rankInsights(all: Insight[], feedback: InsightFeedback[], now: number, max = MAX_SHOWN): Insight[] {
  return all
    .filter((i) => !isHidden(i.key, feedback, now))
    .map((i) => ({ i, score: i.confidence * i.impact * kindWeight(i.kind, feedback) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.i.key < b.i.key ? -1 : 1))
    .slice(0, max)
    .map((x) => x.i);
}

export interface InsightData {
  tasks: Task[];
  sprints: Sprint[];
  tags: Tag[];
  projects: Project[];
  /** Phase 2 inputs; optional so a caller can leave a detector out. */
  events?: TaskEvent[];
  habits?: RoutineItem[];
  habitLogs?: RoutineLog[];
  targets?: DailyTarget[];
  dayNotes?: DayNote[];
  evidence?: BeliefEvidence[];
  /** Phase 3 input. */
  healthDays?: HealthDay[];
}

/** Every detector over the same data, unranked. */
export function detectAll(data: InsightData, today: DateStr): Insight[] {
  return [
    ...overcommitment({ tasks: data.tasks, today }),
    ...estimateCalibration({ ...data, today }),
    ...repeatSuggestions({ tasks: data.tasks, today }),
    ...staleCleanup({ tasks: data.tasks, today }),
    ...chronicPostpones({ tasks: data.tasks, events: data.events ?? [], today }),
    ...habitRiskDays({ items: data.habits ?? [], logs: data.habitLogs ?? [], today }),
    ...throwback({
      tasks: data.tasks, targets: data.targets ?? [], dayNotes: data.dayNotes ?? [], evidence: data.evidence ?? [], today,
    }),
    ...targetCoaching({ targets: data.targets ?? [], tasks: data.tasks, today }),
    ...sleepAndOutput({ healthDays: data.healthDays ?? [], tasks: data.tasks, today }),
  ];
}

/** What the "For you" card shows. */
export function recommendations(
  data: InsightData, feedback: InsightFeedback[], today: DateStr, now: number,
): Insight[] {
  return rankInsights(detectAll(data, today), feedback, now);
}
