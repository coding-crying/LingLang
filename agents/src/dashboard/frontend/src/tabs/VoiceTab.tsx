/**
 * VoiceTab — the Voice tab screen (Task 4b, PTT/hands-free control by
 * Task 5).
 *
 * This is a reskin + hook-extraction pass on top of VoiceRoom.tsx's
 * already-working connection logic — NOT a connection-logic change:
 *   - Same `POST /api/token` fetch, same `LiveKitRoom`/`useVoiceAssistant()`
 *     wiring as VoiceRoom.tsx uses today.
 *   - Bottom mic control is now `../components/VoiceControl` (Task 5):
 *     push-to-talk (mic muted between presses) / hands-free (mic
 *     continuously on, same behavior VoiceRoom.tsx's `CallControls` always
 *     had), switched by a local mode toggle — see VoiceControl.tsx for the
 *     full design and the pointer-event trace in task-5-report.md.
 *   - Conversation data comes from the NEW `useConversationStream` hook
 *     (Task 4a), not the old buggy copy that still lives inside
 *     VoiceRoom.tsx.
 *
 * New in Task 4b: the chat-style transcript re-skin (tutor avatar
 * bubbles, user audio-waveform-bubble morphing in place into a
 * tappable-colored-word text bubble via `lib/wordChips.ts`, 3-dot typing
 * indicator), plus the TopBar pills (language/curriculum/streak) and the
 * goal chip.
 */
import { Avatar, Button, Chip, Popover, ScrollShadow } from '@heroui/react';
import { ConnectionStateToast, LiveKitRoom, RoomAudioRenderer } from '@livekit/components-react';
import '@livekit/components-styles';
import { ArrowRight, BookOpen, Check, ChevronDown, ChevronRight, Info, Mic, RotateCcw, Target, X } from 'lucide-react';
import { languageLabel } from '../components/LanguageChoices';
import { Fragment, type ReactElement, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { independentSpeechSupported, isBetaLanguage } from '../../../../config/language-catalog';
import { LivekitCall } from '../lib/livekit-call';
import type { SrsOutcome, SrsSelection } from '../../../../shared/srs-insights';
import { PipecatVoice } from '../components/PipecatVoice';
import { SpeechSupportNotice } from '../components/SpeechSupportNotice';
import SessionLanguages, { LearningLanguageButton } from '../components/SessionLanguages';
import { TeachingVisual } from '../components/TeachingVisual';
import { ChatCardView } from '../components/ChatCard';
import type { AppView, ChatCard } from '../../../../shared/chat-cards.js';
import { TutorFeedbackDialog } from '../components/TutorFeedbackCard';
import VoiceControl, { type VoiceControlMode } from '../components/VoiceControl';
import { VoiceWave } from '../components/VoiceWave';
import { CallRecap, type CallRecapData, CallTally, TalkRing, TodayLine } from '../components/DailyTalk';
import { summaryUrl, useDailyTalk, type ServerToday } from '../lib/daily-talk';
import { segmentsForTarget } from '../lib/talk-ring';
import { withViewTransition } from '../lib/motion';
import type { ConversationCard, ConversationVisual } from '../hooks/useConversationStream';
import {
  type AgentTurn,
  type ConversationTurn,
  type UserTurn,
  useConversationStream,
} from '../hooks/useConversationStream';
import { type ConfirmedLanguages } from '../hooks/useOnboarding';
import { apiFetch } from '../lib/api';
import { useLocale } from '../lib/ui-locale';
import { requestMicrophone, describeMicFailure } from '../lib/microphone';
import { type SrsEvidence, isScheduleChange, srsFormSpans } from '../lib/srs-feedback';
import { getChipClass, isNeutralChip, resolveWordId } from '../lib/wordChips';
import '../srs-feedback.css';
import { type ServiceMode, useAppState } from '../state/AppState';

interface VoiceTabProps {
  userId: string;
  targetLang: string;
  nativeLang?: string | null;
  onLanguagesSaved?: (expected?: ConfirmedLanguages) => Promise<boolean>;
}

interface CurriculumUnit {
  id: string;
  title: string;
  language: string;
  order: number;
}

interface ActiveGoal {
  id: number;
  type: string;
  targetId: string;
  status: string;
  pattern?: string | null;
  grammarContext?: string | null;
}

interface UserSummary {
  streak: number;
  talkTimeHours: number;
  wordsDue: number;
  /** Absent from servers before 2026-12-08. */
  today?: ServerToday;
  dailyTargetSeconds?: number;
}

/**
 * Best-effort human label for an active goal. `/api/users/:userId`'s
 * `goals[]` (activeGoals rows) only carries `type`/`targetId`/`pattern`/
 * `grammarContext` — no pre-resolved lemma/translation text (that
 * resolution happens server-side in lib/context.ts's planner-prompt
 * builder via a lexeme join, which this endpoint doesn't do). Rather than
 * add a new endpoint/join (out of scope here), this renders a reasonable
 * label from the fields already present; if Task 3's summary/goal data
 * grows a proper display string later, swap it in here.
 */
function goalLabel(goal: ActiveGoal): string {
  if (goal.type === 'remediation') {
    return goal.pattern ? `Fix: ${goal.pattern}` : 'Fix recurring error';
  }
  if (goal.type === 'grammar') {
    return goal.grammarContext ? `Grammar: ${goal.grammarContext}` : 'Practice grammar';
  }
  return 'Learn new words';
}

/** Secondary context stays reachable without competing with the call. */
function ConversationOptions({ lang, unitTitle, goalText, streak, wordsDue, showFeedback, onCurriculum }: {
  lang: string; unitTitle: string; goalText: string; streak: number | null;
  wordsDue: number | null; showFeedback: boolean; onCurriculum: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Button ref={trigger} variant="ghost" className="voice-options-trigger" aria-label="Conversation options and language info">
        <Info size={18} aria-hidden="true" /><span>Options</span>
      </Button>
      <Popover.Content className="voice-options-panel" placement="bottom end">
        <Popover.Dialog>
          <Popover.Heading>Conversation options</Popover.Heading>
          <section aria-label="Language info">
            <h3>Language info</h3>
            <p>{languageLabel(lang)}</p>
            {isBetaLanguage(lang) ? (
              <p className="language-beta-notice">
                {independentSpeechSupported(lang)
                  ? 'Beta language · not fully verified yet.'
                  : 'Beta language · best-effort conversation only. Independent speech grading is unavailable.'}
              </p>
            ) : <p>Conversation and learning support available.</p>}
          </section>
          <dl className="voice-session-context-list">
            <div><dt>Goal</dt><dd>{goalText}</dd></div>
            {!!streak && <div><dt>Streak</dt><dd>{streak}-day streak</dd></div>}
            <div><dt>Review</dt><dd>{wordsDue ?? 0} words ready to review</dd></div>
          </dl>
          <div className="voice-options-actions">
            <Button variant="secondary" className="voice-options-curriculum" onPress={() => { setOpen(false); onCurriculum(); }}>
              Curriculum{unitTitle ? `: ${unitTitle}` : ''}
            </Button>
            {showFeedback && <Button variant="secondary" onPress={() => { setOpen(false); setFeedbackOpen(true); }}>Tutor feedback</Button>}
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
    <TutorFeedbackDialog language={lang} open={feedbackOpen} onClose={() => { setFeedbackOpen(false); trigger.current?.focus(); }} />
    </>
  );
}

/** What this conversation will draw on. These are the same facts the Options
 *  menu lists; they do not select a mode or change what the tutor is sent. */
function StartingPoints({ unitTitle, wordsDue, goalText, onCurriculum }: {
  unitTitle: string; wordsDue: number | null; goalText: string; onCurriculum: () => void;
}) {
  return (
    <ul className="voice-starts" aria-label="This conversation">
      <li>
        <button type="button" className="voice-start-point" onClick={onCurriculum}>
          <BookOpen size={18} aria-hidden="true" />
          <span className="voice-start-text">
            <span className="voice-start-kind">Continue</span>
            <span className="voice-start-value">{unitTitle || 'Choose what to practise'}</span>
          </span>
          <ChevronRight size={16} className="voice-start-chevron" aria-hidden="true" />
        </button>
      </li>
      <li className="voice-start-point">
        <RotateCcw size={18} aria-hidden="true" />
        <span className="voice-start-text">
          <span className="voice-start-kind">Review</span>
          <span className="voice-start-value">{wordsDue === null ? '…' : `${wordsDue} words ready to review`}</span>
        </span>
      </li>
      <li className="voice-start-point">
        <Target size={18} aria-hidden="true" />
        <span className="voice-start-text">
          <span className="voice-start-kind">Goal</span>
          <span className="voice-start-value">{goalText}</span>
        </span>
      </li>
    </ul>
  );
}

function TutorAvatar() {
  return (
    <Avatar size="sm" className="voice-avatar">
      <Avatar.Fallback>Т</Avatar.Fallback>
    </Avatar>
  );
}

function TypingIndicator() {
  return (
    <div className="voice-bubble-row voice-bubble-row-agent">
      <TutorAvatar />
      <div className="voice-typing-dots" aria-label="Tutor is replying">
        <span style={{ animationDelay: '0ms' }} />
        <span style={{ animationDelay: '150ms' }} />
        <span style={{ animationDelay: '300ms' }} />
      </div>
    </div>
  );
}

function AgentBubble({ turn }: { turn: AgentTurn }) {
  return (
    <div className="voice-bubble-row voice-bubble-row-agent">
      <TutorAvatar />
      <div className="voice-bubble voice-bubble-agent">{turn.text}</div>
    </div>
  );
}

/**
 * Deterministic pseudo-random bar heights for the pending-transcription
 * waveform bubble, keyed on the turn id so a re-render doesn't jitter the
 * bars. Not real audio waveform data (that isn't exposed to the frontend
 * anywhere in this pipeline) — a stand-in visual while the transcript is
 * "in flight", matching the brief's "bars of varying height" spec.
 */
function barHeights(seed: string, count: number): number[] {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    h = (h * 1103515245 + 12345) >>> 0;
    out.push(0.25 + ((h % 1000) / 1000) * 0.75); // 0.25..1.0
  }
  return out;
}

