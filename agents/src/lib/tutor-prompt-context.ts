import { declinesPractice, MOVE_ON_HINT, PRACTICE_PREFIX } from './session-summary.js';
import { transferHint, type TransferContext } from './knowledge/transfer-curriculum.js';
import type { PromptContext } from '../config/prompts/base.js';
import { selectOpportunity, type OpportunityPlan } from './knowledge/opportunity.js';
import type { LearnerView } from './learner-view.js';
import { formatLearnerRecordLine } from './learner-record.js';
import type { Level, LevelEstimate } from './level-inference.js';
import type { OnboardingState } from './onboarding.js';

export interface TeachingContextInputs {
  languageCode: string;
  /** Must be inferred for this exact language by the caller. */
  estimate: Pick<LevelEstimate, 'level' | 'source' | 'confidence' | 'basis'>;
  onboarding: Pick<OnboardingState, 'languageCode' | 'selfRatedLevel' | 'goals' | 'goalDetails' | 'studyDetails'> | null;
  /** An explicit starting preference, never a goal or inferred proficiency. */
  preferredStart?: { languageCode: string; level: string };
}

export interface TeachingContext {
  languageCode: string;
  level: Level;
  source: 'self_report' | 'manual' | 'estimate' | 'preferred_start';
  evidenceLevel: Level;
  evidenceConfidence: number;
  evidenceBasis: string;
  selfRatedLevel: Level | null;
  goals: string;
  studyDetails: string;
}

const LEVELS: readonly Level[] = ['pre_a1', 'a1', 'a2', 'b1', 'b2', 'c1', 'c2'];
const validLevel = (value: string | null | undefined): value is Level =>
  LEVELS.includes(value as Level);

/** Presentation only: no writes, no evidence projections, no scheduling changes. */
export function resolveTeachingContext(input: TeachingContextInputs): TeachingContext {
  const { estimate, languageCode } = input;
  const onboarding = input.onboarding?.languageCode === languageCode ? input.onboarding : null;
  const selfRatedLevel = validLevel(onboarding?.selfRatedLevel) ? onboarding.selfRatedLevel : null;
  const preferred = input.preferredStart?.languageCode === languageCode
    && validLevel(input.preferredStart.level) ? input.preferredStart.level : null;
  let level = estimate.level;
  let source: TeachingContext['source'] = estimate.source === 'manual' ? 'manual' : 'estimate';
  if (preferred) {
    level = preferred;
    source = 'preferred_start';
  } else if (source !== 'manual' && selfRatedLevel
    && LEVELS.indexOf(selfRatedLevel) > LEVELS.indexOf(level)) {
    level = selfRatedLevel;
    source = 'self_report';
  }
  return {
    languageCode, level, source, selfRatedLevel,
    evidenceLevel: estimate.level,
    evidenceConfidence: estimate.confidence,
    evidenceBasis: estimate.source === 'manual' ? 'manual placement' : estimate.basis ?? estimate.source,
    goals: [onboarding?.goals.join(', '), onboarding?.goalDetails].filter(Boolean).join('; '),
    studyDetails: onboarding?.studyDetails ?? '',
  };
}

export function formatTeachingContext(context: TeachingContext, compact = false): string {
  const start = `Teaching starting point: ${context.level} (${context.source === 'self_report' ? 'self-report, unverified' : context.source}). This is not a proficiency or mastery award.`;
  if (compact) {
    return `${start} Stored estimate: ${context.evidenceLevel}. Latest learner requests outrank this default, including revisiting foundations or moving on.`;
  }
  return [
    start,
    `Stored estimate: ${context.evidenceLevel}; basis: ${context.evidenceBasis}; confidence: ${context.evidenceConfidence}. Missing independent evidence is not proof of beginner ability.`,
    context.selfRatedLevel ? `Self-reported ability: ${context.selfRatedLevel}.` : '',
    context.studyDetails ? `Prior study (self-report): ${context.studyDetails}.` : '',
    context.goals ? `Learner goals (not current skill): ${context.goals}.` : '',
    'Latest learner requests outrank this starting point, older summaries and vocabulary defaults: revisit foundations when requested, and move on when they ask. Missing vocabulary records do not mean words are unknown; lists are optional, not required basics.',
  ].filter(Boolean).join(' ');
}

