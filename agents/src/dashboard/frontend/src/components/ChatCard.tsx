// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
//
// The OpenUI component library for everything the tutor shows in the chat:
// teaching visuals and tool feedback (settings changes with Undo, settings
// overview, onboarding welcome, session recap, navigation, learner record). Cards arrive as
// validated structured events (shared/chat-cards.ts), are turned into OpenUI
// Lang by chatCardToOpenUI(), and rendered here. Buttons use OpenUI actions
// (useTriggerAction → Renderer onAction), handled by the host below.
import { createContext, useContext, useState } from 'react';
import { Renderer, createLibrary, defineComponent, useTriggerAction, type ActionEvent } from '@openuidev/react-lang';
import { z } from 'zod/v4';
import { chatCardToOpenUI, type AppView, type ChatCard } from '../../../../shared/chat-cards.js';
import './chat-card.css';

type CardStatus = 'idle' | 'working' | 'undone' | 'failed';
const CardState = createContext<{ status: CardStatus }>({ status: 'idle' });

export const UNDO_ACTION = 'linglang_undo';
export const OPEN_VIEW_ACTION = 'linglang_open_view';

// r6 redesign (deployed 2026-11-20): meaning toggle, paragraph eyebrow.
const TeachingCard = defineComponent({
  name:'TeachingCard',description:'A single conversational learning move.',
  props:z.object({kind:z.string(),title:z.string(),text:z.string(),translation:z.string(),focus:z.string(),image:z.string(),source:z.string()}),
  component:({props})=>{
    const [failed,setFailed]=useState(false);
    const [shown,setShown]=useState(false);
    const at=props.focus ? props.text.indexOf(props.focus) : -1;
    return <div className="teaching-card-content">
      {props.image && !failed && <figure><img src={props.image} alt={props.title} referrerPolicy="no-referrer" onError={()=>setFailed(true)} /><figcaption><a href={props.source} target="_blank" rel="noopener noreferrer">Image & credits · Wikipedia</a></figcaption></figure>}
      <div className="teaching-card-copy"><p className="teaching-card-eyebrow">{props.kind === 'word' ? 'Picture the word' : 'See the pattern'}</p><h3>{props.title}</h3>
        <p className="teaching-card-target" dir="auto">{at < 0 ? props.text : <>{props.text.slice(0,at)}<mark>{props.focus}</mark>{props.text.slice(at+props.focus.length)}</>}</p>
        {props.translation && <div className="teaching-card-meaning" data-open={shown ? 'true' : 'false'}>
          <button type="button" aria-expanded={shown} onClick={()=>setShown(!shown)}>{shown ? 'Hide meaning' : 'Show meaning'}</button>
          <div className="teaching-card-meaning-body"><p dir="auto" hidden={!shown}>{props.translation}</p></div>
        </div>}
      </div>
    </div>;
  },
});

const Change = defineComponent({
  name: 'Change', description: 'One setting that changed.',
  props: z.object({ label: z.string(), from: z.string(), to: z.string() }),
  component: ({ props }) => <li><span className="chat-card-label">{props.label}</span> <s>{props.from}</s> <span aria-hidden="true">→</span><span className="sr-only">changed to</span> <strong>{props.to}</strong></li>,
});

const SettingsChange = defineComponent({
  name: 'SettingsChange', description: 'Feedback for a settings change the tutor made, with Undo.',
  props: z.object({ note: z.string(), changes: z.array(Change.ref), undoable: z.boolean() }),
  component: ({ props, renderNode }) => {
    const trigger = useTriggerAction();
    const { status } = useContext(CardState);
    return <div className="chat-card-body">
      <span className="chat-card-eyebrow">{status === 'undone' ? 'Undone' : 'Settings updated'}</span>
      <ul className={`chat-card-changes${status === 'undone' ? ' is-undone' : ''}`}>{renderNode(props.changes)}</ul>
      <div className="chat-card-footer">
        <span className="chat-card-note">{status === 'undone' ? 'Back to how it was' : props.note}</span>
        {props.undoable && status !== 'undone' && (
          <button type="button" className="chat-card-button" disabled={status === 'working'}
            onClick={() => void trigger('Undo', undefined, { type: UNDO_ACTION, params: {} })}>
            {status === 'working' ? 'Undoing…' : 'Undo'}
          </button>
        )}
        {status === 'failed' && <span role="alert" className="chat-card-error">Could not undo. Try again, or change it in Profile.</span>}
      </div>
    </div>;
  },
});