/** Live "how long has this been transcribing" clock, ticking only while
 *  the turn is still pending analysis. Not a recorded-audio-duration value
 *  (no such field is available from useConversationStream) — an elapsed-
 *  since-transcript-arrived proxy, formatted mm:ss. This remains the
 *  fallback display in hands-free mode (no discrete recording duration
 *  exists there — see Task 5 brief item 5) and for any pending turn that
 *  a PTT hold duration wasn't attributed to. */
function useElapsed(sinceTs: number, active: boolean): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [active]);
  const secs = Math.max(0, Math.floor((now - sinceTs) / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatHeldMs(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatUserTextWithChips(
  turn: UserTurn,
  onWordTap: (wordId: string) => void,
  onEvidenceTap: (ids: string[]) => void,
  evidence: SrsEvidence[] = [],
): ReactElement {
  if (turn.lexemes.length === 0)
    return <SrsMarkedText text={turn.text} evidence={evidence} onEvidenceTap={onEvidenceTap} />;

  const source = turn.text;
  const parts: ReactElement[] = [];
  let cursor = 0;
  const lexicalSpans = turn.lexemes
    .flatMap((lex) =>
      srsFormSpans(source, lex.form?.trim() ?? '').map((span) => ({ lex, ...span })),
    )
    .sort((a, b) => a.start - b.start || b.end - a.end);

  for (const [i, { lex, start, end }] of lexicalSpans.entries()) {
    const form = source.slice(start, end);
    if (start < cursor) continue;
    if (start > cursor) parts.push(<span key={`text-${i}`}>{source.slice(cursor, start)}</span>);
    const chipClass = getChipClass(lex, turn.srsUpdates);
    const neutral = isNeutralChip(chipClass);
    const wordText = source.slice(start, start + form.length);
    const wordEvidence = evidence.filter(
      (item) => item.outcome.form.toLocaleLowerCase() === wordText.toLocaleLowerCase(),
    );
    parts.push(
      <button
        type="button"
        key={`word-${i}`}
        className={`voice-word voice-word-button ${chipClass}${neutral ? '' : ' voice-word-tappable'}${wordEvidence.some((item) => item.label === 'Recalled') ? ' srs-word-recalled' : ''}${wordEvidence.some((item) => item.label === 'Recalled' && item.animate) ? ' srs-recall-pulse' : ''}`}
        onClick={
          wordEvidence.length
            ? () => onEvidenceTap(wordEvidence.map((item) => item.outcome.id))
            : neutral
              ? undefined
              : () => onWordTap(resolveWordId(lex, turn.srsUpdates))
        }
        aria-label={
          wordEvidence.length
            ? `${wordText}, ${wordEvidence.map((item) => item.label).join(', ')}, review details`
            : undefined
        }
        disabled={neutral && !wordEvidence.length}
      >
        {wordText}
      </button>,
    );
    cursor = start + form.length;
  }

  if (cursor < source.length) parts.push(<span key="text-tail">{source.slice(cursor)}</span>);
  return <>{parts.length > 0 ? parts : <span>{source}</span>}</>;
}

function SrsMarkedText({
  text,
  evidence,
  onEvidenceTap,
}: {
  text: string;
  evidence: SrsEvidence[];
  onEvidenceTap: (ids: string[]) => void;
}) {
  const matches: { start: number; end: number; items: SrsEvidence[] }[] = [];
  for (const item of evidence) {
    if (!item.outcome.form) continue;
    for (const { start, end } of srsFormSpans(text, item.outcome.form, item.outcome.language)) {
      if (matches.some((m) => start < m.end && end > m.start)) continue;
      matches.push({ start, end, items: [item] });
    }
  }
  matches.sort((a, b) => a.start - b.start);
  if (!matches.length) return <span>{text}</span>;
  const parts: ReactElement[] = [];
  let cursor = 0;
  for (const [i, match] of matches.entries()) {
    if (match.start > cursor)
      parts.push(<span key={`plain-${cursor}`}>{text.slice(cursor, match.start)}</span>);
    const ids = evidence
      .filter(
        (item) =>
          item.outcome.form.toLocaleLowerCase() ===
          text.slice(match.start, match.end).toLocaleLowerCase(),
      )
      .map((item) => item.outcome.id);
    const labels = evidence.filter((item) => ids.includes(item.outcome.id));
    parts.push(
      <button
        type="button"
        key={`marked-${match.start}`}
        className={`voice-word-button srs-inline-word${labels.some((item) => item.label === 'Recalled') ? ' srs-word-recalled' : ''}${labels.some((item) => item.label === 'Recalled' && item.animate) ? ' srs-recall-pulse' : ''}`}
        onClick={() => onEvidenceTap(ids)}
        aria-label={`${text.slice(match.start, match.end)}, ${labels.map((item) => item.label).join(', ')}, review details`}
      >
        {text.slice(match.start, match.end)}
      </button>,
    );
    cursor = match.end;
  }
  if (cursor < text.length) parts.push(<span key="plain-tail">{text.slice(cursor)}</span>);
  return <>{parts}</>;
}

function UserBubble({
  turn,
  onWordTap,
  heldMs,
  srsEvidence = [],
}: {
  turn: UserTurn;
  onWordTap: (wordId: string) => void;
  /** Real PTT-hold duration (ms) for this specific turn, when known (Task
   *  5) — see VoiceTab's `pttHoldByTurnId` wiring below. When present,
   *  this replaces the ticking elapsed-since-arrival proxy with the
   *  actual measured recording length, which is a strictly better number
   *  now that PTT mode makes it available; hands-free mode has no such
   *  signal (there's no interim STT event, per the brief), so it keeps
   *  the Task 4b ticking-proxy behavior unchanged. */
  heldMs?: number;
  srsEvidence?: SrsEvidence[];
}) {
  const bars = useMemo(() => barHeights(turn.id, 24), [turn.id]);
  const ticking = useElapsed(turn.ts, !turn.hasAnalysis);
  const elapsed = heldMs !== undefined ? formatHeldMs(heldMs) : ticking;
  const [detailIds, setDetailIds] = useState<string[]>([]);
  const openEvidence = (ids: string[]) => setDetailIds(ids);

  if (turn.interim) {
    // Live partial (realtime/Gemini only): show the words as they land
    // instead of a waveform, so the learner sees themselves being
    // transcribed in real time. Replaced in place by the final bubble.
    return (
      <div className="voice-bubble-row voice-bubble-row-user">
        <div className="voice-bubble voice-bubble-user voice-bubble-interim">
          <span>{turn.text}</span>
          <span className="voice-interim-caret" aria-hidden="true" />
        </div>
        <div className="voice-bubble-caption">listening…</div>
      </div>
    );
  }

  // 2026-09-09: the waveform used to stand in for the words until
  // processor.analysis landed, which is seconds later — so the learner's own
  // sentence was hidden exactly when they wanted to re-read it. Show the text
  // as soon as we have it; the waveform is now only for a turn that genuinely
  // has no text yet, and the colored word chips still light up when the
  // analysis arrives.
  if (!turn.hasAnalysis && !turn.text) {
    // Pending: audio-waveform bubble with shimmer + duration + caption.
    // Same list position/id as the eventual text bubble below — this is
    // what makes the later swap a morph-in-place, not a new bubble.
    return (
      <div className="voice-bubble-row voice-bubble-row-user">
        <div className="voice-bubble voice-bubble-user voice-bubble-waveform">
          <div className="voice-waveform">
            {bars.map((h, i) => (
              <span
                key={i}
                className="voice-waveform-bar"
                style={{ height: `${Math.round(h * 22)}px`, animationDelay: `${i * 40}ms` }}
              />
            ))}
          </div>
          <span className="mono voice-waveform-duration">{elapsed}</span>
        </div>
        <div className="voice-bubble-caption">transcribing…</div>
      </div>
    );
  }

  // Resolved: keep the original transcript stable and decorate matching
  // target-language words in place. Analysis is allowed to add color, never
  // to replace the sentence with a lossy lexeme-only list.
  return (
    <div className="voice-bubble-row voice-bubble-row-user">
      <div className="voice-bubble voice-bubble-user">
        {formatUserTextWithChips(turn, onWordTap, openEvidence, srsEvidence)}
      </div>
      {srsEvidence.length > 0 && (
        <SrsLearnerEvidence
          evidence={srsEvidence}
          selectedIds={detailIds}
          onSelect={setDetailIds}
        />
      )}
    </div>
  );
}

type SettingsChangeCard = Extract<ChatCard, { kind: 'settings_change' }>;

function Transcript({
  turns,
  visuals,
  cards = [],
  onUndo,
  onOpenView,
  onWordTap,
  srsEvidenceByItem,
  pttHoldForTurnId,
}: {
  turns: ConversationTurn[];
  visuals: ConversationVisual[];
  /** Tool feedback cards (settings changes, overview, welcome, recap, navigation). */
  cards?: ConversationCard[];
  onUndo?: (card: SettingsChangeCard) => Promise<void>;
  onOpenView?: (view: AppView) => void;
  onWordTap: (wordId: string) => void;
  srsEvidenceByItem: Record<string, SrsEvidence[]>;
  /** { id, ms } of the one pending user turn a just-completed PTT hold's
   *  duration should be attributed to — see VoiceTab's `pttHoldFor` state. */
  pttHoldForTurnId?: { id: string; ms: number } | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const last = turns[turns.length - 1];
  // "Tutor is about to reply" proxy: the most recent turn is a user turn
  // with no agent turn started for it yet (useConversationStream doesn't
  // expose a separate "waiting" flag — see its exported shape — so this is
  // derived from the turn list itself, same source the rest of this
  // component reads).
  const showTyping = last?.kind === 'user';

  // Stick-to-bottom: scroll whenever content height changes, not just when
  // a turn is added — streaming text and late webfont/layout reflow grow
  // the transcript without changing turns.length, which left the view
  // stranded mid-scroll (last message half-hidden under the fade mask).
  // Skipped when the user has scrolled up to reread.
  const pinnedToBottom = useRef(true);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      pinnedToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const stick = () => {
      if (pinnedToBottom.current) el.scrollTop = el.scrollHeight;
    };
    stick();
    const ro = new ResizeObserver(stick);
    ro.observe(el);
    // Also observe content growth: the transcript's first child grows as
    // bubbles reflow; observing the container alone misses height changes
    // driven by content when the container itself is clipped to flex space.
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [turns.length, showTyping, visuals, cards]);

  return (
    <ScrollShadow className="voice-transcript" ref={scrollRef}>
      {turns.length === 0 && !visuals.length && !cards.length && !showTyping && (
        <div className="voice-transcript-empty">
          <h1>What’s on your mind?</h1>
        </div>
      )}
      {visuals
        .filter((v) => !v.afterTurnId || !turns.some((t) => t.id === v.afterTurnId))
        .map((v) => (
          <TeachingVisual key={v.id} visual={v} />
        ))}
      {cards
        .filter((c) => !c.afterTurnId || !turns.some((t) => t.id === c.afterTurnId))
        .map((c) => (
          <ChatCardView key={`card-${c.id}`} card={c.card} onUndo={onUndo} onOpenView={onOpenView} />
        ))}
      {turns.map((turn) => (
        <Fragment key={turn.id}>
          {turn.kind === 'agent' ? (
            <AgentBubble key={turn.id} turn={turn} />
          ) : (
            <UserBubble
              key={turn.id}
              turn={turn}
              onWordTap={onWordTap}
              srsEvidence={srsEvidenceByItem[turn.id] ?? []}
              heldMs={
                pttHoldForTurnId && pttHoldForTurnId.id === turn.id
                  ? pttHoldForTurnId.ms
                  : undefined
              }
            />
          )}
          {visuals
            .filter((v) => v.afterTurnId === turn.id)
            .map((v) => (
              <TeachingVisual key={v.id} visual={v} />
            ))}
          {cards
            .filter((c) => c.afterTurnId === turn.id)
            .map((c) => (
              <ChatCardView key={`card-${c.id}`} card={c.card} onUndo={onUndo} onOpenView={onOpenView} />
            ))}
        </Fragment>
      ))}
      {showTyping && <TypingIndicator />}
    </ScrollShadow>
  );
}

function scheduleLabel(value: string | null): string {
  if (!value) return 'No scheduled date';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleDateString();
}

function SrsLearnerEvidence({
  evidence,
  selectedIds,
  onSelect,
}: {
  evidence: SrsEvidence[];
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
}) {
  const detailsId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const shown = evidence.filter((entry) => selectedIds.includes(entry.outcome.id));
  const open = shown.length > 0;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, [open]);
  return (
    <div className="srs-learner-evidence">
      <div className="srs-evidence-labels" aria-label="Word practice feedback">
        {evidence.map((entry) => {
          const selected = shown.some((item) => item.outcome.id === entry.outcome.id);
          return (
            <button
              type="button"
              key={entry.outcome.id}
              className={`srs-evidence-label ${entry.label === 'Recalled' ? 'srs-badge-recalled' : 'srs-badge-practised'}${entry.animate ? ' srs-badge-arrive' : ''}`}
              aria-expanded={selected}
              aria-controls={detailsId}
              aria-label={`${entry.outcome.form}: ${entry.label}. ${selected ? 'Hide' : 'Show'} review details`}
              onClick={() => onSelect(selected ? [] : [entry.outcome.id])}
            >
              <span className="srs-badge-icon" aria-hidden="true">
                {entry.label === 'Recalled' ? (
                  <Check size={13} strokeWidth={2.5} />
                ) : (
                  <RotateCcw size={13} />
                )}
              </span>
              <strong>{entry.outcome.form}</strong>
              <span className="srs-badge-divider" aria-hidden="true" />
              <span>{entry.label}</span>
            </button>
          );
        })}
      </div>
      <button
        className="srs-details-button"
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => onSelect(open ? [] : evidence.map((item) => item.outcome.id))}
      >
        {open ? 'Hide review details' : 'Review details'}
        <ChevronDown size={14} className="srs-disclosure-chevron" aria-hidden="true" />
      </button>
      {open && (
        <dialog
          ref={dialogRef}
          id={detailsId}
          className="srs-details-panel"
          aria-labelledby={`${detailsId}-title`}
          onCancel={(event) => {
            event.preventDefault();
            onSelect([]);
          }}
          onClick={(event) => {
            if (event.target !== event.currentTarget) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < bounds.left ||
              event.clientX > bounds.right ||
              event.clientY < bounds.top ||
              event.clientY > bounds.bottom
            )
              onSelect([]);
          }}
        >
          <div className="srs-dialog-heading">
            <h2 id={`${detailsId}-title`}>Word review details</h2>
            <button
              type="button"
              className="srs-dialog-close"
              aria-label="Close review details"
              onClick={() => onSelect([])}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          {shown.map(({ outcome, label }) => (
            <article className="srs-review-card" key={outcome.id}>
              <header>
                <strong>{outcome.form}</strong>
                <span>
                  {label === 'Recalled' ? 'A word brought back' : 'A little more practice'}
                </span>
              </header>
              <blockquote>“{outcome.quote}”</blockquote>
              <p className="srs-review-reason">{outcome.reason}</p>
              {outcome.persisted ? (
                <>
                  <dl className="srs-review-schedule">
                    <div>
                      <dt>Previously due</dt>
                      <dd>{scheduleLabel(outcome.before.dueAt)}</dd>
                    </div>
                    <ArrowRight size={16} aria-hidden="true" />
                    <div>
                      <dt>Next review:</dt>
                      <dd>{scheduleLabel(outcome.after.dueAt)}</dd>
                    </div>
                  </dl>
                  <p className="srs-review-estimate">
                    {outcome.after.stability !== null
                      ? `Estimated memory stability: ${outcome.after.stability.toFixed(1)} days — an estimate, not a guarantee.`
                      : 'Memory estimate unavailable.'}
                  </p>
                </>
              ) : (
                <p className="srs-practice-note">Practice noted; no schedule update confirmed.</p>
              )}
            </article>
          ))}
          <small>A snapshot of this conversation, not a mastery score.</small>
        </dialog>
      )}
    </div>
  );
}

