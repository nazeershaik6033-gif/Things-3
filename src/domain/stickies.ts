/** Sticky notes: the pure part. Text and checklists, how big the writing is,
 *  where a new note lands on the wall, the masonry grid, reminders and the
 *  hand-off to a to-do. No DOM, no database — everything here is testable. */

import type { ChecklistItem, StickyColor, StickyNote } from '../db/models';
import { buildCalendar, floatingFromDate, utcStamp, type IcsEvent } from './icsWrite';

export const STICKY_COLORS: readonly StickyColor[] = ['yellow', 'pink', 'mint', 'sky', 'lavender', 'peach'];

export const STICKY_COLOR_LABEL: Record<StickyColor, string> = {
  yellow: 'Yellow',
  pink: 'Pink',
  mint: 'Mint',
  sky: 'Sky',
  lavender: 'Lavender',
  peach: 'Peach',
};

export type StickyLayout = 'wall' | 'grid' | 'stack';
export const STICKY_LAYOUTS: readonly StickyLayout[] = ['wall', 'grid', 'stack'];

export function isStickyLayout(x: unknown): x is StickyLayout {
  return x === 'wall' || x === 'grid' || x === 'stack';
}

/** The colour after `prev`, so a pad of new notes makes a colourful wall. */
export function nextColor(prev: StickyColor | null | undefined): StickyColor {
  if (!prev) return 'yellow';
  const i = STICKY_COLORS.indexOf(prev);
  return STICKY_COLORS[(i + 1) % STICKY_COLORS.length]!;
}

export function isStickyColor(x: unknown): x is StickyColor {
  return typeof x === 'string' && (STICKY_COLORS as readonly string[]).includes(x);
}

// ───────────────────────────────────────────────────────── text & lists ────

export interface StickyLine {
  /** Index of the line in the raw text (split on \n). */
  index: number;
  kind: 'text' | 'check';
  text: string;
  done: boolean;
}

const CHECK_RE = /^\s*(?:[-*]\s*)?\[( |x|X)\]\s?(.*)$/;

export function isCheckLine(line: string): boolean {
  return CHECK_RE.test(line);
}

/** The note's lines, with "[ ]" and "[x]" read as checklist items. Blank
 *  lines are kept so the note keeps its spacing. */
export function parseLines(text: string): StickyLine[] {
  return text.split('\n').map((raw, index) => {
    const m = CHECK_RE.exec(raw);
    if (m) return { index, kind: 'check', text: m[2]!, done: m[1] !== ' ' };
    return { index, kind: 'text', text: raw, done: false };
  });
}

/** Tick or untick checklist line `index`. Other lines are left exactly as typed. */
export function toggleLine(text: string, index: number): string {
  const lines = text.split('\n');
  const raw = lines[index];
  if (raw === undefined) return text;
  const m = CHECK_RE.exec(raw);
  if (!m) return text;
  lines[index] = `[${m[1] === ' ' ? 'x' : ' '}] ${m[2]}`;
  return lines.join('\n');
}

/** The Checklist button: if every written line is already a checklist item,
 *  turn them back into plain lines; otherwise make every written line one. */
export function toggleChecklist(text: string): string {
  const lines = text.split('\n');
  const written = lines.filter((l) => l.trim() !== '');
  if (written.length === 0) return '[ ] ';
  const allChecks = written.every(isCheckLine);
  return lines
    .map((l) => {
      if (l.trim() === '') return l;
      if (allChecks) return CHECK_RE.exec(l)![2]!;
      return isCheckLine(l) ? l : `[ ] ${l.trim()}`;
    })
    .join('\n');
}

/** "3/5" for a note with a checklist, null without one. */
export function checklistProgress(text: string): { done: number; total: number } | null {
  const checks = parseLines(text).filter((l) => l.kind === 'check');
  if (checks.length === 0) return null;
  return { done: checks.filter((c) => c.done).length, total: checks.length };
}

/** The first line with words on it, without checklist markers. */
export function stickyTitle(text: string): string {
  for (const l of parseLines(text)) {
    if (l.text.trim()) return l.text.trim();
  }
  return '';
}

/** How big the writing is, as a fraction of the note's width. Three words get
 *  big marker letters; a paragraph gets smaller ones. Because the size is a
 *  fraction of the width, a note that grows or shrinks between layouts keeps
 *  its line breaks: it scales like a picture instead of reflowing. */
export function fontRatio(text: string): number {
  const lines = text.split('\n');
  const chars = text.replace(/\s+/g, ' ').trim().length;
  const weight = chars + Math.max(0, lines.length - 1) * 14;
  if (weight <= 10) return 0.16;
  if (weight >= 220) return 0.072;
  // Logarithmic: the first few words shrink it most
  const t = Math.log(weight / 10) / Math.log(220 / 10);
  return 0.16 - t * (0.16 - 0.072);
}

