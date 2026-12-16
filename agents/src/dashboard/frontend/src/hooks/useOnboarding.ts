// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react';
import { LANGUAGE_CATALOG, isBetaLanguage } from '../../../../config/language-catalog';
import { apiFetch } from '../lib/api';

// Display names for languages actually implemented in
// agents/src/config/languages.ts — LanguageSheet is the selectable list
// and sources its options live from /api/languages/voices (the backend's
// own config), but this map is still used here and in VoiceTab for a
// short display label. Keep this in sync with languages.ts: listing a
// language here that the backend doesn't support isn't itself harmful
// (it's a fallback label, not a picker source) but was previously the
// picker's own source and caused a silent connect-time crash for
// unsupported codes — see LanguageSheet.tsx's comment.
export const LANGUAGE_NAMES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(LANGUAGE_CATALOG).map(([code, lang]) => [code, lang.name])),
  en: 'English',
  ru: 'Russian',
  es: 'Spanish',
  fr: 'French',
  pt: 'Portuguese',
  ar: 'Arabic',
  zh: 'Chinese',
  it: 'Italian',
  de: 'German',
  nl: 'Dutch',
};

export interface ConfirmedLanguages { userId: string; nativeLanguage: string; targetLanguage: string }

export interface OnboardingResult {
  checked: boolean;
  needsOnboarding: boolean;
  userId: string;
  targetLang: string | null;
  nativeLang: string | null;
  languageName: string | null;
  languageBeta: boolean;
  error: string;
  refresh: (expected?: ConfirmedLanguages) => Promise<boolean>;
}

export function useOnboarding(): OnboardingResult {
  const [checked, setChecked] = useState(false);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [userId, setUserId] = useState('');
  const [targetLang, setTargetLang] = useState<string | null>(null);
  const [nativeLang, setNativeLang] = useState<string | null>(null);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (expected?: ConfirmedLanguages) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const signal = controller.signal;
    setError('');
    try {
      const response = await apiFetch('/api/me', { signal });
      if (!response.ok) throw new Error('Could not load your account. Please retry.');
      const { user } = await response.json();
      if (signal.aborted) return false;
      if (expected && (user?.id !== expected.userId || user?.nativeLanguage !== expected.nativeLanguage || user?.targetLanguage !== expected.targetLanguage))
        throw new Error('Could not reload your saved languages. Please retry.');
      const uid = user?.id ?? '';
      const lang = typeof user?.targetLanguage === 'string' ? user.targetLanguage : null;
      const publishProfile = () => {
        setUserId(uid);
        setTargetLang(lang);
        setNativeLang(typeof user?.nativeLanguage === 'string' ? user.nativeLanguage : null);
        setChecked(true);
      };
      // Only the authoritative profile confirms a language save. Optional
      // learning background must not keep that save (or conversation) pending.
      publishProfile();
      setNeedsOnboarding(true);
      if (uid && lang) {
        void (async () => {
          try {
            const result = await apiFetch(
              `/api/users/${encodeURIComponent(uid)}/onboarding/${encodeURIComponent(lang)}`,
              { signal },
            );
            if (!result.ok) throw new Error('Learning background is unavailable. You can still talk.');
            const onboarding = await result.json();
            if (!signal.aborted) setNeedsOnboarding(!onboarding.isComplete);
          } catch (reason) {
            // A successor refresh or unmount retires both success and failure.
            if (!signal.aborted)
              setError(reason instanceof Error ? reason.message : 'Learning background is unavailable. You can still talk.');
          }
        })();
      }
      return !signal.aborted;
    } catch (reason) {
      if (!signal.aborted)
        setError(
          reason instanceof Error ? reason.message : 'Could not load your account. Please retry.',
        );
      return false;
    } finally {
      if (!signal.aborted) setChecked(true);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  return {
    checked,
    needsOnboarding,
    userId,
    targetLang,
    nativeLang,
    error,
    languageName: targetLang ? (LANGUAGE_NAMES[targetLang] ?? targetLang) : null,
    languageBeta: targetLang ? isBetaLanguage(targetLang) : false,
    refresh: load,
  };
}
