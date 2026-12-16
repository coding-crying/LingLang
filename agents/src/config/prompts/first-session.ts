// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
//
// Scaffolding for a learner's FIRST conversation in a language, and for how
// every session opens.
//
// Evidence (2026-11-12 / 2026-11-20): new accounts left after a median of 3-4
// minutes and 7 of 10 never came back on a second day. In the transcripts
// that went wrong, learners did not know what the product was or what it was
// for, asked how it would teach grammar, and quit after a long, generic
// opening. The arc below is priorities for the first few minutes, not a
// turn script: orient in one breath, find out why they are here, get a first
// real win early, and show them they are in charge. The visible half (how it
// works, what they can say) is a chat card, so the spoken opening stays short.
import type { ChatCard } from '../../shared/chat-cards.js';

export function buildFirstSessionArc(targetLanguage: string, nativeLanguage: string): string {
  return `## Their first conversation in ${targetLanguage}

They are just getting started with ${targetLanguage} here (this is their first conversation with you, or close to it). A welcome card on their screen shows how this works and the things they can say to steer you, so you do not need to list them. In the first few minutes, aim for these, in whatever order the conversation allows:

- Orient in one breath, in ${nativeLanguage}: you just talk together, you adapt to them as you go, and you remember the words they use for next time. Nothing more about features.
- Find out why they want ${targetLanguage}, or where they will use it. Their answer picks the first situation you practise.
- Calibrate from how they answer. Someone who answers in ${targetLanguage} is not a beginner: reply in simple ${targetLanguage}, talk with them about what they said, and keep ${nativeLanguage} for when they get stuck. Do not hand them beginner phrases or call them new.
- Someone who answers in ${nativeLanguage} gets a first win early, within their first three or four turns: one short, useful phrase for their situation, with its meaning, and an invitation to say it.
- When they try something, react to what they actually said and build one small step on it (a word to swap in, the natural reply they would hear back). Never just say "nice" and wait.
- Once, briefly, tell them they are in charge: they can ask you to slow down, switch to ${nativeLanguage}, or correct them more, any time.
- If they ask what this is, how it works, or how it will cover grammar: one honest line (you notice patterns in what they say and work on them in context, and the app keeps track of their words), and in that same reply show it: one useful phrase for their situation, with its meaning, and invite them to try it.

Do not run a questionnaire, list options, or ask them to rate their level: how they answer shows it. One learning move per turn.`;
}

/**
 * The hidden prompt that triggers the tutor's first spoken turn. Kept pure so
 * the three cases (demo visitor, first conversation, returning learner) are
 * testable without a session.
 */
export function buildOpeningInput(opts: {
  isDemoSession: boolean;
  firstSession: boolean;
  nativeLanguage: string;
  targetLanguage: string;
  greetingContext: string | null;
}): string {
  if (opts.isDemoSession) {
    return '[system: a brand-new visitor just connected, having chosen nothing — run your opening line now: say hello, ask what language they want to speak, and name the options. Keep it under 10 seconds, then stop and listen.]';
  }
  if (opts.firstSession) {
    return `[system: this learner is starting ${opts.targetLanguage} with you for the first time. In ${opts.nativeLanguage}, in at most two short sentences: greet them and say in a few words how this works (you just talk, you adapt to them and remember their words). Then ask why they want ${opts.targetLanguage} or where they will use it, and repeat that question as one very simple ${opts.targetLanguage} sentence, so they can answer in either language. No drill, list or explanation of features. Then stop and listen.]`;
  }
  const returning = opts.greetingContext?.trim()
    ? `This is a returning learner; resume the actual work from the prior-session context: ${opts.greetingContext.trim()}.`
    : 'There is no useful prior-session hint; ask what they want to work on rather than teaching a basic greeting.';
  return `[system: the user has just connected. Say hello naturally in ${opts.nativeLanguage}, but do not teach or test a basic greeting and do not ask the learner to repeat one. ${returning} Make at most one simple move about that context, then stop and listen. No target-language greeting drill, topic list, explanation, choices, or activity.]`;
}

type WelcomeCopy = {
  title: (name: string) => string;
  intro: string;
  steps: string[];
  sayLabel: string;
  say: string[];
};

