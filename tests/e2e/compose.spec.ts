import { expect, test } from '@playwright/test';
import { currentScreen, homeRow, loadSeeded, tapPlus } from './helpers';

test('New To-Do starts on Today; Tomorrow and the calendar re-plan it', async ({ page }) => {
  await loadSeeded(page);
  await (await homeRow(page, 'home-inbox')).click();
  await tapPlus(page);

  // Today is chosen before anything is touched, even from the Inbox
  await expect(page.getByTestId('qe-when-today')).toHaveAttribute('aria-pressed', 'true');
  await page.getByPlaceholder('New To-Do').fill('Call the bank');
  await page.getByTestId('quick-entry-save').click();
  await expect(page.getByTestId('quick-entry-save')).toBeHidden();
  await page.goto('./#/today');
  await expect(currentScreen(page).getByText('Call the bank')).toBeVisible();

  // Tomorrow is one tap
  await tapPlus(page);
  await page.getByPlaceholder('New To-Do').fill('Pick up the suit');
  await page.getByTestId('qe-when-tomorrow').click();
  await expect(page.getByTestId('qe-when-tomorrow')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('quick-entry-save').click();
  await page.goto('./#/upcoming');
  await expect(currentScreen(page).getByText('Pick up the suit')).toBeVisible();

  // The calendar segment opens a month grid; the chosen day shows on it
  await tapPlus(page);
  await page.getByPlaceholder('New To-Do').fill('Renew passport');
  await page.getByTestId('qe-when-pick').click();
  await expect(page.getByTestId('qe-date-sheet')).toBeVisible();
  await page.getByLabel('Next month').click();
  await page.getByTestId('qe-date-sheet').getByRole('button', { name: '15', exact: true }).click();
  await expect(page.getByTestId('qe-date-sheet')).toBeHidden();
  await expect(page.getByTestId('qe-when-pick')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('qe-when-pick')).not.toHaveText('Date');
});

test('New To-Do: notes and sub-items are typed without opening anything', async ({ page }) => {
  await loadSeeded(page);
  await (await homeRow(page, 'home-today')).click();
  await page.click('[data-testid="today-view-list"]');
  await tapPlus(page);
  await page.getByPlaceholder('New To-Do').fill('Pack for the trip');
  await page.getByPlaceholder('Notes').fill('Flight leaves at 7');

  // Return adds the sub-item and keeps the field ready for the next one
  const add = page.getByTestId('qe-checklist-new');
  await add.fill('Passport');
  await add.press('Enter');
  await expect(add).toBeFocused();
  await add.fill('Charger');
  await add.press('Enter');
  // A half-typed last item is kept on Save
  await add.fill('Sunglasses');
  await page.getByTestId('quick-entry-save').click();
  await expect(page.getByTestId('quick-entry-save')).toBeHidden();

  await currentScreen(page).locator('.task-row', { hasText: 'Pack for the trip' }).click();
  await expect(page.locator('input[data-checklist-id]')).toHaveCount(3);
  await expect(page.locator('input[data-checklist-id]').nth(2)).toHaveValue('Sunglasses');
});

test('Planner: Unscheduled lives in a searchable drawer and drags onto the grid', async ({ page }) => {
  await loadSeeded(page);
  await (await homeRow(page, 'home-planner')).click();
  const screen = currentScreen(page);
  // No chips row any more: just the label with its count
  await expect(screen.getByTestId('tl-unscheduled')).toBeVisible();
  await expect(page.locator('.tl-drawer-open')).toHaveCount(0);

  await screen.getByTestId('tl-unscheduled').click();
  const drawer = page.locator('.tl-drawer-open');
  await expect(drawer).toBeVisible();
  const all = await drawer.getByTestId('tl-chip').count();
  expect(all).toBeGreaterThan(1);
  const title = (await drawer.getByTestId('tl-chip').first().locator('.tl-item-title').textContent())!;
  await drawer.getByTestId('tl-tray-search').fill(title.slice(0, 6));
  await expect(drawer.getByTestId('tl-chip').first()).toContainText(title);
  expect(await drawer.getByTestId('tl-chip').count()).toBeLessThan(all);

  // A short hold lifts it; the drawer gets out of the way; drop on the grid
  await page.waitForTimeout(500); // let the drawer finish rising
  const item = (await drawer.getByTestId('tl-chip').first().boundingBox())!;
  const col = (await screen.getByTestId('tl-col').first().boundingBox())!;
  await page.evaluate(async ({ item, col }) => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const fx = item.x + 40;
    const fy = item.y + item.height / 2;
    const el = document.elementFromPoint(fx, fy)!;
    const ev = (type: string, x: number, y: number) => el.dispatchEvent(new PointerEvent(type, {
      pointerId: 5, isPrimary: true, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true,
    }));
    const tx = col.x + col.width / 2;
    const ty = 360;
    ev('pointerdown', fx, fy);
    await sleep(220);
    for (let i = 1; i <= 12; i++) {
      ev('pointermove', fx + ((tx - fx) * i) / 12, fy + ((ty - fy) * i) / 12);
      await sleep(16);
    }
    ev('pointerup', tx, ty);
  }, { item, col });
  await expect(page.getByTestId('toast-text')).toContainText('Scheduled');
  await expect(screen.locator('[data-kind="task"]', { hasText: title })).toBeVisible();
  await expect(page.locator('.tl-drawer-open')).toHaveCount(0);
});
