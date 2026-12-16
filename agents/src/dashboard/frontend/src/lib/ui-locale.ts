import { createContext, useContext } from 'react';
import { commonTranslations } from './ui-translations';
import { voiceCopy } from './ui-voice-copy';

export const english = {
  speak: 'I speak', learn: 'I want to learn', confirm: 'Confirm',
  nativeTitle: 'Which language do you understand best?', targetTitle: 'What would you like to learn?', confirmTitle: 'Your languages, your journey',
  nativeHelp: 'Choose your native or support language. Your tutor can explain things in this language.',
  targetHelp: 'Choose a learning language. Your support language stays the same.',
  search: 'Search languages', noResults: 'No languages found. Try an English or native name.',
  betaHelp: 'Beta learning languages are not fully verified yet.', next: 'Continue', back: 'Back',
  username: 'Username', email: 'Email', password: 'Password', confirmPassword: 'Confirm password',
  create: 'Create account', creating: 'Creating account…', signIn: 'Already have an account? Sign in',
  mismatch: 'Passwords do not match', connectionError: 'Could not connect. Check your connection and try again.',
  voice: 'Voice', library: 'Library', profile: 'Profile', debug: 'Debug', learning: 'Learning',
  change: 'Change languages', save: 'Save languages', cancel: 'Cancel',
  light: 'Switch to light mode', dark: 'Switch to dark mode', skip: 'Skip to content',
  welcome: 'Start with a conversation.', optional: 'Your learning background is optional.', background: 'Add learning background', notNow: 'Not now',
} as const;
export type Messages = { [K in keyof typeof english]: string };
export const dictionaries: Record<string, Messages> = {
  en: english,
  ...commonTranslations,
  ru: {
    speak: 'Я говорю', learn: 'Я хочу изучать', confirm: 'Подтверждение', nativeTitle: 'Какой язык вы понимаете лучше всего?', targetTitle: 'Какой язык вы хотите изучать?', confirmTitle: 'Ваши языки, ваш путь',
    nativeHelp: 'Выберите родной язык или язык поддержки. Преподаватель сможет объяснять на этом языке.', targetHelp: 'Выберите язык для изучения. Язык поддержки останется прежним.', search: 'Поиск языков', noResults: 'Языки не найдены. Введите английское или родное название.', betaHelp: 'Языки с пометкой Beta ещё не полностью проверены.', next: 'Продолжить', back: 'Назад',
    username: 'Имя пользователя', email: 'Электронная почта', password: 'Пароль', confirmPassword: 'Повторите пароль', create: 'Создать аккаунт', creating: 'Создаём аккаунт…', signIn: 'Уже есть аккаунт? Войти', mismatch: 'Пароли не совпадают', connectionError: 'Не удалось подключиться. Проверьте соединение и повторите попытку.',
    voice: 'Разговор', library: 'Библиотека', profile: 'Профиль', debug: 'Отладка', learning: 'Изучаю', change: 'Изменить языки', save: 'Сохранить языки', cancel: 'Отмена', light: 'Включить светлую тему', dark: 'Включить тёмную тему', skip: 'Перейти к содержимому', welcome: 'Начните с разговора.', optional: 'Рассказывать об опыте изучения необязательно.', background: 'Добавить опыт изучения', notNow: 'Не сейчас',
  },
};
/** UI coverage is separate from catalogue/voice support. Never change the saved pair for a fallback. */
export function localeFor(native?: string | null) {
  const covered = !!native && Object.hasOwn(dictionaries, native);
  const code = covered ? native : 'en';
  return { code, dir: (code === 'ar' ? 'rtl' : 'ltr') as 'rtl' | 'ltr', messages: { ...dictionaries[code], ...voiceCopy[code] }, fallback: !!native && !covered };
}
export const LocaleContext = createContext(localeFor('en'));
export const useLocale = () => useContext(LocaleContext);
