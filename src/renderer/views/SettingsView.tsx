import { useState, type ReactNode } from 'react';
import { APPEARANCES, type AccountSettings, type SharedSettings } from '../../core/settings.ts';
import { roughCostPerThousand, TIER_NAME, VISION_CATALOGUE, VISION_SERVICES, type VisionService } from '../../core/vision/models.ts';
import type { AccountState, AppState } from '../../shared/api.ts';
import { Avatar } from '../components.tsx';
import { NumberCommit } from '../fields.tsx';
import { dibs } from '../state.ts';

const APPEARANCE_NAME: Record<SharedSettings['appearance'], string> = {
  system: 'Auto',
  light: 'Light',
  dark: 'Dark',
};

/** One setting: what it is on the left, its control on the right. */
function Setting({ label, hint, htmlFor, children }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="setting">
      <div className="setting-label">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {hint && <small>{hint}</small>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

/** A small picture of the window in one theme. */
function Mini({ dark, half }: { dark?: boolean; half?: boolean }) {
  return (
    <span className={['mini', dark && 'is-dark', half && 'is-half'].filter(Boolean).join(' ')}>
      <span className="mini-rail">
        <b />
        <i />
        <i />
        <i />
      </span>
      <span className="mini-body">
        <i />
        <span className="mini-tiles">
          <i />
          <i className="is-wanted" />
          <i />
        </span>
      </span>
    </span>
  );
}

const connectionWord = (entry: AccountState): string => {
  if (entry.account.kind === 'practice') return 'Practice account, not on WhatsApp';
  const phone = entry.account.phone ? `+${entry.account.phone} · ` : '';
  if (!entry.listening) return `${phone}Paused`;
  if (entry.feed.connection === 'open') return `${phone}Connected`;
  return `${phone}${entry.feed.connection === 'connecting' ? 'Connecting…' : 'Not connected'}`;
};

/** One linked account: whether it is listening, whether its replies are sent, and unlinking it. */
function Account({ entry, onProblem }: { entry: AccountState; onProblem: (problem: string | null) => void }) {
  const [reconnecting, setReconnecting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { account, settings } = entry;
  const live = settings.mode === 'live';

  const setMode = async (mode: AccountSettings['mode']) => {
    if (mode === settings.mode) return;
    const result = await dibs().saveAccountSettings(account.id, { ...settings, mode });
    onProblem(result.ok ? null : `Could not save that: ${result.error}`);
  };

  return (
    <li className="account" aria-label={account.name}>
      <div className="setting">
        <div className="who">
          <Avatar name={account.name} />
          <div className="setting-label">
            <strong>{account.name}</strong>
            <small>{entry.problem ?? connectionWord(entry)}</small>
          </div>
        </div>
        <label className="setting-control">
          Listening
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={entry.listening}
            onChange={(event) => void dibs().setListening(account.id, event.target.checked)}
          />
        </label>
      </div>

      {removing ? (
        <div className="account-more is-asking" role="group" aria-label={`Remove ${account.name}`}>
          <span>
            Remove it? Its groups and activity are deleted here
            {account.kind === 'whatsapp' ? ', and it is unlinked on your phone.' : '.'}
          </span>
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => setRemoving(false)}>
            Keep it
          </button>
          <button type="button" className="btn btn-claim" onClick={() => void dibs().removeAccount(account.id)}>
            Remove account
          </button>
        </div>
      ) : (
        <div className="account-more">
          <div className="segmented" role="radiogroup" aria-label={`Replies on ${account.name}`}>
            <button type="button" role="radio" aria-checked={!live} onClick={() => void setMode('practice')}>
              Practice
            </button>
            <button type="button" role="radio" aria-checked={live} disabled={!entry.liveAvailable} onClick={() => void setMode('live')}>
              Live
            </button>
          </div>
          <span>
            {live
              ? 'Send posts your reply in the group.'
              : entry.liveAvailable
                ? 'Nothing is posted.'
                : account.kind === 'whatsapp'
                  ? 'Nothing is posted. Live is not switched on yet.'
                  : 'Nothing is posted.'}
          </span>
          <span className="spacer" />
          {account.kind === 'whatsapp' && (
            <button
              type="button"
              className="btn btn-quiet"
              disabled={reconnecting || !entry.listening}
              onClick={async () => {
                setReconnecting(true);
                await dibs().reconnect(account.id);
                setReconnecting(false);
              }}
            >
              {reconnecting ? 'Reconnecting…' : 'Reconnect'}
            </button>
          )}
          <button type="button" className="btn btn-quiet" onClick={() => setRemoving(true)}>
            Remove
          </button>
        </div>
      )}
    </li>
  );
}

/** A number box. They are all one width, with the unit inside, so they line up down the page. */
function Amount({ unit, ...rest }: { unit?: string } & Parameters<typeof NumberCommit>[0]) {
  return (
    <span className="amount">
      <NumberCommit {...rest} />
      {unit && <span aria-hidden="true">{unit}</span>}
    </span>
  );
}

/** The key for one service: paste and save it, or check, replace or remove the saved one. */
function KeyRow({ service, saved }: { service: VisionService; saved: boolean }) {
  const [key, setKey] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const { name } = VISION_CATALOGUE[service];
  const pasting = !saved || replacing;

  const saveKey = async () => {
    const result = await dibs().setApiKey(service, key);
    setStatus(result.ok ? null : result.error);
    if (!result.ok) return;
    setKey('');
    setReplacing(false);
  };

  return (
    <Setting
      label={`${name} API key`}
      htmlFor="api-key"
      hint={<span role="status">{status ?? (saved ? 'Saved, encrypted on this computer.' : 'Not added yet.')}</span>}
    >
      {pasting ? (
        <form
          className="key-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (key.trim()) void saveKey();
          }}
        >
          <input
            id="api-key"
            type="password"
            autoFocus={replacing}
            autoComplete="off"
            spellCheck={false}
            value={key}
            placeholder="Paste your key"
            onChange={(event) => setKey(event.target.value)}
          />
          <button type="submit" className="btn" disabled={!key.trim()}>
            Save
          </button>
          {replacing && (
            <button type="button" className="btn btn-quiet" onClick={() => (setReplacing(false), setKey(''))}>
              Cancel
            </button>
          )}
        </form>
      ) : (
        <>
          <button
            type="button"
            className="btn"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              setStatus(null);
              const result = await dibs().testApiKey(service);
              setChecking(false);
              setStatus(result.ok ? 'The key works with the model below.' : result.error);
            }}
          >
            {checking ? 'Checking…' : 'Check'}
          </button>
          <button type="button" className="btn" onClick={() => (setReplacing(true), setStatus(null))}>
            Replace
          </button>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              await dibs().clearApiKey(service);
              setStatus('Key removed.');
            }}
          >
            Remove
          </button>
        </>
      )}
    </Setting>
  );
}

