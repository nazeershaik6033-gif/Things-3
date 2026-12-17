import type { DateStr, RepeatRule } from '../../db/models';

/** The kinds of recommendation the engine can make. Phase 1 builds the first
 *  four; the rest are planned in docs/storypad-ai-rea.md. */
export type InsightKind = 'estimate' | 'overcommit' | 'stale' | 'repeat';

/** What a recommendation's button does. Each one is a plain description, so
 *  the domain stays pure; app/insights.ts carries it out as one undoable action. */
export type InsightAction =
  | { type: 'moveToTomorrow'; taskIds: string[] }
  | { type: 'scaleEstimates'; taskIds: string[]; ratio: number }
  | { type: 'reviewStale'; taskIds: string[] }
  | { type: 'makeRepeat'; taskId: string | null; templateTaskId: string; rule: RepeatRule };

export interface InsightButton {
  label: string;
  op: InsightAction;
}

export interface Insight {
  /** `${kind}:${subject}`, stable from day to day for the same advice. */
  key: string;
  kind: InsightKind;
  title: string;
  body: string;
  /** What it's based on, in plain words. Always shown. */
  basis: string;
  /** The to-dos behind it, so it can be checked. */
  evidenceIds: string[];
  /** 0..1, from how much data there is and how consistent it is. */
  confidence: number;
  /** 0..1, roughly how much following it would help. */
  impact: number;
  action: InsightButton | null;
}

/** Everything the detectors read. Plain rows, passed in so tests can build them. */
export interface InsightInput {
  today: DateStr;
  now: number;
}
