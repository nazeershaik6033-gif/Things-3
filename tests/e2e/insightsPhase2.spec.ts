import { expect, test, type Page } from '@playwright/test';
import { currentScreen, homeRow, loadSeeded, tapPlus } from './helpers';

/** Recommendations from history, phase 2 (docs/storypad-ai-rea.md): postponing,
 *  habit risk days, throwback, suggested times in the Planner and the
 *  "usually takes" hint in Quick Entry. */

const DAY = 86_400_000;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysFromToday = (n: number, h = 12, m = 0) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  d.setDate(d.getDate() + n);
  return d;
};

/** Write raw rows into IndexedDB stores, then reload so Dexie sees them. */
async function putRows(page: Page, rows: Record<string, Record<string, unknown>[]>): Promise<void> {
  await page.evaluate(async (rows) => {
    const req = indexedDB.open('clarity');
    const db: IDBDatabase = await new Promise((r) => { req.onsuccess = () => r(req.result); });
    await new Promise<void>((r) => {
      const tx = db.transaction(Object.keys(rows), 'readwrite');
      for (const [store, list] of Object.entries(rows)) for (const row of list) tx.objectStore(store).put(row);
      tx.oncomplete = () => r();
    });
    db.close();
  }, rows);
  await page.reload();
  await page.waitForSelector('[data-testid="home-inbox"]');
}

function task(id: string, p: Record<string, unknown>): Record<string, unknown> {
  const now = Date.now();
  return {
    id, title: id, notes: '', status: 'open', completedAt: null, bucket: 'anytime', startDate: null, evening: false,
    deadline: null, priority: null, projectId: null, headingId: null, areaId: null, tagIds: [], checklist: [],
    orderKey: `z${id}`, todayOrderKey: null, trashedAt: null, createdAt: now, modifiedAt: now, repeatRule: null,
    repeatTemplateId: null, reminderTime: null, mitDate: null, energy: null, timeEstimateMin: null, timeSpent: {},
    issueRef: null, startTime: null, durationMin: null, deadlineTime: null, alerts: null, alertsSentSig: null,
    stage: null, blockedBy: [], ...p,
  };
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw new Error(`Page error: ${err.message}`);
  });
  await loadSeeded(page);
});

test('a to-do pushed back again and again: park it in Someday, then undo', async ({ page }) => {
  const tomorrow = ymd(daysFromToday(1));
  await putRows(page, {
    tasks: [task('bank', { title: 'Call the bank', startDate: tomorrow })],
    taskEvents: [3, 2, 1].map((k, i) => ({
      id: `ev${i}`, taskId: 'bank', at: Date.now() - k * DAY, kind: 'rescheduled',
      from: ymd(daysFromToday(-k)), to: ymd(daysFromToday(-k + 1)),
    })),
  });
  const card = page.getByTestId('for-you').locator('[data-insight-kind="postpone"]');
  await expect(card).toContainText('Moved to a later day 3 times since');
  await card.getByTestId('insight-accept').click();
  await expect(page.getByTestId('toast-text')).toHaveText('Parked in Someday');
  await expect(card).toHaveCount(0);
  await page.getByTestId('toast-action').click();
  await expect(page.getByTestId('for-you').locator('[data-insight-kind="postpone"]')).toBeVisible();
});

