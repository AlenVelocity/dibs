import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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

/** The series on What you collect. The row for Never these, under them, is not one. */
const series = (main: Page) => main.locator('.interests').first().locator('.interest');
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
  await main.getByRole('button', { name: 'Add all 8' }).click();
  await expect(series(main)).toHaveCount(8);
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
    await main.getByRole('button', { name: 'Add all 8' }).click();
    await expect(series(main)).toHaveCount(8);
    await main.getByRole('button', { name: /^Final Fantasy VIII/ }).click();
    const ff8 = () => json(userData, 'interests.json')?.interests.find((i: { id: string }) => i.id === 'ff8');
    await main.getByRole('radio', { name: 'Only these' }).click();
    await expect(main.getByRole('radio', { name: 'Only these' })).toBeChecked();
    // Nobody is named yet, and the row says what that means.
    await expect(main.getByRole('button', { name: /^Final Fantasy VIII/ })).toContainText('Nobody named yet, so it never asks');
    // Names are typed into one box. A comma or Enter finishes one.
    await main.getByLabel('Only', { exact: true }).fill('Squall Leonhart,');
    await main.getByLabel('Only', { exact: true }).fill('Rinoa');
    await main.getByLabel('Only', { exact: true }).press('Enter');
    await expect(main.getByRole('button', { name: /^Final Fantasy VIII/ })).toContainText('Only Squall Leonhart and Rinoa');
    // Who Dibs can tell apart is kept, folded away. It does not limit what is asked about.
    await expect(main.locator('.fold')).toContainText('3 characters');
    await expect(main.locator('.fold')).toContainText('Squall Leonhart, Rinoa Heartilly and Seifer Almasy');
    await shot(main, '03-collection');
    await expect.poll(() => ff8()?.want).toBe('only');
    await expect.poll(() => ff8()?.only).toEqual(['Squall Leonhart', 'Rinoa']);
    expect(ff8()?.characters).toHaveLength(3);
    // Escape closes the open row.
    await main.keyboard.press('Escape');
    await expect(main.getByRole('button', { name: /^Final Fantasy VIII/ })).toHaveAttribute('aria-expanded', 'false');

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
    // Whoever took it is named, with their number.
    await expect(card.locator('.figures li').nth(1).locator('.figure-buyer')).toHaveText('Taken by Dev Malhotra+12025550147');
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
    await expect(main.locator('.tile', { hasText: 'Sephiroth' }).locator('.tile-sub')).toHaveText('Taken by Dev Malhotra');
    await main.locator('.tile', { hasText: 'Sephiroth' }).click();
    await expect(main.locator('.detail')).toContainText('Missed. Dev Malhotra claimed it first.');
    await expect(main.locator('.detail .facts div', { hasText: 'Taken by' }).locator('dd')).toHaveText('Dev Malhotra+12025550147');
    await shot(main, '07-feed');
    await main.locator('.tile', { hasText: 'Cloud Strife and Tifa Lockhart' }).click();
    await expect(main.locator('.detail .figures li')).toHaveCount(3);
    await expect(main.locator('.detail .figure-buyer')).toHaveText(['Taken by Dev Malhotra+12025550147']);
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

    // A wrong call becomes a rule from the photo it was wrong about. What is already ruled out is said, not added twice.
    const detail = main.locator('.detail');
    await detail.getByRole('button', { name: 'Not for me…' }).click();
    await expect(detail.getByLabel('Never')).toHaveValue('Gojo (Jujutsu Kaisen)');
    await detail.getByLabel('Never').fill('Jujutsu Kaisen');
    await detail.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(detail.getByRole('status')).toHaveText('“Jujutsu Kaisen” is already covered by Never these.');
    await main.locator('.tile', { hasText: 'Jack Frost' }).click();
    await detail.getByRole('button', { name: 'Not for me…' }).click();
    await shot(main, '08c-teach');
    await detail.getByRole('button', { name: 'Not Jack Frost, in Shin Megami Tensei' }).click();
    await expect(detail.getByRole('status')).toHaveText('Jack Frost is left out of Shin Megami Tensei from the next photo on.');
    await expect.poll(() => json(userData, 'interests.json')?.interests.find((i: { id: string }) => i.id === 'smt').except).toEqual(['Jack Frost']);
    // Something Dibs passed over can be collected from there: its name is typed into the add box.
    await main.locator('.tile', { hasText: 'astronaut in a white suit' }).click();
    await detail.getByRole('button', { name: 'I collect this…' }).click();
    await expect(main.getByRole('heading', { name: 'What you collect' })).toBeVisible();
    await expect(main.getByRole('combobox', { name: 'Add or find a series' })).toHaveValue('astronaut in a white suit');
    await expect(main.getByRole('button', { name: /^Shin Megami Tensei/ })).toContainText('Everything except Jack Frost');
    await main.keyboard.press('Escape');
    await main.keyboard.press('Escape');
    await expect(main.getByRole('combobox', { name: 'Add or find a series' })).toHaveCount(0);

    await nav(main, 'Activity');
    // One line says how the day went.
    await expect(main.locator('.today')).toContainText(/Today · 15 photos checked · \d+ asked · 0 replies sent/);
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
    // Until there is a key anywhere, the first service waits open for one.
    await expect(row('Claude')).toContainText('No key yet');
    await expect(models('Claude').getByRole('radio')).toHaveCount(3);
    await expect(models('Claude').getByRole('radio', { name: /Fast.*Haiku 5\.5.*about \$1 per 1,000 photos/ })).toBeChecked();
    // The order only matters, and can only be changed, once two services could answer.
    await expect(main.getByRole('button', { name: /^Move .* up$/ })).toHaveCount(0);
    await expect(main.locator('.service .rank')).toHaveCount(0);

    // One row is open at a time, and each service keeps its own model.
    await row('Gemini').locator('.interest-open').click();
    await expect(models('Claude')).toHaveCount(0);
    await models('Gemini').getByRole('radio', { name: /Balanced/ }).click();
    await expect(models('Gemini').getByRole('radio', { name: /Balanced.*Gemini 4 Hydrogen/ })).toBeChecked();
    await expect.poll(() => json(userData, 'settings.json')?.vision.models).toMatchObject({ anthropic: 'claude-haiku-5-5', google: 'gemini-4-hydrogen' });

    // A key is saved for that service only, and never in the settings file.
    const keyRow = (name: string) => row(name).locator('.setting', { hasText: `${name} API key` });
    await expect(keyRow('Gemini').getByRole('button', { name: 'Save' })).toBeDisabled();
    await main.getByLabel('Gemini API key').fill('made-up-key-for-the-test');
    await keyRow('Gemini').getByRole('button', { name: 'Save' }).click();
    await expect(keyRow('Gemini').getByText('Saved, encrypted on this computer.')).toBeVisible();
    await expect(keyRow('Gemini').getByRole('button', { name: 'Check' })).toBeVisible();
    await expect(main.getByLabel('Gemini API key')).toHaveCount(0);
    await expect(row('Gemini').locator('.interest-open')).toContainText('Balanced, Gemini 4 Hydrogen. Key saved.');
    expect(existsSync(join(userData, 'vision-key-google.bin'))).toBe(true);
    expect(existsSync(join(userData, 'vision-key.bin'))).toBe(false);
    expect(readFileSync(join(userData, 'vision-key-google.bin')).includes('made-up-key-for-the-test')).toBe(false);
    expect(readFileSync(join(userData, 'settings.json'), 'utf8')).not.toContain('made-up-key');
    await shot(main, '10b-settings-services');

    await row('OpenAI').locator('.interest-open').click();
    await expect(main.getByLabel('OpenAI API key')).toBeVisible();
    await expect(models('OpenAI').getByRole('radio', { name: /Fast.*GPT-6 Luna/ })).toBeChecked();
    await expect(models('Gemini')).toHaveCount(0);

    // With a second key the two are numbered in the order they are asked, and the second can move up.
    await main.getByLabel('OpenAI API key').fill('another-made-up-key');
    await keyRow('OpenAI').getByRole('button', { name: 'Save' }).click();
    await expect(main.locator('.service .rank')).toHaveText(['1', '2']);
    await expect(main.getByRole('button', { name: 'Move OpenAI up' })).toHaveCount(0);
    await main.getByRole('button', { name: 'Move Gemini up' }).click();
    await expect(main.locator('.service .interest-open strong')).toHaveText(['Claude', 'Gemini', 'OpenAI']);
    await expect.poll(() => json(userData, 'settings.json')?.vision.order).toEqual(['anthropic', 'google', 'openai']);
    await shot(main, '10c-settings-two-keys');
    await keyRow('OpenAI').getByRole('button', { name: 'Remove' }).click();
    await expect(keyRow('OpenAI').getByText('Key removed.')).toBeVisible();
    await expect(main.locator('.service .rank')).toHaveCount(0);

    await row('Gemini').locator('.interest-open').click();
    await keyRow('Gemini').getByRole('button', { name: 'Replace' }).click();
    await expect(main.getByLabel('Gemini API key')).toBeFocused();
    await keyRow('Gemini').getByRole('button', { name: 'Cancel' }).click();
    await keyRow('Gemini').getByRole('button', { name: 'Remove' }).click();
    await expect(keyRow('Gemini').getByText('Key removed.')).toBeVisible();
    await expect(row('Gemini').locator('.interest-open')).toContainText('No key yet');
    expect(existsSync(join(userData, 'vision-key-google.bin'))).toBe(false);
    expect(existsSync(join(userData, 'vision-key-openai.bin'))).toBe(false);

    // The match level that interrupts is with the rest of how Dibs asks.
    await main.getByRole('radiogroup', { name: 'Ask me when a match is' }).getByRole('radio', { name: /Certain only/ }).click();
    await expect.poll(() => json(userData, 'interests.json')?.promptAt).toBe('certain');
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
    await main.getByRole('button', { name: 'Add all 8' }).click();
    await expect(series(main)).toHaveCount(8);
    await nav(main, 'Groups');
    await expect(main.locator('.group')).toHaveCount(2);
    // A group is a row: its name opens it, its switch only switches.
    const bazaarRow = main.locator('.group', { hasText: 'Brick Bazaar' });
    await expect(main.getByLabel('Your reply')).toHaveCount(0);
    await bazaarRow.locator('.interest-open').click();
    await main.getByLabel('Your reply').fill('Mine');
    await main.getByLabel('Your reply').blur();
    await expect.poll(() => json(userData, 'accounts', 'demo-alex', 'settings.json')?.groups['demo-brick-bazaar'].claimText).toBe('Mine');
    // The row says what this group does differently, and the words that count as taken are one box.
    await expect(bazaarRow.locator('.interest-open')).toContainText('Replies “Mine”');
    await main.getByLabel('Counts as taken').fill('gone,');
    await expect(bazaarRow.locator('.interest-open')).toContainText('Also counts “gone”');
    await expect.poll(() => json(userData, 'accounts', 'demo-alex', 'settings.json')?.groups['demo-brick-bazaar'].claimWords).toContain('gone');
    await shot(main, '11b-group-open');
    await bazaarRow.getByRole('button', { name: 'Remove gone' }).click();
    await expect(bazaarRow.locator('.interest-open')).not.toContainText('Also counts');
    await main.keyboard.press('Escape');
    await expect(main.getByLabel('Your reply')).toHaveCount(0);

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
    await main.locator('.group', { hasText: 'Brick Bazaar' }).locator('.interest-open').click();
    await expect(main.getByLabel('Your reply')).toHaveValue('Mine');
    await listening(main).click();
    await expect(listening(main)).toBeChecked();
    await expect(tab(main, ALEX)).not.toContainText('paused');
    await nav(main, 'What you collect');
    await expect(series(main)).toHaveCount(8);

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
    await main.getByRole('button', { name: 'Add a person' }).click();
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
    // The form is put away until someone is being added.
    await expect(main.getByLabel('Friend’s name')).toHaveCount(0);
    await main.getByRole('button', { name: 'Add a person' }).click();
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

