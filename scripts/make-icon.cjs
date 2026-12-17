// Draws the app icon: the red sold dot with "dibs" written on it by hand, on a paper sticker.
// Run with: npx electron scripts/make-icon.cjs   (writes build/icon.png, which the installers are built from)
const { app, BrowserWindow } = require('electron');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const root = join(__dirname, '..');
const font = pathToFileURL(join(root, 'node_modules/@fontsource-variable/shantell-sans/files/shantell-sans-latin-wght-normal.woff2')).href;

const html = `<!doctype html>
<style>
  @font-face { font-family: 'Shantell'; src: url('${font}') format('woff2'); font-weight: 300 800; }
  html, body { margin: 0; width: 1024px; height: 1024px; background: transparent; overflow: hidden; }
  /* macOS icons sit on an 824px rounded square inside the 1024px canvas. */
  .paper { position: absolute; inset: 100px; border-radius: 186px; background: #fffbe8; box-shadow: inset 0 0 0 6px rgb(24 34 43 / 0.08); }
  .dot { position: absolute; left: 212px; top: 212px; width: 600px; height: 600px; border-radius: 50%; background: #c8321f;
         display: grid; place-items: center; transform: rotate(-9deg); box-shadow: inset 0 -14px 0 rgb(0 0 0 / 0.10); }
  .dot span { font: 700 232px 'Shantell'; color: #fff; letter-spacing: -4px; margin-top: -28px; }
</style>
<div class="paper"></div>
<div class="dot"><span>dibs</span></div>`;

app.whenReady().then(async () => {
  const page = join(mkdtempSync(join(tmpdir(), 'dibs-icon-')), 'icon.html');
  writeFileSync(page, html);
  const window = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await window.loadFile(page);
  await window.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise((done) => setTimeout(done, 200)))');
  const image = (await window.webContents.capturePage()).resize({ width: 1024, height: 1024, quality: 'best' });
  writeFileSync(join(root, 'build/icon.png'), image.toPNG());
  app.quit();
});
