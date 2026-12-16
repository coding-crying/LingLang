/**
 * Production DrainProcessor: hands a Pipecat learner turn to runProcessor()
 * exactly the way the LiveKit tutor hands it a realtime text turn.
 *
 * - Text branch: the turn already holds real words, so it is the
 *   knownTranscript and no audio is attached (realtime-transcript rule).
 * - Lexical ceiling from the transcript (lexicalCeiling), never from timing.
 * - Session-frozen language identity (the event row's language), user's
 *   native language from the users row.
 * - Endpoint: the learner's BYO/deployment LLM unless realtime is enabled,
 *   else resolveAnalysisEndpoint('PROCESSOR') — the same precedence as
 *   tutor-event-driven.ts. With LINGLANG_PROVIDER_POLICY=deployment this is
 *   the single LINGLANG_LLM_* endpoint, so Home never reaches a cloud model.
 */
import type { DrainProcessor } from './pipecat-event-drain.js';

export function createRunProcessorAdapter(): DrainProcessor {
  return async (turn) => {
    const [
      { db },
      { users },
      { eq },
      languages,
      { runProcessor },
      { lexicalCeiling },
      { resolveProviders },
      { resolveAnalysisEndpoint },
      { getOnboardingState },
    ] = await Promise.all([
      import('../db/index.js'),
      import('../db/schema.js'),
      import('drizzle-orm'),
      import('../config/languages.js'),
      import('../tools/supervisor-functions.js'),
      import('./lexical-grounding.js'),
      import('./provider-config.js'),
      import('../llm/analysis-endpoint.js'),
      import('./onboarding.js'),
    ]);
    const user = await db.query.users.findFirst({ where: eq(users.id, turn.userId) });
    if (!user) throw Error('learner no longer exists');
    const config = languages.resolveLanguageConfig(turn.language);
    if (!config) throw Error(`unsupported language ${turn.language}`);
    const nativeIso = user.nativeLanguage || 'en';

    const byo = await resolveProviders(turn.userId);
    const endpoint =
      !byo?.realtimeEnabled && byo?.llm?.baseUrl
        ? { url: byo.llm.baseUrl, model: byo.llm.model || 'gpt-4o-mini', key: byo.llm.apiKey || '' }
        : await resolveAnalysisEndpoint('PROCESSOR', { allowCloud: true });

    const onboarding = await getOnboardingState(turn.userId, turn.language).catch(() => null);
    const recentHistory = [
      ...(turn.tutorContext ? [`Tutor: ${turn.tutorContext}`] : []),
      `User: ${turn.text}`,
    ].join('\n');

    const result = await runProcessor(turn.userId, turn.text, recentHistory, {
      useGemini: false,
      llmUrl: endpoint.url,
      llmModel: endpoint.model,
      llmKey: endpoint.key,
      recentHistory,
      knownTranscript: turn.text,
      maxLexemes: lexicalCeiling(turn.text, turn.language),
      tutorRecentText: turn.tutorContext ?? undefined,
      provenance: onboarding?.isComplete ? 'conversation' : 'probe',
      targetIso: turn.language,
      targetLanguage: config.name,
      nativeIso,
      nativeLanguage: languages.nativeLanguageName(nativeIso),
    });
    return {
      analyzed: result.analysis !== null,
      srsUpdates: result.srsUpdates.length,
      partialWrite: result.errors.some((e) => e.startsWith('SRS update failed')),
      errors: result.errors,
    };
  };
}