/** Keyed by the learner's native (support) language. English is the fallback. */
const WELCOME: Record<string, WelcomeCopy> = {
  en: {
    title: (name) => `Learning ${name} by talking`,
    intro: 'We just talk. I adjust to you as we go and remember the words you use, so next time we pick up where you left off.',
    steps: ['Tell me why you want this language', 'Try a few real phrases with me', 'Steer me any time; I follow your lead'],
    sayLabel: 'You can always say',
    say: ['slower', 'in English', 'correct me more', 'quiz me', 'show my words'],
  },
  ru: {
    title: (name) => `${name}: учимся в разговоре`,
    intro: 'Мы просто разговариваем. Я подстраиваюсь под вас и запоминаю слова, которые вы используете, чтобы в следующий раз продолжить с того же места.',
    steps: ['Расскажите, зачем вам этот язык', 'Попробуйте со мной несколько живых фраз', 'Направляйте меня в любой момент'],
    sayLabel: 'Всегда можно сказать',
    say: ['помедленнее', 'по-русски', 'исправляй меня чаще', 'проверь меня', 'покажи мои слова'],
  },
  zh: {
    title: (name) => `${name}：边聊边学`,
    intro: '我们就是聊天。我会随时适应你，并记住你用过的词，下次从上次停下的地方继续。',
    steps: ['告诉我你为什么想学这门语言', '和我一起试几句真正用得上的话', '随时给我指方向，我跟着你走'],
    sayLabel: '你随时可以说',
    say: ['慢一点', '用中文说', '多纠正我', '考考我', '看看我的单词'],
  },
  ar: {
    title: (name) => `${name}: تعلّم بالمحادثة`,
    intro: 'نحن نتحدث فقط. أتكيّف معك أثناء الحديث وأتذكّر الكلمات التي تستخدمها، لنكمل في المرة القادمة من حيث توقفنا.',
    steps: ['أخبرني لماذا تريد هذه اللغة', 'جرّب معي بعض العبارات الحقيقية', 'وجّهني في أي وقت وسأتبعك'],
    sayLabel: 'يمكنك دائمًا أن تقول',
    say: ['أبطأ', 'بالعربية', 'صحّح لي أكثر', 'اختبرني', 'اعرض كلماتي'],
  },
  es: {
    title: (name) => `${name}: aprender hablando`,
    intro: 'Solo hablamos. Me adapto a ti sobre la marcha y recuerdo las palabras que usas, para seguir la próxima vez donde lo dejamos.',
    steps: ['Cuéntame por qué quieres este idioma', 'Prueba conmigo algunas frases reales', 'Guíame cuando quieras; te sigo'],
    sayLabel: 'Siempre puedes decir',
    say: ['más despacio', 'en español', 'corrígeme más', 'ponme a prueba', 'muéstrame mis palabras'],
  },
  pt: {
    title: (name) => `${name}: aprender conversando`,
    intro: 'A gente só conversa. Eu me adapto a você e lembro das palavras que você usa, para continuarmos de onde paramos da próxima vez.',
    steps: ['Conte por que você quer esta língua', 'Experimente comigo algumas frases de verdade', 'Me guie quando quiser; eu sigo você'],
    sayLabel: 'Você sempre pode dizer',
    say: ['mais devagar', 'em português', 'me corrija mais', 'me teste', 'mostra minhas palavras'],
  },
  fr: {
    title: (name) => `${name} : apprendre en parlant`,
    intro: "On discute, tout simplement. Je m'adapte à vous au fil de la conversation et je retiens les mots que vous utilisez, pour reprendre la prochaine fois là où on s'est arrêtés.",
    steps: ['Dites-moi pourquoi vous voulez cette langue', 'Essayez avec moi quelques vraies phrases', 'Guidez-moi quand vous voulez'],
    sayLabel: 'Vous pouvez toujours dire',
    say: ['plus lentement', 'en français', 'corrige-moi plus', 'interroge-moi', 'montre mes mots'],
  },
  de: {
    title: (name) => `${name}: lernen im Gespräch`,
    intro: 'Wir unterhalten uns einfach. Ich passe mich dir an und merke mir die Wörter, die du verwendest, damit wir nächstes Mal dort weitermachen.',
    steps: ['Erzähl mir, warum du diese Sprache lernen willst', 'Probier mit mir ein paar echte Sätze aus', 'Lenk mich jederzeit, ich folge dir'],
    sayLabel: 'Du kannst immer sagen',
    say: ['langsamer', 'auf Deutsch', 'korrigier mich mehr', 'frag mich ab', 'zeig meine Wörter'],
  },
};

/**
 * The first-session welcome card. English speakers see the English name of
 * the language; everyone else sees its own name (autonym), which reads
 * correctly in any support language without per-language grammar.
 */
export function buildWelcomeCard(nativeIso: string, targetEnglishName: string, targetAutonym: string): ChatCard {
  const base = (nativeIso || 'en').toLowerCase().split('-')[0]!;
  const copy = WELCOME[base] ?? WELCOME.en!;
  const name = base === 'en' || !WELCOME[base] ? targetEnglishName : targetAutonym || targetEnglishName;
  return { kind: 'welcome', title: copy.title(name), intro: copy.intro, steps: copy.steps, say: copy.say, sayLabel: copy.sayLabel };
}
