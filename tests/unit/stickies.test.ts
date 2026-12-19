import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/db';
import {
  checklistProgress, dueReminders, fontRatio, freeWallSpot, masonry, nextColor, parseLines, presetTime,
  randomTilt, stickyReminderCalendar, stickyTitle, todoFromSticky, toggleChecklist, toggleLine, wallPxToX, wallXToPx,
} from '../../src/domain/stickies';
import {
  clearDoneStickies, completeSticky, createSticky, deleteSticky, newSticky, placeSticky, restoreSticky,
  stickyToTodo, updateSticky,
} from '../../src/db/stickyMutations';
import { exportData, importData, validateExport } from '../../src/db/exportImport';
import { recordUndo, undo } from '../../src/db/undo';
import { todayStr } from '../../src/domain/dates';

beforeEach(async () => {
  await Promise.all(db.tables.map((x) => x.clear()));
});

describe('sticky text', () => {
  it('reads checklist lines and keeps the rest as typed', () => {
    const lines = parseLines('Shop\n[ ] milk\n[x] eggs\n- [ ] bread');
    expect(lines.map((l) => [l.kind, l.text, l.done])).toEqual([
      ['text', 'Shop', false], ['check', 'milk', false], ['check', 'eggs', true], ['check', 'bread', false],
    ]);
  });

  it('ticks one line without touching the others', () => {
    expect(toggleLine('Shop\n[ ] milk\n[x] eggs', 1)).toBe('Shop\n[x] milk\n[x] eggs');
    expect(toggleLine('Shop\n[ ] milk\n[x] eggs', 2)).toBe('Shop\n[ ] milk\n[ ] eggs');
    expect(toggleLine('Shop', 0)).toBe('Shop');
    expect(toggleLine('Shop', 7)).toBe('Shop');
  });

  it('turns a note into a checklist and back', () => {
    expect(toggleChecklist('milk\n\neggs')).toBe('[ ] milk\n\n[ ] eggs');
    expect(toggleChecklist('[ ] milk\n[x] eggs')).toBe('milk\neggs');
    expect(toggleChecklist('[ ] milk\neggs')).toBe('[ ] milk\n[ ] eggs');
    expect(toggleChecklist('')).toBe('[ ] ');
  });

  it('counts checklist progress and finds a title', () => {
    expect(checklistProgress('a\n[x] b\n[ ] c')).toEqual({ done: 1, total: 2 });
    expect(checklistProgress('plain')).toBeNull();
    expect(stickyTitle('\n  [ ] buy milk\nmore')).toBe('buy milk');
  });

  it('writes big for a few words and smaller for a paragraph', () => {
    expect(fontRatio('Milk')).toBeCloseTo(0.16);
    expect(fontRatio('Call mum about Sunday')).toBeLessThan(0.16);
    expect(fontRatio('x'.repeat(400))).toBeCloseTo(0.072);
    expect(fontRatio('one two three four')).toBeGreaterThan(fontRatio('one two three four five six seven eight nine ten'));
  });
});

describe('sticky layout maths', () => {
  it('finds a free spot on the wall', () => {
    const rand = () => 0.5;
    const first = freeWallSpot([], 140, 390, 0, 700, rand);
    expect(first).toEqual({ x: 14, y: 14 });
    const second = freeWallSpot([{ x: first.x, y: first.y, w: 140, h: 140 }], 140, 390, 0, 700, rand);
    // Beside the first, not on top of it
    expect(second.x).toBeGreaterThanOrEqual(first.x + 140);
  });

  it('converts wall x between a fraction and pixels', () => {
    expect(wallXToPx(0.5, 400, 100)).toBe(150);
    expect(wallPxToX(150, 400, 100)).toBe(0.5);
    expect(wallPxToX(999, 400, 100)).toBe(1);
    expect(wallPxToX(50, 80, 100)).toBe(0);
  });

  it('tilts a little, never straight', () => {
    for (const r of [0, 0.2, 0.49, 0.5, 0.99]) {
      const t = randomTilt(() => r);
      expect(Math.abs(t)).toBeGreaterThanOrEqual(0.8);
      expect(Math.abs(t)).toBeLessThanOrEqual(3.4);
    }
  });

  it('packs the masonry grid into the shortest column', () => {
    const { rects, height } = masonry([100, 50, 60, 40], 2, 150, 10);
    expect(rects.map((r) => [r.x, r.y])).toEqual([[0, 0], [160, 0], [160, 60], [0, 110]]);
    expect(height).toBe(150);
  });

  it('cycles colours', () => {
    expect(nextColor(null)).toBe('yellow');
    expect(nextColor('yellow')).toBe('pink');
    expect(nextColor('peach')).toBe('yellow');
  });
});

