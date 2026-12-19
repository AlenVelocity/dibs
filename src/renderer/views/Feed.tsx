import { useMemo, useState } from 'react';
import type { ItemView } from '../../core/types.ts';
import { hasBudgets } from '../../core/interests.ts';
import { VISION_CATALOGUE } from '../../core/vision/models.ts';
import type { AccountState, AppState } from '../../shared/api.ts';
import { lotsOf } from '../../shared/lots.ts';
import { dayTime } from '../../shared/when.ts';
import {
  Avatar,
  ClaimBox,
  confidenceWord,
  FigureList,
  itemName,
  itemStanding,
  Mark,
  PeoplePicker,
  Photo,
  priceLabel,
  saleSentence,
  standing,
  Strip,
  Studs,
} from '../components.tsx';
import { dibs } from '../state.ts';

const isWanted = (item: ItemView) => item.status === 'match' || item.status === 'maybe';

function Tile({ item, selected, onSelect }: { item: ItemView; selected: boolean; onSelect: () => void }) {
  const gone = item.availability === 'claimed-by-other' || item.availability === 'removed' || item.missed;
  const flag = standing(item);
  const several = item.figures.length > 1;
  const marked = item.figures.filter((figure) => figure.outcome !== 'skip');
  const classes = ['tile', flag?.kind === 'asking' && 'is-asking', gone && 'is-gone', !isWanted(item) && 'is-quiet'].filter(Boolean).join(' ');
  return (
    <button type="button" className={classes} aria-pressed={selected} onClick={onSelect} data-status={item.status}>
      <Photo item={item}>
        {flag && (
          <span className={`flag is-${flag.kind}`}>
            {flag.kind === 'yours' && <i className="sold-dot" />}
            {flag.kind === 'practice' && <i className="sold-dot is-practice" />}
            {flag.label}
          </span>
        )}
      </Photo>
      <span className={item.status === 'checking' ? 'tile-name looking' : 'tile-name'}>{itemName(item)}</span>
      <span className="tile-sub">
        {several && isWanted(item) ? (
          <>
            {marked.map((figure) => (
              <Mark key={figure.number} figure={figure} />
            ))}
            <span className="clip">
              of {item.figures.length}
              {item.sale.mode === 'set' ? ', sold as a set' : ''}
            </span>
          </>
        ) : item.best && isWanted(item) ? (
          <>
            <Studs level={item.best.confidence} />
            <span className="clip">{item.best.interestName}</span>
          </>
        ) : item.status === 'skip' ? (
          item.note ? 'Already crossed out' : several ? 'None on your list' : 'Not on your list'
        ) : item.status === 'checking' ? (
          ' '
        ) : (
          'See details'
        )}
      </span>
    </button>
  );
}

