/** Language discovery uses the authenticated catalog; selection is saved only
 * after an explicit choice and confirmed by the server. Suggestions never write. */
import type { Key } from 'react';
import { useEffect, useState } from 'react';
import { Button, Header, Label, ListBox, Spinner, Typography } from '@heroui/react';
import { discoverLanguages, languageFlag, searchLanguages, suggestLearningLanguage } from '../../../../config/language-discovery';
import type { LanguageSuggestion } from '../../../../config/language-discovery';
import { LANGUAGE_NAMES } from '../hooks/useOnboarding';
import { apiFetch } from '../lib/api';
import '../languages.css';

interface LanguageOption {
  code: string;
  name: string;
  nativeName: string;
  beta: boolean;
  realtimeOnly: boolean;
  independentSpeechSupported: boolean;
}
interface LanguageSheetProps {
  userId: string;
  currentLang: string | null;
  /** The learner's native language is never offered as a learning target. */
  nativeLang?: string | null;
  onSwitched: () => void;
  onClose: () => void;
}
export default function LanguageSheet({ userId, currentLang, nativeLang, onSwitched, onClose }: LanguageSheetProps) {
  const [languages, setLanguages] = useState<LanguageOption[] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [suggestion, setSuggestion] = useState<LanguageSuggestion>(() => suggestLearningLanguage({
    acceptLanguage: typeof navigator === 'undefined' ? undefined : navigator.languages.join(','),
  }));
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLanguages(null);
    setError(null);
    (async () => {
      try {
        const res = await apiFetch('/api/languages/voices');
        if (!res.ok) throw new Error(`Could not load languages (${res.status}).`);
        const data: LanguageOption[] = await res.json();
        if (!data.length) throw new Error('No languages are available right now.');
        if (!cancelled) setLanguages(data.filter(l => l.code !== nativeLang).map(l => ({ ...l, name: LANGUAGE_NAMES[l.code] ?? l.name })));
      } catch {
        if (!cancelled) {
          setLanguages([]);
          setError('Could not load languages. Check your connection and try again.');
        }
      }
    })();
    // A failed estimate must not block the picker or replace a saved choice.
    if (!currentLang) {
      void apiFetch('/api/languages/discovery').then(async res => {
        if (!res.ok) return;
        const data = await res.json() as LanguageSuggestion;
        if (!cancelled && ['en', 'es'].includes(data.language) && ['country', 'browser', 'default'].includes(data.source)) setSuggestion(data);
      }).catch(() => { /* keep the local browser fallback */ });
    }
    return () => { cancelled = true; };
  }, [loadAttempt, currentLang, nativeLang]);
  const switchTo = async (code: string) => {
    if (code === currentLang || pending) return;
    setPending(code);
    setError(null);
    try {
      const res = await apiFetch(`/api/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetLanguage: code }),
      });
      if (!res.ok) {
        let message = `Switch failed (${res.status})`;
        try {
          const body = await res.json() as { error?: string };
          if (body.error) message = body.error;
        } catch { /* preserve the HTTP failure */ }
        throw new Error(message);
      }
      const updated = await res.json() as { targetLanguage?: string | null };
      if (updated.targetLanguage !== code) throw new Error('Language change was not confirmed by the server');
      setPending(null);
      onSwitched();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPending(null);
    }
  };
  const groups = discoverLanguages(languages ?? [], { currentLanguage: currentLang, suggestedLanguage: suggestion.language });
  const searching = query.trim().length > 0;
  const matches = searchLanguages(groups.all, query);
  const visibleCount = searching ? matches.length : showAll ? groups.all.length : groups.current.length + groups.popular.length;
  // When every language in a group is Beta the badge says so once, in the group
  // heading; each tile keeps the word for screen readers and type-ahead.
  const allBeta = (list: LanguageOption[]) => list.length > 1 && list.every(language => language.beta);
  const sectionTitle = (title: string, list: LanguageOption[]) => (
    <Header className="language-section-title">{title}{allBeta(list) && <span className="language-beta-badge" title="Not yet fully verified">Beta</span>}</Header>
  );
  const renderLanguage = ({ code, name, nativeName, beta, independentSpeechSupported }: LanguageOption, groupIsBeta = false) => (
    <ListBox.Item key={code} id={code} textValue={`${name} ${nativeName} ${beta ? 'Beta' : ''}`} className="language-choice">
      <span className="language-flag" aria-hidden="true">{languageFlag(code)}</span>
      <div className="language-option-copy">
        <div className="language-choice-name"><Label>{name}</Label>{beta && (groupIsBeta ? <span className="sr-only">Beta</span> : <span className="language-beta-badge" title="Not yet fully verified">Beta</span>)}</div>
        {nativeName !== name && <span className="language-native-name" dir="auto">{nativeName}</span>}
        {!currentLang && code === suggestion.language && <span className="language-recommended">Suggested for you</span>}
        {!independentSpeechSupported && <span className="language-native-name">Conversation only</span>}
      </div>
      {pending === code ? <Spinner size="sm" /> : <ListBox.ItemIndicator />}
    </ListBox.Item>
  );
  return (
    <div className="language-discovery flex flex-col gap-3">
      <div><Typography.Heading level={4}>{currentLang ? 'What are we learning next?' : 'What do you want to learn?'}</Typography.Heading>
      </div>
      <input type="search" aria-label="Search languages" placeholder="Search all languages…" className="language-search" value={query} onChange={event => setQuery(event.target.value)} />
      {languages && <p className="language-results" aria-live="polite">{searching ? `${visibleCount} matching languages` : `${visibleCount} shown · ${languages.length} available`}</p>}
      {languages === null ? <div className="flex items-center gap-2 py-4 text-muted"><Spinner size="sm" /> Loading…</div> : (
        <ListBox aria-label="Languages" layout="grid" className="language-options language-picker w-full"
          disabledKeys={pending ? languages.map(language => language.code) : undefined}
          selectedKeys={currentLang ? [currentLang] : []} selectionMode="single"
          onSelectionChange={keys => {
            const next = Array.from(keys as Iterable<Key>)[0];
            if (next !== undefined) void switchTo(String(next));
          }}>
          {searching ? matches.map(language => renderLanguage(language)) : <>
            {groups.current.length > 0 && <ListBox.Section id="current-language" className="language-section language-current-section"><Header className="language-section-title">Currently learning</Header>{groups.current.map(language => renderLanguage(language))}</ListBox.Section>}
            {groups.popular.length > 0 && <ListBox.Section id="popular-languages" className="language-section">{sectionTitle('Popular to learn', groups.popular)}{groups.popular.map(language => renderLanguage(language, allBeta(groups.popular)))}</ListBox.Section>}
            {showAll && groups.remaining.length > 0 && <ListBox.Section id="more-languages" className="language-section">{sectionTitle('More languages · A–Z', groups.remaining)}{groups.remaining.map(language => renderLanguage(language, allBeta(groups.remaining)))}</ListBox.Section>}
          </>}
        </ListBox>
      )}
      {languages && languages.length > 0 && !searching && <Button variant="secondary" className="language-browse-button" onPress={() => setShowAll(value => !value)}>{showAll ? 'Back to popular languages' : `Browse all ${languages.length} languages`}</Button>}
      {!currentLang && !searching && <p className="language-results">{suggestion.source === 'country' ? 'Suggested from your approximate location.' : suggestion.source === 'browser' ? 'Suggested from your browser locale.' : 'English is a good starting point.'} You can choose any language.</p>}
      {languages && matches.length === 0 && searching && !error && <p className="language-results">No matches. Try a language name, native name, or code.</p>}
      <details className="language-picker-notes"><summary>About Beta and suggestions</summary>
        <p>Beta means not yet fully verified. Voice quality may vary. “Conversation only” languages have no independent speech grading. Flags are visual cues, not dialect selectors.</p>
        <p>Popular order follows the <a href="https://blog.duolingo.com/2025-duolingo-language-report/" target="_blank" rel="noreferrer">Duolingo language report</a>. Location is only a suggestion and never changes a saved choice. IP geolocation by <a href="https://db-ip.com/" target="_blank" rel="noreferrer">DB-IP</a>, processed locally.</p>
      </details>
      {error && languages?.length === 0 && <Button onPress={() => setLoadAttempt(n => n + 1)}>Try again</Button>}
      {error && <Typography color="muted" type="body-xs" className="text-danger" role="alert">{error}</Typography>}
    </div>
  );
}