// ─────────────────────────────────────────────────────────── the wall ────

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function overlap(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Where a new note should land on the wall: the spot in the visible part
 *  that overlaps the other notes least, nearest the top. `rand` adds a little
 *  scatter so a run of new notes doesn't look machine-placed. */
export function freeWallSpot(
  others: Rect[],
  size: number,
  wallWidth: number,
  viewTop: number,
  viewHeight: number,
  rand: () => number = Math.random,
): { x: number; y: number } {
  const pad = 14;
  const maxX = Math.max(pad, wallWidth - size - pad);
  const bottom = viewTop + Math.max(size + pad * 2, viewHeight - size * 0.6);
  let best = { x: pad, y: viewTop + pad, score: Infinity };
  const step = Math.max(24, size / 3);
  for (let y = viewTop + pad; y <= bottom - size; y += step) {
    for (let x = pad; x <= maxX; x += step) {
      const r = { x, y, w: size, h: size };
      let covered = 0;
      for (const o of others) covered += overlap(r, o);
      // Prefer free space, then higher up, then the left
      const score = covered * 10 + (y - viewTop) * 0.5 + x * 0.05;
      if (score < best.score) best = { x, y, score };
    }
  }
  const jitter = () => (rand() - 0.5) * 16;
  return {
    x: Math.min(maxX, Math.max(pad, best.x + jitter())),
    y: Math.max(viewTop + pad, best.y + jitter()),
  };
}

/** Stored x is a fraction of the room beside the note; these convert. */
export function wallXToPx(fraction: number, wallWidth: number, size: number): number {
  return Math.max(0, Math.min(1, fraction)) * Math.max(0, wallWidth - size);
}

export function wallPxToX(px: number, wallWidth: number, size: number): number {
  const room = wallWidth - size;
  if (room <= 0) return 0;
  return Math.max(0, Math.min(1, px / room));
}

/** A fresh little tilt, never perfectly straight and never drunk. */
export function randomTilt(rand: () => number = Math.random): number {
  const mag = 0.8 + rand() * 2.6;
  return Math.round((rand() < 0.5 ? -mag : mag) * 10) / 10;
}

// ─────────────────────────────────────────────────────────── the grid ────

/** Masonry: each note goes into the shortest column, in order. */
export function masonry(
  heights: number[],
  columns: number,
  colWidth: number,
  gap: number,
): { rects: Rect[]; height: number } {
  const cols = Array.from({ length: Math.max(1, columns) }, () => 0);
  const rects = heights.map((h) => {
    let c = 0;
    for (let i = 1; i < cols.length; i++) if (cols[i]! < cols[c]! - 0.5) c = i;
    const r = { x: c * (colWidth + gap), y: cols[c]!, w: colWidth, h };
    cols[c]! += h + gap;
    return r;
  });
  return { rects, height: Math.max(0, ...cols.map((c) => c - gap)) };
}

// ──────────────────────────────────────────────────────── reminders ────

export type RemindPreset = 'hour' | 'evening' | 'tomorrow' | 'weekend';

/** Concrete moments for the quick reminder choices. "This evening" after
 *  6 PM means tomorrow evening; "This weekend" on a weekend means next one. */
export function presetTime(preset: RemindPreset, now: Date = new Date()): number {
  const d = new Date(now);
  switch (preset) {
    case 'hour':
      d.setMinutes(d.getMinutes() + 60, 0, 0);
      return d.getTime();
    case 'evening':
      if (d.getHours() >= 18) d.setDate(d.getDate() + 1);
      d.setHours(18, 0, 0, 0);
      return d.getTime();
    case 'tomorrow':
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d.getTime();
    case 'weekend': {
      const day = d.getDay(); // 0 Sun … 6 Sat
      const ahead = day === 6 ? 7 : (6 - day);
      d.setDate(d.getDate() + ahead);
      d.setHours(10, 0, 0, 0);
      return d.getTime();
    }
  }
}

/** Open notes whose reminder falls in (from, now]. */
export function dueReminders(notes: StickyNote[], from: number, now: number): StickyNote[] {
  return notes.filter((n) =>
    n.status === 'open' && n.remindAt !== null && n.remindedAt === null && n.remindAt > from && n.remindAt <= now);
}

/** "Today 6:00 PM", "Tomorrow 9:00 AM", "Sat 10:00 AM", "12 Jan 9:00 AM". */
export function formatRemind(at: number, now: Date = new Date()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(d) - startOf(now)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

/** A calendar file holding the note's reminder, for iOS Calendar to ring. */
export function stickyReminderCalendar(note: StickyNote, now: Date = new Date()): string {
  const at = new Date(note.remindAt!);
  const end = new Date(at.getTime() + 15 * 60_000);
  const title = stickyTitle(note.text) || 'Sticky note';
  const ev: IcsEvent = {
    uid: `clarity-sticky-${note.id}-${note.remindAt}@clarity.app`,
    start: floatingFromDate(at),
    end: floatingFromDate(end),
    summary: `📝 ${title}`,
    description: note.text,
    alarms: [{ offsetMin: 0, text: title }],
  };
  return buildCalendar('Clarity sticky notes', [ev], utcStamp(now));
}

// ─────────────────────────────────────────────────────── to a to-do ────

/** A note becomes a to-do: its first line is the title, its checklist lines
 *  the to-do's checklist, and any other lines the notes. */
export function todoFromSticky(
  text: string,
  makeId: () => string,
): { title: string; notes: string; checklist: ChecklistItem[] } {
  const lines = parseLines(text);
  let title = '';
  const notes: string[] = [];
  const checklist: ChecklistItem[] = [];
  for (const l of lines) {
    if (l.kind === 'check') {
      if (l.text.trim()) checklist.push({ id: makeId(), title: l.text.trim(), completed: l.done });
      continue;
    }
    if (!title && l.text.trim()) {
      title = l.text.trim();
      continue;
    }
    if (title) notes.push(l.text);
  }
  if (!title && checklist.length > 0) title = checklist.length === 1 ? checklist.shift()!.title : 'Checklist';
  return { title, notes: notes.join('\n').trim(), checklist };
}
