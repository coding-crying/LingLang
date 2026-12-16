/**
 * Strict parser for the planner's final content. Extracted unchanged from
 * tutor-event-driven.ts so the actual planner callback contract is testable;
 * the only addition is the optional single-line TASK field (open-request.ts).
 *
 *   NUDGE: <text>            required once; indented lines continue it
 *   SUMMARY: <text>          required once; indented lines continue it
 *   TASK: <request>|none     optional, at most once, single line
 *   NOTE[category]: <text>   optional durable learner insight
 *   PERSONA: <patch>         optional style patch
 *   CURRICULUM: skip|revisit optional suggestion
 *
 * Any malformed line rejects the whole final before any action executes.
 */
import { parseSupervisorPersona } from './persona-policy.js';

export interface PlannerFinalAction {
  note?: RegExpMatchArray;
  persona?: ReturnType<typeof parseSupervisorPersona>;
  curriculum?: RegExpMatchArray;
}

export type PlannerFinal =
  | {
      ok: true;
      nudge: string;
      summary: string;
      /** string = open learner request; null = explicitly none; undefined = not stated. */
      task: string | null | undefined;
      actions: PlannerFinalAction[];
    }
  | { ok: false };

const noteRegex = /^NOTE\[([a-z]+)\]:\s*(.+)$/;
// PERSONA: <field>=<value>[, <field>=<value>...] — supervisor patches the adaptive shell
const personaRegex = /^PERSONA:\s*(.+)$/;
// CURRICULUM: skip|revisit — a suggestion, not a command.
const curriculumRegex = /^CURRICULUM:\s*(skip|revisit)\s*$/i;
const noTask = /^(?:none|n\/a|-)?\.?$/i;

export function parsePlannerFinal(content: string): PlannerFinal {
  const actions: PlannerFinalAction[] = [];
  const lines = content.split('\n');
  let currentField: 'nudge' | 'summary' | 'other' | null = null;
  const nudgeLines: string[] = [];
  const summaryLines: string[] = [];
  let nudgeHeaders = 0;
  let summaryHeaders = 0;
  let taskHeaders = 0;
  let task: string | null | undefined;
  let malformed = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('NUDGE:')) {
      nudgeHeaders++;
      currentField = 'nudge';
      nudgeLines.push(trimmed.slice(6).trim());
      continue;
    }
    if (trimmed.startsWith('SUMMARY:')) {
      summaryHeaders++;
      currentField = 'summary';
      summaryLines.push(trimmed.slice(8).trim());
      continue;
    }
    if (trimmed.startsWith('TASK:')) {
      taskHeaders++;
      currentField = 'other';
      const value = trimmed.slice(5).trim();
      task = noTask.test(value) ? null : value;
      continue;
    }
    const note = trimmed.match(noteRegex);
    const persona = trimmed.match(personaRegex);
    const curriculum = trimmed.match(curriculumRegex);
    if (note || persona || curriculum) {
      currentField = 'other';
      if (note) actions.push({ note });
      if (curriculum) actions.push({ curriculum });
      if (persona) {
        try {
          const patch = parseSupervisorPersona(persona[1]!);
          if (!Object.keys(patch).length) malformed = true;
          else actions.push({ persona: patch });
        } catch {
          malformed = true;
        }
      }
      continue;
    }
    // An indented malformed action is not prose continuation. Validate
    // the whole final before executing any of its collected actions.
    if (/^(?:NOTE\b|PERSONA\b|CURRICULUM\b|TASK\b)/i.test(trimmed)) malformed = true;
    // Only indented continuation is part of the declared contract.
    if (trimmed && !/^\s/.test(line)) malformed = true;
    if (currentField === 'nudge' && trimmed) {
      nudgeLines.push(trimmed);
    } else if (currentField === 'summary' && trimmed) {
      summaryLines.push(trimmed);
    } else if (!trimmed) {
      currentField = null; // blank line resets
    } else {
      malformed = true;
    }
  }

  const nudge = nudgeLines.join(' ').trim();
  const summary = summaryLines.join(' ').trim();
  if (malformed || nudgeHeaders !== 1 || summaryHeaders !== 1 || taskHeaders > 1 || !nudge || !summary) {
    return { ok: false };
  }
  return { ok: true, nudge, summary, task, actions };
}
