import { expect, test, type Page } from '@playwright/test';
import { closeSettings, currentScreen, homeRow, loadSeeded, openSettings } from './helpers';

/** Recommendations from history (docs/storypad-ai-rea.md, phase 1), end to end. */

const DAY = 86_400_000;
const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Write raw task rows straight into IndexedDB, then reload so Dexie sees them. */
async function putTasks(page: Page, rows: Record<string, unknown>[]): Promise<void> {
  await page.evaluate(async (rows) => {
    const req = indexedDB.open('clarity');
    const db: IDBDatabase = await new Promise((r) => { req.onsuccess = () => r(req.result); });
    await new Promise<void>((r) => {
      const tx = db.transaction('tasks', 'readwrite');
      for (const row of rows) tx.objectStore('tasks').put(row);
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

/** Five past same-weekdays with 1h of estimated work done each, a 5h plan for
 *  today, and three to-dos untouched for 100 days. */
function history(): Record<string, unknown>[] {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const today = ymd(noon.getTime());
  const old = noon.getTime() - 100 * DAY;
  return [
    // Distinct titles: five of the same title a week apart would (rightly) read as a routine
    ...['Draft memo', 'Plan launch', 'Review budget', 'Call supplier', 'Update roadmap'].map((title, i) => {
      const at = new Date(noon); at.setDate(at.getDate() - 7 * (i + 1));
      return task(title, { status: 'completed', completedAt: at.getTime(), timeEstimateMin: 60 });
    }),
    task('Write the quarterly report', { startDate: today, timeEstimateMin: 180, todayOrderKey: 'a0' }),
    task('Clean up the inbox', { startDate: today, timeEstimateMin: 120, todayOrderKey: 'a1' }),
    ...['Fix the bike', 'Read that article', 'Sort old photos'].map((t) =>
      task(t, { createdAt: old, modifiedAt: old })),
  ];
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw new Error(`Page error: ${err.message}`);
  });
  await loadSeeded(page);
});

test('a fresh install has nothing to recommend', async ({ page }) => {
  await expect(page.getByTestId('home-inbox')).toBeVisible();
  await expect(page.getByTestId('for-you')).toHaveCount(0);
});

test('For you: lighten a heavy day, undo it, then review quiet to-dos', async ({ page }) => {
  await putTasks(page, history());
  const card = page.getByTestId('for-you');
  await expect(card).toBeVisible();
  const heavy = card.locator('[data-insight-kind="overcommit"]');
  await expect(heavy).toContainText('You usually finish about 1h of planned work on a day like this. Today has 5h.');
  await expect(heavy.getByTestId('insight-basis')).toHaveText(/Based on your last 5 \w+days/);

  await heavy.getByTestId('insight-accept').click();
  await expect(page.getByTestId('toast-text')).toHaveText('Moved 2 to-dos to tomorrow');
  await expect(heavy).toHaveCount(0);

  // Undo puts the to-dos back and brings the advice back with them
  await page.getByTestId('toast-action').click();
  await expect(card.locator('[data-insight-kind="overcommit"]')).toBeVisible();

  const quiet = card.locator('[data-insight-kind="stale"]');
  await expect(quiet).toContainText("3 to-dos haven't been touched since");
  await quiet.getByTestId('insight-accept').click();
  const sheet = page.getByTestId('stale-review');
  await expect(sheet.getByTestId('stale-row')).toHaveCount(3);
  await sheet.getByTestId('stale-someday').first().click();
  await expect(sheet.getByTestId('stale-row')).toHaveCount(2);
  await sheet.getByTestId('stale-keep').first().click();
  await expect(sheet.getByTestId('stale-row')).toHaveCount(1);
});

test('Today: the heavy-day chip, and dismissing it sticks', async ({ page }) => {
  await putTasks(page, history());
  await (await homeRow(page, 'home-today')).click();
  const chip = currentScreen(page).getByTestId('overcommit-chip');
  await expect(chip).toContainText('Today has 5h');
  await chip.getByTestId('overcommit-dismiss').click();
  await expect(chip).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('overcommit-chip')).toHaveCount(0);
});

test('Not useful and Later hide a suggestion; the switch hides them all', async ({ page }) => {
  await putTasks(page, history());
  const card = page.getByTestId('for-you');
  await card.locator('[data-insight-kind="stale"]').getByTestId('insight-dismiss').click();
  await expect(card.locator('[data-insight-kind="stale"]')).toHaveCount(0);
  await card.locator('[data-insight-kind="overcommit"]').getByTestId('insight-snooze').click();
  await expect(page.getByTestId('for-you')).toHaveCount(0);

  // Forget what was learned: the answers are cleared and the advice returns
  await openSettings(page, 'ai');
  await expect(page.getByTestId('settings-section-recommendations')).toBeVisible();
  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('forget-learning').click();
  await expect(page.getByTestId('toast-text')).toHaveText('Forgotten');
  await page.getByTestId('toggle-insights').click();
  await expect(page.getByTestId('toggle-insights')).toHaveAttribute('aria-pressed', 'false');
  await closeSettings(page);
  await expect(page.getByTestId('home-inbox')).toBeVisible();
  await expect(page.getByTestId('for-you')).toHaveCount(0);

  await openSettings(page, 'ai');
  await page.getByTestId('toggle-insights').click();
  await closeSettings(page);
  await expect(page.getByTestId('for-you').getByTestId('insight')).toHaveCount(2);
});