function SrsConversationSummary({ evidence }: { evidence: Record<string, SrsEvidence[]> }) {
  const revisited = new Set(
    Object.values(evidence)
      .flat()
      .filter((item) => item.label === 'Recalled' && item.outcome.wasDue && item.outcome.persisted)
      .map((item) => item.outcome.lexemeId),
  ).size;
  if (!revisited) return null;
  return (
    <p className="srs-conversation-summary" role="status">
      <RotateCcw size={14} aria-hidden="true" />
      <span>
        Words revisited: <strong>{revisited}</strong>
      </span>
    </p>
  );
}

/** Distinct words this conversation brought back (due, recalled, saved) and
 *  other saved practice. Same definition as "Words revisited". */
function srsCounts(evidence: Record<string, SrsEvidence[]>) {
  const saved = Object.values(evidence).flat().filter((item) => item.outcome.persisted);
  const recalled = new Set(
    saved.filter((item) => item.label === 'Recalled' && item.outcome.wasDue).map((item) => item.outcome.lexemeId),
  );
  const practised = new Set(saved.map((item) => item.outcome.lexemeId).filter((id) => !recalled.has(id)));
  return { recalled: recalled.size, practised: practised.size };
}

export function SrsAdminInspector({
  selection,
  outcomes,
  evidence,
}: {
  selection: SrsSelection | null;
  outcomes: SrsOutcome[];
  evidence: Record<string, SrsEvidence[]>;
}) {
  const [open, setOpen] = useState(false);
  if (!selection && outcomes.length === 0) return null;
  const groundedIds = new Set(
    Object.values(evidence)
      .flat()
      .map((item) => item.outcome.id),
  );
  return (
    <section className="srs-admin-inspector">
      <button
        type="button"
        className="srs-details-button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        SRS inspector
      </button>
      {open && (
        <div className="srs-admin-panel">
          <h2>Selection</h2>
          {!selection ? (
            <p>No selection event received.</p>
          ) : (
            <>
              <p>
                Selected at: {selection.selectedAt} · Selection ID: {selection.selectionId}
              </p>
              <p>
                Delivery: {selection.delivered ? 'payload submitted successfully' : 'not delivered'}{' '}
                · {selection.deliveryPath ?? 'transport not specified'}
              </p>
              <p className="srs-teaching-unavailable">
                Teaching evidence: unavailable. Selection records intent; it does not prove the
                tutor taught a word.
              </p>
              <ul>
                {selection.words.map((word, index) => {
                  const related = outcomes.filter(
                    (outcome) =>
                      outcome.selectionId === selection.selectionId &&
                      outcome.lexemeId === word.lexemeId &&
                      groundedIds.has(outcome.id),
                  );
                  return (
                    <li key={`${word.lexemeId ?? word.lemma}-${index}`}>
                      <strong>{word.lemma}</strong>
                      {word.translation ? ` · ${word.translation}` : ''} · {word.reason}
                      <br />
                      Selected stability: {word.stability ?? 'unknown'} · due:{' '}
                      {scheduleLabel(word.dueAt)}
                      <br />
                      {related.length ? (
                        related.map((outcome) => (
                          <span key={outcome.id}>
                            Turn {outcome.turnSeq} / item {outcome.itemId ?? 'unknown'} · “
                            {outcome.quote}” · pre stability/reps{' '}
                            {outcome.before.stability ?? 'unknown'}/
                            {outcome.before.reps ?? 'unknown'} · post{' '}
                            {outcome.after.stability ?? 'unknown'}/{outcome.after.reps ?? 'unknown'}
                            <br />
                          </span>
                        ))
                      ) : (
                        <span>No learner evidence yet</span>
                      )}
                    </li>
                  );
                })}
              </ul>
              {!!selection.omittedWords?.length && (
                <>
                  <h3>Selected but omitted from this payload</h3>
                  <ul>
                    {selection.omittedWords.map((word, index) => (
                      <li key={`omitted-${index}`}>
                        <strong>{word.lemma}</strong> · {word.reason} · not delivered in this update
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
          <h2>Outcomes</h2>
          {outcomes.length === 0 ? (
            <p>No outcomes received.</p>
          ) : (
            outcomes.map((outcome) => (
              <article key={outcome.id}>
                <strong>
                  {outcome.lemma} · {outcome.kind}
                </strong>
                <p>{outcome.reason}</p>
                <p>
                  Persistence: {outcome.persisted ? 'saved' : 'not saved'} · due:{' '}
                  {outcome.wasDue ? 'yes' : 'no'} · review rating: {outcome.grade ?? 'none'}
                </p>
                <p>
                  Selected at:{' '}
                  {selection?.selectionId === outcome.selectionId
                    ? selection.selectedAt
                    : 'earlier snapshot or not selected'}{' '}
                  · selection ID: {outcome.selectionId ?? 'none'} · turn: {outcome.turnSeq} · item:{' '}
                  {outcome.itemId ?? 'unknown'} · quote: “{outcome.quote}”
                </p>
                <p>
                  Pre stability/reps: {outcome.before.stability ?? 'unknown'} /{' '}
                  {outcome.before.reps ?? 'unknown'} · post: {outcome.after.stability ?? 'unknown'}{' '}
                  / {outcome.after.reps ?? 'unknown'}
                </p>
                <p>
                  Learner feedback:{' '}
                  {groundedIds.has(outcome.id)
                    ? 'shown'
                    : 'withheld or pending transcript evidence'}
                </p>
                <p>
                  Schedule {isScheduleChange(outcome) ? 'changed' : 'unchanged'}:{' '}
                  {scheduleLabel(outcome.before.dueAt)} → {scheduleLabel(outcome.after.dueAt)}
                </p>
              </article>
            ))
          )}
        </div>
      )}
    </section>
  );
}

export default function VoiceTab(props: VoiceTabProps) {
  const [languageEditing, setLanguageEditing] = useState(false);
  const [transport, setTransport] = useState<'loading' | 'livekit' | 'smallwebrtc' | 'error'>(
    'loading',
  );
  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/voice/config')
      .then(async (response) => {
        // Older LiveKit deployments do not expose transport discovery.
        if (response.status === 404) {
          if (!cancelled) setTransport('livekit');
          return;
        }
        if (!response.ok) throw new Error('Voice configuration unavailable');
        const config = await response.json();
        if (!['livekit', 'smallwebrtc'].includes(config.transport))
          throw new Error('Unknown transport');
        if (!cancelled) setTransport(config.transport);
      })
      .catch(() => {
        if (!cancelled) setTransport('error');
      });
    return () => {
      cancelled = true;
    };
  }, []);
  if (transport === 'loading')
    return (
      <p role="status" className="p-4">
        Loading voice settings…
      </p>
    );
  if (transport === 'error')
    return (
      <p role="alert" className="p-4">
        Voice settings unavailable. Reload to retry.
      </p>
    );
  if (transport === 'smallwebrtc')
    return <PipecatVoice key={`${props.userId}:${props.targetLang}`} language={props.targetLang} startDisabled={languageEditing || !props.nativeLang} beforeStart={<SessionLanguages key={`${props.userId}:${props.targetLang}:${props.nativeLang}`} userId={props.userId} nativeLanguage={props.nativeLang} targetLanguage={props.targetLang} onSaved={props.onLanguagesSaved} onEditingChange={setLanguageEditing} />} />;
  // Retain calls across navigation, but retire room/token/transcript/SSE state
  // together when the authenticated account or target language changes.
  return <LiveKitVoiceTab key={`${props.userId}:${props.targetLang}:${props.nativeLang}`} {...props} />;
}

function LiveKitVoiceTab({ userId, targetLang, nativeLang, onLanguagesSaved }: VoiceTabProps) {
  const { messages: t } = useLocale();
  const [languageEditing, setLanguageEditing] = useState(false);
  const { openSheet, setTab, serviceMode, activeTab, contentVersion } = useAppState();
  const [eventSessionId, setEventSessionId] = useState<string | null>(null);
  const [srsBetaEnabled, setSrsBetaEnabled] = useState(false);
  const {
    turns,
    visuals,
    cards,
    srsSelection,
    srsOutcomes,
    srsEvidenceByItem,
    clear: clearConversation,
    status: streamStatus,
  } = useConversationStream(eventSessionId);

  // Views the tutor may open (open_app_view). The call stays alive: AppShell
  // only hides the voice tab, it never unmounts it.
  const openView = useCallback((view: AppView) => {
    if (view === 'words' || view === 'library') setTab('library');
    else if (view === 'settings') setTab('profile');
    else if (view === 'voices') openSheet({ kind: 'voicePicker', lang: targetLang });
    else if (view === 'languages') openSheet({ kind: 'language' });
    else if (view === 'course') openSheet({ kind: 'curriculum' });
  }, [setTab, openSheet, targetLang]);
  // A navigate card performs its navigation once, when it arrives live. A
  // replayed card (reconnect, reload) only shows its "Open again" button.
  const handledNavigation = useRef(new Set<number>());
  useEffect(() => {
    for (const c of cards) {
      if (c.card.kind !== 'navigate' || handledNavigation.current.has(c.id)) continue;
      handledNavigation.current.add(c.id);
      if (Date.now() - c.ts < 15_000) openView(c.card.view);
    }
  }, [cards, openView]);
  // Undo restores the explicit value each change replaced (or inherits again);
  // the server then tells the live tutor to re-read its preferences.
  const undoSettingsChange = useCallback(async (card: SettingsChangeCard) => {
    const body: Record<string, unknown> = { languageCode: card.languageCode };
    const inheritFields: string[] = [];
    for (const change of card.changes) {
      if (!('restore' in change) || change.key === 'language') throw new Error('not undoable');
      if (change.restore === null || change.restore === undefined) inheritFields.push(change.key);
      else body[change.key] = change.restore;
    }
    if (inheritFields.length) body.inheritFields = inheritFields;
    const res = await apiFetch(`/api/users/${encodeURIComponent(userId)}/persona`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`undo failed: ${res.status}`);
  }, [userId]);

  const [connected, setConnected] = useState(false);
  const [hasStartedSession, setHasStartedSession] = useState(false);
  useEffect(() => { setHasStartedSession(false); }, [userId, targetLang]);
  const [connecting, setConnecting] = useState(false);
  const [token, setToken] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const connectionAttempt = useRef<AbortController | null>(null);
  const currentCall = useRef<LivekitCall | null>(null);
  const pendingEnd = useRef<LivekitCall | null>(null);
  const mounted = useRef(true);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const attemptId = useRef<string | null>(null);
  const reportedStages = useRef(new Set<string>());
  const [stage, setStage] = useState<'idle' | 'microphone' | 'token' | 'room' | 'tutor' | 'ready'>('idle');
  const [tutorReady, setTutorReady] = useState(false);
  const report = (value: string) => {
    if (!attemptId.current || reportedStages.current.has(value)) return;
    reportedStages.current.add(value);
    // Fixed stage names only: no exception text, tokens, URLs, or audio.
    const diagnostic = new AbortController();
    const timer = setTimeout(() => diagnostic.abort(), 3000);
    void apiFetch('/api/voice/diagnostics', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId: attemptId.current, stage: value }),
      signal: diagnostic.signal,
    }).catch(() => {}).finally(() => clearTimeout(timer));
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      connectionAttempt.current?.abort();
      connectionAttempt.current = null;
      attemptId.current = null;
      // Navigation keeps this component mounted. Account/language change or
      // actual unmount retires the call, including a still-pending admission.
      const call = currentCall.current ?? pendingEnd.current;
      currentCall.current = null;
      if (call) void call.end().catch(() => console.warn('[VoiceTab] Server call cleanup unconfirmed after leaving the call.'));
    };
  }, []);

  const [unitTitle, setUnitTitle] = useState('');
  const [summary, setSummary] = useState<UserSummary | null>(null);
  // Bumped when a call ends so the streak reflects the practice just done.
  const [summaryNonce, setSummaryNonce] = useState(0);
  const daily = useDailyTalk(userId, connected && stage === 'ready' && tutorReady, summary?.today ?? null, summary?.dailyTargetSeconds);
  const [recap, setRecap] = useState<CallRecapData | null>(null);
  const readyAt = useRef<number | null>(null);
  const latest = useRef({ turns, evidence: srsEvidenceByItem, srs: srsBetaEnabled });
  latest.current = { turns, evidence: srsEvidenceByItem, srs: srsBetaEnabled };
  const liveCounts = useMemo(() => srsCounts(srsEvidenceByItem), [srsEvidenceByItem]);
  const [goals, setGoals] = useState<ActiveGoal[]>([]);

  // PTT / hands-free mode — local to this tab, not global AppState
  // (Task 5 brief item 4).
  const [voiceMode, setVoiceMode] = useState<VoiceControlMode>('ptt');

  // Task 5 item 5: attribute the just-measured PTT-hold duration to the
  // next pending user turn that appears, so its waveform bubble shows the
  // real recording length instead of the ticking since-arrival proxy.
  // `pendingHoldMsQueueRef` holds hold durations "waiting to be claimed" by
  // the next new pending turn(s), oldest first; `pttHoldFor` is the most
  // recently claimed { id, ms } pair actually handed to the
  // Transcript/UserBubble. This is a best-effort, order-based correlation
  // (no turnSeq round-trip exists for this client-only value) — sound for
  // the single-mic-at-a-time flow this app has, same class of heuristic as
  // useConversationStream's existing FIFO/arrival-order fallbacks.
  //
  // Review fix (task-5, Low/cosmetic finding): this used to be a single
  // `useRef<number | null>` slot, not a queue — if two PTT presses/releases
  // happened back-to-back before the first turn's STT round-trip produced
  // a pending turn to attach to, the second release's duration would
  // silently clobber the first's before either was claimed, so the FIRST
  // turn's waveform bubble could end up showing the SECOND press's
  // duration. A FIFO queue (push on release, shift on claim) fixes this
  // cheaply: each release gets its own slot and is claimed in the same
  // order presses happened, so no duration is ever overwritten before
  // being attached to a turn. (Only the single most-recently-claimed turn
  // is tracked in `pttHoldFor` at a time — once a later turn claims the
  // slot, an earlier still-pending turn falls back to the ticking-elapsed
  // proxy rather than showing a stale real duration. That's an accepted,
  // cosmetic-only limitation: once a turn resolves (`hasAnalysis`), its
  // duration display is irrelevant anyway, so this only matters for the
  // rare case of 3+ concurrently-pending turns, which was already an edge
  // case before this fix.)
  const pendingHoldMsQueueRef = useRef<number[]>([]);
  const [pttHoldFor, setPttHoldFor] = useState<{ id: string; ms: number } | null>(null);

  const handlePttRelease = (durationMs: number) => {
    pendingHoldMsQueueRef.current.push(durationMs);
  };

  useEffect(() => {
    if (pendingHoldMsQueueRef.current.length === 0) return;
    const last = turns[turns.length - 1];
    if (
      last &&
      last.kind === 'user' &&
      !last.hasAnalysis &&
      (!pttHoldFor || pttHoldFor.id !== last.id)
    ) {
      const ms = pendingHoldMsQueueRef.current.shift();
      if (ms !== undefined) setPttHoldFor({ id: last.id, ms });
    }
  }, [turns, pttHoldFor]);

  // Curriculum pill — shows the user's actual active reading (Library tab's
  // "Now Learning" selection → placeUserInSource → readLearnerView's
  // activeChunk), the same content the planner is using this turn. Falls
  // back to the lowest-`order` /api/curriculum unit only when nothing's
  // been selected yet, so the pill still shows something reasonable for a
  // brand-new user with an empty Library.
  //
  // Refetches on `activeTab` too, not just mount: VoiceTab stays mounted
  // across tab switches (AppShell toggles it with display:none rather than
  // unmounting, so the live LiveKit connection survives navigating away),
  // so without this a source picked in Library wouldn't show up here until
  // a full page reload. Also depends on `contentVersion` for the case where
  // the change happens WITHOUT a tab switch — jumping via the chunk browser
  // sheet, reachable from this same tab's curriculum pill.
  useEffect(() => {
    if (!targetLang || !userId || activeTab !== 'voice') return;
    // A new language may have no units yet. Do not retain the previous
    // language's curriculum while resolving its active content or empty list.
    setUnitTitle('');
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/users/${userId}/active-content?language=${targetLang}`);
        if (res.ok) {
          const chunk = await res.json();
          if (!cancelled && chunk) {
            setUnitTitle(chunk.sourceTitle);
            return;
          }
        }
      } catch {
        /* fall through to the curriculum-unit fallback below */
      }

      try {
        const res = await apiFetch(`/api/curriculum?language=${targetLang}`);
        if (!res.ok) return;
        const units: CurriculumUnit[] = await res.json();
        if (!cancelled && units.length > 0) {
          const first = units.slice().sort((a, b) => a.order - b.order)[0];
          setUnitTitle(first.title);
        }
      } catch {
        /* non-fatal */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [targetLang, userId, activeTab, contentVersion]);

  // Streak chip + word-due-count — Task 3's summary endpoint.
  // Re-fetch on tab re-entry / content bump so "ready to review" doesn't
  // go stale after a session moves words' state.
  useEffect(() => {
    if (!userId) return;
    (async () => {
      try {
        const res = await apiFetch(summaryUrl(userId));
        if (!res.ok) return;
        setSummary(await res.json());
      } catch {
        /* non-fatal */
      }
    })();
  }, [userId, activeTab, contentVersion, summaryNonce]);

  // Goal chip text — existing /api/users/:userId response's goals[].
  useEffect(() => {
    if (!userId) return;
    (async () => {
      try {
        const res = await apiFetch(`/api/users/${userId}`);
        if (!res.ok) return;
        const data = await res.json();
        setGoals((data.goals ?? []).filter((g: ActiveGoal) => g.status === 'active'));
      } catch {
        /* non-fatal */
      }
    })();
  }, [userId, activeTab, contentVersion]);

  // `connecting` guards against a double-tap firing this twice before the
  // button disappears — each call hits /api/token, which dispatches an
  // agent job; two overlapping dispatches for the same room used to spawn
  // two independent agent sessions talking over each other (see the
  // server-side comment on the dispatch-dedup fix in server.ts).
  const connect = async () => {
    if (connectionAttempt.current || pendingEnd.current || connecting || connected || !nativeLang) return;
    const controller = new AbortController();
    connectionAttempt.current = controller;
    attemptId.current = crypto.randomUUID();
    const call = new LivekitCall({userId, callId: attemptId.current, mode: serviceMode, targetLanguage: targetLang, nativeLanguage: nativeLang});
    currentCall.current = call;
    reportedStages.current.clear();
    setStage('microphone');
    report('microphone');
    setTutorReady(false);
    setConnecting(true);
    setError(null);
    setRecap(null);
    // Ask for the microphone BEFORE spending a room token. Without this the
    // room still connects when the mic is blocked, plays the tutor's greeting,
    // and then silently ignores the learner — no error, no transcript, which
    // reads as "the app is broken". See lib/microphone.ts for the failure modes.
    const micProblem = await requestMicrophone();
    // Permission prompts can outlive this account/language session. The
    // preflight releases its tracks; do not dispatch a stale room afterward.
    if (controller.signal.aborted) return;
    if (micProblem) {
      report('microphone-failed');
      disconnect(micProblem);
      return;
    }
    report('microphone-ready');
    setStage('token');
    report('token');
    // Explicit Start is a new call. SDK transport recovery does not execute this.
    clearConversation();
    pendingHoldMsQueueRef.current = [];
    setPttHoldFor(null);
    try {
      const {
        token: t,
        url: u,
        roomName: rn,
        eventSessionId: sid,
        sessionFeatures,
      } = await call.start(controller.signal);
      if (controller.signal.aborted) return;
      setSrsBetaEnabled(
        sessionFeatures?.version === 1 &&
          sessionFeatures.userId === userId &&
          sessionFeatures.srsFeedback === true,
      );
      report('token-ready');
      setStage('room');
      report('room');
      console.log(`[VoiceTab] Connecting to room: ${rn}`);
      // Same state as before, applied as one view transition so the Start key
      // becomes the console's talk control instead of being swapped for it.
      withViewTransition(() => {
        setToken(t);
        setUrl(u);
        setEventSessionId(sid);
        setHasStartedSession(true);
        setConnected(true);
      });
    } catch (e) {
      if (!controller.signal.aborted) {
        report('token-failed');
        disconnect(e instanceof Error ? e.message : 'Could not start the voice session. Please try again.');
      }
    } finally {
      if (!controller.signal.aborted) setConnecting(false);
      // Keep ownership through RTC/tutor startup so late callbacks cannot revive a retired attempt.
    }
  };

  const finishEnd = async (call: LivekitCall) => {
    pendingEnd.current = call;
    setEnding(true);
    setEndError(null);
    try {
      await call.end();
      if (mounted.current && pendingEnd.current === call) {
        pendingEnd.current = null;
        setEnding(false);
      }
    } catch {
      if (mounted.current && pendingEnd.current === call) {
        setEnding(false);
        setEndError('Audio is off, but server cleanup is not confirmed. Retry ending the call.');
      }
    }
  };

  const disconnect = (reason?: string) => {
    const call = currentCall.current;
    currentCall.current = null;
    report(reason ? 'failed' : 'ended');
    connectionAttempt.current?.abort();
    connectionAttempt.current = null;
    attemptId.current = null;
    // Capture the recap before the conversation state is retired.
    const startedAt = readyAt.current;
    readyAt.current = null;
    if (startedAt !== null) {
      const { turns: spoken, evidence, srs } = latest.current;
      const counts = srs ? srsCounts(evidence) : null;
      setRecap({
        seconds: (Date.now() - startedAt) / 1000,
        turns: spoken.filter((turn) => turn.kind === 'user').length,
        recalled: counts ? counts.recalled : null,
        practised: counts ? counts.practised : null,
      });
      setSummaryNonce((n) => n + 1);
      setTimeout(() => { if (mounted.current) setSummaryNonce((n) => n + 1); }, 6000);
    }
    // Applied synchronously on purpose: tearing down the room and the microphone
    // must never wait for an animation frame.
    setStage('idle');
    setConnecting(false);
    setTutorReady(false);
    setConnected(false);
    // Keep the transcript stream open briefly after the call ends: the tutor
    // sends its end-of-session recap card as the call closes. A new call
    // replaces the session id immediately, so this never leaks across calls.
    setEventSessionId((sid) => {
      if (sid) setTimeout(() => setEventSessionId((current) => (current === sid ? null : current)), 10_000);
      return sid;
    });
    setToken('');
    setUrl('');
    pendingHoldMsQueueRef.current = [];
    setPttHoldFor(null);
    if (reason) setError(reason);
    // Local room/microphone teardown is immediate. Do not reuse this call even
    // if the server is temporarily unreachable; surface retryable End status.
    if (call) void finishEnd(call);
  };

  useEffect(() => {
    if (connected && tutorReady && attemptId.current) {
      if (readyAt.current === null) readyAt.current = Date.now();
      report('ready');
      setStage('ready');
    }
  }, [connected, tutorReady]);

  useEffect(() => {
    if (stage === 'idle' || stage === 'ready') return;
    const owner = attemptId.current;
    const deadlines = { microphone: 40_000, token: 20_000, room: 25_000, tutor: 35_000 };
    const messages = {
      microphone: 'Microphone permission is still pending. Allow microphone access, then try again.',
      token: 'Starting the voice session timed out. Please try again.',
      room: 'Could not connect the voice call. Check your connection and try again.',
      tutor: 'The tutor did not become ready. Please try again.',
    };
    const timer = setTimeout(() => {
      if (attemptId.current !== owner) return;
      report(`${stage}-timeout`);
      disconnect(messages[stage]);
    }, deadlines[stage]);
    return () => clearTimeout(timer);
  }, [stage]);
  const roomAttemptId = attemptId.current;
  const ownsRoom = () => roomAttemptId !== null && attemptId.current === roomAttemptId;

  const primaryGoal = goals[0];
  const goalText = primaryGoal ? goalLabel(primaryGoal) : 'Keep talking';

  const handleWordTap = (wordId: string) => openSheet({ kind: 'wordDetail', wordId });

  // Nothing said yet and no call: the Start key is the page. After a call the
  // transcript stays on screen and the key returns to the console slab.
  const fresh = !connected && turns.length === 0 && visuals.length === 0 && cards.length === 0;
  const ready = stage === 'ready' && tutorReady;
  const connection = (
    <span className={ready ? 'conversation-connection connected' : 'conversation-connection'} role="status">
      <span />
      {ready ? t.connected : stage === 'room' ? t.connecting : 'Waiting for tutor…'}
    </span>
  );
  const startControls = (
    <div className={fresh ? 'voice-controls voice-controls-hero' : 'voice-controls'}>
      <Button variant="primary" className="voice-start-key" isDisabled={languageEditing || connecting || ending || !!endError || !nativeLang} isPending={connecting} onPress={connect}>
        <span className="voice-start-disc">
          <Mic size={18} aria-hidden="true" />
          {fresh && <TalkRing progress={daily.seconds / daily.target} segments={segmentsForTarget(daily.target)} className="voice-start-ring" />}
        </span>
        <span className="voice-start-label">{connecting ? t.connecting : t.startTalking}</span>
      </Button>
      {fresh && !recap && !connecting && (
        <TodayLine seconds={daily.seconds} target={daily.target} streak={summary ? summary.streak : null} streakKept={daily.talkedToday} />
      )}
      {ending && <p role="status">Ending the server conversation…</p>}
      {endError && <div className="error-msg" role="alert">{endError}
        <Button variant="secondary" onPress={() => { if (pendingEnd.current) void finishEnd(pendingEnd.current); }}>Retry ending call</Button>
      </div>}
      {error && <div className="error-msg" role="alert">{error}</div>}
    </div>
  );

  return (
    <div className={connected ? 'voice-tab voice-simple in-session' : fresh ? 'voice-tab voice-simple voice-fresh' : 'voice-tab voice-simple'}>
      <div className="voice-simple-toolbar">
        {!connected && !connecting ? (
          <SessionLanguages key={`${userId}:${targetLang}:${nativeLang}`} userId={userId} nativeLanguage={nativeLang} targetLanguage={targetLang} onSaved={onLanguagesSaved} onEditingChange={setLanguageEditing} />
        ) : (
          <LearningLanguageButton language={targetLang} />
        )}
        {!languageEditing && <ConversationOptions
          key={`${userId}:${targetLang}`} lang={targetLang} unitTitle={unitTitle}
          goalText={goalText} streak={summary?.streak ?? null} wordsDue={summary?.wordsDue ?? null}
          showFeedback={connected || hasStartedSession || turns.length > 0} onCurriculum={() => openSheet({ kind: 'curriculum' })}
        />}
      </div>
      {fresh ? (
        <div className="voice-idle">
          <h1>What’s on your mind?</h1>
          {recap ? (
            <CallRecap
              recap={recap} todaySeconds={daily.seconds} target={daily.target}
              streak={summary ? summary.streak : null} streakKept={daily.talkedToday} onClose={() => setRecap(null)}
            />
          ) : (
            <VoiceWave className="voice-idle-wave" tone={connecting ? 'rest' : 'idle'} />
          )}
          {startControls}
          <SpeechSupportNotice language={targetLang} />
          {!languageEditing && (
            <StartingPoints
              unitTitle={unitTitle} wordsDue={summary ? summary.wordsDue : null}
              goalText={goalText} onCurriculum={() => openSheet({ kind: 'curriculum' })}
            />
          )}
        </div>
      ) : (
        <Transcript
          turns={turns}
          visuals={visuals}
          cards={cards}
          onUndo={undoSettingsChange}
          onOpenView={openView}
          onWordTap={handleWordTap}
          srsEvidenceByItem={srsBetaEnabled ? srsEvidenceByItem : {}}
          pttHoldForTurnId={pttHoldFor}
        />
      )}
      {srsBetaEnabled && <SrsConversationSummary evidence={srsEvidenceByItem} />}
      {srsBetaEnabled && userId === 'will' && (
        <SrsAdminInspector
          selection={srsSelection}
          outcomes={srsOutcomes}
          evidence={srsEvidenceByItem}
        />
      )}

      {!connected ? (
        fresh ? null : (
          <>
            {recap && <CallRecap
              recap={recap} todaySeconds={daily.seconds} target={daily.target}
              streak={summary ? summary.streak : null} streakKept={daily.talkedToday} onClose={() => setRecap(null)}
            />}
            <SpeechSupportNotice language={targetLang} />
            {startControls}
          </>
        )
      ) : (
        // NOTE: deliberately no `audio` prop here (task-5 review fix). LiveKitRoom
        // independently listens for its own `SignalConnected` event and calls
        // `localParticipant.setMicrophoneEnabled(!!audioProp)` whenever the room
        // finishes connecting — completely independent of VoiceControl's own
        // mode-driven mic logic below. With `audio={true}` this silently
        // re-enabled the mic on every connect, defeating PTT's "starts muted"
        // guarantee. VoiceControl (via its `connectionState`-gated effect) is now
        // the SOLE authority over mic-enabled state; omitting `audio` here (or
        // passing `audio={false}`, the library default) means LiveKitRoom's own
        // listener applies `setMicrophoneEnabled(false)`, which is harmless in
        // PTT mode and gets superseded by VoiceControl's effect (which fires
        // later, once `useConnectionState` flips to `connected`) in hands-free
        // mode. See VoiceControl.tsx and task-5-report.md for the full trace.
        <LiveKitRoom
          token={token}
          serverUrl={url}
          connect={true}
          onConnected={() => { if (ownsRoom()) { report('room-connected'); setStage('tutor'); report('tutor'); } }}
          onError={() => { if (ownsRoom()) { report('room-failed'); disconnect('The voice connection failed. Please try again.'); } }}
          onMediaDeviceFailure={() => { if (ownsRoom()) { report('microphone-failed'); disconnect(describeMicFailure(null)); } }}
          onDisconnected={() => { if (ownsRoom()) { report('room-disconnected'); disconnect('The voice call disconnected. Please try again.'); } }}
        >
          {(streamStatus === 'reconnecting' || streamStatus === 'error') && (
            <div className="error-msg conversation-stream-status" role="status">
              {streamStatus === 'reconnecting'
                ? 'Conversation updates disconnected. Reconnecting…'
                : 'Conversation updates are unavailable. Disconnect and reconnect to restore the transcript.'}
            </div>
          )}
          <RoomAudioRenderer />
          <ConnectionStateToast />
          <VoiceControl
            connection={connection}
            tally={<CallTally seconds={daily.seconds} target={daily.target} recalled={srsBetaEnabled ? liveCounts.recalled : null} />}
            mode={voiceMode}
            onModeChange={setVoiceMode}
            onDisconnect={(reason) => { if (ownsRoom()) disconnect(reason); }}
            onReconnecting={() => { if (ownsRoom()) { setStage('room'); setTutorReady(false); } }}
            onReadyChange={(ready) => { if (ownsRoom()) setTutorReady(ready); }}
            onAudioPublished={() => { if (ownsRoom()) report('audio-published'); }}
            onPttRelease={handlePttRelease}
          />
        </LiveKitRoom>
      )}
    </div>
  );
}
