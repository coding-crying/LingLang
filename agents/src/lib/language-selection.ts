import { isTeachableLanguage } from '../config/languages.js';

export function isSupportedTargetLanguage(value: unknown): value is string {
  return typeof value === 'string' && isTeachableLanguage(value);
}

export const SAME_LANGUAGE_PAIR_ERROR =
  'The language you are learning must be different from the language you speak. Choose another language to learn.';

/** A pair with nothing to teach (target === native) is never a valid lesson. */
export function isSameLanguagePair(targetLanguage: unknown, nativeLanguage: unknown): boolean {
  return (
    typeof targetLanguage === 'string' &&
    targetLanguage.length > 0 &&
    targetLanguage === nativeLanguage
  );
}