test('replying by itself: a price, a limit for the day, and what Dibs would have done while it is off', async () => {
  const { app, main, card, userData } = await launch();
  try {
    await addPack(main);
    const list = () => json(userData, 'interests.json');
    const saved = (id: string) => list()?.interests.find((interest: { id: string }) => interest.id === id);
    const itself = main.getByRole('switch', { name: 'Reply “Sold” by itself' });
    const rule = main.locator('.rule');
    const upTo = (series: string) => main.getByLabel(`Up to, for ${series}`, { exact: true });
    const limit = main.getByLabel('Most to spend in a day');

    // A new list does not reply by itself, and cannot until it has a price and a limit.
    await expect(itself).not.toBeChecked();
    await expect(itself).toBeDisabled();
    await expect(rule).toContainText('Needs a price beside at least one series, and a limit for the day.');
    await expect.poll(() => list()?.budgetsOn).toBe(false);
    await shot(main, '22-by-itself-none');

    // Each series has its price in its row. Enter saves one and moves to the next, so they are typed in a run.
    await upTo('Final Fantasy VII').fill('650');
    await upTo('Final Fantasy VII').press('Enter');
    await expect(upTo('Final Fantasy VIII')).toBeFocused();
    await main.keyboard.type('1,200');
    await main.keyboard.press('ArrowUp');
    await expect(upTo('Final Fantasy VII')).toBeFocused();
    await expect(upTo('Final Fantasy VIII')).toHaveValue('1200');
    await expect.poll(() => saved('ff7')?.budget).toBe(650);
    await expect.poll(() => saved('ff8')?.budget).toBe(1200);
    // Escape puts the old number back.
    await upTo('Final Fantasy VII').fill('9');
    await upTo('Final Fantasy VII').press('Escape');
    await expect(upTo('Final Fantasy VII')).toHaveValue('650');
    await upTo('Final Fantasy VII').blur();
    expect(saved('ff7')?.budget).toBe(650);

    await expect(rule).toContainText('Needs a limit for the day, below.');
    await expect(itself).toBeDisabled();
    await limit.fill('1,000');
    await limit.press('Enter');
    await expect.poll(() => list()?.dayLimit).toBe(1000);
    await expect(itself).toBeEnabled();
    await expect(itself).not.toBeChecked();
    await expect(rule).toContainText('Only when Dibs is certain');
    // Opening a series shows nothing about prices: no box per character.
    await main.getByRole('button', { name: /^Final Fantasy VII\b(?!I)/ }).click();
    await expect(main.locator('.edit').getByLabel(/Up to|Budget|Price/)).toHaveCount(0);
    await shot(main, '22c-series-open');
    await main.keyboard.press('Escape');

    // While the switch is off Dibs asks about everything, and says what it would have done.
    await link(main, ALEX);
    await expect(main.locator('.rail-foot .by-itself')).toHaveCount(0);
    await main.getByRole('button', { name: 'Run a practice lot' }).click();
    await expect(heading(card)).toHaveText('Cloud Strife');
    await expect(card.locator('.why')).toHaveText('Within your 650. Dibs would have replied by itself.');
    await expect.poll(() => cardFit(card)).toMatchObject({ spareWidth: 0, spareHeight: 0 });
    await shot(card, '22d-card-would-have');
    await card.getByRole('button', { name: 'Skip' }).click();
    await expect(main.getByRole('button', { name: 'Run a practice lot' })).toBeEnabled();
    // In the tray only number 1 is certain and within its price, and the card says which.
    await skipTo(card, 'Cloud Strife and Tifa Lockhart');
    await expect(card.locator('.why')).toHaveText('Number 1 is within your prices. Dibs would have replied by itself.');
    await expect.poll(() => cardFit(card)).toMatchObject({ spareWidth: 0, spareHeight: 0 });
    await shot(card, '22e-card-would-have-numbered');
    await skipTo(card, 'Joker');
    await card.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => cardVisible(app)).toBe(false);
    // Sephiroth at 700 is over the 650 for the series. The photo keeps the reason.
    await main.locator('.tile', { hasText: 'Sephiroth' }).click();
    await expect(main.locator('.detail')).toContainText('700 is over your 650 for Final Fantasy VII.');
    await shot(main, '22f-detail-why');

    // The line under the limit counts the photos in the feed with the prices as they are now.
    await nav(main, 'What you collect');
    await expect(rule).toContainText('With these prices Dibs would have replied to 2 of the last 15 photos in your feed, 1,200 in all.');
    await shot(main, '22b-by-itself-off');
    await rule.getByRole('button', { name: 'See them' }).click();
    await expect(main.getByRole('button', { name: 'By itself', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(main.locator('.tile-name')).toHaveText(['Cloud Strife and Tifa Lockhart', 'Cloud Strife']);
    await expect(main.getByText('Replying by itself is off.')).toBeVisible();
    await main.getByRole('button', { name: 'Everything', exact: true }).click();
    await main.getByRole('button', { name: 'Clear' }).click();

    // Switched on, it says so at the foot of the rail, with what has gone today.
    await nav(main, 'What you collect');
    await itself.check();
    await expect.poll(() => list()?.budgetsOn).toBe(true);
    await expect(main.locator('.rail-foot .by-itself')).toContainText('Replying by itself');
    await expect(main.locator('.rail-foot .by-itself')).toContainText('0 of 1,000 today');
    await expect(rule).toContainText('Nothing so far today.');

    await nav(main, 'Feed');
    await main.getByRole('button', { name: 'Run a practice lot' }).click();
    // Cloud Strife at 650 is certain and within 650: answered at once, in practice, and never asked about.
    const cloud = main.locator('.tile', { hasText: /^650.*Cloud Strife/ });
    await expect(cloud.locator('.flag')).toHaveText('Practice');
    await expect(cloud.locator('.tile-sub')).toContainText('By itself');
    // The first thing the card asks about is the next wanted figure, which has no price.
    await expect(heading(card)).toHaveText('Pikachu');
    await expect(card.locator('.why')).toHaveCount(0);
    await cloud.click();
    const detail = main.locator('.detail');
    await expect(detail).toContainText('Practice. Dibs would have replied “Sold” by itself; nothing was sent.');
    await expect(detail).toContainText('Certain, 650, within your 650 for Final Fantasy VII.');
    await expect(detail.getByRole('button', { name: 'Reply to this photo' })).toHaveCount(0);
    await expect(main.locator('.rail-foot .by-itself')).toContainText('650 of 1,000 today, practice');
    await shot(main, '23b-by-itself');

    // The tray has a Cloud Strife at 550, but 650 has gone and 550 more would pass 1,000. So Dibs asks, and says why.
    await expect(main.getByRole('button', { name: 'Run a practice lot' })).toBeEnabled();
    await skipTo(card, 'Cloud Strife and Tifa Lockhart');
    await expect(card.locator('.why')).toHaveText('550 would go over today’s 1,000.');
    await shot(card, '23c-card-limit');
    await skipTo(card, 'Joker');
    await card.getByRole('button', { name: 'Skip' }).click();

    // The second seller numbers their items. "212- 450" is item 212 at 450, and 450 is what the sticker says.
    await expect(main.locator('.tile')).toHaveCount(15);
    const link212 = main.locator('.tile').filter({ has: main.locator('.tile-name', { hasText: /^Link$/ }) });
    await expect(link212.locator('.sticker')).toHaveText('450');
    await link212.click();
    await expect(detail).toContainText('212- 450');
    await expect(detail).toContainText('Item 212, price 450');
    await shot(main, '23-item-number');

    // Only what Dibs replied to by itself is under its own filter now.
    await main.getByRole('button', { name: 'By itself', exact: true }).click();
    await expect(main.locator('.tile-name')).toHaveText(['Cloud Strife']);
    await main.getByRole('button', { name: 'Everything', exact: true }).click();

    await nav(main, 'Activity');
    const log = main.locator('.log');
    await expect(log).toContainText('Practice mode: would have replied "Sold" by itself, at 650, within your 650. Nothing was sent.');
    await expect(main.locator('.today')).toContainText('650 by itself, in practice');
    await shot(main, '24-by-itself-activity');

    // Pausing from the rail stops it without touching the switch or the prices.
    await main.locator('.rail-foot').getByRole('button', { name: 'Pause' }).click();
    await expect(main.locator('.rail-foot .by-itself')).toContainText('Paused by you');
    await expect.poll(() => json(userData, 'spend.json')?.stopped?.why).toBe('paused');
    await nav(main, 'What you collect');
    await expect(itself).toBeChecked();
    await expect(rule).toContainText('Paused by you at');
    await expect(rule).toContainText('650 so far today, in 1 reply, all practice.');
    await shot(main, '25-by-itself-paused');
    await rule.getByRole('button', { name: 'Reply by itself again' }).click();
    await expect(main.locator('.rail-foot .by-itself')).toContainText('Replying by itself');
    await expect.poll(() => json(userData, 'spend.json')?.stopped).toBeNull();

    // Switching it off keeps the numbers. Taking the limit away switches it off, and it stays off.
    await itself.uncheck();
    await expect.poll(() => list()?.budgetsOn).toBe(false);
    expect(saved('ff7')?.budget).toBe(650);
    await expect(main.locator('.rail-foot .by-itself')).toHaveCount(0);
    await itself.check();
    await expect.poll(() => list()?.budgetsOn).toBe(true);
    await limit.fill('');
    await limit.press('Enter');
    await expect.poll(() => list()?.dayLimit).toBeNull();
    expect(list()?.budgetsOn).toBe(false);
    await expect(itself).toBeDisabled();
    await limit.fill('2000');
    await limit.press('Enter');
    await expect.poll(() => list()?.dayLimit).toBe(2000);
    await expect(itself).not.toBeChecked();
    expect(list()?.budgetsOn).toBe(false);
  } finally {
    await app.close();
  }
});

test('what you collect: the add box, Never these, a shared file, and the keyboard', async () => {
  const { app, main, userData } = await launch();
  try {
    const list = () => json(userData, 'interests.json');
    const saved = (name: string) => list()?.interests.find((interest: { name: string }) => interest.name === name);
    const adder = main.getByRole('combobox', { name: 'Add or find a series' });
    const rowOf = (name: string | RegExp) => main.locator('.interest', { has: main.locator('.interest-open strong', { hasText: name }) });

    // An empty page shows only what a new person can act on.
    await nav(main, 'What you collect');
    await expect(adder).toBeVisible();
    await expect(main.locator('.pack-row')).toContainText('JRPG favourites');
    await expect(main.getByRole('button', { name: 'Add from a file…' })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Save as a file…' })).toHaveCount(0);
    await expect(main.getByText('Never these')).toHaveCount(0);
    await expect(main.locator('.rule')).toHaveCount(0);
    await shot(main, '26-collection-empty');

    // Typing offers the series Dibs already knows, one at a time.
    await adder.fill('zel');
    await expect(main.getByRole('option')).toHaveText([/^The Legend of ZeldaKnows 3 characters$/, /^Add “zel” as your own series$/]);
    await shot(main, '26b-collection-adding');
    await adder.press('Enter');
    await expect(main.locator('.interest-open strong').first()).toHaveText('The Legend of Zelda');
    await expect(rowOf('The Legend of Zelda').locator('.interest-open')).toHaveAttribute('aria-expanded', 'true');
    await expect(main.locator('.fold')).toContainText('3 characters');
    await expect.poll(() => saved('The Legend of Zelda')?.characters.length).toBe(3);
    // With a list, the rest of the page is there, and the pack row is not.
    await expect(main.locator('.pack-row')).toHaveCount(0);
    await expect(main.getByRole('button', { name: /^Never these/ })).toBeVisible();

    // Anything else becomes a series of the person's own, named as typed. It opens where it was typed, at the top.
    await main.getByRole('button', { name: 'Add a series' }).click();
    await expect(adder).toBeFocused();
    await adder.fill('Chainsaw Man');
    await expect(main.getByRole('option')).toHaveText(['Add “Chainsaw Man” as your own seriesEnter']);
    await adder.press('Enter');
    await expect(main.locator('.interest-open strong')).toHaveText(['Chainsaw Man', 'The Legend of Zelda', 'Never these']);
    await expect(main.getByLabel('Name', { exact: true })).toHaveValue('Chainsaw Man');
    await expect(main.getByText('Nobody yet. Dibs goes by the name of the series.')).toBeVisible();
    await expect(main.getByText('Needs an API key, from Settings.')).toBeVisible();
    await expect.poll(() => list()?.interests.map((interest: { name: string }) => interest.name)).toEqual(['Chainsaw Man', 'The Legend of Zelda']);
    await shot(main, '26c-series-new');

    // A cleared name is said beside it, and holds nothing else up.
    await main.getByLabel('Name', { exact: true }).fill('');
    await expect(main.getByText('Needs a name. Everything else you changed is saved.')).toBeVisible();
    await main.getByLabel('Also called').fill('CSM,');
    await expect.poll(() => saved('Chainsaw Man')?.aliases).toEqual(['CSM']);
    await main.getByLabel('Name', { exact: true }).fill('Chainsaw Man');
    await expect(main.getByText('Needs a name.')).toHaveCount(0);

    // A character can be added by hand, and changed by clicking its line.
    await main.getByRole('button', { name: 'Add one myself' }).click();
    await main.getByLabel('Character name').fill('Denji');
    await main.getByLabel('How to spot Denji').fill('chainsaw for a head');
    await main.getByRole('button', { name: 'Done' }).click();
    await expect(main.locator('.knows')).toContainText('chainsaw for a head');
    await main.getByRole('button', { name: 'Change Denji' }).click();
    await main.getByLabel('How to spot Denji').fill('orange chainsaw head, white shirt, black tie');
    await main.getByLabel('How to spot Denji').press('Enter');
    await expect.poll(() => saved('Chainsaw Man')?.characters).toEqual([{ name: 'Denji', cues: 'orange chainsaw head, white shirt, black tie' }]);

    // A series Dibs knows by another name gets its characters without asking anyone.
    await main.getByRole('button', { name: 'Add a series' }).click();
    await adder.fill('Persona 5');
    await main.getByRole('option', { name: /as your own series/ }).click();
    await main.getByRole('button', { name: 'Suggest characters' }).click();
    await expect(main.locator('.knows > button')).toHaveCount(6);
    await expect(main.getByRole('status')).toContainText('6 characters from Dibs.');
    await expect.poll(() => saved('Persona 5')?.characters.length).toBe(6);
    await shot(main, '26d-series-suggested');

    // The same box finds a series that is already on the list.
    await main.keyboard.press('ControlOrMeta+f');
    await expect(adder).toBeFocused();
    await adder.fill('zelda');
    await expect(main.getByRole('option').first()).toHaveText('The Legend of ZeldaOn your list');
    await adder.press('Enter');
    await expect(rowOf('The Legend of Zelda').locator('.interest-open')).toHaveAttribute('aria-expanded', 'true');
    await expect(rowOf('Persona 5').locator('.interest-open')).toHaveAttribute('aria-expanded', 'false');
    await expect(list()?.interests).toHaveLength(3);

    // Everything, except the ones named.
    await main.getByLabel('Except').fill('Ganondorf,');
    await expect(rowOf('The Legend of Zelda').locator('.interest-open')).toContainText('Everything except Ganondorf');
    await expect.poll(() => saved('The Legend of Zelda')?.except).toEqual(['Ganondorf']);

    // Never these is a row of its own. A series that is on it says so, with the fix beside it.
    await main.getByRole('button', { name: /^Never these/ }).click();
    await expect(rowOf('The Legend of Zelda').locator('.interest-open')).toHaveAttribute('aria-expanded', 'false');
    await main.getByLabel('Never', { exact: true }).fill('Kingdom Hearts, Chainsaw Man,');
    await expect.poll(() => list()?.never).toEqual(['Kingdom Hearts', 'Chainsaw Man']);
    await expect(rowOf('Chainsaw Man').locator('.interest-open')).toContainText('On Never these, so it finds nothing');
    await shot(main, '27-never-clash');
    await rowOf('Chainsaw Man').getByRole('button', { name: 'Take it off Never' }).click();
    await expect.poll(() => list()?.never).toEqual(['Kingdom Hearts']);
    await expect(rowOf('Chainsaw Man').locator('.interest-open')).toContainText('Everything');
    await expect(main.locator('.order')).toContainText('Checked in this order');

    // A friend's file is shown before it is added. No price or switch comes with it.
    const file = join(userData, 'from-a-friend.json');
    writeFileSync(
      file,
      JSON.stringify({
        app: 'dibs',
        kind: 'collection',
        profile: {
          version: 1,
          interests: [
            { id: 'zelda', name: 'The Legend of Zelda', aliases: [], enabled: true, scope: 'any', characters: [], notes: '', budget: 5000 },
            { id: 'spy', name: 'Spy × Family', aliases: [], enabled: true, scope: 'listed', characters: [{ name: 'Anya Forger', cues: 'pink hair, black dress' }], notes: '', budget: 900 },
          ],
          lookalikes: ['Bleach', 'kingdom hearts'],
          promptAt: 'possible',
          budgetsOn: true,
        },
      }),
    );
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as unknown as typeof dialog.showOpenDialog;
    }, file);
    await main.getByRole('button', { name: 'Add from a file…' }).click();
    const box = main.getByRole('group', { name: 'Add from a file' });
    await expect(box).toContainText('from-a-friend.json has 2 series');
    await expect(box).toContainText('Adds 1: Spy × Family');
    await expect(box).toContainText('Leaves out 1 you already have: The Legend of Zelda');
    await expect(box).toContainText('Adds 1 to Never these');
    await expect(box).toContainText('No prices come with a file, and replying by itself stays as you have it.');
    await shot(main, '28-import-preview');
    // Backing out changes nothing.
    await box.getByRole('button', { name: 'Cancel' }).click();
    await expect(box).toHaveCount(0);
    expect(list()?.interests).toHaveLength(3);
    await main.getByRole('button', { name: 'Add from a file…' }).click();
    await box.getByRole('button', { name: 'Add 1 series' }).click();
    await expect(main.getByRole('status')).toHaveText('Added 1 series.');
    await expect(rowOf('Spy × Family').locator('.interest-open')).toContainText('Only Anya Forger');
    await expect.poll(() => saved('Spy × Family')).toMatchObject({ want: 'only', only: ['Anya Forger'], budget: null });
    expect(list()).toMatchObject({ never: ['Kingdom Hearts', 'Bleach'], budgetsOn: false, dayLimit: null, promptAt: 'likely' });
    expect(saved('The Legend of Zelda')?.budget).toBeNull();

    // The sections have their own keys, and one adds a series from anywhere.
    await main.keyboard.press('ControlOrMeta+5');
    await expect(main.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await main.keyboard.press('ControlOrMeta+n');
    await expect(main.getByRole('heading', { name: 'What you collect' })).toBeVisible();
    await expect(adder).toBeFocused();
    await main.keyboard.press('ControlOrMeta+1');
    await expect(main.getByRole('heading', { name: 'Link a WhatsApp account' })).toBeVisible();
  } finally {
    await app.close();
  }
});

test('a list from before the new rules is brought over whole, and its replying keeps a limit', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'dibs-e2e-'));
  // Shaped like a list the earlier version saved: characters listed or not, a note, look-alikes, and prices with the switch on.
  const before = {
    version: 1,
    interests: [
      {
        id: 'ff7',
        name: 'Final Fantasy VII',
        aliases: ['FF7'],
        enabled: true,
        scope: 'any',
        characters: [{ name: 'Cloud Strife', cues: 'spiky blond hair, huge wide sword' }],
        notes: 'Any outfit counts',
        budget: 800,
      },
      {
        id: 'vocaloid',
        name: 'Vocaloid',
        aliases: [],
        enabled: true,
        scope: 'listed',
        characters: ['Hatsune Miku', 'Kagamine Len', 'Kagamine Rin', 'Kasane Teto', 'Megurine Luka'].map((name) => ({ name, cues: `${name} as usually drawn` })),
        notes: '',
        budget: 300,
      },
      { id: 'pokemon', name: 'Pokémon', aliases: [], enabled: false, scope: 'any', characters: [], notes: '', budget: null },
    ],
    lookalikes: ['Kingdom Hearts', 'Jujutsu Kaisen', 'Demon Slayer', 'Naruto'],
    promptAt: 'likely',
    budgetsOn: true,
  };
  writeFileSync(join(userData, 'interests.json'), JSON.stringify(before, null, 2));

  const { app, main } = await launch({}, userData);
  try {
    const list = () => json(userData, 'interests.json');
    // The old file is kept beside the new one, untouched.
    expect(json(userData, 'interests.before-v2.json')).toEqual(before);
    expect(list()).toMatchObject({ version: 2, never: before.lookalikes, budgetsOn: true, dayLimit: 3000, dayLimitAssumed: true });
    expect(list().interests[0]).toMatchObject({ want: 'all', only: [], except: [], hint: 'Any outfit counts', budget: 800 });
    expect(list().interests[1]).toMatchObject({ want: 'only', only: ['Hatsune Miku', 'Kagamine Len', 'Kagamine Rin', 'Kasane Teto', 'Megurine Luka'], budget: 300 });
    expect(list().interests[1].characters).toHaveLength(5);

    await nav(main, 'What you collect');
    await expect(main.locator('.interest-open strong')).toHaveText(['Final Fantasy VII', 'Vocaloid', 'Pokémon', 'Never these']);
    await expect(main.getByRole('button', { name: /^Final Fantasy VII/ })).toContainText('Everything');
    await expect(main.getByRole('button', { name: /^Vocaloid/ })).toContainText('Only Hatsune Miku, Kagamine Len, Kagamine Rin and 2 more');
    await expect(main.getByRole('button', { name: /^Never these/ })).toContainText('Kingdom Hearts, Jujutsu Kaisen, Demon Slayer and 1 more');
    await expect(main.getByLabel('Up to, for Final Fantasy VII', { exact: true })).toHaveValue('800');
    await expect(main.locator('.interest.is-off .interest-open strong')).toHaveText(['Pokémon']);

    // It was replying by itself, so it still is, with a limit for the day that is said once.
    await expect(main.getByRole('switch', { name: 'Reply “Sold” by itself' })).toBeChecked();
    await expect(main.getByLabel('Most to spend in a day')).toHaveValue('3000');
    await expect(main.locator('.rule')).toContainText('Dibs filled in 3,000');
    await shot(main, '29-list-brought-over');
    await main.getByRole('button', { name: 'Keep 3,000' }).click();
    await expect(main.locator('.rule')).not.toContainText('Dibs filled in');
    await expect.poll(() => list()?.dayLimitAssumed).toBe(false);
    expect(list()).toMatchObject({ budgetsOn: true, dayLimit: 3000 });

    await main.getByRole('button', { name: /^Vocaloid/ }).click();
    await expect(main.getByRole('radio', { name: 'Only these' })).toBeChecked();
    await main.locator('.fold').click();
    await expect(main.locator('.knows > button')).toHaveCount(5);
    await shot(main, '29b-series-only-open');
  } finally {
    await app.close();
  }
});
