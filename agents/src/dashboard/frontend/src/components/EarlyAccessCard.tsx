// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { Card, Switch } from '@heroui/react';
import { FlaskConical } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { EarlyAccessStatus } from '../../../../shared/early-access';
import { apiFetch } from '../lib/api';

export function EarlyAccessCard() {
  const [status, setStatus] = useState<EarlyAccessStatus | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const alive = useRef(false);
  const requestId = useRef(0);
  async function request(enabled?: boolean) {
    const id = ++requestId.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await apiFetch(
        '/api/me/early-access',
        enabled === undefined
          ? undefined
          : {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ enabled }),
            },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Early access settings unavailable');
      if (typeof data.enabled !== 'boolean' || !Array.isArray(data.features))
        throw new Error('Invalid early access response');
      if (!alive.current || id !== requestId.current) return;
      setStatus(data);
      if (enabled !== undefined)
        setNotice(
          `Saved. ${data.enabled ? 'Beta features' : 'Stable behavior'} apply to your next new conversation. An ongoing call stays unchanged.`,
        );
    } catch (e) {
      if (!alive.current || id !== requestId.current) return;
      // After an uncertain write, stop presenting stale state as authoritative.
      setStatus(null);
      setError(e instanceof Error ? e.message : 'Could not save early access');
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
    <Card variant="secondary" className="gap-3 p-4" aria-label="Early access">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <FlaskConical size={17} aria-hidden="true" />
            Early access
          </h2>
          <p id="early-access-helper" className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
            Try new features in your next conversation. Off by default.
          </p>
        </div>
        <Switch
          aria-label="Try beta features"
          aria-describedby="early-access-helper"
          isSelected={status?.enabled === true}
          isDisabled={busy || status === null}
          onChange={(enabled) => void request(enabled)}
        >
          <Switch.Content>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>
      </div>
      {busy && (
        <p role="status" className="text-xs">
          {status ? 'Saving…' : 'Loading early access…'}
        </p>
      )}
      {status && (
        <ul className="text-xs flex flex-col gap-2" aria-label="Beta features">
          {status.features.map((feature) => (
            <li key={feature.id}>
              <strong>{feature.title}</strong> ·{' '}
              <span>
                {feature.enabled
                  ? 'On for your next conversation'
                  : feature.available
                    ? 'Available when enabled'
                    : 'Not yet available on this deployment'}
              </span>
              <p className="mt-1" style={{ color: 'var(--muted)' }}>
                {feature.description}
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs" style={{ color: 'var(--muted)' }}>
        Turn off anytime; your progress is kept. Voice experiments have a separate opt-in.
      </p>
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
            Retry early access
          </button>
        </div>
      )}
    </Card>
  );
}
