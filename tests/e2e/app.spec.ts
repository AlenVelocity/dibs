import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const ROOT = join(import.meta.dirname, '../..');
const SHOTS = process.env['DIBS_SHOTS'];
const ALEX = 'Alex (practice account)';
const SAM = 'Sam (practice account)';

interface Running {
  app: ElectronApplication;
  main: Page;
  card: Page;
  userData: string;
}

async function launch(
  extraEnv: Record<string, string> = {},
  userData = mkdtempSync(join(tmpdir(), 'dibs-e2e-')),
  // Playwright pins pages to light unless told not to, which would hide the app's own appearance setting.
  ownAppearance = false,
): Promise<Running> {
  const app = await electron.launch({
    ...(ownAppearance ? { colorScheme: null } : {}),
    args: ['.'],
    cwd: ROOT,
    env: { ...(process.env as Record<string, string>), DIBS_USER_DATA: userData, DIBS_PRACTICE_SPEED: '6', DIBS_QUIET: '1', ...extraEnv },
  });
  const find = async (page: string): Promise<Page> => {
    await expect.poll(() => app.windows().some((window) => window.url().endsWith(`${page}.html`))).toBe(true);
    return app.windows().find((window) => window.url().endsWith(`${page}.html`))!;
  };
  const main = await find('index');
  const card = await find('prompt');
  await main.waitForSelector('.rail');
  return { app, main, card, userData };
}

const cardVisible = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.getTitle() === 'Dibs prompt')?.isVisible() ?? false);

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

const nav = (main: Page, name: string) => main.getByRole('button', { name, exact: true }).click();
const heading = (card: Page) => card.getByRole('heading', { level: 1 });
const reply = (card: Page) => card.getByLabel('Your reply');
const tab = (main: Page, account: string) => main.locator('.tab', { hasText: account });
const listening = (main: Page) => main.locator('.accounts').getByRole('switch', { name: 'Listening' });

/** Links a practice account from the feed. It becomes the open tab. */
async function link(main: Page, account: string) {
  await nav(main, 'Feed');
  const another = main.locator('.tab-add');
  if (await another.count()) await another.click();
  await main.locator('.practice').getByRole('button', { name: account }).click();
  await expect(main.locator('.tab[aria-current="true"]')).toContainText(account);
}

async function addPack(main: Page) {
  await nav(main, 'What you collect');
  await main.getByRole('button', { name: 'Add this pack' }).click();
  await expect(main.locator('.interest')).toHaveCount(8);
}

const json = (...path: string[]) => {
  try {
    return JSON.parse(readFileSync(join(...path), 'utf8'));
  } catch {
    return null;
  }
};

/** Skips whatever the card is asking until it asks about `name`. */
async function skipTo(card: Page, name: string) {
  await expect(async () => {
    const showing = await heading(card).textContent({ timeout: 1000 });
    if (showing === name) return;
    await card.getByRole('button', { name: 'Skip' }).click({ timeout: 1000 });
    throw new Error(`still on ${showing}`);
  }).toPass({ timeout: 20_000, intervals: [100] });
}

