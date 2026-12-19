import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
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

/** How the card sits in its window: no band beside the photo, and nothing cut off. */
const cardFit = (card: Page) =>
  card.evaluate(() => {
    const box = document.querySelector('.card')!.getBoundingClientRect();
    const photo = document.querySelector('.card-photo')!.getBoundingClientRect();
    const img = document.querySelector<HTMLImageElement>('.card-photo img')!;
    return {
      // The window is the card, to the pixel.
      spareWidth: innerWidth - Math.ceil(box.width),
      spareHeight: innerHeight - Math.ceil(box.height),
      // The photo's box has the photo's own shape.
      shapeOff: Math.abs(photo.height / photo.width - img.naturalHeight / img.naturalWidth),
      width: Math.round(box.width),
      height: Math.round(box.height),
    };
  });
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
    // Few words: who it is, what it is from and where, and that this is practice.
    await expect(card.locator('.card-meta')).toHaveText('Final Fantasy VII · Brick Bazaar (demo)');
    await expect(card.locator('.card-photo .flag')).toContainText('Practice');
    await expect(card.locator('.card-body')).not.toContainText('nothing is sent');
    await expect(card.locator('.card-account')).toHaveCount(0);
    // The window takes the shape of the card, and the card the shape of its photo.
    await expect.poll(() => cardFit(card)).toMatchObject({ spareWidth: 0, spareHeight: 0, width: 360 });
    expect((await cardFit(card)).shapeOff).toBeLessThan(0.01);
    await expect(card.locator('.card-photo img')).toHaveJSProperty('complete', true);
    expect(await card.locator('.card-photo img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await shot(card, '04-prompt');

    await card.getByRole('button', { name: 'Skip' }).click();
    await expect(heading(card)).toHaveText('Pikachu');
    // While the lot is still coming in, each new photo goes in ahead of the ones before it.
    const bazaar = main.locator('.lot', { hasText: 'Brick Bazaar (demo)' }).locator('.tile-name');
    await expect(async () => {
      const arrived = await bazaar.allTextContents();
      expect(arrived.slice(arrived.indexOf('Pikachu'))).toEqual(['Pikachu', 'Tanjiro (Demon Slayer)', 'Cloud Strife']);
    }).toPass({ timeout: 5000 });
    await card.getByRole('button', { name: 'Send (practice)' }).click();
    await expect(heading(card)).not.toHaveText('Pikachu');

    // Let the lot finish: by then another buyer has taken number 2 from the tray of three.
    await expect(main.getByRole('button', { name: 'Run a practice lot' })).toBeEnabled();
    await skipTo(card, 'Cloud Strife and Tifa Lockhart');
    await expect(card.locator('.card-photo .sticker')).toHaveText('550/220/650');
    // Only the figures on the list are named; the photo shows the rest.
    await expect(card.locator('.card-meta')).toHaveText('2 of 3 wanted · Brick Bazaar (demo)');
    await expect(card.locator('.figures li')).toHaveCount(2);
    await expect(card.locator('.figures li').nth(1)).toContainText('Tifa Lockhart');
    await expect(card.locator('.figures li').nth(1)).toContainText('Taken');
    await expect(card.locator('.card-body')).not.toContainText('Naruto');
    await expect.poll(() => cardFit(card)).toMatchObject({ spareWidth: 0, spareHeight: 0 });
    await expect(reply(card)).toHaveValue('Sold 1');
    await shot(card, '05-prompt-numbered');

    // The reply is the person's to change.
    await reply(card).fill('Sold 1, is the stand included?');
    await card.getByRole('button', { name: 'Send (practice)' }).click();

    // A set: one price for everything, so the reply has no numbers.
    await expect(heading(card)).toHaveText('Link and Princess Zelda');
    await expect(card.locator('.card-meta')).toHaveText('Set of 5 · Minifig Market (demo)');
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
    // Newest first: the last photo posted is the first tile, the lot it is in leads, and the first photo posted is last in its lot.
    const tileNames = main.locator('.tile-name');
    await expect(main.locator('.lot-head h3')).toHaveText([/Minifig Market \(demo\)$/, /Brick Bazaar \(demo\)$/]);
    await expect(tileNames).toHaveText([
      'Joker',
      'Link and Princess Zelda',
      'Jack Frost',
      'Joker',
      'Sora (Kingdom Hearts)',
      'Link',
      'Cloud Strife and Tifa Lockhart',
      'astronaut in a white suit',
      'Squall Leonhart',
      'Gojo (Jujutsu Kaisen)',
      'Sephiroth',
      'unknown knight in a grey helmet',
      'Pikachu',
      'Tanjiro (Demon Slayer)',
      'Cloud Strife',
    ]);
    // The same goes for what is left when only the wanted ones are shown.
    await main.getByRole('button', { name: 'Wanted', exact: true }).click();
    await expect(tileNames).toHaveText([
      'Joker',
      'Link and Princess Zelda',
      'Jack Frost',
      'Joker',
      'Link',
      'Cloud Strife and Tifa Lockhart',
      'Squall Leonhart',
      'Sephiroth',
      'Pikachu',
      'Cloud Strife',
    ]);
    await main.getByRole('button', { name: 'Everything', exact: true }).click();
    await expect(main.locator('.tile')).toHaveCount(15);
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

    // The services are a list in the order they are tried. A row opens to that service's key and models.
    const row = (name: string) => main.getByRole('group', { name, exact: true });
    const models = (name: string) => row(name).getByRole('radiogroup', { name: 'Model' });
    await expect(main.locator('.service .interest-open strong')).toHaveText(['Claude', 'OpenAI', 'Gemini']);
    await expect(row('Claude')).toContainText('No key yet');
    await expect(models('Claude').getByRole('radio')).toHaveCount(3);
    await expect(models('Claude').getByRole('radio', { name: /Fast.*Haiku 5\.5.*about \$1 per 1,000 photos/ })).toBeChecked();

    // Moving a service up changes who is asked first. The first one has nowhere to go.
    await expect(main.getByRole('button', { name: 'Move Claude up' })).toHaveCount(0);
    await main.getByRole('button', { name: 'Move Gemini up' }).click();
    await expect(main.locator('.service .interest-open strong')).toHaveText(['Claude', 'Gemini', 'OpenAI']);
    await main.getByRole('button', { name: 'Move Gemini up' }).click();
    await expect(main.locator('.service .interest-open strong')).toHaveText(['Gemini', 'Claude', 'OpenAI']);
    await expect.poll(() => json(userData, 'settings.json')?.vision.order).toEqual(['google', 'anthropic', 'openai']);

    // One row is open at a time, and each service keeps its own model.
    await row('Gemini').locator('.interest-open').click();
    await expect(models('Claude')).toHaveCount(0);
    await models('Gemini').getByRole('radio', { name: /Balanced/ }).click();
    await expect(models('Gemini').getByRole('radio', { name: /Balanced.*Gemini 4 Hydrogen/ })).toBeChecked();
    await expect.poll(() => json(userData, 'settings.json')?.vision.models).toMatchObject({ anthropic: 'claude-haiku-5-5', google: 'gemini-4-hydrogen' });

    // A key is saved for that service only, and never in the settings file.
    const keyRow = row('Gemini').locator('.setting', { hasText: 'Gemini API key' });
    await expect(keyRow.getByRole('button', { name: 'Save' })).toBeDisabled();
    await main.getByLabel('Gemini API key').fill('made-up-key-for-the-test');
    await keyRow.getByRole('button', { name: 'Save' }).click();
    await expect(keyRow.getByText('Saved, encrypted on this computer.')).toBeVisible();
    await expect(keyRow.getByRole('button', { name: 'Check' })).toBeVisible();
    await expect(main.getByLabel('Gemini API key')).toHaveCount(0);
    await expect(row('Gemini').locator('.interest-open')).toContainText('Gemini 4 Hydrogen · used first');
    expect(existsSync(join(userData, 'vision-key-google.bin'))).toBe(true);
    expect(existsSync(join(userData, 'vision-key.bin'))).toBe(false);
    expect(readFileSync(join(userData, 'vision-key-google.bin')).includes('made-up-key-for-the-test')).toBe(false);
    expect(readFileSync(join(userData, 'settings.json'), 'utf8')).not.toContain('made-up-key');
    await shot(main, '10b-settings-services');

    await row('OpenAI').locator('.interest-open').click();
    await expect(main.getByLabel('OpenAI API key')).toBeVisible();
    await expect(models('OpenAI').getByRole('radio', { name: /Fast.*GPT-6 Luna/ })).toBeChecked();
    await expect(models('Gemini')).toHaveCount(0);

    await row('Gemini').locator('.interest-open').click();
    await keyRow.getByRole('button', { name: 'Replace' }).click();
    await expect(main.getByLabel('Gemini API key')).toBeFocused();
    await keyRow.getByRole('button', { name: 'Cancel' }).click();
    await keyRow.getByRole('button', { name: 'Remove' }).click();
    await expect(keyRow.getByText('Key removed.')).toBeVisible();
    await expect(row('Gemini').locator('.interest-open')).toContainText('No key yet');
    expect(existsSync(join(userData, 'vision-key-google.bin'))).toBe(false);
    await main.getByRole('button', { name: 'Move Claude up' }).click();
    await expect.poll(() => json(userData, 'settings.json')?.vision.order).toEqual(['anthropic', 'google', 'openai']);
    await nav(main, 'Groups');
    // Each group shows its profile picture over the badge once it has been fetched. Practice ones are drawn.
    await expect(main.locator('.group .avatar.has-photo')).toHaveCount(2);
    expect(await main.locator('.group .avatar img').first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    // A window is only given pictures of the account's own groups and people, never an arbitrary one.
    const served = (address: string) =>
      main.evaluate(
        (url) =>
          new Promise<boolean>((resolve) => {
            const img = new Image();
            img.onload = () => resolve(true);
            img.onerror = () => resolve(false);
            img.src = url;
          }),
        address,
      );
    expect(await served('dibs-media://pic/demo-alex/group/demo-brick-bazaar')).toBe(true);
    expect(await served('dibs-media://pic/demo-alex/group/demo-tiny-heroes')).toBe(false);
    expect(await served('dibs-media://pic/demo-alex/user/19995550199')).toBe(false);
    expect(await served('dibs-media://pic/nobody/group/demo-brick-bazaar')).toBe(false);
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

test('live against the mock group: one send posts exactly what was typed, and a forward goes to one friend', async () => {
  const { app, main, card } = await launch({ DIBS_ALLOW_LIVE_PRACTICE: '1' });
  try {
    await link(main, ALEX);
    await addPack(main);
    await nav(main, 'Settings');
    await main.getByLabel('Friend’s name').fill('Sam');
    await main.getByLabel('Friend’s WhatsApp number').fill('+91 98000 00001');
    await main.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(main.locator('.friends .setting', { hasText: 'Sam' })).toBeVisible();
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

    // Forwarding it instead goes to the friend, answers the card, and posts nothing in the group.
    await card.getByRole('button', { name: 'Forward', exact: true }).click();
    await card.getByRole('combobox', { name: 'Search people' }).fill('sam');
    await expect(card.getByRole('option').first()).toContainText('+919800000001');
    await card.keyboard.press('Enter');
    await card.getByRole('button', { name: 'Forward to Sam', exact: true }).click();
    const pikachu = main.locator('.tile', { hasText: /Pikachu/ }).first();
    await expect(pikachu.locator('.flag')).toHaveText('Forwarded');
    await pikachu.click();
    await expect(main.locator('.detail')).toContainText('You forwarded it to Sam and did not reply.');

    // Let every other prompt go unanswered until the lot has finished.
    await expect(main.getByRole('button', { name: 'Run a practice lot' })).toBeEnabled();
    await nav(main, 'Activity');
    await expect(main.locator('.log td:nth-child(2)', { hasText: /^Sent$/ })).toHaveCount(1);
    await expect(main.locator('.log tr', { hasText: 'Replied "Sold!" to the item.' })).toHaveCount(1);
    await expect(main.locator('.log td:nth-child(2)', { hasText: /^Forwarded$/ })).toHaveCount(1);
    await expect(main.locator('.log tr', { hasText: 'Forwarded it to Sam.' })).toHaveCount(1);
    await expect(main.locator('.log tr', { hasText: 'You forwarded it instead. No reply was posted to the group.' })).toHaveCount(1);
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

    // A tall phone photo makes the card narrower, never banded, and the buttons stay inside it.
    await addPack(main);
    await link(main, ALEX);
    await main.getByRole('button', { name: 'Run a practice lot' }).first().click();
    await expect.poll(() => cardVisible(app), { timeout: 20_000 }).toBe(true);
    await card.locator('.card-photo img').evaluate((img: HTMLImageElement) => {
      img.src = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1600"><rect width="900" height="1600" fill="#876"/></svg>')}`;
      return img.decode();
    });
    await expect.poll(async () => (await cardFit(card)).width).toBeLessThan(300);
    await expect.poll(() => cardFit(card)).toMatchObject({ spareWidth: 0, spareHeight: 0 });
    const inside = await card.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return { send: box('.claim').bottom, right: box('.claim-actions').right, width: innerWidth, height: innerHeight, photo: box('.card-photo').height };
    });
    expect(inside.send).toBeLessThanOrEqual(inside.height);
    expect(inside.right).toBeLessThanOrEqual(inside.width);
    expect(inside.photo).toBeGreaterThanOrEqual(300);
    // A photo taller than the card can follow is trimmed a little, not squeezed between bands.
    expect((await cardFit(card)).shapeOff).toBeLessThan(0.1);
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

test('forwarding: search 300 contacts, tick several, and pass a photo on from the card or the feed', async () => {
  const { app, main, card, userData } = await launch();
  try {
    // Someone who is not a contact can be added by hand. A short number is not saved.
    await nav(main, 'Settings');
    await main.getByLabel('Friend’s name').fill('Aunt May');
    await main.getByLabel('Friend’s WhatsApp number').fill('12345');
    await main.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(main.getByText('Use the full number with its country code')).toBeVisible();
    await main.getByLabel('Friend’s WhatsApp number').fill('+91 98000 00001');
    await main.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(main.locator('.friends .setting', { hasText: 'Aunt May' })).toContainText('+919800000001');
    await expect.poll(() => json(userData, 'settings.json')?.friends).toMatchObject([{ name: 'Aunt May', phone: '919800000001' }]);
    await shot(main, '18-settings-friends');

    await addPack(main);
    await link(main, ALEX);
    await main.getByRole('button', { name: 'Run a practice lot' }).click();
    await expect(heading(card)).toHaveText('Cloud Strife');

    // Forward swaps the reply box for a search over everyone: 300 contacts and the one added by hand.
    await reply(card).fill('Sold, thanks');
    await card.getByRole('button', { name: 'Forward', exact: true }).click();
    const picker = card.getByRole('group', { name: 'Forward to' });
    const search = card.getByRole('combobox', { name: 'Search people' });
    await expect(search).toBeFocused();
    await expect(card.getByRole('option')).toHaveCount(60);
    await expect(picker).toContainText('241 more. Type a name to find them.');
    await expect(picker.getByRole('button', { name: 'Forward', exact: true })).toBeDisabled();
    await expect(card.getByRole('button', { name: 'Skip' })).toHaveCount(0);
    // The photo steps back to a strip and the window still fits the card.
    await expect.poll(() => cardFit(card)).toMatchObject({ spareWidth: 0, spareHeight: 0, width: 360 });

    // A few letters find one person among them. Enter ticks them and clears the box for the next.
    await search.fill('priya ok');
    await expect(card.getByRole('option')).toHaveCount(1);
    await card.keyboard.press('Enter');
    await expect(search).toHaveValue('');
    await expect(card.getByRole('button', { name: 'Remove Priya Okafor' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Forward to Priya Okafor' })).toBeEnabled();
    await search.fill('zzz');
    await expect(picker).toContainText('Nobody called “zzz”.');
    await search.fill('aunt');
    await card.getByRole('option', { name: /Aunt May/ }).click();
    await expect(card.getByRole('option', { name: /Aunt May/ })).toHaveAttribute('aria-selected', 'true');
    await expect(card.getByRole('button', { name: 'Forward to 2 people' })).toBeEnabled();
    // The card is only as tall as the people it shows: one match makes it short, and the window follows.
    await expect.poll(() => cardFit(card)).toMatchObject({ spareWidth: 0, spareHeight: 0 });
    const short = (await cardFit(card)).height;
    await shot(card, '19-forward-card');
    await search.fill('');
    await expect(card.getByRole('option')).toHaveCount(60);
    await expect.poll(async () => (await cardFit(card)).height).toBeGreaterThan(short + 150);
    await expect.poll(() => cardFit(card)).toMatchObject({ spareWidth: 0, spareHeight: 0 });
    // People show their picture, and those without one keep their initials.
    await expect.poll(() => picker.locator('.avatar.has-photo').count()).toBeGreaterThan(2);
    expect(await picker.locator('.avatar:not(.has-photo)').count()).toBeGreaterThan(0);
    await shot(card, '19b-forward-card-everyone');
    await search.fill('aunt');
    await expect.poll(() => cardFit(card)).toMatchObject({ spareWidth: 0, spareHeight: 0, height: short });

    // Escape clears what was typed, then goes back to the reply box, untouched. It does not skip the photo.
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await search.press('Escape');
    await expect(reply(card)).toHaveValue('Sold, thanks');
    await expect(heading(card)).toHaveText('Cloud Strife');

    // No more than five at a time.
    await card.getByRole('button', { name: 'Forward', exact: true }).click();
    for (let row = 0; row < 6; row += 1) await card.getByRole('option').nth(row).click();
    await expect(picker.getByRole('alert')).toHaveText('A photo can go to 5 people at a time.');
    await expect(card.getByRole('button', { name: 'Forward to 5 people' })).toBeEnabled();
    await card.getByRole('button', { name: 'Back' }).click();

    // Forwarding to two people answers the card: it moves on to the next photo, and no reply was made.
    await card.getByRole('button', { name: 'Forward', exact: true }).click();
    await search.fill('aunt');
    await card.keyboard.press('Enter');
    await search.fill('priya ok');
    await card.keyboard.press('Enter');
    await card.getByRole('button', { name: 'Forward to 2 people' }).click();
    await expect(heading(card)).toHaveText('Pikachu');
    const cloud = main.locator('.tile', { hasText: /^650.*Cloud Strife/ });
    await cloud.click();
    const detail = main.locator('.detail');
    await expect(detail).toContainText('Forwarded to');
    await expect(detail.locator('.forward-note')).toHaveText([/^Aunt May, .*practice, not sent/, /^Priya Okafor, .*practice, not sent/]);
    await expect.poll(() => json(userData, 'accounts/demo-alex/people.json')).toEqual({ contacts: [], recent: ['919800000001', '121655501' + '15'] });

    // The same photo can go to more people from the feed later. The two who have it lead the list, and cannot get it twice.
    await detail.getByRole('button', { name: 'Forward', exact: true }).click();
    await expect(detail.locator('.people-head')).toHaveText(['Recent', 'Everyone']);
    await expect(detail.getByRole('option').nth(0)).toContainText('Aunt May');
    await expect(detail.getByRole('option').nth(0)).toContainText('Has it');
    await expect(detail.getByRole('option').nth(0)).toHaveAttribute('aria-disabled', 'true');
    await expect(detail.getByRole('option').nth(1)).toContainText('Priya Okafor');
    await detail.getByRole('combobox', { name: 'Search people' }).fill('bea brandt');
    await detail.getByRole('option', { name: /Bea Brandt/ }).click();
    await shot(main, '20-forward-feed');
    await detail.getByRole('button', { name: 'Forward to Bea Brandt' }).click();
    await expect(detail.locator('.forward-note')).toHaveCount(3);
    await expect(detail.getByRole('button', { name: 'Reply to this photo' })).toBeVisible();

    await nav(main, 'Activity');
    await expect(main.locator('.log tr', { hasText: 'would have forwarded it to Aunt May' })).toHaveCount(1);
    await expect(main.locator('.log tr', { hasText: 'would have forwarded it to Priya Okafor' })).toHaveCount(1);
    await expect(main.locator('.log td:nth-child(2)', { hasText: /^Sent$/ })).toHaveCount(0);

    // Someone removed in Settings can no longer be chosen.
    await nav(main, 'Settings');
    await main.getByRole('button', { name: 'Remove Aunt May' }).click();
    await expect.poll(() => json(userData, 'settings.json')?.friends).toEqual([]);
    await card.getByRole('button', { name: 'Forward', exact: true }).click();
    await search.fill('aunt');
    await expect(picker).toContainText('Nobody called “aunt”.');
  } finally {
    await app.close();
  }
});

test('the feed is kept between launches, with its photos, and an older photo can still be replied to', async () => {
  const first = await launch();
  const { userData } = first;
  const feedFile = () => json(userData, 'accounts', 'demo-alex', 'feed.json');
  const photos = () => readdirSync(join(userData, 'accounts', 'demo-alex', 'photos'));
  const tileNames = (main: Page) => main.locator('.tile-name');
  let left: string[] = [];
  try {
    const { main, card } = first;
    await addPack(main);
    await link(main, ALEX);
    await main.getByRole('button', { name: 'Run a practice lot' }).click();
    await expect(heading(card)).toHaveText('Cloud Strife');
    await card.getByRole('button', { name: 'Send (practice)' }).click();
    // Everything else goes unanswered. The last question is still open when the app is closed.
    await expect(main.getByRole('button', { name: 'Run a practice lot' })).toBeEnabled();
    await expect(main.locator('.tile')).toHaveCount(15);
    await expect(main.locator('.tile.is-asking')).not.toHaveCount(0);
    left = await tileNames(main).allTextContents();
    // The feed and each photo are files in the account's folder.
    await expect.poll(() => feedFile()?.items.length).toBe(15);
    await expect.poll(() => feedFile()?.items.some((item: { promptState: string }) => item.promptState === 'open')).toBe(true);
    expect(photos()).toHaveLength(15);
  } finally {
    await first.app.close();
  }

  const second = await launch({}, userData);
  try {
    const { app, main, card } = second;
    await tab(main, ALEX).click();
    await nav(main, 'Feed');
    // The same photos in the same order, newest first, each with its picture.
    await expect(tileNames(main)).toHaveText(left);
    for (const img of await main.locator('.tile img').all()) {
      await img.scrollIntoViewIfNeeded();
      await expect(img).toHaveJSProperty('complete', true);
      expect(await img.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
    }
    await expect(main.locator('.tile', { hasText: /^650.*Cloud Strife/ }).locator('.flag')).toHaveText('Practice');
    await expect(main.locator('.tile', { hasText: 'Sephiroth' }).locator('.flag')).toHaveText('Missed');
    // Nothing from last time is asked about again.
    expect(await cardVisible(app)).toBe(false);
    await expect(main.locator('.tile.is-asking')).toHaveCount(0);
    await expect(main.locator('.nav .count')).toHaveCount(0);

    // An older photo can still be answered from the feed, with a word that it may have gone.
    await main.locator('.tile', { hasText: 'Link and Princess Zelda' }).click();
    const detail = main.locator('.detail');
    await expect(detail).toContainText('Posted before Dibs was last closed.');
    // It was open when the app closed. That is said once, not again as a note.
    await expect(detail.getByText('Dibs was closed before you answered.')).toHaveCount(1);
    await main.locator('.feed .view').evaluate((view) => view.scrollTo(0, 0));
    await shot(main, '21-feed-kept');
    await detail.getByRole('button', { name: 'Reply to this photo' }).click();
    await expect(reply(main)).toHaveValue('Sold');
    await detail.getByRole('button', { name: 'Send (practice)' }).click();
    await expect(main.locator('.tile', { hasText: 'Link and Princess Zelda' }).locator('.flag')).toHaveText('Practice');
    await expect(detail).not.toContainText('Posted before Dibs was last closed.');
    expect(await cardVisible(app)).toBe(false);

    // What arrives now goes on top of what was kept. The sellers are still posting, so it is in their same lots.
    await main.getByRole('button', { name: 'Run a practice lot' }).click();
    await expect(heading(card)).toHaveText('Cloud Strife');
    await expect(main.getByRole('button', { name: 'Run a practice lot' })).toBeEnabled();
    await skipTo(card, 'Joker');
    await card.getByRole('button', { name: 'Skip' }).click();
    await expect(main.locator('.tile')).toHaveCount(30);
    await expect(main.locator('.lot')).toHaveCount(2);
    const lotNames = (group: string) => main.locator('.lot', { hasText: group }).locator('.tile-name').allTextContents();
    const market = await lotNames('Minifig Market (demo)');
    const bazaar = await lotNames('Brick Bazaar (demo)');
    expect(market.slice(6)).toEqual(left.slice(0, 6));
    expect(bazaar.slice(9)).toEqual(left.slice(6));
    expect([...market.slice(0, 6), ...bazaar.slice(0, 9)]).toEqual(left);
    await expect.poll(() => feedFile()?.items.length).toBe(30);
    // The two runs show the same fifteen pictures, so there are still fifteen files.
    expect(photos()).toHaveLength(15);

    // Clearing the feed takes the photos off the disk as well.
    await main.getByRole('button', { name: 'Clear' }).click();
    await expect(main.getByRole('heading', { name: 'Nothing has come through yet' })).toBeVisible();
    await expect.poll(() => feedFile()?.items).toEqual([]);
    expect(photos()).toEqual([]);
  } finally {
    await second.app.close();
  }

  const third = await launch({}, userData);
  try {
    await tab(third.main, ALEX).click();
    await nav(third.main, 'Feed');
    await expect(third.main.getByRole('heading', { name: 'Nothing has come through yet' })).toBeVisible();
  } finally {
    await third.app.close();
  }
});

test('budgets: a certain match at a price within budget is answered without a card', async () => {
  const { app, main, card, userData } = await launch();
  try {
    await addPack(main);
    const saved = () => json(userData, 'interests.json')?.interests.find((interest: { id: string }) => interest.id === 'ff7');

    // Each series has its budget in its row. Enter saves one and moves to the next, so they are typed in a run.
    const pause = main.getByRole('switch', { name: /by itself within a budget/ });
    await expect(pause).toBeChecked();
    await expect(main.locator('.interests > .setting')).toContainText('Type a budget beside a series.');
    await shot(main, '22-budgets-none');
    await main.getByLabel('Budget for Final Fantasy VII', { exact: true }).fill('650');
    await main.getByLabel('Budget for Final Fantasy VII', { exact: true }).press('Enter');
    await expect(main.getByLabel('Budget for Final Fantasy VIII', { exact: true })).toBeFocused();
    await main.keyboard.type('1,200');
    await main.keyboard.press('ArrowUp');
    await expect(main.getByLabel('Budget for Final Fantasy VII', { exact: true })).toBeFocused();
    await expect(main.getByLabel('Budget for Final Fantasy VIII', { exact: true })).toHaveValue('1200');
    await expect.poll(() => saved()?.budget).toBe(650);
    await expect.poll(() => json(userData, 'interests.json')?.interests.find((interest: { id: string }) => interest.id === 'ff8')?.budget).toBe(1200);
    await expect(main.locator('.interests > .setting')).toContainText('Only when Dibs is certain');
    await shot(main, '22b-budgets');
    // Opening a series shows nothing about budgets: no box per character.
    await main.getByRole('button', { name: /^Final Fantasy VII\b(?!I)/ }).click();
    await expect(main.locator('.interest-body').getByLabel(/Budget/)).toHaveCount(0);
    await shot(main, '22c-series-open');
    await main.getByRole('button', { name: /^Final Fantasy VII\b(?!I)/ }).click();

    await link(main, ALEX);
    await main.getByRole('button', { name: 'Run a practice lot' }).click();

    // Cloud Strife at 650 is certain and within 650: answered at once, in practice, and never asked about.
    const cloud = main.locator('.tile', { hasText: /^650.*Cloud Strife/ });
    await expect(cloud.locator('.flag')).toHaveText('Practice');
    // The first thing the card asks about is the next wanted figure, which has no budget.
    await expect(heading(card)).toHaveText('Pikachu');
    await cloud.click();
    const detail = main.locator('.detail');
    await expect(detail).toContainText('It was within your budget, so Dibs would have replied “Sold” without asking; nothing was sent.');
    await expect(detail.getByRole('button', { name: 'Reply to this photo' })).toHaveCount(0);

    // Sephiroth at 700 is over the 650 for the series, so it is asked about like anything else.
    await expect(main.locator('.tile', { hasText: 'Sephiroth' })).toHaveCount(1);
    await expect(main.locator('.tile', { hasText: 'Sephiroth' }).locator('.flag')).not.toHaveText('Practice');

    // The second seller numbers their items. "212- 450" is item 212 at 450, and 450 is what the sticker says.
    await expect(main.locator('.tile')).toHaveCount(15);
    const link212 = main.locator('.tile').filter({ has: main.locator('.tile-name', { hasText: /^Link$/ }) });
    await expect(link212.locator('.sticker')).toHaveText('450');
    await link212.click();
    await expect(detail).toContainText('212- 450');
    await expect(detail).toContainText('Item 212, price 450');
    await shot(main, '23-item-number');
    await cloud.click();
    await shot(main, '23b-within-budget');

    await nav(main, 'Activity');
    const log = main.locator('.log');
    await expect(log).toContainText('Within budget');
    await expect(log).toContainText('Cloud Strife at 650 (budget 650). Replying "Sold" without asking.');
    await shot(main, '24-budget-activity');

    // One switch pauses every budget and keeps the numbers.
    await nav(main, 'What you collect');
    await pause.uncheck();
    await expect.poll(() => json(userData, 'interests.json')?.budgetsOn).toBe(false);
    expect(saved()?.budget).toBe(650);
    await shot(main, '25-budgets-paused');
  } finally {
    await app.close();
  }
});
