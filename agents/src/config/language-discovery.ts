// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
// SPDX-License-Identifier: Apache-2.0

// A flag is a recognition cue, not a promise of a regional dialect. Neutral cue
// for languages without a straightforward country association.
const FLAG_COUNTRIES = new Map(Object.entries({
  en: 'GB', es: 'ES', fr: 'FR', ja: 'JP', de: 'DE', ko: 'KR', it: 'IT', zh: 'CN', pt: 'PT', hi: 'IN',
  ru: 'RU', ar: 'SA', nl: 'NL', tr: 'TR', sv: 'SE', no: 'NO', nb: 'NO', nn: 'NO', da: 'DK', fi: 'FI',
  pl: 'PL', el: 'GR', uk: 'UA', cs: 'CZ', ro: 'RO', hu: 'HU', vi: 'VN', th: 'TH', id: 'ID', ms: 'MY',
  fil: 'PH', tl: 'PH', yue: 'HK', he: 'IL', fa: 'IR', ur: 'PK', bn: 'BD', ta: 'IN', te: 'IN',
  sw: 'TZ', af: 'ZA', zu: 'ZA', xh: 'ZA', am: 'ET', km: 'KH', lo: 'LA', my: 'MM', ne: 'NP',
  si: 'LK', mn: 'MN', ka: 'GE', hy: 'AM', az: 'AZ', kk: 'KZ', uz: 'UZ', ky: 'KG', tg: 'TJ',
  sk: 'SK', sl: 'SI', hr: 'HR', sr: 'RS', bs: 'BA', bg: 'BG', mk: 'MK', sq: 'AL', lt: 'LT',
  lv: 'LV', et: 'EE', is: 'IS', ga: 'IE', cy: 'GB', gd: 'GB', mt: 'MT', ca: 'ES', eu: 'ES', gl: 'ES',
  be: 'BY', tk: 'TM', ps: 'AF', dv: 'MV', mg: 'MG', yo: 'NG', ig: 'NG', ha: 'NG', so: 'SO',
  rw: 'RW', rn: 'BI', ny: 'MW', sn: 'ZW', st: 'LS', ht: 'HT', qu: 'PE', gn: 'PY', mi: 'NZ',
  sm: 'WS', to: 'TO', fj: 'FJ', kl: 'GL', gu: 'IN', mr: 'IN', kn: 'IN', ml: 'IN', pa: 'IN', or: 'IN',
}));
export function languageFlag(code: string): string {
  const country = FLAG_COUNTRIES.get(code);
  return country ? [...country].map(letter => String.fromCodePoint(0x1f1e6 + letter.charCodeAt(0) - 65)).join('') : '🌐';
}
export function searchLanguages<T extends DiscoverableLanguage>(languages: readonly T[], query: string): T[] {
  const normalize = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en').trim();
  const needle = normalize(query);
  const exact = languages.find(language => normalize(language.code) === needle);
  if (exact) return [exact];
  return languages.filter(language => normalize(`${language.name} ${language.nativeName} ${language.code}`).includes(needle));
}
export interface LanguageSuggestion { language: 'en' | 'es'; source: 'country' | 'browser' | 'default' }
export function suggestLearningLanguage(context: { country?: string | null; acceptLanguage?: string | null }): LanguageSuggestion {
  // Country is deliberately only used for a weak learning-language suggestion,
  // never proficiency, native language, or an existing saved preference.
  const country = context.country?.toUpperCase();
  if (country && /^[A-Z]{2}$/.test(country) && !['XX', 'ZZ', 'EU', 'AP', 'A1', 'A2', 'O1'].includes(country)) {
    return { language: country === 'US' ? 'es' : 'en', source: 'country' };
  }
  const preferred = (context.acceptLanguage ?? '').split(',').map((part, order) => {
    const [tag = '', quality] = part.trim().split(';');
    const weight = quality ? Number(quality.trim().replace(/^q=/, '')) : 1;
    return { tag: tag.trim(), weight, order };
  }).filter(item => /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(item.tag) && item.weight > 0 && item.weight <= 1)
    .sort((a, b) => b.weight - a.weight || a.order - b.order)[0];
  if (preferred) return { language: preferred.tag.toLowerCase() === 'en-us' ? 'es' : 'en', source: 'browser' };
  return { language: 'en', source: 'default' };
}

// Global learner ranking, not LingLang usage or a claim about speaker populations.
// https://blog.duolingo.com/2025-duolingo-language-report/
export const POPULAR_LANGUAGE_ORDER = ['en', 'es', 'fr', 'ja', 'de', 'ko', 'it', 'zh', 'pt', 'hi'] as const;
export interface DiscoverableLanguage { code: string; name: string; nativeName: string }
export interface DiscoveryOptions { currentLanguage?: string | null; suggestedLanguage?: string | null }
export function discoverLanguages<T extends DiscoverableLanguage>(languages: readonly T[], options: DiscoveryOptions = {}) {
  const rank = (code: string) => { const index = (POPULAR_LANGUAGE_ORDER as readonly string[]).indexOf(code); return index < 0 ? Infinity : index; };
  const sorted = [...languages].sort((a, b) => rank(a.code) - rank(b.code) || a.name.localeCompare(b.name, 'en') || a.code.localeCompare(b.code));
  const current = sorted.filter(language => language.code === options.currentLanguage);
  let popular = sorted.filter(language => Number.isFinite(rank(language.code)) && language.code !== options.currentLanguage);
  if (!options.currentLanguage && options.suggestedLanguage) {
    popular = popular.sort((a, b) => Number(b.code === options.suggestedLanguage) - Number(a.code === options.suggestedLanguage));
  }
  const shown = new Set([...current, ...popular].map(language => language.code));
  const remaining = sorted.filter(language => !shown.has(language.code));
  return { current, popular, remaining, all: [...current, ...popular, ...remaining] };
}
