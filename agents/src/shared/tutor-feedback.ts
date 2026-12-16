// Shared, framework-free survey contract. No mastery/ability scores.
export const FEEDBACK_CHOICES = {
  positivity: [
    ['understated', 'Low-key'],
    ['balanced', 'Balanced'],
    ['encouraging', 'More encouraging'],
  ],
  correctionStyle: [
    ['immediate', 'Direct'],
    ['gentle', 'Gentle but clear'],
    ['end-of-turn', 'Let me finish'],
    ['ignore', 'Model, don’t correct'],
  ],
  responseLength: [
    ['brief', 'Shorter'],
    ['balanced', 'Balanced'],
    ['detailed', 'More explanation'],
  ],
} as const;
export type TuningKey = keyof typeof FEEDBACK_CHOICES;
export type FeedbackKey = TuningKey | 'feedbackGuidance';
export type FeedbackInput = {
  preferences: Partial<Record<FeedbackKey, string | null>>;
  reset: FeedbackKey[];
  usefulness?: number;
};
export type Tuning = {
  value: string | null;
  source: 'explicit' | 'inferred' | 'default';
  scope: string | null;
};
export type FeedbackSnapshot = {
  language: string;
  tuning: Record<FeedbackKey, Tuning>;
  review: { usefulness: number; at: string } | null;
};
export type FeedbackRow = {
  languageCode: string;
  explicitPreferences: Record<string, unknown> | null;
  inferredPreferences: Record<string, unknown> | null;
};
const keys: FeedbackKey[] = ['positivity', 'correctionStyle', 'responseLength', 'feedbackGuidance'];
export function validateFeedback(raw: unknown): FeedbackInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid feedback');
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some((k) => !['preferences', 'reset', 'usefulness'].includes(k)))
    throw Error('Unknown feedback field');
  const preferences = input.preferences ?? {};
  if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences))
    throw Error('Invalid preferences');
  for (const [key, value] of Object.entries(preferences)) {
    if (!keys.includes(key as FeedbackKey)) throw Error('Unknown preference');
    if (value === null) continue;
    if (typeof value !== 'string') throw Error('Invalid preference value');
    if (key === 'feedbackGuidance') {
      if (value.length > 600) throw Error('Feedback must be 600 characters or less');
    } else if (
      !(FEEDBACK_CHOICES[key as TuningKey] as readonly (readonly string[])[]).some(
        (v) => v[0] === value,
      )
    )
      throw Error('Invalid preference value');
  }
  const reset = input.reset ?? [];
  if (
    !Array.isArray(reset) ||
    reset.length > keys.length ||
    reset.some((k) => !keys.includes(k) || Object.hasOwn(preferences, k))
  )
    throw Error('Invalid preference reset');
  if (
    input.usefulness !== undefined &&
    (!Number.isInteger(input.usefulness) ||
      Number(input.usefulness) < 1 ||
      Number(input.usefulness) > 5)
  )
    throw Error('Usefulness must be 1 to 5');
  if (!Object.keys(preferences).length && !reset.length && input.usefulness === undefined)
    throw Error('Choose a tweak or leave a rating');
  return {
    preferences: preferences as FeedbackInput['preferences'],
    reset,
    ...(input.usefulness !== undefined ? { usefulness: Number(input.usefulness) } : {}),
  };
}
export function feedbackSnapshot(rows: FeedbackRow[], language: string): FeedbackSnapshot {
  const local = rows.find((r) => r.languageCode === language);
  const global = rows.find((r) => r.languageCode === 'all');
  const layers = [
    { data: local?.explicitPreferences, source: 'explicit', scope: language },
    { data: global?.explicitPreferences, source: 'explicit', scope: 'all' },
    { data: local?.inferredPreferences, source: 'inferred', scope: language },
    { data: global?.inferredPreferences, source: 'inferred', scope: 'all' },
  ] as const;
  const tuning = Object.fromEntries(
    keys.map((key) => {
      const layer = layers.find((l) => l.data && Object.hasOwn(l.data, key));
      return [
        key,
        {
          value: typeof layer?.data?.[key] === 'string' ? layer.data[key] : null,
          source: layer?.source ?? 'default',
          scope: layer?.scope ?? null,
        },
      ];
    }),
  ) as Record<FeedbackKey, Tuning>;
  const review = local?.explicitPreferences?.feedbackReview as FeedbackSnapshot['review'];
  return {
    language,
    tuning,
    review:
      review &&
      Number.isInteger(review.usefulness) &&
      review.usefulness >= 1 &&
      review.usefulness <= 5 &&
      typeof review.at === 'string'
        ? { usefulness: review.usefulness, at: review.at }
        : null,
  };
}