describe('sticky reminders', () => {
  it('works out the quick times', () => {
    const wed3pm = new Date(2026, 11, 16, 15, 0);
    expect(new Date(presetTime('hour', wed3pm)).getHours()).toBe(16);
    expect(new Date(presetTime('evening', wed3pm)).getDate()).toBe(16);
    expect(new Date(presetTime('evening', new Date(2026, 11, 16, 19))).getDate()).toBe(17);
    expect(new Date(presetTime('tomorrow', wed3pm)).getHours()).toBe(9);
    const sat = new Date(presetTime('weekend', wed3pm));
    expect([sat.getDay(), sat.getDate()]).toEqual([6, 19]);
    expect(new Date(presetTime('weekend', new Date(2026, 11, 19, 8))).getDate()).toBe(26);
  });

  it('fires each reminder once, only for open notes', () => {
    const a = newSticky({ id: 'a', remindAt: 1000 });
    const b = newSticky({ id: 'b', remindAt: 1000, remindedAt: 1000 });
    const c = newSticky({ id: 'c', remindAt: 1000, status: 'done' });
    const d = newSticky({ id: 'd', remindAt: 5000 });
    expect(dueReminders([a, b, c, d], 500, 2000).map((n) => n.id)).toEqual(['a']);
  });

  it('writes a calendar file with an alarm', () => {
    const ics = stickyReminderCalendar(newSticky({ id: 'n', text: 'Call mum\nabout Sunday', remindAt: new Date(2026, 11, 20, 18, 0).getTime() }));
    expect(ics).toContain('DTSTART:20261220T180000');
    expect(ics).toContain('SUMMARY:📝 Call mum');
    expect(ics).toContain('BEGIN:VALARM');
  });
});

describe('sticky to a to-do', () => {
  it('splits title, notes and checklist', () => {
    let n = 0;
    const id = () => `i${++n}`;
    expect(todoFromSticky('Shop\n[ ] milk\n[x] eggs\nfrom the market', id)).toEqual({
      title: 'Shop',
      notes: 'from the market',
      checklist: [{ id: 'i1', title: 'milk', completed: false }, { id: 'i2', title: 'eggs', completed: true }],
    });
    expect(todoFromSticky('[ ] milk\n[ ] eggs', id).title).toBe('Checklist');
    expect(todoFromSticky('[ ] milk', id)).toEqual({ title: 'milk', notes: '', checklist: [] });
  });
});

describe('sticky mutations', () => {
  it('puts new notes at the front', async () => {
    const a = await createSticky({ text: 'a' });
    const b = await createSticky({ text: 'b' });
    expect(b.orderKey < a.orderKey).toBe(true);
  });

  it('peels into the Done pile and sticks back', async () => {
    const a = await createSticky({ text: 'a' });
    await completeSticky(a.id);
    expect((await db.stickyNotes.get(a.id))!.status).toBe('done');
    await restoreSticky(a.id);
    const back = (await db.stickyNotes.get(a.id))!;
    expect([back.status, back.doneAt]).toEqual(['open', null]);
  });

  it('re-arms a reminder when its time changes', async () => {
    const a = await createSticky({ text: 'a', remindAt: 10, remindedAt: 11 });
    await updateSticky(a.id, { text: 'b' });
    expect((await db.stickyNotes.get(a.id))!.remindedAt).toBe(11);
    await updateSticky(a.id, { remindAt: 99 });
    expect((await db.stickyNotes.get(a.id))!.remindedAt).toBeNull();
  });

  it('becomes a to-do in Today, and undo takes both back', async () => {
    const a = await createSticky({ text: 'Call mum\n[ ] ask about Sunday' });
    const todoId = await recordUndo('To-do', () => stickyToTodo(a.id, 'today'));
    const task = (await db.tasks.get(todoId!))!;
    expect([task.title, task.startDate, task.checklist.length]).toEqual(['Call mum', todayStr(), 1]);
    const note = (await db.stickyNotes.get(a.id))!;
    expect([note.status, note.todoId]).toEqual(['done', todoId]);
    await undo();
    expect(await db.tasks.get(todoId!)).toBeUndefined();
    expect((await db.stickyNotes.get(a.id))!.status).toBe('open');
  });

  it('goes to the Inbox when asked', async () => {
    const a = await createSticky({ text: 'Idea' });
    const todoId = await stickyToTodo(a.id, 'inbox');
    expect((await db.tasks.get(todoId!))!.bucket).toBe('inbox');
  });

  it('moves, deletes and clears the pile', async () => {
    const a = await createSticky({ text: 'a' });
    const b = await createSticky({ text: 'b' });
    await placeSticky(a.id, 0.3, 200, 2);
    expect((await db.stickyNotes.get(a.id))!).toMatchObject({ x: 0.3, y: 200, rot: 2 });
    await completeSticky(a.id);
    await completeSticky(b.id);
    expect(await clearDoneStickies()).toBe(2);
    const c = await createSticky({ text: 'c' });
    await deleteSticky(c.id);
    expect(await db.stickyNotes.count()).toBe(0);
  });

  it('travels in a backup', async () => {
    await createSticky({ text: 'keep me', color: 'mint', pinned: true });
    const file = await exportData();
    expect(file.schemaVersion).toBe(14);
    await db.stickyNotes.clear();
    await importData(validateExport(JSON.parse(JSON.stringify(file))));
    const all = await db.stickyNotes.toArray();
    expect(all.map((n) => [n.text, n.color, n.pinned])).toEqual([['keep me', 'mint', true]]);
  });

  it('fills gaps in an old or hand-made backup note', async () => {
    const file = await exportData();
    file.data.stickyNotes = [{ id: 'x', text: 'bare' } as never];
    await importData(file);
    const n = (await db.stickyNotes.get('x'))!;
    expect(n).toMatchObject({ status: 'open', color: 'yellow', pinned: false, remindAt: null });
  });
});
