// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { llm } from '@livekit/agents';
import * as z from 'zod';
import { safeVisualImage, type TeachingVisuals, type VisualImage } from '../shared/teaching-visual.js';
export async function lookupTeachingImage(topic: string): Promise<VisualImage | null> {
  if (!topic.trim() || topic.length > 100) return null;
  const response = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topic.trim())}`, {
    signal: AbortSignal.timeout(4500), headers: {'User-Agent':'LingLang/1.0 (educational visual aids; https://linglang.app)'},
  });
  if (!response.ok) return null;
  const body = await response.json() as {type?:string;thumbnail?:{source?:string};content_urls?:{desktop?:{page?:string}}};
  if (body.type === 'disambiguation') return null;
  return safeVisualImage({url:body.thumbnail?.source,source:body.content_urls?.desktop?.page}) ?? null;
}
export function createTeachingVisualTool(visuals: TeachingVisuals) {
  return llm.tool({
    name:'show_teaching_visual',
    description:'Show one small visual alongside your spoken explanation: a picture of a concrete target word, or a sentence with its useful structure highlighted. Use when it genuinely helps the current explanation, or the learner asks to see it; not every turn, not during unaided recall. Keep speaking naturally: never mention tools or wait for pictures. Use text in the target language, short translation/title in the learner language. For a concrete word set imageTopic to its unambiguous English Wikipedia concept (e.g. Coffee, Apple); otherwise empty. Pictures are optional, so never claim one is visible. focus must be an exact substring of text, or empty. One learning move, no extra quiz.',
    parameters:z.object({kind:z.enum(['word','sentence']),title:z.string(),text:z.string(),translation:z.string(),focus:z.string(),imageTopic:z.string()}),
    execute:async (args)=>visuals.show(args),
  });
}
