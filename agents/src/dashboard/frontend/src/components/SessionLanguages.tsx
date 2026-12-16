import { Button } from '@heroui/react';
import { ChevronDown, Pencil } from 'lucide-react';
import { languageFlag } from '../../../../config/language-discovery';
import { useAppState } from '../state/AppState';
import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/api';
import LanguageChoices, { languageLabel } from './LanguageChoices';
import { localeFor, useLocale } from '../lib/ui-locale';
import type { ConfirmedLanguages } from '../hooks/useOnboarding';

export function LearningLanguageButton({ language }: { language: string }) {
  const { openSheet } = useAppState();
  const { messages: t } = useLocale();
  return <Button variant="ghost" className="session-target-language" aria-label={`${t.learning}: ${languageLabel(language)}`} onPress={() => openSheet({ kind: 'language' })}>
    <span className="voice-language-flag" aria-hidden="true">{languageFlag(language)}</span>
    <span>{languageLabel(language)}</span><ChevronDown size={16} aria-hidden="true" />
  </Button>;
}

export default function SessionLanguages({ userId, nativeLanguage, targetLanguage, onSaved, onEditingChange, profile = false }: {
  userId: string;
  nativeLanguage?: string | null;
  targetLanguage: string;
  onSaved?: (expected?: ConfirmedLanguages) => Promise<boolean>;
  onEditingChange: (editing: boolean) => void;
  profile?: boolean;
}) {
  // A saved pair with target === native (pre-validation accounts) has nothing
  // to teach: open the picker so the learner repairs it before any call.
  const [editing, setEditing] = useState(!nativeLanguage || nativeLanguage === targetLanguage);
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [draftNative, setDraftNative] = useState(nativeLanguage);
  const locale = localeFor(editing ? draftNative : nativeLanguage);
  const t = locale.messages;
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const acknowledged = useRef<ConfirmedLanguages | null>(null);
  useEffect(() => { onEditingChange(editing); }, [editing, onEditingChange]);
  useEffect(() => () => request.current?.abort(), []);

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (request.current || !onSaved || !ready) return;
    const data = new FormData(event.currentTarget);
    const native = String(data.get('nativeLanguage') || '');
    const target = String(data.get('targetLanguage') || '');
    if (!native || !target) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    try {
      const expected = { userId, nativeLanguage: native, targetLanguage: target };
      if (acknowledged.current?.nativeLanguage !== native || acknowledged.current?.targetLanguage !== target) {
      const response = await apiFetch(`/api/users/${encodeURIComponent(userId)}`, {
        method: 'PATCH', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nativeLanguage: native, targetLanguage: target }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error || 'Could not save your languages. Please retry.');
      }
      const saved = await response.json();
      if (saved.nativeLanguage !== native || saved.targetLanguage !== target)
        throw new Error('Your language choices were not confirmed. Please retry.');
      acknowledged.current = expected;
      }
      if (controller.signal.aborted) return;
      if (!(await onSaved(expected))) throw new Error('Could not reload your saved languages. Please retry.');
      if (!controller.signal.aborted) setEditing(false);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not save your languages.');
    } finally {
      if (!controller.signal.aborted) setSaving(false);
      if (request.current === controller) request.current = null;
    }
  };

  return (
    <section className={`session-languages${editing ? " session-languages-editing" : ""}`} aria-label={profile || editing ? "Your languages" : "Learning language"} lang={locale.code} dir={locale.dir}>
      {editing && onSaved ? (
        <form onSubmit={save}>
          <LanguageChoices nativeLanguage={nativeLanguage || ''} targetLanguage={targetLanguage} disabled={saving} onReadyChange={setReady} onNativeChange={setDraftNative}>
            <Button type="submit" isDisabled={saving || !ready}>{t.save}</Button>
          </LanguageChoices>
          <div className="session-languages-actions">
            {nativeLanguage && <Button type="button" variant="ghost" isDisabled={saving || !!error} onPress={() => { setEditing(false); setError(''); }}>{t.cancel}</Button>}
          </div>
          {error && <p role="alert">{error}</p>}
        </form>
      ) : !profile ? <LearningLanguageButton language={targetLanguage} /> : (
        <div className="session-language-summary">
          <p className="session-language-pair">
            <span><span className="sr-only">{t.speak}: </span><strong>{languageLabel(nativeLanguage)}</strong></span>
            <span aria-hidden="true">→</span>
            <span><span className="sr-only">{t.learn}: </span><strong>{languageLabel(targetLanguage)}</strong></span>
          </p>
          {onSaved && <Button className="session-language-edit" variant="ghost" aria-label={t.change} onPress={() => { setDraftNative(nativeLanguage); setEditing(true); }}><Pencil size={18} aria-hidden="true" /></Button>}
        </div>
      )}
    </section>
  );
}