/** Shared transport-neutral composition. Inputs are resolved by the Node core,
 * never supplied by the browser or inferred by the media adapter. No DB writes.
 * Preserve the compact lesson card (not raw transcript) in the tutor prompt.
 */
export function buildLearnerPromptContext(
  view: Pick<LearnerView, 'demandWords' | 'activeChunk' | 'courseExposure' | 'knownWords' | 'record'>,
  context: Omit<PromptContext, 'demandWords' | 'lessonCard' | 'courseExposure' | 'knownWords' | 'learnerRecord'>,
  teachingInputs?: TeachingContextInputs,
  plan?: OpportunityPlan,
  transfer?: TransferContext,
): PromptContext {
  const teachingContext = teachingInputs ? resolveTeachingContext(teachingInputs) : context.teachingContext;
  // Don't stack an unrelated suggestion on a saved goal or revive declined practice.
  // Don't keep suggesting the opening topic once the learner has taken the floor.
  const prior = context.previousSessionContext ?? '';
  const opening = !context.adaptive ||
    (context.adaptive.turnCount === 0 && context.adaptive.sessionPhase === 'opening');
  const redirect = /\b(?:confused|confusion|move on|change (?:the )?(?:subject|topic)|new topic|não entendi|mudar de assunto)\b/i;
  const hasPriorFocus = prior.includes(PRACTICE_PREFIX) || prior.includes(MOVE_ON_HINT)
    || !opening || view.activeChunk || redirect.test(prior) || declinesPractice(prior);
  const allowTransfer = !teachingContext?.goals?.trim() && !view.activeChunk;
  const opportunity = !hasPriorFocus && plan?.enabled === true && context.targetLanguage === 'Portuguese'
    && (!plan.englishCue || allowTransfer)
    && (!teachingContext || teachingContext.languageCode === plan.current.language)
    && !context.goalUpdate?.trim() && !context.openRequest?.trim()
    && !context.frontier.sessionRequest?.trim()
    ? selectOpportunity(plan, view.knownWords ?? [], context.nativeLanguage, teachingContext?.goals) : undefined;
  const shortcut = !hasPriorFocus && transfer && !opportunity && (!plan || (plan.enabled === true && plan.allowPractice !== false)) && allowTransfer &&
    !context.goalUpdate?.trim() && !context.openRequest?.trim() && !context.frontier.sessionRequest?.trim() &&
    (!teachingContext || teachingContext.languageCode === 'pt')
    ? transferHint(transfer, context.nativeLanguage, context.targetLanguage,
        teachingContext?.level ?? context.userLevel, view.knownWords)
    : undefined;
  return {
    ...context,
    // Immutable realtime instructions can outlive the opening refresh.
    ...(opportunity ? { goalUpdate: `Opening only: ${opportunity}` } : shortcut ? { goalUpdate: shortcut } : {}),
    ...(teachingContext ? { teachingContext, userLevel: teachingContext.level } : {}),
    // Empty is an authoritative retraction; undefined is an unavailable read.
    ...(view.courseExposure !== undefined ? { courseExposure: view.courseExposure } : {}),
    demandWords: view.demandWords.map((w) => `${w.lemma} (${w.translation})`).join(', '),
    // An empty list that was actually read means "no words yet" ('' renders
    // the first-words line); an absent list means unknown and renders nothing.
    ...(view.knownWords ? { knownWords: view.knownWords.map((w) => w.lemma).join(', ') } : {}),
    lessonCard: view.activeChunk?.card ?? undefined,
    ...(view.record !== undefined ? { learnerRecord: formatLearnerRecordLine(view.record) } : {}),
  };
}

/**
 * The tutor's recentErrors line from the processor's structured errors.
 * A supported grammar rule is named; a rule-less usage error names the form
 * the learner actually said, so the tutor can model the right one.
 */
export function formatRecentErrors(
  errors: readonly { lemma: string; form?: string; grammarRule?: { rule?: string } | null }[] | null | undefined,
): string {
  const lines = (errors ?? []).map((e) =>
    e.grammarRule?.rule
      ? `${e.lemma}: ${e.grammarRule.rule}`
      : e.form && e.form !== e.lemma
        ? `${e.lemma} (they said "${e.form}")`
        : `${e.lemma}: form or usage`,
  );
  return lines.join('; ') || 'None';
}
