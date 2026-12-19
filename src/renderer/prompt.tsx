import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ClaimBox, FigureList, itemName, PeoplePicker, PriceTag, Studs, Why } from './components.tsx';
import { dibs, useAppState, useNow } from './state.ts';
import type { ItemView } from '../core/types.ts';
import { mediaUrl, nextAsking } from '../shared/api.ts';
import './styles.css';

/** The card is this wide unless a tall photo makes it narrower. */
const WIDTH = 360;
/** Narrower than this and the three buttons no longer fit. */
const MIN_WIDTH = 264;
/** A photo wider than about two to one is trimmed at the sides instead of becoming a sliver. */
const MIN_PHOTO = 150;
/** While someone is being chosen to forward to, the photo steps back to a strip. */
const STRIP = 104;
/** Room kept for the name, the reply box and the buttons when working out how tall a photo may be. */
const WORDS = 330;

/**
 * The card takes the shape of its photo, so there is never an empty band
 * beside one. A square photo fills the full width. A tall one keeps its whole
 * height up to what the screen allows, and the card gets narrower to match.
 * Only a photo more extreme than the card can follow is trimmed.
 */
function fit(shape: { width: number; height: number } | null): { width: number; photo: number } {
  if (!shape || shape.width <= 0 || shape.height <= 0) return { width: WIDTH, photo: WIDTH };
  const tallest = Math.max(200, Math.min(460, window.screen.availHeight - 40 - WORDS));
  const ratio = shape.height / shape.width;
  const photo = Math.round(WIDTH * ratio);
  if (photo > tallest) return { width: Math.max(MIN_WIDTH, Math.round(tallest / ratio)), photo: tallest };
  return { width: WIDTH, photo: Math.max(MIN_PHOTO, photo) };
}

/** What a photo of several figures is, in a few words: the reply depends on it. */
function lotWords(item: ItemView): string {
  const count = item.figures.length;
  if (item.sale.mode === 'set') return `Set of ${count}`;
  const wanted = item.figures.filter((figure) => figure.outcome === 'match' && !figure.crossedOut).length;
  return `${wanted} of ${count} wanted`;
}

/** The card that asks. One photo at a time, oldest first. */
function PromptCard() {
  const state = useAppState();
  const now = useNow(250);
  const [problem, setProblem] = useState<string | null>(null);
  /** The photo's own size, known once it has loaded. */
  const [shape, setShape] = useState<{ imageId: string; width: number; height: number } | null>(null);
  /** The question whose photo is being forwarded, while people are being chosen. */
  const [forwarding, setForwarding] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const told = useRef('');

  const asking = state ? nextAsking(state) : null;
  const prompt = asking?.prompt;
  const accountId = asking?.account.account.id;
  const choosing = prompt !== undefined && forwarding === prompt.id;
  const loaded = asking && shape?.imageId === asking.item.imageId ? shape : null;

  useEffect(() => {
    if (!prompt || !accountId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Escape skips. Sending takes a click on Send, or Enter inside the reply box.
      if (choosing) setForwarding(null);
      else void dibs().decline(accountId, prompt.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prompt?.id, accountId, choosing]);

  // Tell the window how big the card turned out, once the photo's shape is known.
  useLayoutEffect(() => {
    const box = card.current;
    if (!box || !prompt || !loaded) return;
    const { width, height } = box.getBoundingClientRect();
    const size = `${prompt.id}:${Math.ceil(width)}:${Math.ceil(height)}`;
    if (size === told.current) return;
    told.current = size;
    void dibs().cardSize(prompt.id, Math.ceil(width), Math.ceil(height));
  });

  if (!state) return null;

  if (!asking || !prompt) {
    return (
      <div className="card-idle" role="status">
        {problem ? <p className="problem">{problem}</p> : <p>Nothing to answer right now.</p>}
      </div>
    );
  }

  const total = prompt.expiresAt - prompt.openedAt;
  const left = Math.max(0, prompt.expiresAt - now);
  const { item, account } = asking;
  const practice = account.settings.mode !== 'live';
  const several = item.figures.length > 1;
  const size = choosing ? { width: WIDTH, photo: STRIP } : fit(loaded);
  const flag = [practice ? 'Practice' : null, asking.waiting > 0 ? `${asking.waiting} waiting` : null].filter(Boolean).join(' · ');
  const from = [several ? lotWords(item) : item.best?.interestName, item.groupName].filter(Boolean).join(' · ');

  return (
    <div className="card" ref={card} style={{ width: size.width }}>
      <div className="card-photo" style={{ height: size.photo }}>
        <img
          key={item.imageId}
          src={mediaUrl(item.imageId)}
          alt={item.identified ?? 'Figure posted for sale'}
          draggable={false}
          onLoad={(event) => setShape({ imageId: item.imageId, width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
          onError={() => setShape({ imageId: item.imageId, width: 0, height: 0 })}
        />
        <PriceTag item={item} />
        {flag && <span className="flag num">{flag}</span>}
      </div>
      <div className="timer" role="timer" aria-label={`${Math.ceil(left / 1000)} seconds left to answer`}>
        <i style={{ transform: `scaleX(${total > 0 ? left / total : 0})` }} />
      </div>
      <div className="card-body">
        <div className="card-who">
          {state.accounts.length > 1 && <p className="card-account clip">{account.account.name}</p>}
          {/* With several figures the list below is the name; the heading is kept for screen readers. */}
          <h1 className={several ? 'sr-only' : undefined}>{itemName(item)}</h1>
          {several && <FigureList item={item} wantedOnly />}
          <p className="card-meta">
            {!several && item.best && <Studs level={item.best.confidence} />}
            <span className="clip">{from}</span>
          </p>
        </div>
        {/* What kept Dibs from replying by itself, or which rule brought the photo here. */}
        {item.why && !choosing && <Why text={item.why} />}
        <ClaimBox
          key={prompt.id}
          accountId={account.account.id}
          prompt={prompt}
          practice={practice}
          compact
          hidden={choosing}
          onForward={() => setForwarding(prompt.id)}
          onProblem={setProblem}
        />
        {choosing && (
          <PeoplePicker
            accountId={account.account.id}
            itemId={item.id}
            sentTo={item.forwards}
            onDone={() => setForwarding(null)}
            onBack={() => setForwarding(null)}
            onProblem={setProblem}
          />
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PromptCard />
  </StrictMode>,
);
