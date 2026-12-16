// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { Button } from '@heroui/react';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import CourseResearchPanel from './components/CourseResearchPanel';
import './course-research.css';
import { apiFetch } from './lib/api';

interface Props {
  userId: string;
  targetLanguage: string;
  languageName: string;
  onComplete: () => void;
  onSkipToVoice: () => void;
  onChangeLanguage: () => void;
}

/** Optional, revisitable background. Conversation owns microphone activation. */
export default function OnboardingGate(props: Props) {
  return <Background key={`${props.userId}:${props.targetLanguage}`} {...props} />;
}

function Background({
  userId,
  targetLanguage,
  languageName,
  onComplete,
  onSkipToVoice,
  onChangeLanguage,
}: Props) {
  const [level, setLevel] = useState('');
  const [step, setStep] = useState<'overview' | 'level'>('overview');
  const levelEntry = useRef<HTMLButtonElement>(null);
  const levelBack = useRef<HTMLButtonElement>(null);
  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current !== step) {
      (step === 'overview' ? levelEntry : levelBack).current?.focus();
      previousStep.current = step;
    }
  }, [step]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!level || request.current) return;
    if (level === 'unknown') {
      onSkipToVoice();
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    try {
      const response = await apiFetch(
        `/api/users/${encodeURIComponent(userId)}/onboarding/${encodeURIComponent(targetLanguage)}`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ selfRatedLevel: level }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || 'Could not save your starting estimate. Try again.');
      }
      if (!controller.signal.aborted) {
        setSaved(true);
        onComplete();
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error ? reason.message : 'Could not save your starting estimate.',
        );
    } finally {
      if (!controller.signal.aborted) setSaving(false);
      if (request.current === controller) request.current = null;
    }
  };

  return (
    <div className="learning-background">
      <div hidden={step !== 'overview'} className="starting-point-overview">
        <p className="research-help">
          Optional. Help your tutor find a starting point in {languageName}.
        </p>
        <div className="background-actions">
          <Button onPress={onSkipToVoice}>Back to conversation</Button>
          <Button variant="ghost" onPress={onChangeLanguage}>
            Change language
          </Button>
        </div>
        <CourseResearchPanel userId={userId} language={targetLanguage} />
        <button
          ref={levelEntry}
          type="button"
          className="starting-point-entry"
          onClick={() => setStep('level')}
        >
          <span>
            <strong>Choose a starting point</strong>
            <small>No level codes to figure out.</small>
          </span>
          <ChevronRight size={20} aria-hidden="true" />
        </button>
      </div>
      {step === 'level' && (
        <section className="starting-point-panel">
          <button
            ref={levelBack}
            type="button"
            className="starting-point-back"
            disabled={saving}
            onClick={() => setStep('overview')}
          >
            <ArrowLeft size={17} aria-hidden="true" />
            Back
          </button>
          <h3>Where are you starting?</h3>
          <p className="research-help">Just an estimate. Your tutor will learn more as you talk.</p>
          <form onSubmit={save}>
            <fieldset className="starting-point-choices" disabled={saving}>
              <legend className="sr-only">Your starting estimate</legend>
              {[
                ['unknown', 'Not sure yet', 'Let’s find out through conversation'],
                ['pre_a1', 'Starting from zero', 'Everything is new'],
                ['a1', 'A few words and phrases', 'Greetings and simple expressions · A1'],
                ['a2', 'Simple everyday conversations', 'Familiar topics, with some help · A2'],
                ['b1', 'I can get by', 'Travel and everyday life · B1'],
                [
                  'b2',
                  'Comfortable, with some gaps',
                  'Most topics, sometimes searching for words · B2',
                ],
                ['c1', 'Fluent', 'Complex ideas and natural conversations · C1'],
                ['c2', 'Near-native', 'Nuance and precision · C2'],
              ].map(([value, title, hint]) => (
                <label key={value} className="starting-point-choice">
                  <input
                    type="radio"
                    name="starting-estimate"
                    value={value}
                    checked={level === value}
                    onChange={() => {
                      setLevel(value!);
                      setSaved(false);
                    }}
                  />
                  <span>
                    <strong>{title}</strong>
                    <small>{hint}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            <Button
              type="submit"
              variant="secondary"
              isDisabled={!level || saving}
              isPending={saving}
            >
              {level === 'unknown' ? 'Back to conversation' : 'Save starting estimate'}
            </Button>
            {error && (
              <p role="alert" className="research-error">
                {error}
              </p>
            )}
            {saved && (
              <p role="status">
                Starting estimate saved. Your level will be assessed through conversation.
              </p>
            )}
          </form>
        </section>
      )}
    </div>
  );
}
