import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '../components/Button';
import { TextField } from '../components/TextField';
import { useChallengeApi } from './ChallengeApiProvider';
import { toChallengeError } from './errors';
import { BLOCK_MESSAGES, answerBlock, codeLines, triesLabel } from './logic';
import type { Board, ChallengeCard } from './types';

interface Feedback {
  kind: 'correct' | 'already' | 'wrong' | 'error';
  text: string;
}

interface Props {
  card: ChallengeCard;
  board: Board;
  secondsLeft: number;
  roomCode: string;
  token: string;
  /** Called after every answer so the whole board (and teammates' progress) refreshes. */
  onAnswered: () => void;
}

const STATUS_LABEL = { OPEN: 'Open', SOLVED: 'Solved', CLOSED: 'Closed' } as const;

/** Shown instead of the answer box: the options stay visible (read-only). Once the challenge
 *  is solved or closed, the right one is highlighted and the wrong ones are grayed out. */
function AnswerReview({ card }: { card: ChallengeCard }) {
  const chosenByTeam = card.status === 'SOLVED';
  if (card.answerType === 'CHOICE' && card.options) {
    return (
      <ul className="choices choices--review" aria-label="Answer options">
        {card.options.map((option) => {
          const isCorrect = card.correctAnswer === option.id;
          const state = card.correctAnswer ? (isCorrect ? 'choice--correct' : 'choice--wrong') : '';
          return (
            <li key={option.id} className={['choice', 'choice--readonly', state].filter(Boolean).join(' ')}>
              <span className="choice__id">{option.id}</span>
              <span className="choice__text">{option.text}</span>
              {isCorrect && (
                <span className="choice__badge">
                  ✓ Correct answer{chosenByTeam ? ' · your team chose it' : ''}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    );
  }
  if (!card.correctAnswer) return null;
  return (
    <p className="challenge__correct">
      ✓ Correct answer: <strong>{card.correctAnswer}</strong>
      {chosenByTeam ? ' · your team got it' : ''}
    </p>
  );
}

export function ChallengeCardView({ card, board, secondsLeft, roomCode, token, onAnswered }: Props) {
  const api = useChallengeApi();
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const inFlight = useRef(false); // a double-click can never send two answers
  const block = answerBlock(card, board, secondsLeft);
  const inputId = `answer-${card.challengeId}`;
  // Once solved, an old "wrong"/error message from earlier would only confuse.
  const shownFeedback = card.status === 'SOLVED' && feedback && (feedback.kind === 'wrong' || feedback.kind === 'error')
    ? null
    : feedback;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const answer = value.trim();
    if (!answer) {
      setFeedback({
        kind: 'error',
        text: card.answerType === 'CHOICE' ? 'Pick one of the options first.' : 'Type a number first.',
      });
      return;
    }
    inFlight.current = true;
    setPending(true);
    try {
      const result = await api.submitAnswer(roomCode, token, card.challengeId, answer, board.round);
      if (result.alreadySolved) {
        setFeedback({ kind: 'already', text: 'Correct! A teammate solved it first, so it only counts once.' });
      } else if (result.correct) {
        setFeedback({ kind: 'correct', text: 'Correct! +1 toward your escape.' });
      } else {
        setFeedback({ kind: 'wrong', text: `Not quite. The team lost ${result.penaltySeconds} seconds.` });
      }
      setValue('');
    } catch (err) {
      setFeedback({ kind: 'error', text: toChallengeError(err).message });
    } finally {
      inFlight.current = false;
      setPending(false);
      onAnswered();
    }
  }

  return (
    <article
      id={`challenge-${card.label}`}
      className={`challenge challenge--${card.status.toLowerCase()}`}
      aria-labelledby={`${inputId}-title`}
    >
      <header className="challenge__header">
        <p className="challenge__meta">
          <span className={`tag tag--${card.type === 'CODING' ? 'coding' : 'escape'}`}>
            {card.type === 'CODING' ? 'Coding' : 'Escape puzzle'}
          </span>
          <span className="challenge__category">{card.category.replace(/_/g, ' ').toLowerCase()}</span>
        </p>
        <h2 id={`${inputId}-title`}>{card.title}</h2>
        <p className={`challenge__status challenge__status--${card.status.toLowerCase()}`}>
          {STATUS_LABEL[card.status]}
          {card.status === 'OPEN' && <span className="challenge__tries"> · {triesLabel(card)}</span>}
        </p>
      </header>

      {card.background && <p className="challenge__background">{card.background}</p>}

      {card.code && (
        <pre className="code-block" aria-label="Code, with line numbers">
          <code>
            {codeLines(card.code).map((line, i) => (
              <span className="code-line" key={i}>
                <span className="code-line__no">{i + 1}</span>
                <span className="code-line__text">{line || ' '}</span>
              </span>
            ))}
          </code>
        </pre>
      )}

      <p className="challenge__prompt">{card.prompt}</p>

      {card.hintHidden ? (
        <p className="challenge__hint challenge__hint--hidden">Hint hidden by sabotage.</p>
      ) : (
        card.hint && (
          <details className="challenge__hint">
            <summary>Show hint</summary>
            <p>{card.hint}</p>
          </details>
        )
      )}

      {block === null ? (
        <form className="challenge__form" onSubmit={handleSubmit} noValidate>
          {card.answerType === 'CHOICE' && card.options ? (
            <fieldset className="choices">
              <legend>Your answer (1 try)</legend>
              {card.options.map((option) => (
                <label key={option.id} className="choice">
                  <input
                    type="radio"
                    name={inputId}
                    value={option.id}
                    checked={value === option.id}
                    onChange={() => setValue(option.id)}
                    disabled={pending}
                  />
                  <span className="choice__id">{option.id}</span>
                  <span className="choice__text">{option.text}</span>
                </label>
              ))}
            </fieldset>
          ) : (
            <TextField
              id={inputId}
              label="Your answer (a number, 1 try)"
              inputMode="decimal"
              autoComplete="off"
              maxLength={40}
              value={value}
              disabled={pending}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
          <Button type="submit" loading={pending} loadingText="Checking…">
            Submit answer
          </Button>
        </form>
      ) : (
        <>
          <p className="challenge__blocked">{BLOCK_MESSAGES[block]}</p>
          <AnswerReview card={card} />
        </>
      )}

      {shownFeedback && (
        <p
          className={`feedback feedback--${shownFeedback.kind}`}
          role={shownFeedback.kind === 'error' ? 'alert' : 'status'}
        >
          {shownFeedback.text}
        </p>
      )}

      {card.explanation && (
        <section className="challenge__explanation" aria-label="Explanation">
          <h3>Explanation</h3>
          <p>{card.explanation}</p>
        </section>
      )}
    </article>
  );
}
