import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AccountState, AppState } from '../shared/api.ts';
import { dibs, useAppState } from './state.ts';
import './styles.css';
import { Activity } from './views/Activity.tsx';
import { Collection } from './views/Collection.tsx';
import { Feed } from './views/Feed.tsx';
import { Groups } from './views/Groups.tsx';
import { LinkAccount } from './views/LinkAccount.tsx';
import { SettingsView } from './views/SettingsView.tsx';

/** What an account brings. Shown under the account tabs. */
const ACCOUNT_VIEWS = [
  ['feed', 'Feed'],
  ['groups', 'Groups'],
  ['activity', 'Activity'],
] as const;
/** What belongs to this computer, with or without an account. */
const LOCAL_VIEWS = [
  ['collection', 'What you collect'],
  ['settings', 'Settings'],
] as const;
type ViewId = (typeof ACCOUNT_VIEWS)[number][0] | (typeof LOCAL_VIEWS)[number][0];

/** The tab that links another account, next to the accounts themselves. */
const LINK = '+link';
const TAB_KEY = 'dibs.tab';

const rememberedTab = (): string => {
  try {
    return localStorage.getItem(TAB_KEY) ?? '';
  } catch {
    return '';
  }
};

function AccountBar({
  state,
  selected,
  onPick,
}: {
  state: AppState;
  selected: AccountState | null;
  onPick: (tab: string) => void;
}) {
  return (
    <div className="accounts">
      <nav className="tabs" aria-label="WhatsApp accounts">
        {state.accounts.map((entry) => {
          const asking = entry.feed.prompts.filter((prompt) => !prompt.asked).length;
          return (
            <button
              key={entry.account.id}
              type="button"
              className="tab"
              aria-current={selected?.account.id === entry.account.id ? 'true' : undefined}
              onClick={() => onPick(entry.account.id)}
            >
              <span className="clip">{entry.account.name}</span>
              {!entry.listening && <span className="tab-state">paused</span>}
              {asking > 0 && (
                <span className="count num" aria-label={`${asking} waiting for an answer`}>
                  {asking}
                </span>
              )}
            </button>
          );
        })}
        <button type="button" className="tab tab-add" aria-current={selected ? undefined : 'true'} onClick={() => onPick(LINK)}>
          Link an account
        </button>
      </nav>
      {selected && (
        <label className="listen">
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={selected.listening}
            onChange={(event) => void dibs().setListening(selected.account.id, event.target.checked)}
          />
          <span>Listening</span>
        </label>
      )}
    </div>
  );
}

function railFoot(state: AppState): { title: string; detail: string } {
  const { accounts } = state;
  const listening = accounts.filter((entry) => entry.listening).length;
  if (accounts.length === 0) return { title: 'No account linked', detail: 'Nothing is being watched' };
  if (accounts.length === 1) {
    const only = accounts[0]!;
    const mode = only.settings.mode === 'live' ? 'live' : 'practice mode';
    return { title: only.account.name, detail: only.listening ? `Listening · ${mode}` : 'Paused' };
  }
  return { title: `${accounts.length} accounts`, detail: listening === accounts.length ? 'All listening' : `${listening} listening` };
}

function App() {
  const state = useAppState();
  const [view, setView] = useState<ViewId>('feed');
  const [tab, setTab] = useState(rememberedTab);
  if (!state) return null;

  const pick = (next: string) => {
    setTab(next);
    if (next === LINK) return;
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      // Remembering the tab is a convenience; the app works without it.
    }
  };

  const linking = tab === LINK || state.accounts.length === 0;
  const account = linking ? null : (state.accounts.find((entry) => entry.account.id === tab) ?? state.accounts[0]!);
  const asking = state.accounts.reduce((sum, entry) => sum + entry.feed.prompts.filter((prompt) => !prompt.asked).length, 0);
  const foot = railFoot(state);
  const forAccount = ACCOUNT_VIEWS.some(([id]) => id === view);

  const nav = ([id, label]: readonly [ViewId, string]) => (
    <button key={id} type="button" className="nav" aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>
      {label}
      {id === 'feed' && asking > 0 && (
        <span className="count num" aria-label={`${asking} waiting for an answer`}>
          {asking}
        </span>
      )}
    </button>
  );

  return (
    <div className={state.platform === 'darwin' ? 'app is-mac' : 'app'}>
      <nav className="rail" aria-label="Sections">
        <div className="wordmark">
          <i className="sold-dot" aria-hidden="true" /> Dibs
        </div>
        {ACCOUNT_VIEWS.map(nav)}
        <hr className="rail-rule" />
        {LOCAL_VIEWS.map(nav)}
        <div className="rail-foot">
          <strong title={foot.title}>{foot.title}</strong>
          {foot.detail}
        </div>
      </nav>
      {forAccount ? (
        <div className="stage">
          {state.accounts.length > 0 && <AccountBar state={state} selected={account} onPick={pick} />}
          <div className="stage-body">
            {!account ? (
              <LinkAccount state={state} onLinked={pick} onChooseCollection={() => setView('collection')} />
            ) : view === 'feed' ? (
              <Feed
                key={account.account.id}
                state={state}
                account={account}
                onChooseCollection={() => setView('collection')}
                onChooseGroups={() => setView('groups')}
                onOpenSettings={() => setView('settings')}
              />
            ) : view === 'groups' ? (
              <Groups key={account.account.id} account={account} />
            ) : (
              <Activity account={account} />
            )}
          </div>
        </div>
      ) : view === 'collection' ? (
        <Collection state={state} />
      ) : (
        <SettingsView
          state={state}
          onLink={() => {
            pick(LINK);
            setView('feed');
          }}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
