import { expect, test, type Page } from '@playwright/test';
import { closeSettings, currentScreen, loadSeeded, openSettings } from './helpers';

/** Quick Find → Ask your history (docs/storypad-ai-rea.md, phase 4), against a stubbed Gemini. */

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw new Error(`Page error: ${err.message}`);
  });
  await loadSeeded(page);
});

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

test('with the coach off, a question points to the setting', async ({ page }) => {
  await page.getByTestId('search-bar').click();
  await page.getByTestId('search-input').fill('when did I make the packing list?');
  await expect(page.getByTestId('ask-setup')).toBeVisible();
  await expect(page.getByTestId('search-overlay').getByText('No results')).toHaveCount(0);
  // Plain searches don't get the Ask row
  await page.getByTestId('search-input').fill('rome');
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
});

test('ask about a finished to-do, see what is sent, follow the citation', async ({ page }) => {
  const sent = await stubGemini(page, 'You made the packing list three days ago [r1].');
  await openSettings(page, 'ai');
  await page.getByTestId('toggle-coach').click();
  await page.getByTestId('ai-provider-gemini').click();
  await page.getByTestId('ai-gemini-key').fill('test-key');
  await closeSettings(page);

  await page.getByTestId('search-bar').click();
  await page.getByTestId('search-input').fill('when did I make the packing list?');
  const panel = page.getByTestId('ask-panel');
  await expect(panel.getByTestId('ask-scope')).toContainText('Sends');
  await expect(panel.getByTestId('ask-scope')).toContainText('(no titles) to Gemini 2.5 Flash');
  await panel.getByTestId('ask-preview-toggle').click();
  await expect(panel.getByTestId('ask-preview')).toContainText('"ref": "r1"');
  await expect(panel.getByTestId('ask-preview')).not.toContainText('Make packing list'); // titles are off

  await panel.getByTestId('ask-go').click();
  const answer = panel.getByTestId('ask-answer');
  await expect(answer).toContainText('You made the packing list three days ago');
  await expect(answer.getByTestId('ask-cite')).toHaveText('Make packing list');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('r1');
  expect(sent[0]).not.toContain('Make packing list'); // titles are off
  expect(sent[0]).not.toContain('Buy groceries');

  // The answer cites r1; the link shows the title, filled in on the device
  // The citation opens the to-do where it lives
  await answer.getByTestId('ask-cite').click();
  await expect(page.getByTestId('search-overlay')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/project\//);
  await expect(currentScreen(page).getByTestId('project-title')).toHaveValue('Vacation in Rome');
});
