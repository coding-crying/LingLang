import { independentSpeechSupported, LANGUAGE_CATALOG } from '../../../../config/language-catalog';

/** Capability disclosure only: never changes language selection or call routing. */
export function SpeechSupportNotice({ language }: { language: string }) {
  if (!language || independentSpeechSupported(language)) return null;
  return (
    <p className="speech-support-notice" role="note" aria-label="Speech learning support">
      {LANGUAGE_CATALOG[language]?.name ?? language}: best-effort conversation only.
      {' '}Independent speech grading is unavailable.
    </p>
  );
}
