import { db } from '../db/index.js';

/**
 * Planner input must be read-only and pinned to the request's language.
 * ContextManager.updateGoals mutates before a final exists and resolves the
 * language from mutable account state. Do not call it from an async planner.
 * Goal maintenance needs its own scoped write protocol; this only formats
 * existing active goals, preserving the existing goal message wording.
 */
export async function readPlannerGoalContext(
  userId: string,
  language: string,
  isCurrent: () => boolean,
): Promise<string | null> {
  if (!isCurrent()) return null;
  const goals = await db.query.activeGoals.findMany({
    where: (goals, { and, eq }) => and(
      eq(goals.userId, userId), eq(goals.languageCode, language), eq(goals.status, 'active'),
    ),
    orderBy: (goals, { asc }) => [asc(goals.priority)],
  });
  if (!isCurrent()) return null;
  const messages: string[] = [];
  for (const goal of goals) {
    const lexeme = await db.query.lexemes.findFirst({
      where: (lexemes, { and, eq }) => and(eq(lexemes.id, goal.targetId), eq(lexemes.language, language)),
    });
    if (!isCurrent()) return null;
    if (!lexeme) continue;
    if (goal.type === 'remediation') {
      const grammarStr = goal.grammarContext ? ` The grammar rule: ${goal.grammarContext}.` : '';
      messages.push(`STRUGGLING: "${lexeme.lemma}" (${lexeme.translation}) — the learner keeps making errors with this word.${grammarStr} Weave practice into the conversation naturally, don't drill it explicitly.`);
    } else if (goal.type === 'vocab') {
      messages.push(`NEW WORD: "${lexeme.lemma}" (${lexeme.translation}) — introduce it when the conversation naturally touches on the topic. Don't force it.`);
    }
  }
  return messages.length ? messages.join('\n') : null;
}
