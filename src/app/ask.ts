import { db } from '../db/db';
import { aiChat, openInClaude, providerLabel } from '../net/ai';
import { aiConfig } from './settings';
import { coach, coachInApp } from './coach';
import { showToast } from './focusState';
import { currentDate } from './currentDate';
import {
  askMessages, askPrompt, contextRows, parseAnswer, retrieve, type AnswerPart, type AskData, type AskRow,
} from '../domain/insights/ask';

/** Ask your history: the app half. Retrieval runs on the device; only the
 *  matching rows go to the provider, and only when you press Ask. */

export async function loadAskData(): Promise<AskData> {
  const [tasks, projects, areas, tags, sprints, events, dayNotes] = await Promise.all([
    db.tasks.toArray(), db.projects.toArray(), db.areas.toArray(), db.tags.toArray(),
    db.sprints.toArray(), db.taskEvents.toArray(), db.dayNotes.toArray(),
  ]);
  return { tasks, projects, areas, tags, sprints, events, dayNotes };
}

export interface AskPlan {
  question: string;
  /** Titles are in the rows (the coach's "Include to-do titles" switch). */
  withTitles: boolean;
  rows: AskRow[];
  notes: { ref: string; date: string; text: string }[];
  refs: Map<string, string>;
  rangeLabel: string | null;
}

/** What would be sent for this question, without sending anything. */
export function planAsk(question: string, data: AskData, today = currentDate()): AskPlan {
  const { notes: withNotes, titles: withTitles } = coach();
  const found = retrieve(question, data, today, withNotes);
  const ctx = contextRows(found, data, withNotes, withTitles);
  return { question, withTitles, ...ctx, rangeLabel: found.range?.label ?? null };
}

export interface AskAnswer {
  parts: AnswerPart[];
  cited: string[];
  provider: string;
}

/** Send the question with its rows. Returns null for the Claude hand-off,
 *  where the answer arrives in the Claude app instead. */
export async function askHistory(plan: AskPlan, onStatus?: (s: string) => void, today = currentDate()): Promise<AskAnswer | null> {
  const ctx = { rows: plan.rows, notes: plan.notes, refs: plan.refs };
  if (!coachInApp()) {
    await openInClaude(askPrompt(plan.question, today, ctx));
    showToast('Question copied — opening Claude');
    return null;
  }
  const text = await aiChat(aiConfig(), askMessages(plan.question, today, ctx), 600, onStatus);
  return { ...parseAnswer(text, plan.refs), provider: providerLabel(aiConfig()) };
}
