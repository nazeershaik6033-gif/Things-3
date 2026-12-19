import { expect, test, type Page } from '@playwright/test';
import { currentScreen, homeRow, loadSeeded } from './helpers';

async function openBoard(page: Page): Promise<void> {
  await (await homeRow(page, 'home-stickies')).click();
  await expect(page.getByTestId('sticky-pad')).toBeVisible();
}

/** Tear a note off the pad, write on it, and put it down. */
async function writeNote(page: Page, text: string): Promise<void> {
  await page.getByTestId('sticky-pad').click();
  const editor = page.getByTestId('sticky-editor');
  await expect(editor).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
}

/** The texts of the notes as stored, read straight from IndexedDB. */
async function storedTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open('clarity');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction('stickyNotes').objectStore('stickyNotes').getAll();
      req.onsuccess = () => {
        resolve((req.result as { text: string }[]).map((n) => n.text));
        open.result.close();
      };
      req.onerror = () => reject(req.error);
    };
  }));
}

const note = (page: Page, label: string) => page.locator(`[data-testid="sticky-note"][aria-label="${label}"]`);

test('a note torn off the pad stays on the wall', async ({ page }) => {
  await loadSeeded(page);
  await openBoard(page);
  await expect(page.getByTestId('sticky-empty')).toBeVisible();
  await writeNote(page, 'Call mum about Sunday');
  await expect(note(page, 'Call mum about Sunday')).toBeVisible();
  await expect(page.getByTestId('sticky-empty')).toHaveCount(0);
  // Saved, not just shown
  await expect.poll(() => storedTexts(page)).toEqual(['Call mum about Sunday']);
  await page.reload();
  await expect(note(page, 'Call mum about Sunday')).toBeVisible();
});

test('an empty note evaporates when put down', async ({ page }) => {
  await loadSeeded(page);
  await openBoard(page);
  await page.getByTestId('sticky-pad').click();
  await expect(page.getByTestId('sticky-editor')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sticky-note')).toHaveCount(0);
});

test('the layout switch is remembered', async ({ page }) => {
  await loadSeeded(page);
  await openBoard(page);
  await writeNote(page, 'Milk');
  await page.getByTestId('sticky-layout-grid').click();
  await expect(page.getByTestId('sticky-layout-grid')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => storedTexts(page)).toEqual(['Milk']);
  await page.reload();
  await expect(page.getByTestId('sticky-layout-grid')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('sticky-layout-stack').click();
  await expect(note(page, 'Milk')).toBeVisible();
});

test('checklist lines tick right on the board', async ({ page }) => {
  await loadSeeded(page);
  await openBoard(page);
  await page.getByTestId('sticky-pad').click();
  await page.keyboard.type('eggs\nbread');
  await page.getByTestId('sticky-checklist').click();
  await page.keyboard.press('Escape');
  const boxes = note(page, 'eggs').getByTestId('sticky-box');
  await expect(boxes).toHaveCount(2);
  await boxes.first().click();
  await expect(boxes.first()).toHaveAttribute('aria-checked', 'true');
  await expect(note(page, 'eggs').getByTestId('sticky-progress')).toHaveText('1/2');
  // Ticking a box doesn't open the note
  await expect(page.getByTestId('sticky-editor')).toHaveCount(0);
});

test('Done peels a note into the pile, and it can be stuck back', async ({ page }) => {
  await loadSeeded(page);
  await openBoard(page);
  await writeNote(page, 'Gate 4B');
  await note(page, 'Gate 4B').click();
  await page.getByTestId('sticky-done').click();
  await expect(page.getByTestId('sticky-pile-count')).toHaveText('1');
  await expect(note(page, 'Gate 4B')).toHaveCount(0);
  await page.getByTestId('sticky-pile').click();
  await expect(page.getByTestId('sticky-done-item')).toHaveCount(1);
  await page.getByTestId('sticky-restore').click();
  await expect(note(page, 'Gate 4B')).toBeVisible();
  await expect(page.getByTestId('sticky-pile-count')).toHaveCount(0);
});

test('a note becomes a to-do in Today', async ({ page }) => {
  await loadSeeded(page);
  await openBoard(page);
  await writeNote(page, 'Book the dentist');
  await note(page, 'Book the dentist').click();
  await page.getByTestId('sticky-todo').click();
  await page.getByTestId('sticky-todo-today').click();
  await expect(page.getByText('Added to Today')).toBeVisible();
  await expect(note(page, 'Book the dentist')).toHaveCount(0);
  await currentScreen(page).getByTestId('back-button').click();
  await (await homeRow(page, 'home-today')).click();
  await expect(currentScreen(page).locator('.task-row', { hasText: 'Book the dentist' })).toBeVisible();
});

test('a pinned note shows on Home and opens from there', async ({ page }) => {
  await loadSeeded(page);
  await openBoard(page);
  await writeNote(page, 'Wifi: garden42');
  await note(page, 'Wifi: garden42').click();
  await page.getByTestId('sticky-pin-toggle').click();
  await expect(page.getByTestId('sticky-pin-toggle')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await currentScreen(page).getByTestId('back-button').click();
  const pin = page.getByTestId('home-sticky-pin');
  await expect(pin).toHaveCount(1);
  await pin.click();
  await expect(page.getByTestId('sticky-tools')).toBeVisible();
  await expect(page.getByTestId('sticky-editor')).toHaveValue('Wifi: garden42');
});

test('a reminder can be set from the note', async ({ page }) => {
  await loadSeeded(page);
  await openBoard(page);
  await writeNote(page, 'Water the plants');
  await note(page, 'Water the plants').click();
  await page.getByTestId('sticky-remind').click();
  await page.getByTestId('sticky-remind-tomorrow').click();
  await expect(page.getByTestId('sticky-remind')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(note(page, 'Water the plants').getByTestId('sticky-remind-badge')).toContainText('Tomorrow');
});

test('holding the + makes a sticky note from Home', async ({ page }) => {
  await loadSeeded(page);
  const plus = page.getByTestId('home-add');
  const box = (await plus.boundingBox())!;
  // Touch emulation doesn't turn a held mouse into pointer events; send them
  // the way the other gesture tests do
  const at = { pointerId: 7, isPrimary: true, pointerType: 'touch', bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
  await plus.dispatchEvent('pointerdown', at);
  await expect(page.getByTestId('quick-sticky')).toBeVisible({ timeout: 2000 });
  await plus.dispatchEvent('pointerup', at);
  await expect(page.getByTestId('quick-entry-save')).toHaveCount(0);
  await page.getByTestId('quick-sticky-editor').fill('Buy stamps');
  await page.getByTestId('quick-sticky-save').click();
  await expect(page.getByTestId('quick-sticky')).toHaveCount(0);
  await expect(page.getByText('Stuck to your board')).toBeVisible();
  await openBoard(page);
  await expect(note(page, 'Buy stamps')).toBeVisible();
});
