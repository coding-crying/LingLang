// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/** A muted microphone pauses transport; it does not send acoustic silence.
 * Flush auto-VAD realtime input BEFORE waiting for its final transcript.
 * The Google plugin must forward audioStreamEnd (see pinned pnpm patch).
 */
export class RealtimePttEnd {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  constructor(
    private end: () => void | Promise<void>,
    private onError: (error: unknown) => void = () => {},
    private silenceFrame?: () => void,
  ) {}
  release(): void {
    this.cancel();
    const generation = this.generation;
    // Allow in-flight RTP frames to arrive after the reliable PTT message.
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.finish(generation).catch((error) => {
        if (generation === this.generation) this.onError(error);
      });
    }, 200);
  }
  private async finish(generation: number): Promise<void> {
    // Gemini 3.8 needs a short acoustic tail before audioStreamEnd. Pace it,
    // never burst it; the caller sends ONLY to the provider, not learner ASR.
    if (this.silenceFrame) {
      for (let frame = 0; frame < 15; frame++) {
        if (generation !== this.generation) return;
        this.silenceFrame();
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
      }
    }
    if (generation === this.generation) await this.end();
  }
  cancel(): void {
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
