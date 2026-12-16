// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { Check, Play, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/api';
import './teaching-visual.css';

interface Voice {
  id: string;
  label: string;
  previewUrl: string;
}
export function TutorVoicePicker({
  userId,
  language,
  active = true,
}: {
  userId: string;
  language: string;
  active?: boolean;
}) {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [choice, setChoice] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const audio = useRef<HTMLAudioElement | null>(null);
  const generation = useRef(0);
  const path = `/api/users/${encodeURIComponent(userId)}/persona`;
  const stop = () => {
    audio.current?.pause();
    audio.current = null;
    setPlaying(false);
  };
  useEffect(() => {
    if (!active) stop();
  }, [active]);
  useEffect(() => {
    const version = ++generation.current;
    const abort = new AbortController();
    setVoices([]);
    setError('');
    setMessage('');
    setChoice('');
    setSaved('');
    Promise.all([
      apiFetch('/api/voices', { signal: abort.signal }),
      apiFetch(`${path}?lang=${encodeURIComponent(language)}`, { signal: abort.signal }),
    ])
      .then(async (responses) => {
        if (responses.some((r) => !r.ok)) throw Error('Voice settings unavailable.');
        const [catalog, persona] = await Promise.all(responses.map((r) => r.json()));
        if (version !== generation.current) return;
        const selected = persona.effective?.voice || catalog.defaultVoice;
        setVoices(catalog.voices);
        setChoice(selected);
        setSaved(selected);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => {
      generation.current++;
      abort.abort();
      audio.current?.pause();
      audio.current = null;
    };
  }, [path, language]);
  const preview = async () => {
    stop();
    setError('');
    const voice = voices.find((v) => v.id === choice);
    if (!voice) return;
    const a = new Audio(voice.previewUrl);
    audio.current = a;
    a.onended = () => {
      if (audio.current === a) setPlaying(false);
    };
    a.onerror = () => {
      if (audio.current === a) {
        setError('Preview unavailable. You can still save this voice.');
        setPlaying(false);
      }
    };
    try {
      await a.play();
      if (audio.current === a) setPlaying(true);
    } catch {
      if (audio.current === a) setError('Could not play the preview. Try again.');
    }
  };
  const save = async () => {
    const version = generation.current;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await apiFetch(path, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ languageCode: language, voice: choice }),
      });
      if (!response.ok) throw Error('Could not save voice. Please retry.');
      // Read the exact preference back, not just the write response.
      const check = await apiFetch(`${path}?lang=${encodeURIComponent(language)}`);
      if (!check.ok) throw Error('Could not verify your saved voice.');
      const body = await check.json();
      if (body.effective?.voice !== choice) throw Error('Voice was not saved. Please retry.');
      if (version === generation.current) {
        setSaved(choice);
        setMessage('Saved — your next conversation will use this voice.');
      }
    } catch (e) {
      if (version === generation.current)
        setError(e instanceof Error ? e.message : 'Could not save voice.');
    } finally {
      if (version === generation.current) setBusy(false);
    }
  };
  return (
    <section className="tutor-voice-picker" aria-label="Tutor voice">
      <h3>Tutor voice</h3>
      <p>For this language · applies to your next conversation.</p>
      <label htmlFor="tutor-voice-choice" className="sr-only">
        Choose a voice
      </label>
      <select
        id="tutor-voice-choice"
        value={choice}
        disabled={!voices.length || busy}
        onChange={(e) => {
          stop();
          setChoice(e.target.value);
          setMessage('');
        }}
      >
        {!voices.length && <option value="">Loading voices…</option>}
        {voices.map((v) => (
          <option key={v.id} value={v.id}>
            {v.label}
          </option>
        ))}
      </select>
      <div className="tutor-voice-actions">
        <button type="button" disabled={!voices.length} onClick={playing ? stop : preview}>
          {playing ? (
            <Square size={16} aria-hidden="true" />
          ) : (
            <Play size={16} aria-hidden="true" />
          )}
          {playing ? 'Stop preview' : 'Listen to preview'}
        </button>
        <button type="button" disabled={!voices.length || busy || choice === saved} onClick={save}>
          <Check size={16} aria-hidden="true" />
          {busy ? 'Saving…' : 'Save voice'}
        </button>
      </div>
      <p className="voice-preview-note">English samples. Accent varies with your conversation.</p>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
