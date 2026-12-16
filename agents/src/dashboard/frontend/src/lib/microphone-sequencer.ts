/** Serialize capture transitions: a slow permission/track creation must not
 * finish after release and leave the microphone unexpectedly open. */
export class MicrophoneSequencer {
  private tail: Promise<unknown> = Promise.resolve();
  private desired = false;
  constructor(
    private readonly apply: (enabled: boolean) => Promise<unknown>,
    private readonly prepareMuted: () => Promise<unknown> = async () => {},
  ) {}

  prepare(): Promise<void> {
    const operation = this.tail.then(async () => { await this.prepareMuted(); });
    this.tail = operation.catch(() => undefined);
    return operation;
  }

  set(enabled: boolean): Promise<void> {
    this.desired = enabled;
    const operation = this.tail.then(async () => {
      if (enabled !== this.desired) return;
      await this.apply(enabled);
    });
    // Return failures to the caller, but allow the next mute/retry to run.
    this.tail = operation.catch(() => undefined);
    return operation;
  }
}
