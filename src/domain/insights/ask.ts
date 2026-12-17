import type { Area, DateStr, DayNote, Project, Sprint, Tag, Task, TaskEvent } from '../../db/models';
import { addDays, addMonths, dateStrOf, fromDateStr, toDateStr } from '../dates';
import { taskTimeByDay, totalSeconds } from '../timeTracking';
import { isPostpone } from './events';
import type { ChatMessage } from '../../net/ai';

/** Ask your history (phase 4 of docs/storypad-ai-rea.md): a question about
 *  your own to-dos, answered from the rows that match it. Retrieval happens
 *  here, on the device, with no embeddings: keywords and dates are enough at
 *  this size. Only the matching rows are sent, under short refs, and the
 *  answer must cite them, so every claim links back to a to-do. */

export const ASK_MAX_ROWS = 25;
const NOTE_MAX = 300;

const STOP = new Set((
  'a an and are as at be been but by can could did do does doing done for from had has have how i if in into is it its '
  + 'just me my of on or our so than that the their them then there these they this to was we were what when where which '
  + 'who why will with would you your about after again all any before both each few more most other over same some such '
  + 'through under until up very long much many time times take took taken get got last first ever often usually work worked '
  + 'week weeks month months year years day days today yesterday ago since tell show list find todo todos to-do to-dos task tasks '
  + 'finish finished complete completed spend spent '
  // Month names are dates, read by dateRange, not words to match
  + 'january february march april may june july august september october november december'
).split(' '));

/** Lower-case words worth matching, lightly stemmed ("returns" ~ "return"). */
export function keywords(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOP.has(raw) || /^\d+$/.test(raw)) continue;
    out.add(stem(raw));
  }
  return [...out];
}

export function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

