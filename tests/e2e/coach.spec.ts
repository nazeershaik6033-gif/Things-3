import { expect, test, type Page } from '@playwright/test';
import { closeSettings, currentScreen, homeRow, loadSeeded, openSettings } from './helpers';

/** The AI coach (docs/storypad-ai-rea.md, phase 3), against a stubbed Gemini. */

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw new Error(`Page error: ${err.message}`);
  });
  await loadSeeded(page);
});

/** Answer Gemini requests with `text`, and keep every request body sent. */
async function stubGemini(page: Page, text: string): Promise<string[]> {
  const sent: string[] = [];
  await page.route('**/generativelanguage.googleapis.com/**', async (route) => {
    sent.push(route.request().postData() ?? '');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
    });
  });
  return sent;
}

async function turnOnCoachWithGemini(page: Page): Promise<void> {
  await openSettings(page, 'ai');
  await page.getByTestId('toggle-coach').click();
  await expect(page.getByTestId('toggle-coach-titles')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('toggle-coach-notes')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('ai-provider-gemini').click();
  await page.getByTestId('ai-gemini-key').fill('test-key');
  // What would be sent: numbers, no titles
  await currentScreen(page).getByTestId('coach-preview-open').click();
  await expect(page.getByTestId('coach-preview')).toContainText('"totals"');
  await expect(page.getByTestId('coach-preview')).not.toContainText('Make packing list');
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);
  await expect(page.getByTestId('coach-preview')).toHaveCount(0);
  await closeSettings(page);
}

test('off by default: Weekly Review points to the setting', async ({ page }) => {
  await (await homeRow(page, 'home-review')).click();
  await expect(currentScreen(page).getByTestId('coach-turn-on')).toBeVisible();
  await expect(currentScreen(page).getByTestId('coach-ask')).toHaveCount(0);
});

test('Weekly Review: the coach recaps the week from numbers only', async ({ page }) => {
  const sent = await stubGemini(page, '```json\n{"recap":"A light but steady week.","wins":["Packed for Rome"],"pattern":"You finish more in the morning.","changes":[{"text":"Pick one MIT the night before"}]}\n```');
  await turnOnCoachWithGemini(page);
  await (await homeRow(page, 'home-review')).click();
  const card = currentScreen(page).getByTestId('coach-card');
  await card.getByTestId('coach-ask').click();
  await expect(card.getByTestId('coach-recap')).toHaveText('A light but steady week.');
  await expect(card.getByTestId('coach-change')).toHaveText('1. Pick one MIT the night before');
  await expect(card).toContainText('By Gemini 2.5 Flash');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('totals');
  expect(sent[0]).not.toContain('Make packing list'); // a seeded, finished to-do: titles are off

  // Cached: reopening shows it without asking again
  await page.reload();
  await expect(currentScreen(page).getByTestId('coach-recap')).toHaveText('A light but steady week.');
  expect(sent).toHaveLength(1);
});

test('Planner: suggest a plan, look it over, put it on the clock', async ({ page }) => {
  test.skip(new Date().getHours() >= 23, 'no time left today to plan into');
  // Seeded Today has untimed to-dos (t1, t2, …); place the first one late tonight
  const sent = await stubGemini(page, '{"blocks":[{"id":"t1","start":"23:30"}],"note":"One thing, done well."}');
  await turnOnCoachWithGemini(page);
  await (await homeRow(page, 'home-planner')).click();
  await currentScreen(page).getByTestId('plan-suggest').click();
  const sheet = page.getByTestId('plan-sheet');
  await expect(sheet).toContainText('One thing, done well.');
  await expect(sheet.getByTestId('plan-block')).toHaveCount(1);
  await expect(sheet.getByTestId('plan-block')).toContainText('11:30 PM');
  expect(JSON.parse(sent[0]!).contents[0].parts[0].text).toContain('"id":"t1"');
  expect(sent[0]).not.toContain('Buy groceries'); // a seeded Today to-do: titles are off
  await sheet.getByTestId('plan-apply').click();
  await expect(page.getByTestId('toast-text')).toHaveText('Planned 1 to-do');
});
