// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import {Behavior,FunctionResponseScheduling} from '@google/genai';
/** Native realtime must keep accepting audio while a tool is running.
 * Gemini may emit speech and a visual tool in the same turn; blocking tools
 * can otherwise retain a pending call when LiveKit interrupts that speech.
 * WHEN_IDLE prevents tool results from interrupting the learner's next turn.
 */
export function configureVisualToolAudio(model: unknown) {
 if (!model || typeof model !== "object" || !("updateOptions" in model) || typeof model.updateOptions !== "function") throw new Error("Gemini model does not expose tool scheduling options");
 model.updateOptions({toolBehavior:Behavior.NON_BLOCKING,toolResponseScheduling:FunctionResponseScheduling.WHEN_IDLE});
}
