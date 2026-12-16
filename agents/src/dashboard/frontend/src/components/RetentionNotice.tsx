import { X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import './retention-notice.css';

/** Mirror of lib/retention-notice.ts PublicRetentionNotice (kept local: the frontend never imports server code). */
export type RetentionNotice =
  | { enabled: false }
  | { enabled: true; version: string; text: string; learnMoreUrl: string };

/**
 * Public notice config. `null` while loading or if the fetch failed.
 * Signup treats null as "not ready", never as "off": a failed fetch must not
 * let someone skip a notice the server would require.
 */
export function useRetentionNotice(): RetentionNotice | null {
  const [notice, setNotice] = useState<RetentionNotice | null>(null);
  useEffect(() => {
    let live = true;
    apiFetch('/api/retention-notice')
      .then((r) => (r.ok ? r.json() : null))
      .then((n: RetentionNotice | null) => live && n && setNotice(n))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return notice;
}

function LearnMore({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      Learn more<span className="sr-only"> about how LingLang handles your data (opens in a new tab)</span>
    </a>
  );
}

/** Required checkbox on the signup form. Renders nothing when the notice is off. */
export function RetentionAckField({
  notice,
  disabled,
}: {
  notice: Extract<RetentionNotice, { enabled: true }>;
  disabled?: boolean;
}) {
  return (
    <div className="retention-ack">
      <p id="retention-ack-copy" className="retention-ack-copy">
        {notice.text} <LearnMore href={notice.learnMoreUrl} />
      </p>
      <label className="retention-ack-label">
        <input
          type="checkbox"
          name="retentionAck"
          required
          disabled={disabled}
          aria-describedby="retention-ack-copy"
        />
        <span>I understand and agree</span>
      </label>
      <input type="hidden" name="retentionVersion" value={notice.version} />
    </div>
  );
}

/** One-time banner for existing users; dismissal is stored on the user. */
export function RetentionBanner() {
  const notice = useRetentionNotice();
  const [show, setShow] = useState(false);
  useEffect(() => {
    let live = true;
    apiFetch('/api/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((me) => live && setShow(me?.user?.showRetentionBanner === true))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const dismiss = useCallback(() => {
    setShow(false); // Optimistic; the server records the version it is showing.
    apiFetch('/api/retention-notice/dismiss', { method: 'POST' }).catch(() => undefined);
  }, []);
  if (!show || !notice?.enabled) return null;
  return (
    <aside className="retention-banner" aria-label="Data retention notice">
      <p>
        {notice.text} <LearnMore href={notice.learnMoreUrl} />
      </p>
      <button type="button" className="retention-banner-close" onClick={dismiss} aria-label="Dismiss this notice">
        <X size={18} aria-hidden="true" />
      </button>
    </aside>
  );
}

/** Persistent line for Settings > Privacy. Renders nothing when the notice is off. */
export function RetentionLine() {
  const notice = useRetentionNotice();
  if (!notice?.enabled) return null;
  return (
    <p className="retention-line">
      {notice.text} <LearnMore href={notice.learnMoreUrl} />
    </p>
  );
}