test('a year ago today, and a habit that slips on one weekday', async ({ page }) => {
  const now = new Date();
  test.skip(now.getMonth() === 1 && now.getDate() === 29, 'Feb 29 has no twin a year ago');
  const yearAgo = new Date();
  yearAgo.setFullYear(yearAgo.getFullYear() - 1);
  yearAgo.setHours(11, 0, 0, 0);
  // The habit is missed on the weekday two days from now, kept every other day
  const riskyDay = daysFromToday(2).getDay();
  const logs = [];
  for (let k = 1; k <= 42; k++) {
    const d = daysFromToday(-k, 7, 40);
    if (d.getDay() === riskyDay) continue;
    logs.push({ id: `${ymd(d)}:med`, date: ymd(d), itemId: 'med', completedAt: d.getTime() });
  }
  await putRows(page, {
    tasks: [task('launch', { title: 'Launch v1', status: 'completed', completedAt: yearAgo.getTime() })],
    routineItems: [{ id: 'med', title: 'Meditate', note: '', orderKey: 'a', active: true, createdAt: Date.now() - 60 * DAY, modifiedAt: 0 }],
    routineLogs: logs,
  });
  const card = page.getByTestId('for-you');
  const back = card.locator('[data-insight-kind="throwback"]');
  await expect(back.getByTestId('insight-title')).toHaveText('A year ago today');
  await expect(back).toContainText('You finished “Launch v1”.');
  await expect(back.getByTestId('insight-accept')).toHaveCount(0); // nothing to do, just a look back

  const habit = card.locator('[data-insight-kind="habitRisk"]');
  await expect(habit).toContainText('A Calendar reminder at 7:45 AM');
  const download = page.waitForEvent('download');
  await habit.getByTestId('insight-accept').click();
  expect((await download).suggestedFilename()).toBe('clarity-habit-med.ics');
  await expect(habit).toHaveCount(0);
});

test('Planner: a suggested time from when you usually do that kind of work', async ({ page }) => {
  const tomorrow = ymd(daysFromToday(1));
  await putRows(page, {
    tags: [{ id: 'deep', title: 'deep-work', orderKey: 'zz', parentId: null }],
    tasks: [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((k) => task(`done${k}`, {
        title: `Focus block ${String.fromCharCode(64 + k)}`, tagIds: ['deep'], status: 'completed',
        completedAt: daysFromToday(-k, 9, 20).getTime(),
      })),
      task('essay', { title: 'Write the essay', tagIds: ['deep'], startDate: tomorrow, timeEstimateMin: 45 }),
    ],
  });
  await (await homeRow(page, 'home-planner')).click();
  await currentScreen(page).getByTestId('tl-unscheduled').click();
  const chip = page.getByTestId('tl-tray').locator('[data-testid="tl-chip"]', { hasText: 'Write the essay' });
  const suggest = chip.getByTestId('tl-suggest');
  await expect(suggest).toHaveText('9 AM');
  await expect(suggest).toHaveAttribute('title', 'You get #deep-work done most often 9am–11am (8 times in 90 days)');
  await suggest.click();
  await expect(page.getByTestId('toast-text')).toHaveText('Scheduled 9 AM');
  await expect(currentScreen(page).locator('[data-kind="task"][data-title="Write the essay"]')).toBeVisible();
});

test('Quick Entry: how long this kind of to-do usually takes', async ({ page }) => {
  await putRows(page, {
    tags: [{ id: 'w', title: 'writing', orderKey: 'zz', parentId: null }],
    tasks: [40, 50, 50, 55, 60].map((min, k) => {
      const d = daysFromToday(-k - 1, 10);
      return task(`w${k}`, { title: `Draft ${k}`, tagIds: ['w'], status: 'completed', completedAt: d.getTime(), timeSpent: { [ymd(d)]: min * 60 } });
    }),
  });
  await (await homeRow(page, 'home-today')).click();
  await tapPlus(page);
  await page.getByPlaceholder('New To-Do').fill('Draft the newsletter #writing');
  await expect(page.getByTestId('qe-usual')).toContainText('#writing usually takes about 50m');
  await page.getByTestId('qe-usual-use').click();
  await expect(page.getByTestId('qe-estimate')).toContainText('50m');
  await expect(page.getByTestId('qe-usual')).toHaveCount(0);
  await page.getByTestId('quick-entry-save').click();
  const row = currentScreen(page).locator('div.task-row', { hasText: 'Draft the newsletter' });
  await expect(row.getByTestId('row-time-chip')).toContainText('50m');
});
