/**
 * Tutor-reply vocabulary measurement, measure-only (no rewrite loop).
 *
 * 2026-11-21 (frontier driver): replaced the OOV lint with known-word
 * coverage of the tutor's TARGET-LANGUAGE tokens (lib/target-coverage.ts).
 * The old lint scored every token of a Latin-script reply, so English
 * counted as out-of-vocabulary and every pt reply read 0.78-1.00 OOV.
 *
 * The known set is the learner's production-graded words (state >= 2,
 * reps > 0), the same evidence the connect-time known-words line uses, but
 * uncapped. The target lexicon (every lemma the app has for the language)
 * helps the token classifier recognise conjugated forms.
 */
import { db } from '../db/index.js';
import { userVocabulary, lexemes } from '../db/schema.js';
import { eq, and, gte, gt } from 'drizzle-orm';
import { loadWordLists, scoreTargetCoverage, type CoverageResult } from './target-coverage.js';

const TTL_MS = 60_000;
const sets = new Map<string, { at: number; value: Promise<{ known: Set<string>; lexicon: Set<string> }> }>();

function readSets(userId: string, lang: string) {
  const key = `${userId}:${lang}`;
  const hit = sets.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = (async () => {
    const [knownRows, lexiconRows] = await Promise.all([
      db.select({ lemma: lexemes.lemma })
        .from(userVocabulary)
        .innerJoin(lexemes, eq(userVocabulary.lexemeId, lexemes.id))
        .where(and(
          eq(userVocabulary.userId, userId),
          eq(lexemes.language, lang),
          gte(userVocabulary.state, 2),
          gt(userVocabulary.reps, 0),
        )),
      db.select({ lemma: lexemes.lemma }).from(lexemes).where(eq(lexemes.language, lang)),
    ]);
    return {
      known: new Set(knownRows.map((r) => r.lemma.toLowerCase())),
      lexicon: new Set(lexiconRows.map((r) => r.lemma.toLowerCase())),
    };
  })();
  sets.set(key, { at: Date.now(), value });
  value.catch(() => sets.delete(key));
  return value;
}

/**
 * Fire-and-forget from the caller; never blocks the reply pipeline.
 * Returns null when the reply has no target-language speech.
 */
export async function measureReplyCoverage(
  userId: string,
  languageCode: string,
  replyText: string,
): Promise<CoverageResult | null> {
  const [{ known, lexicon }, lists] = await Promise.all([readSets(userId, languageCode), loadWordLists(languageCode)]);
  const result = scoreTargetCoverage(replyText, languageCode, known, lists, lexicon);
  return result.targetTokens + result.nativeTokens > 0 ? result : null;
}