export function SettingsView({ state, onLink }: { state: AppState; onLink: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const { settings, vision } = state;
  const service = settings.vision.service;
  const chosen = VISION_CATALOGUE[service];

  const save = async (change: (next: SharedSettings) => void) => {
    const next = structuredClone(settings);
    change(next);
    const result = await dibs().saveSettings(next);
    setProblem(result.ok ? null : `Could not save that: ${result.error}`);
  };

  return (
    <section className="view" aria-labelledby="settings-title">
      <div className="narrow">
        <header className="view-head">
          <h1 id="settings-title">Settings</h1>
        </header>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}

        <div className="section" style={{ marginTop: 0 }}>
          <div className="section-head">
            <h2>Accounts</h2>
            <button type="button" className="btn" onClick={onLink}>
              {state.accounts.length === 0 ? 'Link an account' : 'Link another account'}
            </button>
          </div>
          <ul className="rows account-list">
            {state.accounts.length === 0 && <li className="setting muted">No account is linked yet.</li>}
            {state.accounts.map((entry) => (
              <Account key={entry.account.id} entry={entry} onProblem={setProblem} />
            ))}
          </ul>
        </div>

        <div className="section">
          <h2>Recognising photos</h2>
          <div className="rows">
            <Setting label="Service" hint={`Photos from groups you watch are sent to ${chosen.maker}.`}>
              <div className="segmented" role="radiogroup" aria-label="Service">
                {VISION_SERVICES.map((id) => (
                  <button key={id} type="button" role="radio" aria-checked={service === id} onClick={() => void save((next) => void (next.vision.service = id))}>
                    {VISION_CATALOGUE[id].name}
                  </button>
                ))}
              </div>
            </Setting>
            <KeyRow key={service} service={service} saved={vision.keys[service]} />
            <div className="setting-block">
              <div className="setting-label">
                <span id="model-label">Model</span>
                <small>Sharper models cost more and take longer to answer.</small>
              </div>
              <div className="levels" role="radiogroup" aria-labelledby="model-label">
                {chosen.models.map((model) => (
                  <button
                    key={model.id}
                    type="button"
                    role="radio"
                    className="level model"
                    aria-checked={settings.vision.models[service] === model.id}
                    onClick={() => void save((next) => void (next.vision.models[service] = model.id))}
                  >
                    <strong>{TIER_NAME[model.tier]}</strong>
                    <span>{model.name}</span>
                    <small>
                      about ${roughCostPerThousand(model)} per 1,000 photos
                      {model.freeTier && <em>or free within {chosen.maker}'s limits</em>}
                    </small>
                  </button>
                ))}
              </div>
            </div>
            <Setting
              label="Photo checks a day, at most"
              htmlFor="checks"
              hint={
                <span className="num">
                  {vision.checksToday} today
                  {vision.spentUsd > 0 ? `, about $${vision.spentUsd.toFixed(3)}` : ''}
                </span>
              }
            >
              <Amount id="checks" value={settings.vision.maxChecksPerDay} min={1} max={20000} onCommit={(value) => void save((next) => void (next.vision.maxChecksPerDay = value))} />
            </Setting>
          </div>
        </div>

        <div className="section">
          <h2>Prompts</h2>
          <div className="rows">
            <Setting label="Close an unanswered prompt after" htmlFor="timeout">
              <Amount id="timeout" unit="sec" value={settings.prompt.timeoutSec} min={15} max={600} onCommit={(value) => void save((next) => void (next.prompt.timeoutSec = value))} />
            </Setting>
            <Setting label="Play a sound" htmlFor="sound">
              <input
                id="sound"
                type="checkbox"
                className="switch"
                checked={settings.prompt.sound}
                onChange={(event) => void save((next) => void (next.prompt.sound = event.target.checked))}
              />
            </Setting>
          </div>
        </div>

        <div className="section">
          <h2>Claim limits</h2>
          <div className="rows">
            <Setting label="Claims a day, for each account" htmlFor="per-day">
              <Amount id="per-day" value={settings.limits.maxClaimsPerDay} min={1} max={200} onCommit={(value) => void save((next) => void (next.limits.maxClaimsPerDay = value))} />
            </Setting>
            <Setting label="Shortest gap between claims" htmlFor="gap">
              <Amount id="gap" unit="sec" value={settings.limits.minGapSec} min={1} max={60} onCommit={(value) => void save((next) => void (next.limits.minGapSec = value))} />
            </Setting>
          </div>
        </div>

        <div className="section">
          <h2>Appearance</h2>
          <div className="looks" role="radiogroup" aria-label="Appearance">
            {APPEARANCES.map((appearance) => (
              <button
                key={appearance}
                type="button"
                role="radio"
                className="look"
                aria-checked={settings.appearance === appearance}
                onClick={() => void save((next) => void (next.appearance = appearance))}
              >
                <span className="look-art" aria-hidden="true">
                  <Mini dark={appearance === 'dark'} />
                  {appearance === 'system' && <Mini dark half />}
                </span>
                {APPEARANCE_NAME[appearance]}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