function wordsOf(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** A date range the question names, if any: today, yesterday, this/last
 *  week/month, the last N days, or a month name (its latest occurrence). */
export function dateRange(question: string, today: DateStr): { from: DateStr; to: DateStr; label: string } | null {
  const q = question.toLowerCase();
  const monday = (d: DateStr) => addDays(d, -((fromDateStr(d).getDay() + 6) % 7));
  const monthStart = (d: DateStr) => `${d.slice(0, 7)}-01`;
  const monthEnd = (d: DateStr) => addDays(addMonths(monthStart(d), 1), -1);
  if (/\byesterday\b/.test(q)) { const y = addDays(today, -1); return { from: y, to: y, label: 'yesterday' }; }
  if (/\btoday\b/.test(q)) return { from: today, to: today, label: 'today' };
  if (/\blast week\b/.test(q)) { const m = addDays(monday(today), -7); return { from: m, to: addDays(m, 6), label: 'last week' }; }
  if (/\bthis week\b/.test(q)) return { from: monday(today), to: today, label: 'this week' };
  if (/\blast month\b/.test(q)) { const s = addMonths(monthStart(today), -1); return { from: s, to: monthEnd(s), label: 'last month' }; }
  if (/\bthis month\b/.test(q)) return { from: monthStart(today), to: today, label: 'this month' };
  const n = /\b(?:last|past) (\d{1,3}) days\b/.exec(q);
  if (n) return { from: addDays(today, -Number(n[1]) + 1), to: today, label: `the last ${n[1]} days` };
  for (let i = 0; i < 12; i++) {
    if (new RegExp(`\\b(in|during|since) ${MONTHS[i]}\\b`).test(q)) {
      const d = fromDateStr(today);
      const year = d.getMonth() >= i ? d.getFullYear() : d.getFullYear() - 1;
      const s = toDateStr(new Date(year, i, 1));
      return { from: s, to: monthEnd(s), label: MONTHS[i]![0]!.toUpperCase() + MONTHS[i]!.slice(1) };
    }
  }
  return null;
}

export interface AskData {
  tasks: Task[];
  projects: Project[];
  areas: Area[];
  tags: Tag[];
  sprints: Sprint[];
  events: TaskEvent[];
  dayNotes: DayNote[];
}

/** The days a to-do touched: created, worked on, finished. */
function taskDays(t: Task, sprints: Sprint[]): DateStr[] {
  const days = [dateStrOf(t.createdAt), ...Object.keys(taskTimeByDay(t, sprints))];
  if (t.completedAt) days.push(dateStrOf(t.completedAt));
  if (t.startDate) days.push(t.startDate);
  return days;
}

export interface Retrieved {
  tasks: Task[];
  notes: DayNote[];
  range: { from: DateStr; to: DateStr; label: string } | null;
}

/** The rows a question is about: those matching its words (titles count
 *  most, then tags and projects, then notes), within its dates if it names
 *  any; or, for a question that is only about a time, what happened then. */
export function retrieve(question: string, data: AskData, today: DateStr, withNotes: boolean): Retrieved {
  const kws = keywords(question);
  const range = dateRange(question, today);
  const inRange = (t: Task) => !range || taskDays(t, data.sprints).some((d) => d >= range.from && d <= range.to);
  const tagName = new Map(data.tags.map((t) => [t.id, t.title]));
  const homeName = new Map([...data.projects.map((p) => [p.id, p.title] as const), ...data.areas.map((a) => [a.id, a.title] as const)]);

  const scored: { t: Task; score: number; recent: number }[] = [];
  for (const t of data.tasks) {
    if (t.trashedAt !== null || !inRange(t)) continue;
    let score = 0;
    if (kws.length) {
      const title = wordsOf(t.title);
      const meta = wordsOf([...t.tagIds.map((id) => tagName.get(id) ?? ''), homeName.get(t.projectId ?? '') ?? '', homeName.get(t.areaId ?? '') ?? ''].join(' '));
      const notes = wordsOf(t.notes);
      const hit = (ws: string[], k: string) => ws.some((w) => w === k || (k.length >= 4 && w.startsWith(k)));
      for (const k of kws) {
        if (hit(title, k)) score += 3;
        else if (hit(meta, k)) score += 2;
        else if (hit(notes, k)) score += 1;
      }
      if (score === 0) continue;
    } else if (!range) {
      continue; // nothing to go on
    } else {
      score = 1;
    }
    scored.push({ t, score, recent: t.completedAt ?? t.modifiedAt });
  }
  scored.sort((a, b) => b.score - a.score || b.recent - a.recent);

  let notes: DayNote[] = [];
  if (withNotes) {
    notes = data.dayNotes
      .filter((n) => n.text.trim() && (!range || (n.key >= range.from && n.key <= range.to)))
      .filter((n) => !kws.length || kws.some((k) => wordsOf(n.text).some((w) => w === k || w.startsWith(k))))
      .sort((a, b) => (a.key < b.key ? 1 : -1))
      .slice(0, 8);
  }
  return { tasks: scored.slice(0, ASK_MAX_ROWS).map((s) => s.t), notes, range };
}

export interface AskRow {
  ref: string;
  /** Only with "Include to-do titles" on; the row was picked because it matches either way. */
  title?: string;
  status: 'open' | 'done' | 'canceled';
  created: DateStr;
  finished?: DateStr;
  scheduled?: DateStr;
  deadline?: DateStr;
  in?: string;
  tags?: string[];
  estimateMin?: number;
  trackedMin?: number;
  workedOn?: DateStr[];
  postponed?: number;
  notes?: string;
}

/** What is sent for each matching row, and the ref → id map that stays here. */
export function contextRows(
  found: Retrieved, data: AskData, withNotes: boolean, withTitles = true,
): { rows: AskRow[]; notes: { ref: string; date: string; text: string }[]; refs: Map<string, string> } {
  const tagName = new Map(data.tags.map((t) => [t.id, t.title]));
  const homeName = new Map([...data.projects.map((p) => [p.id, p.title] as const), ...data.areas.map((a) => [a.id, a.title] as const)]);
  const refs = new Map<string, string>();
  const rows = found.tasks.map((t, i): AskRow => {
    const ref = `r${i + 1}`;
    refs.set(ref, t.id);
    const byDay = taskTimeByDay(t, data.sprints);
    const tracked = Math.round(totalSeconds(byDay) / 60);
    const worked = Object.entries(byDay).filter(([, s]) => s >= 60).map(([d]) => d).sort();
    const postponed = data.events.filter((e) => e.taskId === t.id && isPostpone(e)).length;
    const row: AskRow = {
      ref,
      ...(withTitles ? { title: t.title || 'Untitled' } : {}),
      status: t.status === 'completed' ? 'done' : t.status === 'canceled' ? 'canceled' : 'open',
      created: dateStrOf(t.createdAt),
    };
    if (t.completedAt && t.status !== 'open') row.finished = dateStrOf(t.completedAt);
    if (t.startDate) row.scheduled = t.startDate;
    if (t.deadline) row.deadline = t.deadline;
    const home = homeName.get(t.projectId ?? '') ?? homeName.get(t.areaId ?? '');
    if (home) row.in = home;
    const tags = t.tagIds.map((id) => tagName.get(id)).filter((x): x is string => !!x);
    if (tags.length) row.tags = tags;
    if (t.timeEstimateMin) row.estimateMin = t.timeEstimateMin;
    if (tracked) row.trackedMin = tracked;
    if (worked.length) row.workedOn = worked.slice(-10);
    if (postponed) row.postponed = postponed;
    if (withNotes && t.notes.trim()) row.notes = t.notes.trim().slice(0, NOTE_MAX);
    return row;
  });
  const notes = withNotes
    ? found.notes.map((n, i) => {
      const ref = `n${i + 1}`;
      refs.set(ref, `note:${n.key}`);
      return { ref, date: n.key, text: n.text.trim().slice(0, NOTE_MAX * 2) };
    })
    : [];
  return { rows, notes, refs };
}

export const ASK_SYSTEM =
  'You answer questions about the user\'s own to-do history, inside their to-do app, using only the rows given. '
  + 'Cite every row you rely on by its ref in square brackets, like [r3]. If the rows do not answer the question, say so plainly '
  + 'and do not guess. Rows without a title were still picked because they match the question; refer to them by their ref. '
  + 'Dates are YYYY-MM-DD; trackedMin is minutes of tracked work. Be brief: two to four sentences.';

export function askMessages(question: string, today: DateStr, ctx: ReturnType<typeof contextRows>): ChatMessage[] {
  return [
    { role: 'system', content: ASK_SYSTEM },
    {
      role: 'user',
      content: `Today is ${today}.\nRows: ${JSON.stringify(ctx.rows)}${ctx.notes.length ? `\nDaily notes: ${JSON.stringify(ctx.notes)}` : ''}\n\nQuestion: ${question}`,
    },
  ];
}

export function askPrompt(question: string, today: DateStr, ctx: ReturnType<typeof contextRows>): string {
  return `${ASK_SYSTEM}\n\nToday is ${today}.\nRows: ${JSON.stringify(ctx.rows)}`
    + `${ctx.notes.length ? `\nDaily notes: ${JSON.stringify(ctx.notes)}` : ''}\n\nQuestion: ${question}`;
}

export type AnswerPart = { kind: 'text'; text: string } | { kind: 'ref'; ref: string; id: string };

/** Split an answer into text and citations; refs that were never sent are
 *  dropped, so a link can only ever point at a row that was asked about. */
export function parseAnswer(text: string, refs: Map<string, string>): { parts: AnswerPart[]; cited: string[] } {
  const parts: AnswerPart[] = [];
  const cited: string[] = [];
  const re = /\[((?:[rn]\d+)(?:\s*,\s*[rn]\d+)*)\]/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) parts.push({ kind: 'text', text: text.slice(last, m.index) });
    for (const ref of m[1]!.split(/\s*,\s*/)) {
      const id = refs.get(ref);
      if (!id) continue;
      parts.push({ kind: 'ref', ref, id });
      if (!cited.includes(id)) cited.push(id);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) });
  // Join text either side of a dropped ref, and close the gap it left
  const merged: AnswerPart[] = [];
  for (const p of parts) {
    const prev = merged[merged.length - 1];
    if (p.kind === 'text' && prev?.kind === 'text') prev.text += p.text;
    else merged.push({ ...p });
  }
  return {
    parts: merged.map((p) => (p.kind === 'text' ? { ...p, text: p.text.replace(/\s+([.,;:!?])/g, '$1') } : p)),
    cited,
  };
}

/** Questions get the Ask row; a couple of words stay plain search. */
export function looksLikeQuestion(q: string): boolean {
  const s = q.trim();
  return s.endsWith('?') || s.split(/\s+/).length >= 4;
}
