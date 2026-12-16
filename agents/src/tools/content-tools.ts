/**
 * Voice tools for content provenance — see
 * docs/superpowers/specs/2026-08-08-content-provenance-design.md §5.
 *
 * A learner can optionally describe prior study for manual placement.
 * Course research can satisfy intake separately. A form asking four
 * questions is a chore. A tutor asking "how far did you get with it?" is
 * just a tutor talking — and it gets better answers, because "I think I
 * stopped somewhere around chapter nine, ages ago, and honestly I skimmed
 * most of it" is a sentence people say out loud and would never type into
 * three dropdowns.
 *
 * So the conversation is a first-class input path for the profile, not a
 * fallback. Both tools here go through the same applyProfileAnswers as the
 * HTTP route (lib/content-reconcile.ts) — one definition of what
 * "complete" means, one reconciliation trigger, no drift between what the
 * learner said out loud and what the library page thinks they said.
 *
 * The parsing is deliberately lenient: record_content_answer takes the
 * learner's words verbatim and lets normalizeSpokenAnswers extract
 * whatever they actually addressed. The tutor is not asked to structure
 * the answer, because making a conversational model fill a schema mid-turn
 * is how you get invented values.
 */

import { and, desc, eq, inArray } from 'drizzle-orm';
import * as z from 'zod';
import { llm } from '@livekit/agents';
import { db } from '../db/index.js';
import { contentSources, userSourceProfiles, contentChunks } from '../db/schema.js';
import {
  evaluateProfile,
  groupContentSections,
  type ContentSection,
  normalizeSpokenAnswers,
  modelSectionPage,
  MODEL_SECTION_TITLE_LIMIT,
  questionsFor,
  type ContentIntent,
  type ContentKind,
  type ProfileAnswers,
} from '../lib/content-profile.js';
import { applyProfileAnswers } from '../lib/content-reconcile.js';
import { getMaterialResearchIntake, materialReadiness } from '../lib/material-readiness.js';

export interface PendingProfileItem {
  sourceId: string;
  title: string;
  kind: string;
  /** Chunks the source was split into — context for "how far did you get". */
  chunkCount: number;
  sections: ContentSection[];
  /** The single next question, phrased the way a tutor would say it. */
  ask: string;
  questionId: string;
  remaining: number;
}

type ContentToolOptions = {
  ctx?: { userData?: { userId?: string; targetLanguage?: string } };
};

function contentScope(opts: ContentToolOptions) {
  const scope = opts.ctx?.userData;
  if (!scope?.userId || !scope.targetLanguage) return null;
  const { userId, targetLanguage } = scope;
  return {
    userId,
    language: targetLanguage,
    // Language switches replace userData, so even es -> pt -> es invalidates
    // a tool invocation that was waiting on a lookup or spoken-answer parser.
    isCurrent: () =>
      opts.ctx?.userData === scope &&
      scope.userId === userId &&
      scope.targetLanguage === targetLanguage,
  };
}

/**
 * Sources this learner has added but not yet described.
 *
 * Only 'ready' sources: asking "how far did you get in it?" about a PDF
 * that is still being chunked invites an answer we can't act on, and the
 * chunk count the learner's answer gets measured against doesn't exist yet.
 */
export async function listPendingProfilesQuery(
  userId: string,
  language?: string,
): Promise<PendingProfileItem[]> {
  const profiles = await db.query.userSourceProfiles.findMany({
    where: and(eq(userSourceProfiles.userId, userId), eq(userSourceProfiles.status, 'needed')),
    orderBy: [desc(userSourceProfiles.createdAt)],
  });
  if (profiles.length === 0) return [];

  const sources = await db.query.contentSources.findMany({
    where: inArray(contentSources.id, profiles.map((p) => p.sourceId)),
  });
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const researchIntake = await getMaterialResearchIntake(userId, sources.map((s) => s.id));

  const items: PendingProfileItem[] = [];
  for (const profile of profiles) {
    const source = sourceById.get(profile.sourceId);
    if (!source || source.status !== 'ready') continue;
    if (source.ownerId && source.ownerId !== userId) continue;
    if (language && source.language !== language) continue;
    if (!materialReadiness(profile.status, researchIntake.get(source.id)).needsProfile) continue;

    const answers = (profile.answers ?? {}) as ProfileAnswers;
    const evaluation = evaluateProfile(source.kind as ContentKind, answers);
    if (!evaluation.next) continue;

    const chunkRows = await db.select({
      id: contentChunks.id,
      ord: contentChunks.ord,
      title: contentChunks.title,
      parentTitle: contentChunks.parentTitle,
    })
      .from(contentChunks)
      .where(eq(contentChunks.sourceId, source.id));

    items.push({
      sourceId: source.id,
      title: source.title,
      kind: source.kind,
      chunkCount: chunkRows.length,
      sections: groupContentSections(chunkRows),
      ask: evaluation.next.spoken,
      questionId: evaluation.next.id,
      remaining: evaluation.missing.length,
    });
  }
  return items;
}

