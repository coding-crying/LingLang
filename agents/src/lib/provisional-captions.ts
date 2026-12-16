// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Pairs Gemini Live's own input captions with the independent STT turns that
 * replace them. Gemini's caption is fast but never graded; it is shown (and
 * archived for provenance) until the independent transcript for the same
 * speech arrives and takes over its bubble. If independent STT drops the turn
 * (timeout, queue-full, language mismatch) the caption simply stays, marked
 * unverified, instead of the learner's words vanishing.
 *
 * Pairing is by wall-clock: a caption belongs to an independent segment when
 * Gemini finalized it after the segment's speech started and no later than
 * `lagMs` after it ended. Display-only — nothing here feeds grading.
 */
export class ProvisionalCaptions {
  private fallbacks: { id: string; until: number; key: string }[] = [];
  private pending: { id: string; at: number }[] = [];
  private covered: { startedAt: number; endedAt: number; at: number }[] = [];

  constructor(
    private readonly lagMs = 3000,
    private readonly ttlMs = 120_000,
  ) {}

  /**
   * Gemini finalized a caption at `at`. Returns false when independent STT
   * already delivered this speech (the caller should drop the caption bubble).
   */
  offer(id: string, at: number, text?: string, withdraw?: (id: string) => void): boolean {
    this.prune(at);
    if (this.covered.some((w) => at >= w.startedAt && at <= w.endedAt + this.lagMs)) return false;
    if (text && withdraw) {
      const key = captionKey(text);
      const match = this.fallbacks.findIndex((f) => f.key === key);
      if (match >= 0) withdraw(this.fallbacks.splice(match, 1)[0]!.id);
    }
    if (!this.pending.some((p) => p.id === id)) this.pending.push({ id, at });
    return true;
  }

  // A disputed reading must never claim a window: that would suppress a later
  // native caption. Only retire an identical fallback when that caption arrives.
  offerFallback(id: string, text: string, start: number, end: number, now: number): boolean {
    this.prune(now);
    const until = end + this.lagMs;
    if (this.pending.some(p => p.at >= start && p.at <= until)) return false;
    if (now <= until) this.fallbacks.push({ id, until, key: captionKey(text) });
    return true;
  }

  /**
   * Independent STT finalized speech spanning [startedAt, endedAt]. Returns the
   * caption ids it supersedes, oldest first: the first one's bubble becomes the
   * independent transcript, any others were the same speech and should go.
   */
  claim(startedAt: number, endedAt: number, now: number): string[] {
    this.prune(now);
    this.covered.push({ startedAt, endedAt, at: now });
    const hit = this.pending.filter((p) => p.at >= startedAt && p.at <= endedAt + this.lagMs);
    if (hit.length) this.pending = this.pending.filter((p) => !hit.includes(p));
    return hit.map((p) => p.id);
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  private prune(now: number) {
    const cutoff = now - this.ttlMs;
    this.fallbacks = this.fallbacks.filter(f => f.until >= now);
    this.pending = this.pending.filter((p) => p.at >= cutoff);
    this.covered = this.covered.filter((w) => w.at >= cutoff);
  }
}

function captionKey(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}
