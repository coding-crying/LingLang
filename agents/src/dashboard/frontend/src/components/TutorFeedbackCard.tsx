import { MessageSquareHeart, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  FEEDBACK_CHOICES,
  type FeedbackKey,
  type FeedbackSnapshot,
  type TuningKey,
} from '../../../../shared/tutor-feedback';
import { LANGUAGE_NAMES } from '../hooks/useOnboarding';
import { apiFetch } from '../lib/api';
import './tutor-feedback.css';

const labels: Record<TuningKey, string> = {
  positivity: 'Positivity',
  correctionStyle: 'Corrections',
  responseLength: 'Explanation length',
};
const ratings = ['Not useful yet', 'A little useful', 'Somewhat useful', 'Useful', 'Very useful'];
export function TutorFeedbackCard({
  language,
  onSaved,
}: {
  language: string;
  onSaved?: () => void;
}) {
  const id = useId();
  const sequence = useRef(0);
  const [data, setData] = useState<FeedbackSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [open, setOpen] = useState(false);
  const [patch, setPatch] = useState<Partial<Record<FeedbackKey, string | null>>>({});
  const [reset, setReset] = useState<FeedbackKey[]>([]);
  const [usefulness, setUsefulness] = useState<number | null>(null);
  const path = `/api/me/tutor-feedback?language=${encodeURIComponent(language)}`;
  async function request(save = false) {
    const generation = ++sequence.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await apiFetch(
        path,
        save
          ? {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                preferences: patch,
                reset,
                ...(usefulness !== null ? { usefulness } : {}),
              }),
            }
          : undefined,
      );
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'Could not load tutor feedback');
      if (generation !== sequence.current) return;
      setData(result);
      if (save) {
        setOpen(false);
        setPatch({});
        setReset([]);
        setUsefulness(null);
        setNotice(
          result.delivery === 'sent'
            ? 'Saved. Sent to your current call; the next reply can use it. It won’t interrupt speech already in progress.'
            : result.delivery === 'unavailable'
              ? 'Saved for future conversations. Could not notify your current call; reconnect to use it now.'
              : result.delivery === 'not_needed'
                ? 'Saved your rating. Your teaching preferences are unchanged.'
                : 'Saved. Your next conversation will use these preferences.',
        );
        onSaved?.();
      }
    } catch (e) {
      if (generation === sequence.current)
        setError(e instanceof Error ? e.message : 'Could not save feedback');
    } finally {
      if (generation === sequence.current) setBusy(false);
    }
  }
  useEffect(() => {
    setData(null);
    setOpen(false);
    setPatch({});
    setReset([]);
    setUsefulness(null);
    void request();
    return () => {
      ++sequence.current;
    };
  }, [language]);
  function change(key: FeedbackKey, value: string) {
    setNotice('');
    setPatch((previous) => {
      const next = { ...previous };
      if (value === '__adapt') delete next[key];
      else next[key] = value || null;
      return next;
    });
    setReset((previous) =>
      value === '__adapt' ? [...new Set([...previous, key])] : previous.filter((k) => k !== key),
    );
  }
  const dirty = !!(Object.keys(patch).length || reset.length || usefulness !== null);
  return (
    <section className="tutor-feedback" aria-label="Your tutor, tuned to you" aria-busy={busy}>
      <header>
        <span className="tutor-feedback-icon" aria-hidden="true">
          <SlidersHorizontal size={22} />
        </span>
        <div>
          <h2>Your tutor, tuned to you</h2>
          <p>Say what works. Change what doesn’t.</p>
        </div>
      </header>
      <p className="tutor-feedback-intro">
        Your tutor adapts as you talk. Your feedback takes priority—no need to configure a
        personality.
      </p>
      {busy && !data && <p role="status">Loading your tutor’s current preferences…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          {!data && (
            <button type="button" onClick={() => void request()} disabled={busy}>
              Try again
            </button>
          )}
        </div>
      )}
      {data && (
        <>
          <dl className="tutor-tuning">
            {(Object.keys(labels) as TuningKey[]).map((key) => {
              const field = data.tuning[key];
              const label =
                FEEDBACK_CHOICES[key].find((choice) => choice[0] === field.value)?.[1] ??
                'Still learning your preferences';
              return (
                <div key={key}>
                  <dt>{labels[key]}</dt>
                  <dd>
                    <strong>{label}</strong>
                    <span>
                      {field.source === 'explicit'
                        ? `Your choice${field.scope === 'all' ? ' · all languages' : ''}`
                        : field.source === 'inferred'
                          ? 'Learned · tentative'
                          : 'Default · adapts in conversation'}
                    </span>
                  </dd>
                </div>
              );
            })}
          </dl>
          {data.tuning.feedbackGuidance.value && (
            <p className="tutor-feedback-note">
              Your latest request: “{data.tuning.feedbackGuidance.value}”
            </p>
          )}
          <div className="tutor-usefulness">
            <strong>Is it helping?</strong>
            <span>
              {data.review
                ? `Your rating: ${data.review.usefulness}/5 · ${ratings[data.review.usefulness - 1]}`
                : 'No feedback yet'}
            </span>
            <small>Your experience, not a measured learning or mastery score.</small>
          </div>
          {!open && (
            <button
              className="tutor-feedback-primary"
              type="button"
              onClick={() => {
                setOpen(true);
                setNotice('');
              }}
            >
              <MessageSquareHeart size={17} aria-hidden="true" />
              Give quick feedback
            </button>
          )}
          {open && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void request(true);
              }}
            >
              <fieldset disabled={busy}>
                <legend>What would feel better?</legend>
                <p className="tutor-feedback-help">
                  Choose only what you want to change. Saved for{' '}
                  {LANGUAGE_NAMES[language] || language}; also sent to a current call in this
                  language.
                </p>
                {(Object.keys(labels) as TuningKey[]).map((key) => (
                  <fieldset className="tutor-feedback-question" key={key}>
                    <legend>{labels[key]}</legend>
                    <div className="tutor-feedback-options">
                      {(
                        [
                          ...FEEDBACK_CHOICES[key],
                          ['__adapt', 'Let the tutor adapt'],
                        ] as readonly (readonly string[])[]
                      ).map(([value, label]) => (
                        <label key={value}>
                          <input
                            type="radio"
                            name={`${id}-${key}`}
                            value={value}
                            aria-label={value === '__adapt' ? `Let the tutor adapt ${key}` : label}
                            checked={
                              (reset.includes(key)
                                ? '__adapt'
                                : (patch[key] ?? data.tuning[key].value)) === value
                            }
                            onChange={() => change(key, value!)}
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                    {data.tuning[key].scope === 'all' && (
                      <small>
                        “Adapt” keeps your all-languages choice. Edit that under detailed controls.
                      </small>
                    )}
                  </fieldset>
                ))}
                <fieldset className="tutor-feedback-question">
                  <legend>How useful has the conversation been?</legend>
                  <div className="tutor-feedback-ratings">
                    {ratings.map((label, i) => (
                      <label key={label}>
                        <input
                          type="radio"
                          name={`${id}-usefulness`}
                          checked={usefulness === i + 1}
                          onChange={() => setUsefulness(i + 1)}
                          aria-label={`${i + 1} — ${label}`}
                        />
                        <span>{i + 1}</span>
                        <small>{['Not yet', 'A little', 'Some', 'Useful', 'Very'][i]}</small>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label className="tutor-feedback-text" htmlFor={`${id}-note`}>
                  What should your tutor do differently?
                  <textarea
                    id={`${id}-note`}
                    rows={3}
                    maxLength={600}
                    placeholder="Less pep talk. Let me finish. Explain one thing at a time."
                    value={
                      Object.hasOwn(patch, 'feedbackGuidance')
                        ? (patch.feedbackGuidance ?? '')
                        : (data.tuning.feedbackGuidance.value ?? '')
                    }
                    onChange={(e) => change('feedbackGuidance', e.target.value)}
                  />
                </label>
                <div className="tutor-feedback-actions">
                  <button className="tutor-feedback-primary" type="submit" disabled={!dirty}>
                    {busy ? 'Saving…' : 'Save feedback'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setPatch({});
                      setReset([]);
                      setUsefulness(null);
                      setError('');
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </fieldset>
            </form>
          )}
        </>
      )}
      {notice && (
        <p role="status" className="tutor-feedback-notice">
          {notice}
        </p>
      )}
    </section>
  );
}
/** Keep the native modal outside popovers so their focus scopes cannot trap it. */
export function TutorFeedbackDialog({ language, open, onClose }: {
  language: string; open: boolean; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (open && !element?.open) element?.showModal();
    else if (!open && element?.open) element.close();
  }, [open]);
  return (
    <dialog ref={dialog} className="tutor-feedback-dialog" aria-label="Tutor feedback" onClose={onClose}>
      <button className="tutor-feedback-close" type="button" aria-label="Close tutor feedback" onClick={() => dialog.current?.close()}>
        <X size={20} />
      </button>
      {open && <TutorFeedbackCard language={language} />}
    </dialog>
  );
}

export function TutorFeedbackButton({ language }: { language: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="voice-feedback-entry">
      <button type="button" className="voice-feedback-button" onClick={() => setOpen(true)}>
        <SlidersHorizontal size={16} aria-hidden="true" />Tutor feedback
      </button>
      <TutorFeedbackDialog language={language} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
