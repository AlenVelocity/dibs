import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ClaimBox, confidenceWord, FigureList, itemName, PriceTag, saleSentence, Studs } from './components.tsx';
import { dibs, useAppState, useNow } from './state.ts';
import { mediaUrl, nextAsking } from '../shared/api.ts';
import './styles.css';

/** The card that asks. One photo at a time, oldest first. */
function PromptCard() {
  const state = useAppState();
  const now = useNow(250);
  const [problem, setProblem] = useState<string | null>(null);

  const asking = state ? nextAsking(state) : null;
  const prompt = asking?.prompt;
  const accountId = asking?.account.account.id;

  useEffect(() => {
    if (!prompt || !accountId) return;
    const onKey = (event: KeyboardEvent) => {
      // Escape skips. Sending takes a click on Send, or Enter inside the reply box.
      if (event.key === 'Escape') void dibs().decline(accountId, prompt.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prompt?.id, accountId]);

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

  return (
    <div className="card">
      <div className="card-photo">
        <img src={mediaUrl(item.imageId)} alt={item.identified ?? 'Figure posted for sale'} draggable={false} />
        <PriceTag item={item} />
        {asking.waiting > 0 && <span className="flag num">{asking.waiting} more waiting</span>}
      </div>
      <div className="timer" aria-hidden="true">
        <i style={{ transform: `scaleX(${total > 0 ? left / total : 0})` }} />
      </div>
      <div className="card-body">
        <div>
          {state.accounts.length > 1 && <p className="card-account clip">{account.account.name}</p>}
          <h1>{itemName(item)}</h1>
          {several ? (
            <p className="card-meta">{saleSentence(item)}</p>
          ) : (
            item.best && (
              <p className="card-meta">
                <Studs level={item.best.confidence} />
                <span>
                  {confidenceWord(item.best.confidence)} · {item.best.interestName}
                </span>
              </p>
            )
          )}
        </div>
        {several && <FigureList item={item} />}
        <ClaimBox key={prompt.id} accountId={account.account.id} prompt={prompt} practice={practice} onProblem={setProblem} />
        <div className="card-foot">
          <span>
            {item.groupName} · {practice ? 'practice, nothing is sent' : 'posts in the group when you send'}
          </span>
          <span className="num">{Math.ceil(left / 1000)}s</span>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PromptCard />
  </StrictMode>,
);
