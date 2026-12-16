// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { Card } from '@heroui/react';
import { useEffect, useRef, useState } from 'react';
import { type PortugueseVariety, isPortugueseVariety } from '../../../../shared/portuguese-variety';
import { apiFetch } from '../lib/api';
import './portuguese-variety.css';

export function PortugueseVarietyCard({ onSaved }: { onSaved?: () => void }) {
  const [variety, setVariety] = useState<PortugueseVariety | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const alive = useRef(false);
  const requestId = useRef(0);
  async function request(value?: PortugueseVariety) {
    const id = ++requestId.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await apiFetch(
        '/api/me/portuguese-variety',
        value === undefined
          ? undefined
          : {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ variety: value }),
            },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Portuguese settings unavailable');
      if (!isPortugueseVariety(data.variety)) throw new Error('Invalid Portuguese setting');
      if (!alive.current || id !== requestId.current) return;
      setVariety(data.variety);
      if (value !== undefined) {
        setNotice('Saved. Your next new conversation will use this variety.');
        onSaved?.();
      }
    } catch (e) {
      if (!alive.current || id !== requestId.current) return;
      setVariety(null);
      setError(e instanceof Error ? e.message : 'Could not save Portuguese settings');
    } finally {
      if (alive.current && id === requestId.current) setBusy(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    void request();
    return () => {
      alive.current = false;
      ++requestId.current;
    };
  }, []);
  return (
    <Card variant="secondary" className="gap-3 p-4" aria-label="Portuguese variety">
      <fieldset disabled={busy || variety === null} aria-describedby="portuguese-variety-help">
        <legend className="text-sm font-semibold mb-2">Portuguese variety</legend>
        <div className="portuguese-variety-options">
          {(
            [
              ['pt-PT', 'European · Portugal'],
              ['pt-BR', 'Brazilian · Brazil'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="portuguese-variety-choice">
              <input
                type="radio"
                name="portuguese-variety"
                value={value}
                checked={variety === value}
                onChange={() => void request(value)}
                style={{ accentColor: 'var(--accent)' }}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <p id="portuguese-variety-help" className="text-xs" style={{ color: 'var(--muted)' }}>
        Vocabulary and pronunciation for your next conversation. Your progress and Word Bank stay
        shared.
      </p>
      {busy && (
        <p role="status" className="text-xs">
          {variety ? 'Saving…' : 'Loading Portuguese settings…'}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs">
          {notice}
        </p>
      )}
      {error && (
        <div role="alert" className="text-xs">
          <p>{error}</p>
          <button
            type="button"
            className="underline min-h-11"
            disabled={busy}
            onClick={() => void request()}
          >
            Retry Portuguese settings
          </button>
        </div>
      )}
    </Card>
  );
}
