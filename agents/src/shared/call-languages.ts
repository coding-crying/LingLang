import { isSupportedTargetLanguage } from '../lib/language-selection.js';
export interface CallLanguages {
  version: 1; userId: string; callId: string; targetLanguage: string; nativeLanguage: string;
}
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
export function callLanguagesFromMetadata(metadata: string | undefined, userId: string, callId?: string): CallLanguages | null {
  try {
    const data = JSON.parse(metadata || '{}'); const p = data.callLanguages;
    if (data.userId !== userId || !p || p.version !== 1 || p.userId !== userId ||
        typeof data.callId !== 'string' || !new RegExp(`^${uuid}$`).test(data.callId) ||
        p.callId !== data.callId || (callId !== undefined && p.callId !== callId) ||
        !isSupportedTargetLanguage(p.targetLanguage) || !isSupportedTargetLanguage(p.nativeLanguage)) return null;
    return {version:1,userId,callId:p.callId,targetLanguage:p.targetLanguage,nativeLanguage:p.nativeLanguage};
  } catch { return null; }
}
export function ownsCallEventSession(sessionId: string, userId: string): boolean {
  const escaped = userId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Legacy scopes remain readable for active pre-release calls. New scopes
  // include an exact call UUID and cannot replay a prior call's transcript.
  return new RegExp(`^room-linglang-${escaped}-(?:${uuid}-)?[^-]+-${escaped}$`).test(sessionId);
}
