type Schedule = (fn: () => void, ms: number) => () => void;
const scheduleTimer: Schedule = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return () => clearTimeout(timer); };
/** Explicit End uses server retirement immediately. This bounded grace is only
 * the backstop for abandoned tabs/admission and real transport interruptions. */
export class CallPresence {
  private cancel: (() => void) | null = null;
  private version = 0;
  private closed = false;
  constructor(private owner: string, private stop: () => void, private schedule: Schedule = scheduleTimer) { this.arm(60_000); }
  private clear() { this.version++; this.cancel?.(); this.cancel = null; }
  private arm(ms: number) {
    this.clear(); const version = this.version;
    this.cancel = this.schedule(() => {
      if (this.closed || version !== this.version) return;
      this.close(); this.stop();
    }, ms);
  }
  joined(identity: string) { if (!this.closed && identity === this.owner) this.clear(); }
  left(identity: string) { if (!this.closed && identity === this.owner) this.arm(90_000); }
  close() { this.closed = true; this.clear(); }
}
