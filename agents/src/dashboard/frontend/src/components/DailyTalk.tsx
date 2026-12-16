import { CircleCheck, Flame, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { CountUp } from './CountUp';
import { TalkRing } from './TalkRing';

export { TalkRing };

const minutes = (seconds: number) => Math.floor(seconds / 60);
const clock = (seconds: number) => {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function todayText(seconds: number, target: number) {
  return seconds >= target
    ? `${minutes(target)} minutes today, daily goal done`
    : `${minutes(seconds)} of ${minutes(target)} min today`;
}

type StreakState = 'kept' | 'due' | 'open';

function streakState(kept: boolean, talkedToday: boolean): StreakState {
  if (kept) return 'kept';
  return talkedToday ? 'open' : 'due';
}

/** One line under the idle Start key: today's ring and the streak at stake. */
export function TodayLine({
  seconds,
  target,
  streak,
  streakKept,
}: {
  seconds: number;
  target: number;
  streak: number | null;
  streakKept: boolean;
}) {
  const done = seconds >= target;
  const state = streakState(streakKept, seconds >= 30);
  const evening = new Date().getHours() >= 18;
  return (
    <ul className="voice-today" aria-label="Today">
      <li className="voice-today-talk" data-done={done}>
        {done ? <CircleCheck size={16} aria-hidden="true" /> : <TalkRing progress={seconds / target} className="talk-ring-mini" />}
        <span>{todayText(seconds, target)}</span>
      </li>
      {streak !== null && (
        <li className="voice-today-streak" data-state={streak > 0 ? state : 'none'} data-evening={evening && state === 'due' && streak > 0}>
          <Flame size={16} aria-hidden="true" />
          <span>
            {streak > 0 ? `${streak}-day streak` : 'Start a streak today'}
            {streak > 0 && state === 'kept' && ', kept today'}
            {streak > 0 && state === 'due' && ', talk today to keep it'}
          </span>
        </li>
      )}
    </ul>
  );
}

/**
 * In-call tally in the console meter: today's time and words brought back.
 * The visible clock is hidden from assistive tech; milestones are announced
 * once through a separate status region.
 */
export function CallTally({ seconds, target, recalled }: { seconds: number; target: number; recalled: number | null }) {
  const done = seconds >= target;
  const [announce, setAnnounce] = useState('');
  const wasDone = useRef(done);
  const [justDone, setJustDone] = useState(false);
  // Recalls are already announced by the "Words revisited" status line.
  useEffect(() => {
    if (done && !wasDone.current) {
      setJustDone(true);
      setAnnounce(`Daily goal reached: ${minutes(target)} minutes today.`);
    }
    wasDone.current = done;
  }, [done, target]);
  return (
    <div className="call-tally" data-done={done} data-just-done={justDone}>
      {recalled !== null && recalled > 0 && (
        <span className="call-tally-recall" title="Words brought back this conversation" aria-hidden="true">
          <RotateCcw size={12} />
          <span key={recalled} className="call-tally-count">{recalled}</span>
        </span>
      )}
      <span className="call-tally-today" title={`Today: ${todayText(seconds, target)}`} aria-hidden="true">
        <TalkRing progress={seconds / target} className="talk-ring-mini" />
        <span className="call-tally-clock">{done ? 'Goal done' : clock(seconds)}</span>
      </span>
      <span className="sr-only" role="status">{announce}</span>
    </div>
  );
}

export interface CallRecapData {
  seconds: number;
  turns: number;
  /** null when SRS feedback is not enabled for this session. */
  recalled: number | null;
  practised: number | null;
}

/** After End: what that conversation added up to, from evidence already shown. */
export function CallRecap({
  recap,
  todaySeconds,
  target,
  streak,
  streakKept,
  onClose,
}: {
  recap: CallRecapData;
  todaySeconds: number;
  target: number;
  streak: number | null;
  streakKept: boolean;
  onClose: () => void;
}) {
  const done = todaySeconds >= target;
  return (
    <section className="voice-recap" aria-labelledby="voice-recap-title">
      <header className="voice-recap-head">
        <h2 id="voice-recap-title">That conversation</h2>
        <button type="button" className="voice-recap-close" aria-label="Close conversation summary" onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <dl className="voice-recap-figures">
        <div>
          <dt>Time talking</dt>
          <dd>{clock(recap.seconds)}</dd>
        </div>
        <div>
          <dt>Times you spoke</dt>
          <dd><CountUp value={recap.turns} /></dd>
        </div>
        {recap.recalled !== null && (
          <div data-highlight={recap.recalled > 0}>
            <dt>Words brought back</dt>
            <dd><CountUp value={recap.recalled} /></dd>
          </div>
        )}
        {recap.practised !== null && recap.practised > 0 && (
          <div>
            <dt>Words practised</dt>
            <dd><CountUp value={recap.practised} /></dd>
          </div>
        )}
      </dl>
      <ul className="voice-recap-today" aria-label="Today">
        <li data-done={done}>
          {done ? <CircleCheck size={16} aria-hidden="true" /> : <TalkRing progress={todaySeconds / target} className="talk-ring-mini" />}
          <span>{todayText(todaySeconds, target)}</span>
        </li>
        {streak !== null && streak > 0 && (
          <li className="voice-recap-streak" data-state={streakKept ? 'kept' : 'open'}>
            <Flame size={16} aria-hidden="true" />
            <span>{streakKept ? `Streak kept: ${streak} days` : `${streak}-day streak`}</span>
          </li>
        )}
      </ul>
      <small>Today counts calls on any of your devices. A snapshot, not a mastery score.</small>
    </section>
  );
}
