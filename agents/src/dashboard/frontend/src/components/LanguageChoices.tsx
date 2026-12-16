import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { LANGUAGE_CATALOG, isBetaLanguage } from '../../../../config/language-catalog';
import './language-choices.css';
import { localeFor } from '../lib/ui-locale';

const languages = Object.entries(LANGUAGE_CATALOG).sort((a, b) => a[1].name.localeCompare(b[1].name));
export const languageLabel = (code?: string | null) => code ? (LANGUAGE_CATALOG[code]?.name ?? code) : 'Not selected';

/** One independent choice at a time. No implicit native or target defaults. */
export default function LanguageChoices({ nativeLanguage = '', targetLanguage = '', disabled = false, children, onReadyChange, onNativeChange }: {
  nativeLanguage?: string;
  targetLanguage?: string;
  disabled?: boolean;
  children?: ReactNode;
  onReadyChange?: (ready: boolean) => void;
  onNativeChange?: (native: string) => void;
}) {
  const id = useId();
  const [native, setNative] = useState(nativeLanguage);
  const locale = localeFor(native);
  const t = locale.messages;
  const [target, setTarget] = useState(targetLanguage);
  const [step, setStep] = useState(0);
  const [queries, setQueries] = useState(['', '']);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { onReadyChange?.(step === 2 && !!native && !!target && native !== target); }, [step, native, target, onReadyChange]);
  const move = (next: number) => { setStep(next); requestAnimationFrame(() => heading.current?.focus()); };
  const query = queries[step] ?? '';
  // The language you speak is never offered as the one you learn.
  const found = languages.filter(([code, lang]) => !(step === 1 && code === native) && `${code} ${lang.name} ${lang.nativeName}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return (
    <fieldset className="language-journey" disabled={disabled} lang={locale.code} dir={locale.dir}>
      <input type="hidden" name="nativeLanguage" value={native} />
      <input type="hidden" name="targetLanguage" value={target} />
      {locale.fallback && <p className="journey-help" role="status" lang="en" dir="ltr">English interface fallback — UI translation is not available for {languageLabel(native)} yet. Your language choices are unchanged.</p>}
      <ol className="journey-progress" aria-label="Language setup">
        {[t.speak, t.learn, t.confirm].map((label, i) => <li key={label} aria-current={step === i ? 'step' : undefined}><span>{i + 1}</span>{label}</li>)}
      </ol>
      <h2 ref={heading} tabIndex={-1}>{[t.nativeTitle, t.targetTitle, t.confirmTitle][step]}</h2>
      {step < 2 ? <>
        <p className="journey-help">{step === 0 ? t.nativeHelp : t.targetHelp}</p>
        <label htmlFor={`${id}-search`}>{t.search}</label>
        <input id={`${id}-search`} data-language-search type="search" value={query} onChange={e => setQueries(old => old.map((q, i) => i === step ? e.target.value : q))} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} placeholder="English / 日本語 / …" />
        <div className="journey-options" role="group" aria-label={step === 0 ? t.speak : t.learn}>
          {found.map(([code, language]) => <button type="button" className="journey-option" key={code} data-language-code={code} aria-pressed={(step === 0 ? native : target) === code} onClick={() => step === 0 ? (setNative(code), onNativeChange?.(code), code === target && setTarget('')) : setTarget(code)}>
            <span><b dir="auto">{language.nativeName}</b><small>{language.name}</small></span>
            <span className="journey-option-end">{step === 1 && isBetaLanguage(code) && <small>Beta</small>}<span aria-hidden="true">{(step === 0 ? native : target) === code ? '✓' : '+'}</span></span>
          </button>)}
          {found.length === 0 && <p role="status">{t.noResults}</p>}
        </div>
        {step === 1 && <small className="journey-help">{t.betaHelp}</small>}
      </> : <dl className="journey-pair"><div><dt>{t.speak}</dt><dd>{languageLabel(native)}</dd></div><div><dt>{t.learn}</dt><dd>{languageLabel(target)}</dd></div></dl>}
      <div className="journey-actions">
        {step > 0 && <button type="button" className="journey-back" onClick={() => move(step - 1)}>{t.back}</button>}
        {step < 2 && <button type="button" className="journey-continue" disabled={!(step === 0 ? native : target) || disabled} onClick={() => move(step + 1)}>{t.next}</button>}
      </div>
      <div hidden={step !== 2}>{children}</div>
    </fieldset>
  );
}
