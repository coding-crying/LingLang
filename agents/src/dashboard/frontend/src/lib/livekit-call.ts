import type { SessionFeatures } from '../../../../shared/early-access';
import type { CallLanguages } from '../../../../shared/call-languages';
import { apiFetch } from './api';
export interface CallScope {
  userId: string; callId: string; mode: 'local' | 'cloud'; targetLanguage: string; nativeLanguage: string;
}
export interface CallAdmission {
  token: string; url: string; roomName: string; eventSessionId: string;
  callId: string; mode: 'local' | 'cloud'; callLanguages: CallLanguages;
  sessionFeatures?: SessionFeatures;
}
/** A logical call outlives transport reconnects, but can never outlive End.
 * Browser audio cleanup must happen immediately; server retirement has its own
 * independent, retryable acknowledgement (not the aborted token-fetch signal).
 */
export class LivekitCall {
  private requested = false;
  private retired = false;
  private ending: Promise<void> | null = null;
  private confirmed = false;
  constructor(readonly scope: CallScope, private request: typeof apiFetch = apiFetch) {}
  async start(signal: AbortSignal): Promise<CallAdmission> {
    if (this.retired || signal.aborted) throw new Error('This call has ended.');
    this.requested = true;
    const response = await this.request('/api/token', {
      method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({mode:this.scope.mode,callId:this.scope.callId}),
    });
    if (!response.ok) throw new Error((await response.json()).error || 'Could not start the call.');
    const result = await response.json();
    if (this.retired || signal.aborted) throw new Error('This call has ended.');
    const {userId,callId,mode,targetLanguage,nativeLanguage} = this.scope;
    const room = `linglang-${userId}-${callId}-${mode}`;
    const p = result?.callLanguages;
    if (result?.callId !== callId || result.mode !== mode || result.roomName !== room ||
        result.eventSessionId !== `room-${room}-${userId}` ||
        typeof result.token !== 'string' || !result.token || typeof result.url !== 'string' || !result.url ||
        p?.version !== 1 || p.userId !== userId || p.callId !== callId ||
        p.targetLanguage !== targetLanguage || p.nativeLanguage !== nativeLanguage) {
      throw new Error('Call identity or language settings changed. Reload your saved languages before starting again.');
    }
    return result;
  }
  end(): Promise<void> {
    this.retired = true;
    if (!this.requested || this.confirmed) return Promise.resolve();
    if (this.ending) return this.ending;
    this.ending = (async () => {
      const response = await this.request('/api/voice/end', {
        method:'POST',keepalive:true,signal:AbortSignal.timeout(15_000),
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({mode:this.scope.mode,callId:this.scope.callId}),
      });
      const result = await response.json();
      if (!response.ok || result?.callId !== this.scope.callId || result?.ended !== true) {
        throw new Error('Server cleanup is not confirmed. Retry ending the call.');
      }
      this.confirmed = true;
    })().finally(() => { this.ending = null; });
    return this.ending;
  }
}
