import { expect, test } from '@playwright/test';
import { loadSeeded, homeRow, tapPlus } from './helpers';

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw new Error(`Page error: ${err.message}`);
  });
  await loadSeeded(page);
});

test('full lifecycle: create → schedule → complete → logbook → reopen', async ({ page }) => {
  // Create in Inbox via Magic Plus tap
  await (await homeRow(page, 'home-inbox')).click();
  await tapPlus(page);
  await page.getByPlaceholder('New To-Do').fill('Write the report');
  // New to-dos start on Today; choosing the Inbox list leaves it unplanned
  await page.getByTestId('qe-list').click();
  await page.getByRole('button', { name: 'Inbox', exact: true }).last().click();
  await expect(page.getByTestId('qe-when-today')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('quick-entry-save').click();
  await expect(page.getByText('Write the report')).toBeVisible();

  // Expand inline, schedule for Today via the card's When picker
  await page.getByText('Write the report').click();
  await expect(page.locator('[data-task-card]')).toBeVisible();
  // Scope to the card: Home's Up Next widget also matches "schedule"
  await page.locator('[data-task-card]').getByRole('button', { name: 'Schedule', exact: true }).click();
  await page.getByRole('button', { name: 'Today (Anytime)', exact: true }).click();

  // Scheduling moves it out of the Inbox (card closes with it)
  await expect(page.getByText('Write the report')).toBeHidden();
  await page.getByTestId('back-button').last().click();
  await (await homeRow(page, 'home-today')).click();
  await expect(page.getByText('Write the report')).toBeVisible();

  // Complete it: row checkbox
  await page
    .locator('div.task-row', { hasText: 'Write the report' })
    .getByRole('button', { name: 'Mark complete' })
    .click();
  // Grace period: still visible, struck through
  await expect(page.getByText('Write the report')).toBeVisible();
  // After grace it animates out
  await expect(page.getByText('Write the report')).toBeHidden({ timeout: 5000 });

  // Shows up in the Logbook under today
  await page.getByTestId('back-button').last().click();
  await (await homeRow(page, 'home-logbook')).click();
  await expect(page.getByText('Write the report')).toBeVisible();

  // Reopen from the logbook (newest entry is first)
  await page.getByRole('button', { name: 'Mark incomplete' }).first().click();
  await expect(page.getByText('Write the report')).toBeHidden();
});

test('quick entry with notes, checklist, tags, deadline and destination', async ({ page }) => {
  await tapPlus(page);
  await page.getByPlaceholder('New To-Do').fill('Prepare slides');

  // Notes
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  await page.getByPlaceholder('Notes').fill('Use the **new** template');

  // Checklist: the toolbar button lands in the always-there sub-item field
  await page.getByRole('button', { name: 'Checklist', exact: true }).click();
  await expect(page.getByTestId('qe-checklist-new')).toBeFocused();
  await page.getByTestId('qe-checklist-new').fill('Outline');
  await page.getByTestId('qe-checklist-new').press('Enter');
  await expect(page.locator('input[data-checklist-id]').first()).toHaveValue('Outline');

  // Deadline (pick a day from the calendar: use "Today" not available → tap a date)
  await page.getByRole('button', { name: 'Deadline', exact: true }).click();
  await page.getByRole('button', { name: 'Next month' }).click();
  await page.getByRole('button', { name: '15', exact: true }).click();

  // Destination → Website Launch project
  await page.getByTestId('qe-list').click();
  await page.getByRole('button', { name: 'Website Launch' }).last().click();

  await page.getByTestId('quick-entry-save').click();
  await expect(page.getByTestId('quick-entry-save')).toBeHidden();

  // Verify in the project
  await page.getByText('Website Launch').click();
  await expect(page.getByText('Prepare slides')).toBeVisible();
  await expect(page.getByText('0/1')).toBeVisible(); // checklist chip
});

test('typing keystroke-by-keystroke into a 2nd+ checklist item keeps focus', async ({ page }) => {
  await tapPlus(page);
  await page.getByPlaceholder('New To-Do').fill('Trip packing list');
  await page.getByRole('button', { name: 'Checklist' }).click();

  // Return in the add field adds the item and stays in the field
  const add = page.getByTestId('qe-checklist-new');
  await add.pressSequentially('Passport', { delay: 20 });
  await add.press('Enter');
  await expect(add).toBeFocused();
  await add.pressSequentially('Toothbrush', { delay: 20 });
  await add.press('Enter');
  await expect(page.locator('input[data-checklist-id]')).toHaveCount(2);

  // Editing the 2nd item keystroke by keystroke keeps focus in it
  const second = page.locator('input[data-checklist-id]').nth(1);
  await second.click();
  await second.pressSequentially(' kit', { delay: 20 });
  await expect(second).toHaveValue('Toothbrush kit');
  await expect(second).toBeFocused();
});

test('edit title, notes and checklist inline; data persists', async ({ page }) => {
  await (await homeRow(page, 'home-inbox')).click();
  await page.getByText('New idea: balcony garden').click();
  const card = page.locator('[data-task-card]');
  await expect(card).toBeVisible();

  await card.getByPlaceholder('New To-Do').fill('Balcony garden v2');
  await card.getByText('Notes').click();
  await card.getByPlaceholder('Notes').fill('Start with herbs: *basil*, mint');
  await card.getByText('+ Add item').click();
  await card.locator('input[data-checklist-id]').first().fill('Buy pots');
  await page.waitForTimeout(450); // debounce flush

  // Collapse and verify the row shows the new state
  await page.getByTestId('card-backdrop').click({ position: { x: 10, y: 40 } });
  await expect(page.getByText('Balcony garden v2')).toBeVisible();
  await expect(page.getByText('0/1')).toBeVisible();

  // Survives reload
  await page.reload();
  await page.waitForSelector('.screen');
  await expect(page.getByText('Balcony garden v2')).toBeVisible();
});

test('trash and restore from the card; empty trash deletes forever', async ({ page }) => {
  await (await homeRow(page, 'home-inbox')).click();
  await page.getByText('Check insurance offer').click();
  await page.locator('[data-task-card]').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Check insurance offer')).toBeHidden();

  await page.getByTestId('back-button').last().click();
  await (await homeRow(page, 'home-trash')).click();
  await expect(page.getByText('Check insurance offer')).toBeVisible();

  // Restore
  await page.getByRole('button', { name: 'Restore' }).first().click();
  await expect(page.getByText('Check insurance offer')).toBeHidden();

  // Trash it again, then empty the trash
  await page.getByTestId('back-button').last().click();
  await (await homeRow(page, 'home-inbox')).click();
  await page.getByText('Check insurance offer').click();
  await page.locator('[data-task-card]').getByRole('button', { name: 'Delete' }).click();
  await page.getByTestId('back-button').last().click();
  await (await homeRow(page, 'home-trash')).click();
  await page.getByTestId('empty-trash').click();
  await page.getByRole('button', { name: 'Empty Trash' }).click();
  await expect(page.getByText('The Trash is empty.')).toBeVisible();
});

test('new project: create, add heading, complete project', async ({ page }) => {
  await page.getByTestId('home-add').click();
  await page.getByRole('button', { name: 'New Project' }).click();
  await page.getByTestId('project-title').fill('Spring cleaning');

  // Add a to-do via Magic Plus
  await tapPlus(page);
  await page.getByPlaceholder('New To-Do').fill('Clean the windows');
  await page.getByTestId('quick-entry-save').click();
  await expect(page.getByText('Clean the windows')).toBeVisible();

  // Add a heading via the project menu
  await page.getByTestId('project-menu').click();
  await page.getByRole('button', { name: 'Add Heading' }).click();
  await page.getByPlaceholder('Heading').fill('Inside');

  // Complete the project → its open tasks complete too, back home
  await page.getByTestId('project-menu').click();
  await page.getByRole('button', { name: 'Complete Project' }).click();
  await expect((await homeRow(page, 'home-inbox'))).toBeVisible();
  await (await homeRow(page, 'home-logbook')).click();
  await expect(page.getByText('Spring cleaning')).toBeVisible();
  await expect(page.getByText('Clean the windows')).toBeVisible();
});

test('evening tasks: quick entry from Today tonight section', async ({ page }) => {
  await (await homeRow(page, 'home-today')).click();
  await tapPlus(page);
  await page.getByPlaceholder('New To-Do').fill('Stretch before bed');
  // Set to Tonight via the When chip
  await page.getByRole('button', { name: 'When' }).click();
  await page.getByRole('button', { name: 'Tonight' }).click();
  await page.getByTestId('quick-entry-save').click();
  await expect(page.getByTestId('quick-entry-save')).toBeHidden();

  // It lands under the Tonight section
  await expect(page.getByText('Tonight')).toBeVisible();
  await expect(page.getByText('Stretch before bed')).toBeVisible();
});