export const listContentNeedingInfoTool = llm.tool({
  name: 'list_content_needing_info',
  description:
    "Check for optional learning details about the learner's study material. Each item comes back with ONE question phrased for speech. Ask only at a natural opening, one question at a time, and drop it if the learner isn't interested. Ready material can be used without these answers. Confirmed course research already satisfies this intake. If this returns nothing, say nothing about it and carry on with the conversation.",
  parameters: z.object({
    offset: z.number().int().min(0).optional().describe('Next source-page offset from a partial response'),
    sourceId: z.string().optional().describe('Limit lookup to this pending material'),
    sectionOffset: z.number().int().min(0).optional().describe('Next section-page offset for this source and query'),
    sectionQuery: z.string().max(160).optional().describe('Search the actual full headings by title text; never guess chapter numbers'),
  }),
  execute: async (
    args: { offset?: number; sourceId?: string; sectionOffset?: number; sectionQuery?: string },
    opts: ContentToolOptions,
  ) => {
    const scope = contentScope(opts);
    if (!scope) return { pending: [] };
    const allPending = await listPendingProfilesQuery(scope.userId, scope.language);
    if (!scope.isCurrent()) return { pending: [] };
    const candidates = args.sourceId
      ? allPending.filter((item) => item.sourceId === args.sourceId)
      : allPending;
    const offset = Math.min(candidates.length, Math.max(0, Math.floor(args.offset ?? 0)));
    const pending = [];
    let characters = 0;
    let cursor = offset;
    while (cursor < candidates.length && pending.length < 3) {
      const item = candidates[cursor]!;
      const { sections, ...sectionPage } = modelSectionPage(item.sections, {
        offset: args.sectionOffset,
        query: args.sectionQuery,
      });
      const preview = {
        sourceId: item.sourceId,
        title: item.title.slice(0, MODEL_SECTION_TITLE_LIMIT),
        titleTruncated: item.title.length > MODEL_SECTION_TITLE_LIMIT,
        kind: item.kind,
        sections,
        sectionPage,
        chunkCount: item.chunkCount,
        ask: item.ask,
        questionsRemaining: item.remaining,
      };
      const size = JSON.stringify(preview).length + 1;
      // Reserve envelope space too: aggregate tool JSON stays below 12,000.
      if (characters + size > 11000) break;
      pending.push(preview);
      characters += size;
      cursor++;
    }
    return {
      count: allPending.length,
      matching: candidates.length,
      offset,
      nextOffset: cursor < candidates.length ? cursor : null,
      incomplete: offset > 0 || cursor < candidates.length || candidates.length < allPending.length,
      note: 'Source pages contain at most three items. Use offset=nextOffset for more sources. Section pages can be partial; use sourceId with sectionOffset or sectionQuery for more headings.',
      pending,
    };
  },
});

