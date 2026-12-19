import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { money } from '../core/budget.ts';
import { repliesByItself } from '../core/interests.ts';
import type { AccountState, AppState } from '../shared/api.ts';
import { dibs, useAppState } from './state.ts';
import './styles.css';
import { Activity } from './views/Activity.tsx';
import { Collection } from './views/Collection.tsx';
import { Feed, type FeedFilter } from './views/Feed.tsx';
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
/** The sections in the order of the rail, which is the order of ⌘1 to ⌘5. */
const VIEW_ORDER: ViewId[] = [...ACCOUNT_VIEWS, ...LOCAL_VIEWS].map(([id]) => id);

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

/** The rail's last lines while Dibs may reply by itself: what it has spent today, and a way to stop it. */
function ByItself({ state }: { state: AppState }) {
  const { profile, byItself } = state;
  const limit = profile.dayLimit;
  if (!repliesByItself(profile) || limit === null) return null;
  const spent = `${money(byItself.spent)} of ${money(limit)} today${byItself.practice && byItself.count > 0 ? ', practice' : ''}`;
  const { stopped } = byItself;
  return (
    <span className="by-itself">
      {stopped ? (
        <>
          <b>{stopped.why === 'failed' ? 'Stopped' : 'Paused by you'}</b>
          <span className="num">{stopped.why === 'failed' ? 'A reply did not send' : spent}</span>
          <br />
          <button type="button" className="link" onClick={() => void dibs().resumeByItself()}>
            {stopped.why === 'failed' ? 'Start again' : 'Reply by itself again'}
          </button>
        </>
      ) : byItself.limitReached ? (
        <>
          <b>Asking you again</b>
          <span className="num">{byItself.spent >= limit ? `Today’s ${money(limit)} is used up` : spent}</span>
        </>
      ) : (
        <>
          <b>Replying by itself</b>
          <span className="num">{spent}</span>
          <br />
          <button type="button" className="link" onClick={() => void dibs().pauseByItself()}>
            Pause
          </button>
        </>
      )}
    </span>
  );
}

function App() {
  const state = useAppState();
  const [view, setView] = useState<ViewId>('feed');
  const [tab, setTab] = useState(rememberedTab);
  const [filter, setFilter] = useState<FeedFilter>('all');
  /** Asks What you collect for its add box, with a name typed in when a photo asked for it. */
  const [add, setAdd] = useState<{ tick: number; text: string } | null>(null);
  const ticks = useRef(0);

  const go = (next: ViewId) => {
    setView(next);
    // The add box is asked for once. Coming back to the page later does not open it again.
    if (next !== 'collection') setAdd(null);
  };
  const addSeries = (text = '') => {
    ticks.current += 1;
    setAdd({ tick: ticks.current, text });
    setView('collection');
  };

  // ⌘1 to ⌘5 for the sections, ⌘F to find a group or a series, ⌘N to add a series. Ctrl on other computers.
  const keys = useRef({ view, go, addSeries });
  keys.current = { view, go, addSeries };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const now = keys.current;
      const section = VIEW_ORDER[Number(event.key) - 1];
      if (section) {
        event.preventDefault();
        now.go(section);
      } else if (event.key === 'n') {
        event.preventDefault();
        now.addSeries();
      } else if (event.key === 'f') {
        event.preventDefault();
        // Series are found in the add box on What you collect. Everywhere else it is groups.
        if (now.view === 'collection' || now.view === 'settings') return now.addSeries();
        if (now.view !== 'groups') now.go('groups');
        setTimeout(() => document.querySelector<HTMLInputElement>('[data-find]')?.focus(), 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
    <button key={id} type="button" className="nav" aria-current={view === id ? 'page' : undefined} onClick={() => go(id)}>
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
          <ByItself state={state} />
        </div>
      </nav>
      {forAccount ? (
        <div className="stage">
          {state.accounts.length > 0 && <AccountBar state={state} selected={account} onPick={pick} />}
          <div className="stage-body">
            {!account ? (
              <LinkAccount state={state} onLinked={pick} onChooseCollection={() => go('collection')} />
            ) : view === 'feed' ? (
              <Feed
                key={account.account.id}
                state={state}
                account={account}
                filter={filter}
                onFilter={setFilter}
                onChooseCollection={() => go('collection')}
                onCollect={addSeries}
                onChooseGroups={() => go('groups')}
                onOpenSettings={() => go('settings')}
              />
            ) : view === 'groups' ? (
              <Groups key={account.account.id} account={account} />
            ) : (
              <Activity state={state} account={account} />
            )}
          </div>
        </div>
      ) : view === 'collection' ? (
        <Collection
          state={state}
          add={add}
          onSeeByItself={() => {
            setFilter('itself');
            go('feed');
          }}
        />
      ) : (
        <SettingsView
          state={state}
          onLink={() => {
            pick(LINK);
            go('feed');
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