const Setting = defineComponent({
  name: 'Setting', description: 'One current setting.',
  props: z.object({ label: z.string(), value: z.string() }),
  component: ({ props }) => <div className="chat-card-row"><dt>{props.label}</dt><dd>{props.value}</dd></div>,
});

const SettingsOverview = defineComponent({
  name: 'SettingsOverview', description: 'The learner\'s current tutor settings.',
  props: z.object({ title: z.string(), rows: z.array(Setting.ref) }),
  component: ({ props, renderNode }) => {
    const trigger = useTriggerAction();
    return <div className="chat-card-body">
      <span className="chat-card-eyebrow">{props.title}</span>
      <dl className="chat-card-rows">{renderNode(props.rows)}</dl>
      <div className="chat-card-footer">
        <span className="chat-card-note">Ask me to change any of these, or edit them yourself.</span>
        <button type="button" className="chat-card-button" onClick={() => void trigger('Open settings', undefined, { type: OPEN_VIEW_ACTION, params: { view: 'settings' } })}>Open settings</button>
      </div>
    </div>;
  },
});

const Welcome = defineComponent({
  name: 'Welcome', description: 'First-session orientation: how this works and what the learner can say.',
  props: z.object({ title: z.string(), intro: z.string(), steps: z.array(z.string()), say: z.array(z.string()), sayLabel: z.string() }),
  component: ({ props }) => <div className="chat-card-body">
    <span className="chat-card-eyebrow">{props.title}</span>
    <p className="chat-card-lead" dir="auto">{props.intro}</p>
    {props.steps.length > 0 && <ol className="chat-card-steps" dir="auto">{props.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
    {props.say.length > 0 && <>
      <span className="chat-card-subhead">{props.sayLabel}</span>
      <ul className="chat-card-chips" dir="auto">{props.say.map((s, i) => <li key={i}>“{s}”</li>)}</ul>
    </>}
  </div>,
});

const RecapWord = defineComponent({
  name: 'RecapWord', description: 'A word from this session.',
  props: z.object({ lemma: z.string(), meaning: z.string(), outcome: z.string() }),
  component: ({ props }) => <li className={`chat-card-word is-${props.outcome}`}>
    <strong dir="auto">{props.lemma}</strong>{props.meaning && <span> · {props.meaning}</span>}
    <em>{props.outcome === 'new' ? 'new' : props.outcome === 'reviewed' ? 'reviewed' : 'to practise'}</em>
  </li>,
});

const Recap = defineComponent({
  name: 'Recap', description: 'End-of-session recap.',
  props: z.object({ title: z.string(), words: z.array(RecapWord.ref), phrase: z.string(), phraseMeaning: z.string(), next: z.string() }),
  component: ({ props, renderNode }) => {
    const trigger = useTriggerAction();
    return <div className="chat-card-body">
      <span className="chat-card-eyebrow">{props.title}</span>
      {props.phrase && <p className="chat-card-phrase"><span dir="auto">{props.phrase}</span>{props.phraseMeaning && <small>{props.phraseMeaning}</small>}</p>}
      <ul className="chat-card-words">{renderNode(props.words)}</ul>
      <div className="chat-card-footer">
        {props.next && <span className="chat-card-note">Next time: {props.next}</span>}
        <button type="button" className="chat-card-button" onClick={() => void trigger('See your words', undefined, { type: OPEN_VIEW_ACTION, params: { view: 'words' } })}>See your words</button>
      </div>
    </div>;
  },
});

const Navigate = defineComponent({
  name: 'Navigate', description: 'The tutor opened part of the app.',
  props: z.object({ label: z.string(), view: z.string() }),
  component: ({ props }) => {
    const trigger = useTriggerAction();
    return <div className="chat-card-body chat-card-inline">
      <span className="chat-card-note">Opened <strong>{props.label}</strong></span>
      <button type="button" className="chat-card-button" onClick={() => void trigger(`Open ${props.label}`, undefined, { type: OPEN_VIEW_ACTION, params: { view: props.view } })}>Open again</button>
    </div>;
  },
});

const Stat = defineComponent({
  name: 'Stat', description: 'One number in the learner record.',
  props: z.object({ label: z.string(), value: z.string(), hint: z.string() }),
  component: ({ props }) => <div className="chat-card-stat">
    <strong>{props.value}</strong>
    <span>{props.label}</span>
    {props.hint && <small>{props.hint}</small>}
  </div>,
});

const Trouble = defineComponent({
  name: 'Trouble', description: 'A grammar pattern that keeps slipping across calls.',
  props: z.object({ label: z.string(), note: z.string() }),
  component: ({ props }) => <li><span dir="auto">{props.label}</span>{props.note && <small>{props.note}</small>}</li>,
});

const LearnerRecord = defineComponent({
  name: 'LearnerRecord', description: 'What the tutor knows about the learner across calls.',
  props: z.object({
    title: z.string(), level: z.string(), levelNote: z.string(),
    stats: z.array(Stat.ref), patterns: z.array(Trouble.ref), practise: z.array(z.string()), footnote: z.string(),
  }),
  component: ({ props, renderNode }) => {
    const trigger = useTriggerAction();
    return <div className="chat-card-body">
      <span className="chat-card-eyebrow">{props.title}</span>
      <p className="chat-card-level"><strong>{props.level}</strong>{props.levelNote && <small>{props.levelNote}</small>}</p>
      {props.stats.length > 0 && <div className="chat-card-stats">{renderNode(props.stats)}</div>}
      {props.patterns.length > 0 && <>
        <span className="chat-card-subhead">Keeps slipping</span>
        <ul className="chat-card-trouble">{renderNode(props.patterns)}</ul>
      </>}
      {props.practise.length > 0 && <>
        <span className="chat-card-subhead">Try saying these before I do</span>
        <ul className="chat-card-chips" dir="auto">{props.practise.map((w, i) => <li key={i}>{w}</li>)}</ul>
      </>}
      <div className="chat-card-footer">
        <span className="chat-card-note">{props.footnote}</span>
        <button type="button" className="chat-card-button" onClick={() => void trigger('See your words', undefined, { type: OPEN_VIEW_ACTION, params: { view: 'words' } })}>See your words</button>
      </div>
    </div>;
  },
});

export const CHAT_CARD_COMPONENTS = [TeachingCard, SettingsChange, Change, SettingsOverview, Setting, Welcome, Recap, RecapWord, Navigate, LearnerRecord, Stat, Trouble];
export const chatCardLibrary = createLibrary({ root: 'TeachingCard', components: CHAT_CARD_COMPONENTS });

export function ChatCardView({ card, onUndo, onOpenView }: {
  card: ChatCard;
  onUndo?: (card: Extract<ChatCard, { kind: 'settings_change' }>) => Promise<void>;
  onOpenView?: (view: AppView) => void;
}) {
  const [status, setStatus] = useState<CardStatus>('idle');
  const onAction = (event: ActionEvent) => {
    if (event.type === UNDO_ACTION && card.kind === 'settings_change' && onUndo && status !== 'working') {
      setStatus('working');
      onUndo(card).then(() => setStatus('undone'), () => setStatus('failed'));
    } else if (event.type === OPEN_VIEW_ACTION && onOpenView && typeof event.params?.view === 'string') {
      onOpenView(event.params.view as AppView);
    }
  };
  return <CardState.Provider value={{ status }}>
    <aside className={`chat-card chat-card-${card.kind}`} aria-label={card.kind.replace('_', ' ')}>
      <Renderer library={chatCardLibrary} response={chatCardToOpenUI(card)} isStreaming={false} onAction={onAction} />
    </aside>
  </CardState.Provider>;
}