test('practice: get ready without an account, link one, edit the reply, and send nothing', async () => {
  const { app, main, card, userData } = await launch();
  try {
    // No account is needed to open the app. The feed is where one gets linked.
    await expect(main.getByRole('heading', { name: 'Link a WhatsApp account' })).toBeVisible();
    // Linking for real talks to WhatsApp, so the tests only check that it is offered.
    await expect(main.getByRole('button', { name: 'Link with a QR code' })).toBeEnabled();
    await expect(main.locator('.accounts')).toHaveCount(0);
    await expect(main.locator('.rail-foot')).toContainText('No account linked');
    expect(await cardVisible(app)).toBe(false);
    await shot(main, '01-link');

    // What you collect can be set up first. It belongs to this computer, not to an account.
    await main.getByRole('button', { name: 'choose what you collect' }).click();
    await main.getByRole('button', { name: 'Add this pack' }).click();
    await expect(main.locator('.interest')).toHaveCount(8);
    await main.getByRole('button', { name: /^Final Fantasy VIII/ }).click();
    await main.getByRole('radio', { name: 'Only the ones I list' }).click();
    await expect(main.getByRole('radio', { name: 'Only the ones I list' })).toBeChecked();
    await expect(main.getByRole('button', { name: /^Final Fantasy VIII/ })).toContainText('Only Squall Leonhart, Rinoa Heartilly, Seifer Almasy');
    await shot(main, '03-collection');
    await expect.poll(() => json(userData, 'interests.json')?.interests.find((i: { id: string }) => i.id === 'ff8').scope).toBe('listed');

    await link(main, ALEX);
    await expect(main.getByRole('heading', { name: 'Nothing has come through yet' })).toBeVisible();
    await expect(listening(main)).toBeChecked();
    await expect(main.locator('.rail-foot')).toContainText(ALEX);
    await shot(main, '02-empty');

    await main.getByRole('button', { name: 'Run a practice lot' }).click();

    // One figure: the reply is the group's claim word, and the price is on the photo.
    await expect.poll(() => cardVisible(app)).toBe(true);
    await expect(heading(card)).toHaveText('Cloud Strife');
    await expect(reply(card)).toHaveValue('Sold');
    await expect(card.locator('.card-photo .sticker')).toHaveText('650');
    await expect(card.getByText('practice, nothing is sent')).toBeVisible();
    await expect(card.locator('.card-account')).toHaveCount(0);
    await expect(card.locator('.card-photo img')).toHaveJSProperty('complete', true);
    expect(await card.locator('.card-photo img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await shot(card, '04-prompt');

    await card.getByRole('button', { name: 'Skip' }).click();
    await expect(heading(card)).toHaveText('Pikachu');
    await card.getByRole('button', { name: 'Send (practice)' }).click();
    await expect(heading(card)).not.toHaveText('Pikachu');

    // Let the lot finish: by then another buyer has taken number 2 from the tray of three.
    await expect(main.getByRole('button', { name: 'Run a practice lot' })).toBeEnabled();
    await skipTo(card, 'Cloud Strife and Tifa Lockhart');
    await expect(card.locator('.card-photo .sticker')).toHaveText('550/220/650');
    await expect(card.getByText('3 figures, priced separately. 2 are on your list.')).toBeVisible();
    await expect(card.locator('.figures li')).toHaveCount(3);
    await expect(card.locator('.figures li').nth(1)).toContainText('Tifa Lockhart');
    await expect(card.locator('.figures li').nth(1)).toContainText('Taken');
    await expect(card.locator('.figures li').nth(2)).toContainText('Naruto');
    await expect(reply(card)).toHaveValue('Sold 1');
    await shot(card, '05-prompt-numbered');

    // The reply is the person's to change.
    await reply(card).fill('Sold 1, is the stand included?');
    await card.getByRole('button', { name: 'Send (practice)' }).click();

    // A set: one price for everything, so the reply has no numbers.
    await expect(heading(card)).toHaveText('Link and Princess Zelda');
    await expect(card.getByText('Sold together as a set of 5 for 2000. 2 are on your list.')).toBeVisible();
    await expect(reply(card)).toHaveValue('Sold');
    await shot(card, '06-prompt-set');
    await card.getByRole('button', { name: 'Skip' }).click();

    // A crossed-out figure is left out.
    await expect(heading(card)).toHaveText('Joker');
    await expect(card.locator('.figures li').nth(1)).toContainText('Crossed out');
    await expect(reply(card)).toHaveValue('Sold 1');
    await card.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => cardVisible(app)).toBe(false);

    await expect(main.locator('.tile')).toHaveCount(15);
    await expect(main.locator('.lot')).toHaveCount(2);
    await expect(main.locator('.tile', { hasText: 'Pikachu' }).locator('.flag')).toHaveText('Practice');
    await expect(main.locator('.tile', { hasText: 'Sephiroth' }).locator('.flag')).toHaveText('Missed');
    await expect(main.locator('.tile', { hasText: 'Cloud Strife and Tifa Lockhart' }).locator('.flag')).toHaveText('Practice');
    await expect(main.locator('.tile', { hasText: 'Gojo (Jujutsu Kaisen)' })).toHaveAttribute('data-status', 'skip');
    await expect(main.locator('.tile', { hasText: 'Squall Leonhart' })).toHaveAttribute('data-status', 'maybe');
    await main.locator('.tile', { hasText: 'Sephiroth' }).click();
    await expect(main.locator('.detail')).toContainText('Missed. Another buyer claimed it first.');
    await shot(main, '07-feed');
    await main.locator('.tile', { hasText: 'Cloud Strife and Tifa Lockhart' }).click();
    await expect(main.locator('.detail .figures li')).toHaveCount(3);
    await expect(main.locator('.detail')).toContainText('Seller wrote');
    await shot(main, '08-detail-numbered');

    // Going back to a photo that was skipped: the reply opens in the feed, and the card stays out of it.
    await expect(main.locator('.detail').getByRole('button', { name: 'Reply to this photo' })).toHaveCount(0);
    await main.locator('.tile', { hasText: 'Sephiroth' }).click();
    await expect(main.locator('.detail').getByRole('button', { name: 'Reply to this photo' })).toHaveCount(0);
    await main.locator('.tile', { hasText: 'Link and Princess Zelda' }).click();
    await main.locator('.detail').getByRole('button', { name: 'Reply to this photo' }).click();
    await expect(reply(main)).toHaveValue('Sold');
    await expect(main.locator('.detail').getByRole('button', { name: 'Cancel' })).toBeVisible();
    expect(await cardVisible(app)).toBe(false);
    await expect(main.locator('.nav .count')).toHaveCount(0);
    await shot(main, '08b-reply-from-feed');
    await reply(main).fill('Sold, if the set is still here');
    await main.locator('.detail').getByRole('button', { name: 'Send (practice)' }).click();
    await expect(main.locator('.tile', { hasText: 'Link and Princess Zelda' }).locator('.flag')).toHaveText('Practice');
    await expect(main.locator('.detail').getByRole('button', { name: 'Reply to this photo' })).toHaveCount(0);
    // A photo Dibs never asked about can be replied to as well.
    await main.locator('.tile', { hasText: 'Gojo (Jujutsu Kaisen)' }).click();
    await expect(main.locator('.detail').getByRole('button', { name: 'Reply to this photo' })).toBeVisible();

    await nav(main, 'Activity');
    await expect(main.locator('.log tr', { hasText: 'Practice' })).toHaveCount(3);
    await expect(main.locator('.log tr', { hasText: 'would have replied "Sold, if the set is still here"' })).toHaveCount(1);
    await expect(main.locator('.log tr', { hasText: 'would have replied "Sold 1, is the stand included?"' })).toHaveCount(1);
    await expect(main.locator('.log td:nth-child(2)', { hasText: /^Sent$/ })).toHaveCount(0);
    await shot(main, '09-activity');

    await nav(main, 'Settings');
    await expect(main.locator('.account', { hasText: ALEX })).toHaveCount(1);
    await expect(main.getByRole('radio', { name: /Live/ })).toBeDisabled();
    await shot(main, '10-settings');

    // Each service keeps its own key and its own model. Choosing one shows only what belongs to it.
    const service = (name: string) => main.getByRole('radiogroup', { name: 'Service' }).getByRole('radio', { name });
    const models = main.getByRole('radiogroup', { name: 'Model' });
    await expect(service('Claude')).toBeChecked();
    await expect(models.getByRole('radio')).toHaveCount(3);
    await expect(models.getByRole('radio', { name: /Fast.*Haiku 5\.5.*about \$1 per 1,000 photos/ })).toBeChecked();
    await service('Gemini').click();
    await expect(service('Gemini')).toBeChecked();
    await expect(main.getByText('Photos from groups you watch are sent to Google.')).toBeVisible();
    await expect(main.getByLabel('Gemini API key')).toBeVisible();
    await models.getByRole('radio', { name: /Balanced/ }).click();
    await expect(models.getByRole('radio', { name: /Balanced.*Gemini 4 Hydrogen/ })).toBeChecked();
    await expect.poll(() => json(userData, 'settings.json')?.vision).toMatchObject({
      service: 'google',
      models: { anthropic: 'claude-haiku-5-5', google: 'gemini-4-hydrogen' },
    });

    // A key is saved for the chosen service only, and never in the settings file.
    const keyRow = main.locator('.setting', { hasText: 'Gemini API key' });
    await expect(keyRow.getByRole('button', { name: 'Save' })).toBeDisabled();
    await main.getByLabel('Gemini API key').fill('made-up-key-for-the-test');
    await keyRow.getByRole('button', { name: 'Save' }).click();
    await expect(keyRow.getByText('Saved, encrypted on this computer.')).toBeVisible();
    await expect(keyRow.getByRole('button', { name: 'Check' })).toBeVisible();
    await expect(main.getByLabel('Gemini API key')).toHaveCount(0);
    expect(existsSync(join(userData, 'vision-key-google.bin'))).toBe(true);
    expect(existsSync(join(userData, 'vision-key.bin'))).toBe(false);
    expect(readFileSync(join(userData, 'vision-key-google.bin')).includes('made-up-key-for-the-test')).toBe(false);
    expect(readFileSync(join(userData, 'settings.json'), 'utf8')).not.toContain('made-up-key');
    await shot(main, '10b-settings-gemini');
    await service('OpenAI').click();
    await expect(main.getByLabel('OpenAI API key')).toBeVisible();
    await expect(models.getByRole('radio', { name: /Fast.*GPT-6 Luna/ })).toBeChecked();
    await service('Gemini').click();
    await keyRow.getByRole('button', { name: 'Replace' }).click();
    await expect(main.getByLabel('Gemini API key')).toBeFocused();
    await keyRow.getByRole('button', { name: 'Cancel' }).click();
    await keyRow.getByRole('button', { name: 'Remove' }).click();
    await expect(keyRow.getByText('Key removed.')).toBeVisible();
    await expect(main.getByLabel('Gemini API key')).toBeVisible();
    expect(existsSync(join(userData, 'vision-key-google.bin'))).toBe(false);
    await service('Claude').click();
    await expect(service('Claude')).toBeChecked();
    await nav(main, 'Groups');
    await shot(main, '11-groups');
  } finally {
    await app.close();
  }
});

test('several accounts: a tab each, one collection, and a listening switch each', async () => {
  const first = await launch();
  const { userData } = first;
  try {
    const { app, main, card } = first;
    await link(main, ALEX);
    await expect(main.getByText('Dibs does not know what you collect yet.')).toBeVisible();
    await main.getByRole('button', { name: 'Choose what you collect' }).click();
    await main.getByRole('button', { name: 'Add this pack' }).click();
    await expect(main.locator('.interest')).toHaveCount(8);
    await nav(main, 'Groups');
    await expect(main.locator('.group')).toHaveCount(2);
    await main.locator('.group', { hasText: 'Brick Bazaar' }).getByRole('textbox').first().fill('Mine');
    await main.locator('.group', { hasText: 'Brick Bazaar' }).getByRole('textbox').first().blur();
    await expect.poll(() => json(userData, 'accounts', 'demo-alex', 'settings.json')?.groups['demo-brick-bazaar'].claimText).toBe('Mine');

    // A second account is linked next to the first. Nobody is logged out.
    await link(main, SAM);
    await expect(main.locator('.tab:not(.tab-add)')).toHaveCount(2);
    await expect(main.locator('.rail-foot')).toContainText('2 accounts');
    await expect(main.getByText('Dibs does not know what you collect yet.')).toHaveCount(0);
    await nav(main, 'Groups');
    await expect(main.locator('.group')).toHaveCount(1);
    await expect(main.locator('.group')).toContainText('Tiny Heroes Swap (demo)');
    await nav(main, 'Activity');
    await expect(main.getByRole('heading', { name: 'Nothing yet' })).toBeVisible();
    // Both are linked now, so only the QR code is left to offer.
    await main.locator('.tab-add').click();
    await expect(main.getByRole('heading', { name: 'Link another WhatsApp account' })).toBeVisible();
    await expect(main.locator('.practice')).toHaveCount(0);

    // The card says which account is asking, and uses that account's reply.
    await tab(main, ALEX).click();
    await nav(main, 'Feed');
    await main.getByRole('button', { name: 'Run a practice lot' }).click();
    await expect(heading(card)).toHaveText('Cloud Strife');
    await expect(card.locator('.card-account')).toHaveText(ALEX);
    await expect(reply(card)).toHaveValue('Mine');
    await expect(tab(main, ALEX).locator('.count')).toHaveText('1');
    await shot(card, '12-prompt-account');

    // The other account is quiet, and has its own feed.
    await tab(main, SAM).click();
    await expect(main.getByRole('heading', { name: 'Nothing has come through yet' })).toBeVisible();
    await shot(main, '13-tabs');

    // Switching an account off stops it and closes what it was asking. The other keeps going.
    await tab(main, ALEX).click();
    // The switch shows the new state once the account has really stopped.
    await listening(main).click();
    await expect(listening(main)).not.toBeChecked();
    await expect.poll(() => cardVisible(app)).toBe(false);
    await expect(tab(main, ALEX)).toContainText('paused');
    await expect(main.getByText('Paused. Nothing is read until listening is back on.')).toBeVisible();
    await expect(main.getByRole('button', { name: 'Run a practice lot' })).toBeDisabled();
    await expect.poll(() => json(userData, 'accounts.json')?.accounts).toEqual([
      { id: 'demo-alex', listening: false },
      { id: 'demo-sam', listening: true },
    ]);
    const seen = await main.locator('.tile').count();
    await shot(main, '14-paused');

    await tab(main, SAM).click();
    await expect(listening(main)).toBeChecked();
    await main.getByRole('button', { name: 'Run a practice lot' }).click();
    await expect(heading(card)).toHaveText('Cloud Strife');
    await expect(card.locator('.card-account')).toHaveText(SAM);
    await expect(reply(card)).toHaveValue('Sold');
    await expect(card.getByText('Tiny Heroes Swap (demo)')).toBeVisible();
    await card.getByRole('button', { name: 'Send (practice)' }).click();
    await expect(main.locator('.tile', { hasText: 'Cloud Strife' }).first().locator('.flag')).toHaveText('Practice');

    // Nothing more reached the paused account, and its closed prompt is on its own record.
    await tab(main, ALEX).click();
    await expect(main.locator('.tile')).toHaveCount(seen);
    await nav(main, 'Activity');
    await expect(main.locator('.log tr', { hasText: 'Listening was switched off.' })).toHaveCount(1);
    await expect(main.locator('.log tr', { hasText: 'Practice' })).toHaveCount(0);
  } finally {
    await first.app.close();
  }

  // Accounts stay linked between launches, each listening or not as it was left.
  const second = await launch({}, userData);
  try {
    const { main } = second;
    await expect(main.locator('.tab:not(.tab-add)')).toHaveCount(2);
    await expect(main.locator('.tab[aria-current="true"]')).toContainText(ALEX);
    await expect(listening(main)).not.toBeChecked();
    await nav(main, 'Groups');
    await expect(main.locator('.group', { hasText: 'Brick Bazaar' }).getByRole('textbox').first()).toHaveValue('Mine');
    await listening(main).click();
    await expect(listening(main)).toBeChecked();
    await expect(tab(main, ALEX)).not.toContainText('paused');
    await nav(main, 'What you collect');
    await expect(main.locator('.interest')).toHaveCount(8);

    // Removing an account takes two clicks, and takes its data with it. The collection stays.
    await nav(main, 'Settings');
    await expect(main.locator('.account')).toHaveCount(2);
    await shot(main, '15-settings-accounts');
    const sam = main.locator('.account', { hasText: SAM });
    await sam.getByRole('switch', { name: 'Listening' }).click();
    await expect(sam.getByRole('switch', { name: 'Listening' })).not.toBeChecked();
    await expect.poll(() => json(userData, 'accounts.json')?.accounts[1]).toEqual({ id: 'demo-sam', listening: false });
    await sam.getByRole('button', { name: 'Remove' }).click();
    await sam.getByRole('button', { name: 'Keep it' }).click();
    await expect(main.locator('.account')).toHaveCount(2);
    await sam.getByRole('button', { name: 'Remove' }).click();
    await sam.getByRole('button', { name: 'Remove account' }).click();
    await expect(main.locator('.account')).toHaveCount(1);
    await expect.poll(() => existsSync(join(userData, 'accounts', 'demo-sam'))).toBe(false);
    expect(json(userData, 'accounts.json')?.accounts).toEqual([{ id: 'demo-alex', listening: true }]);
    expect(json(userData, 'interests.json')?.interests).toHaveLength(8);
    await main.getByRole('button', { name: 'Link another account' }).click();
    await expect(main.locator('.practice').getByRole('button', { name: SAM })).toBeVisible();
  } finally {
    await second.app.close();
  }
});

test('live against the mock group: one send posts exactly what was typed', async () => {
  const { app, main, card } = await launch({ DIBS_ALLOW_LIVE_PRACTICE: '1' });
  try {
    await link(main, ALEX);
    await addPack(main);
    await nav(main, 'Settings');
    // The choice is saved first and shown once the save comes back.
    await main.getByRole('radio', { name: /Live/ }).click();
    await expect(main.getByRole('radio', { name: /Live/ })).toBeChecked();
    await nav(main, 'Feed');
    await expect(main.getByText('Live. A reply is posted only when you press Send.')).toBeVisible();
    await main.getByRole('button', { name: 'Run a practice lot' }).click();

    await expect(heading(card)).toHaveText('Cloud Strife');
    await reply(card).fill('Sold!');
    await card.getByRole('button', { name: 'Send reply' }).click();
    await expect(main.locator('.tile', { hasText: /^650.*Cloud Strife/ }).locator('.flag')).toHaveText('Yours');

    // An empty reply is not sent and the card stays up to be fixed.
    await expect(heading(card)).toHaveText('Pikachu');
    await reply(card).fill('   ');
    await expect(card.getByRole('button', { name: 'Send reply' })).toBeDisabled();

    // Let every other prompt go unanswered until the lot has finished.
    await expect(main.getByRole('button', { name: 'Run a practice lot' })).toBeEnabled();
    await nav(main, 'Activity');
    await expect(main.locator('.log td:nth-child(2)', { hasText: /^Sent$/ })).toHaveCount(1);
    await expect(main.locator('.log tr', { hasText: 'Replied "Sold!" to the item.' })).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test('appearance, a tall photo on the card, and a long list of groups', async () => {
  const { app, main, card } = await launch({}, undefined, true);
  try {
    // Light or dark is a setting, and both windows follow it.
    const dark = (page: Page) => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
    await nav(main, 'Settings');
    await main.getByRole('radio', { name: 'Dark' }).click();
    await expect.poll(() => dark(main)).toBe(true);
    await expect.poll(() => dark(card)).toBe(true);
    await expect(main.getByRole('radio', { name: 'Dark' })).toBeChecked();
    await shot(main, '16-settings-dark');
    await main.getByRole('radio', { name: 'Light' }).click();
    await expect.poll(() => dark(main)).toBe(false);
    await expect.poll(() => dark(card)).toBe(false);

    // A tall phone photo must not push the reply box and buttons out of the card.
    await addPack(main);
    await link(main, ALEX);
    await main.getByRole('button', { name: 'Run a practice lot' }).first().click();
    await expect.poll(() => cardVisible(app), { timeout: 20_000 }).toBe(true);
    await card.locator('.card-photo img').evaluate((img: HTMLImageElement) => {
      img.src = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1600"><rect width="900" height="1600" fill="#876"/></svg>')}`;
      return img.decode();
    });
    const inside = await card.evaluate(() => {
      const bottom = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().bottom;
      return { send: bottom('.claim'), foot: bottom('.card-foot'), window: innerHeight, photo: document.querySelector('.card-photo')!.clientHeight };
    });
    expect(inside.send).toBeLessThanOrEqual(inside.window);
    expect(inside.foot).toBeLessThanOrEqual(inside.window);
    expect(inside.photo).toBeGreaterThanOrEqual(160);
    await shot(card, '17-card-tall-photo');
    await card.keyboard.press('Escape');

    // An account can be in hundreds of groups: the page scrolls inside the window.
    await nav(main, 'Groups');
    await main.locator('.group').first().evaluate((group) => {
      for (let index = 0; index < 300; index += 1) group.parentElement!.append(group.cloneNode(true));
    });
    const view = main.locator('.view');
    expect(await view.evaluate((node) => node.clientHeight)).toBeLessThanOrEqual(await main.evaluate(() => innerHeight));
    await view.hover();
    await main.mouse.wheel(0, 1200);
    await expect.poll(() => view.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});
