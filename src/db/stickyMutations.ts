import { nanoid } from 'nanoid';
import { db } from './db';
import type { StickyNote } from './models';
import { applyOps, createTask } from './mutations';
import { keyAtStart, sortByOrderKey } from './ordering';
import { todayStr } from '../domain/dates';
import { todoFromSticky } from '../domain/stickies';

/** Every sticky note write. Each goes through applyOps, so the undo toast
 *  can take back a move, a peel, a delete or a note turned into a to-do. */

export function newSticky(partial: Partial<StickyNote> = {}): StickyNote {
  const now = Date.now();
  return {
    id: nanoid(),
    text: '',
    color: 'yellow',
    x: 0.5,
    y: 16,
    rot: 0,
    orderKey: 'a0',
    touchedAt: now,
    pinned: false,
    remindAt: null,
    remindedAt: null,
    status: 'open',
    doneAt: null,
    todoId: null,
    createdAt: now,
    modifiedAt: now,
    ...partial,
  };
}

async function openNotes(): Promise<StickyNote[]> {
  return sortByOrderKey(await db.stickyNotes.where('status').equals('open').toArray());
}

/** A new note goes to the front of the grid and the stack, and on top of the wall. */
export async function createSticky(partial: Partial<StickyNote> = {}): Promise<StickyNote> {
  const note = newSticky({ orderKey: keyAtStart(await openNotes()), ...partial });
  await applyOps([{ table: 'stickyNotes', key: note.id, before: null, after: note }]);
  return note;
}

export async function updateSticky(id: string, patch: Partial<StickyNote>): Promise<void> {
  const before = await db.stickyNotes.get(id);
  if (!before) return;
  const after: StickyNote = { ...before, ...patch, modifiedAt: Date.now() };
  // A new reminder time re-arms it
  if (patch.remindAt !== undefined && patch.remindAt !== before.remindAt) after.remindedAt = null;
  await applyOps([{ table: 'stickyNotes', key: id, before, after }]);
}

/** Put a note down on the wall: new place, new tilt, and on top. */
export async function placeSticky(id: string, x: number, y: number, rot: number): Promise<void> {
  await updateSticky(id, { x, y, rot, touchedAt: Date.now() });
}

/** Peeled off into the Done pile. */
export async function completeSticky(id: string): Promise<void> {
  await updateSticky(id, { status: 'done', doneAt: Date.now() });
}

/** Stuck back on the board from the Done pile, on top and at the front. */
export async function restoreSticky(id: string): Promise<void> {
  await updateSticky(id, {
    status: 'open',
    doneAt: null,
    todoId: null,
    touchedAt: Date.now(),
    orderKey: keyAtStart(await openNotes()),
  });
}

export async function deleteSticky(id: string): Promise<void> {
  const before = await db.stickyNotes.get(id);
  if (!before) return;
  await applyOps([{ table: 'stickyNotes', key: id, before, after: null }]);
}

/** Throw away everything in the Done pile. */
export async function clearDoneStickies(): Promise<number> {
  const done = await db.stickyNotes.where('status').equals('done').toArray();
  await applyOps(done.map((n) => ({ table: 'stickyNotes' as const, key: n.id, before: n, after: null })));
  return done.length;
}

/** The note becomes a to-do in the Inbox or in Today, and goes to the Done
 *  pile marked with the to-do it became, so it can still be stuck back. */
export async function stickyToTodo(id: string, where: 'inbox' | 'today'): Promise<string | null> {
  const note = await db.stickyNotes.get(id);
  if (!note) return null;
  const { title, notes, checklist } = todoFromSticky(note.text, nanoid);
  const todoId = await createTask({
    title,
    notes,
    checklist,
    ...(where === 'today' ? { startDate: todayStr(), bucket: 'anytime' as const } : { bucket: 'inbox' as const }),
  });
  await updateSticky(id, { status: 'done', doneAt: Date.now(), todoId });
  return todoId;
}

export async function markStickyReminded(id: string): Promise<void> {
  const before = await db.stickyNotes.get(id);
  if (!before) return;
  // Not through updateSticky: showing a reminder isn't an edit
  await applyOps([{ table: 'stickyNotes', key: id, before, after: { ...before, remindedAt: Date.now() } }]);
}

/** Insert a note built on screen first (the pad shows it before the write
 *  lands, so the keyboard can open in the same tap). */
export async function insertSticky(note: StickyNote): Promise<void> {
  await applyOps([{ table: 'stickyNotes', key: note.id, before: null, after: note }]);
}
