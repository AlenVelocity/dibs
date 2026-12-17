/**
 * Runs the vision test (src/eval/run.ts) with the API key saved in the app.
 * The key is encrypted with the system keychain, which only Electron can open,
 * so this starts Electron without a window, reads the key and hands it to the
 * test run. The key is never printed or written anywhere.
 *
 *   npx electron scripts/eval-with-app-key.cjs <folder> [options for the eval]
 *
 * With no --profile, the list saved in the app ("What you collect") is used.
 * With --service openai or --service google, that service's saved key is used.
 */
const { app, safeStorage } = require('electron');
const { spawn } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

app.setName('dibs');
const data = process.env.DIBS_USER_DATA || join(app.getPath('appData'), 'dibs');
// A throwaway browser profile, so the running app's own is left alone.
app.setPath('userData', mkdtempSync(join(tmpdir(), 'dibs-eval-')));
app.dock?.hide();

app.whenReady().then(async () => {
  const args = process.argv.slice(2);
  const named = args.indexOf('--service');
  const service = named === -1 ? 'anthropic' : args[named + 1];
  const variable = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', google: 'GEMINI_API_KEY' }[service];
  if (!variable) {
    console.error('Unknown service. Use anthropic, openai or google.');
    app.exit(1);
    return;
  }
  const keyFile = join(data, service === 'anthropic' ? 'vision-key.bin' : `vision-key-${service}.bin`);
  if (!existsSync(keyFile)) {
    console.error('No API key for that service is saved in the app. Add one in Settings, "Recognising photos".');
    app.exit(1);
    return;
  }
  let key;
  try {
    key = (await safeStorage.decryptStringAsync(readFileSync(keyFile))).result;
  } catch {
    console.error('The saved key could not be read from the keychain.');
    app.exit(1);
    return;
  }
  const profile = join(data, 'interests.json');
  if (!args.includes('--profile') && existsSync(profile)) args.push('--profile', profile);
  const child = spawn('node', [join(__dirname, '..', 'src', 'eval', 'run.ts'), ...args], {
    stdio: 'inherit',
    env: { ...process.env, [variable]: key, ELECTRON_RUN_AS_NODE: undefined },
  });
  child.on('exit', (code) => app.exit(code ?? 1));
});