function Detail({ item, account }: { item: ItemView; account: AccountState }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [forwarding, setForwarding] = useState(false);
  const practice = account.settings.mode !== 'live';
  const prompt = account.feed.prompts.find((candidate) => candidate.itemId === item.id);
  const several = item.figures.length > 1;
  // Any photo still up for grabs can be replied to: one you skipped, one that timed out, one Dibs never asked about.
  const answered = item.claim !== null && item.claim.kind !== 'refused';
  const canReply = !prompt && account.listening && item.availability === 'open' && item.status !== 'checking' && !answered;

  const reply = async () => {
    const result = await dibs().ask(account.account.id, item.id);
    setProblem(result.ok ? null : result.error);
  };
  return (
    <aside className="detail" aria-label="Selected photo">
      <Photo item={item} />
      <h2>{itemName(item)}</h2>
      {several ? <p className="muted small">{saleSentence(item)}</p> : item.best && <p className="muted small">{item.best.interestName}</p>}
      {several && <FigureList item={item} />}
      <dl className="facts">
        <div>
          <dt>Where it stands</dt>
          <dd>{itemStanding(item)}</dd>
        </div>
        {!several && item.best && (
          <div>
            <dt>How sure</dt>
            <dd>
              <Studs level={item.best.confidence} /> {confidenceWord(item.best.confidence)}
            </dd>
          </div>
        )}
        {!several && item.identified && (
          <div>
            <dt>Seen as</dt>
            <dd>{item.identified}</dd>
          </div>
        )}
        {item.sale.caption && (
          <div>
            <dt>Seller wrote</dt>
            <dd>{item.sale.caption}</dd>
          </div>
        )}
        {/* Said only when the caption had an item number, so it is plain which number Dibs took as the price. */}
        {item.sale.itemNo !== null && (
          <div>
            <dt>Read as</dt>
            <dd className="num">
              Item {item.sale.itemNo}
              {priceLabel(item.sale) ? `, price ${priceLabel(item.sale)}` : ', no price given'}
            </dd>
          </div>
        )}
        {several && !item.numbered && (
          <div>
            <dt>Numbers</dt>
            <dd>None written on the photo. Dibs counted left to right.</dd>
          </div>
        )}
        {/* Left out when "Where it stands" already says the same thing. */}
        {item.note && item.note !== itemStanding(item) && !item.claim && item.availability === 'open' && !item.missed && item.status !== 'skip' && (
          <div>
            <dt>Note</dt>
            <dd>{item.note}</dd>
          </div>
        )}
        <div>
          <dt>Posted</dt>
          <dd className="num">
            {item.groupName}, {dayTime(item.timestamp)}
          </dd>
        </div>
        {item.forwards.length > 0 && (
          <div>
            <dt>Forwarded to</dt>
            <dd>
              {item.forwards.map((note) => (
                <span key={`${note.phone}-${note.at}`} className="forward-note">
                  {note.to}, <span className="num">{dayTime(note.at)}</span>
                  {note.practice ? ' (practice, not sent)' : ''}
                </span>
              ))}
            </dd>
          </div>
        )}
      </dl>
      {/* Whatever was said about an older photo while the app was closed was not seen. */}
      {item.earlier && (prompt || canReply) && !forwarding && (
        <p className="muted small earlier-note">Posted before Dibs was last closed. It may have gone since, so check the group first.</p>
      )}
      {prompt && (
        <ClaimBox
          key={prompt.id}
          accountId={account.account.id}
          prompt={prompt}
          practice={practice}
          hidden={forwarding}
          onForward={() => setForwarding(true)}
          onProblem={setProblem}
        />
      )}
      {/* Any photo still in the feed can be passed on, claimed or not. With a reply box open, Forward is in the box. */}
      {forwarding && (
        <PeoplePicker
          accountId={account.account.id}
          itemId={item.id}
          sentTo={item.forwards}
          onDone={() => setForwarding(false)}
          onBack={() => setForwarding(false)}
        />
      )}
      {!prompt && !forwarding && (
        <div className="detail-actions">
          {canReply && (
            <button type="button" className="btn detail-reply" onClick={() => void reply()}>
              Reply to this photo
            </button>
          )}
          {item.status !== 'checking' && (
            <button type="button" className="btn detail-reply" onClick={() => setForwarding(true)}>
              Forward
            </button>
          )}
        </div>
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </aside>
  );
}

export function Feed({
  state,
  account,
  onChooseCollection,
  onChooseGroups,
  onOpenSettings,
}: {
  state: AppState;
  account: AccountState;
  onChooseCollection: () => void;
  onChooseGroups: () => void;
  onOpenSettings: () => void;
}) {
  const [filter, setFilter] = useState<'all' | 'wanted'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const items = account.feed.items;
  const { id } = account.account;
  const shown = useMemo(() => (filter === 'wanted' ? items.filter(isWanted) : items), [items, filter]);
  const lots = useMemo(() => lotsOf(shown), [shown]);
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const nothingCollected = state.profile.interests.filter((interest) => interest.enabled).length === 0;
  const real = account.account.kind === 'whatsapp';
  // The services that can be asked, first choice first, and the one covering for it if it is failing.
  const keyed = state.settings.vision.order.filter((id) => state.vision.keys[id]);
  const first = keyed[0];
  const standIn = keyed.find((id) => !state.vision.failing[id]);
  const watching = Object.values(account.settings.groups).filter((group) => group.watching).length;
  const { connection } = account.feed;
  const budgets = state.profile.budgetsOn && hasBudgets(state.profile);

  const standingNow = !account.listening
    ? 'Paused. Nothing is read until listening is back on.'
    : real && connection !== 'open'
      ? connection === 'connecting'
        ? 'Connecting to WhatsApp…'
        : 'Not connected. Dibs keeps trying.'
      : account.settings.mode === 'live'
        ? budgets
          ? 'Live. A reply is posted when you press Send, or by itself for a figure within your budget.'
          : 'Live. A reply is posted only when you press Send.'
        : real
          ? 'Practice mode. Nothing is posted.'
          : 'Practice mode. Made-up sales, nothing is sent.';

  const practiceButton = (
    <button
      type="button"
      className="btn btn-strong"
      disabled={account.practiceRunning || !account.listening}
      onClick={() => void dibs().runPractice(id)}
    >
      {account.practiceRunning ? 'Practice lot running…' : 'Run a practice lot'}
    </button>
  );

  return (
    <div className="feed">
      <section className="view" aria-labelledby="feed-title">
        <header className="view-head">
          <div>
            <h1 id="feed-title">Feed</h1>
            <p>{standingNow}</p>
          </div>
          <div className="actions">
            {items.length > 0 && (
              <button type="button" className="btn btn-quiet" onClick={() => void dibs().clearFeed(id)}>
                Clear
              </button>
            )}
            {items.length > 0 && !real && practiceButton}
          </div>
        </header>

        {account.problem && (
          <div className="notice" style={{ marginBottom: 24 }}>
            <strong>{account.problem}</strong>
            <br />
            <button type="button" className="btn" onClick={onOpenSettings}>
              Open Settings
            </button>
          </div>
        )}

        {real && keyed.length === 0 && (
          <div className="notice" style={{ marginBottom: 24 }}>
            <strong>Add an API key.</strong> Until then photos are listed and not checked.
            <br />
            <button type="button" className="btn" onClick={onOpenSettings}>
              Open Settings
            </button>
          </div>
        )}

        {real && first && state.vision.failing[first] && (
          <div className="notice" style={{ marginBottom: 24 }}>
            <strong>{VISION_CATALOGUE[first].name} is not answering.</strong> {state.vision.failing[first]}{' '}
            {standIn ? `${VISION_CATALOGUE[standIn].name} is checking photos in its place.` : 'Photos are listed and not checked.'}
            <br />
            <button type="button" className="btn" onClick={onOpenSettings}>
              Open Settings
            </button>
          </div>
        )}

        {nothingCollected && (
          <div className="notice" style={{ marginBottom: 24 }}>
            <strong>Dibs does not know what you collect yet.</strong>
            <br />
            <button type="button" className="btn" onClick={onChooseCollection}>
              Choose what you collect
            </button>
          </div>
        )}

        {items.length === 0 ? (
          <div className="empty">
            <Strip />
            {!account.listening ? (
              <>
                <h2>Not listening</h2>
                <p>Switch listening on, at the top right.</p>
              </>
            ) : !real ? (
              <>
                <h2>Nothing has come through yet</h2>
                <p>A practice lot plays a made-up sale so you can see how it works.</p>
                {practiceButton}
              </>
            ) : watching === 0 ? (
              <>
                <h2>No group is switched on yet</h2>
                <p>Pick the sale groups Dibs should read.</p>
                <button type="button" className="btn btn-strong" onClick={onChooseGroups}>
                  Choose groups
                </button>
              </>
            ) : (
              <>
                <h2>Nothing has come through yet</h2>
                <p>Photos posted from now on in {watching === 1 ? 'the group' : `the ${watching} groups`} you watch show up here.</p>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="segmented" role="group" aria-label="Show" style={{ marginBottom: 24 }}>
              <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
                Everything
              </button>
              <button type="button" aria-pressed={filter === 'wanted'} onClick={() => setFilter('wanted')}>
                Wanted
              </button>
            </div>
            {lots.length === 0 && <p className="muted">Nothing on your list in what has been posted so far.</p>}
            {lots.map((lot) => (
              <section className="lot" key={lot.id}>
                <div className="lot-head">
                  <h3>
                    <Avatar name={lot.groupName} picture={{ accountId: account.account.id, kind: 'group', id: lot.groupId }} small />
                    {lot.groupName}
                  </h3>
                  <span className="num">
                    {lot.items.length} {lot.items.length === 1 ? 'figure' : 'figures'} · {dayTime(lot.latestAt)}
                  </span>
                </div>
                <div className="sheet">
                  {lot.items.map((item) => (
                    <Tile
                      key={item.id}
                      item={item}
                      selected={item.id === selectedId}
                      onSelect={() => setSelectedId(item.id === selectedId ? null : item.id)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </>
        )}
      </section>
      {selected && <Detail key={selected.id} item={selected} account={account} />}
    </div>
  );
}