export const recordContentAnswerTool = llm.tool({
  name: 'record_content_answer',
  description:
    "Record what the learner just told you about a piece of their study material. Pass their reply in their OWN WORDS, verbatim — do not tidy it up, convert it, or turn it into categories; the system parses it. One reply can answer several questions at once ('I did the first twenty lessons, finished about a month ago, drilled them properly') and that's fine. Returns the next question to ask, or tells you the material is ready to use. If the learner says they don't want to answer, pass skip: true instead.",
  parameters: z.object({
    sourceId: z.string().describe('The sourceId from list_content_needing_info'),
    reply: z.string().describe("The learner's answer, word for word as they said it"),
    skip: z.boolean().optional().describe("True if the learner declined to answer — don't ask again"),
  }),
  execute: async (args: { sourceId: string; reply: string; skip?: boolean }, opts: ContentToolOptions) => {
    const scope = contentScope(opts);
    if (!scope) return { ok: false, note: 'No learner language in context.' };
    const { userId, language } = scope;
    const stale = {
      ok: false,
      note: 'Session language changed; check list_content_needing_info again.',
    };

    const source = await db.query.contentSources.findFirst({
      where: eq(contentSources.id, args.sourceId),
    });
    if (!source) return { ok: false, note: 'No such material — check list_content_needing_info again.' };
    // Owned-or-shared, same rule the HTTP routes enforce. A tool argument
    // is model-supplied and reaches here without passing through auth.
    if (source.ownerId && source.ownerId !== userId) {
      return { ok: false, note: "That material isn't theirs." };
    }

    if (!scope.isCurrent()) return stale;
    if (source.language !== language) {
      return { ok: false, note: 'That material is for a different language.' };
    }

    if (args.skip) {
      const researchIntake = await getMaterialResearchIntake(userId, [args.sourceId]);
      if (!scope.isCurrent()) return stale;
      const readiness = materialReadiness(undefined, researchIntake.get(args.sourceId));
      if (readiness.experienceIntake === 'course_research') {
        return {
          ok: true,
          done: true,
          reconciling: false,
          note: 'Course history is already confirmed. Carry on with the conversation.',
        };
      }
      const result = await applyProfileAnswers(
        userId, args.sourceId, {}, { skip: true, isCurrent: scope.isCurrent },
      );
      return {
        ok: true,
        done: true,
        note: `Fine — "${source.title}" is set up on best guesses. Move on, and don't raise it again.`,
        reconciling: result.reconcileStarted,
      };
    }

    const profile = await db.query.userSourceProfiles.findFirst({
      where: and(eq(userSourceProfiles.userId, userId), eq(userSourceProfiles.sourceId, args.sourceId)),
    });
    const answers = (profile?.answers ?? {}) as ProfileAnswers;
    const evaluation = evaluateProfile(source.kind as ContentKind, answers);

    const chunkRows = await db.select({
      id: contentChunks.id,
      ord: contentChunks.ord,
      title: contentChunks.title,
      parentTitle: contentChunks.parentTitle,
    })
      .from(contentChunks)
      .where(eq(contentChunks.sourceId, args.sourceId));

    // Parse against every still-applicable question, not just the one that
    // was asked — learners routinely answer three at once, and throwing
    // the extras away would mean asking questions they already answered.
    const pending = questionsFor(source.kind as ContentKind, (answers.intent as ContentIntent) ?? null)
      .filter((q) => evaluation.missing.includes(q.id) || !(q.id in answers));

    const parsed = await normalizeSpokenAnswers(
      args.reply, pending, chunkRows.length, groupContentSections(chunkRows),
    );
    if (!scope.isCurrent()) return stale;
    if (Object.keys(parsed).length === 0) {
      return {
        ok: false,
        note: "Couldn't identify a confident answer. For a section, use list_content_needing_info with sourceId and sectionQuery to look up their exact heading; ask once more if ambiguous, then let it go.",
        ask: evaluation.next?.spoken ?? null,
      };
    }

    const result = await applyProfileAnswers(userId, args.sourceId, parsed, { isCurrent: scope.isCurrent });
    if (result.next) {
      return { ok: true, done: false, recorded: parsed, ask: result.next.spoken };
    }
    return {
      ok: true,
      done: true,
      recorded: parsed,
      reconciling: result.reconcileStarted,
      note: `"${source.title}" is set up. It'll start showing up in your lessons — don't announce that, just carry on.`,
    };
  },
});

/** Spread into voice.Agent({ tools }) alongside dbTools. */
export const contentTools = [
  listContentNeedingInfoTool,
  recordContentAnswerTool,
] as const;
