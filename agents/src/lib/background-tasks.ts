/** Bounded optional work; callers never await this from the speech path. */
export class BackgroundTasks {
  private active = 0;
  private waiting: Array<() => void> = [];
  constructor(private readonly concurrency = 2, private readonly maxQueued = 8) {
    if (!Number.isInteger(concurrency) || concurrency < 1 || !Number.isInteger(maxQueued) || maxQueued < 0) throw new Error('Invalid background task budget');
  }
  run<T>(work: () => Promise<T>, isCurrent: () => boolean): Promise<T | undefined> {
    if (!isCurrent()) return Promise.resolve(undefined);
    if (this.active >= this.concurrency && this.waiting.length >= this.maxQueued) return Promise.reject(new Error('Background task queue full'));
    return new Promise<T | undefined>((resolve, reject) => {
      const start = () => {
        this.active++;
        Promise.resolve().then(() => isCurrent() ? work() : undefined).then(resolve, reject).finally(() => {
          this.active--;
          this.waiting.shift()?.();
        });
      };
      if (this.active < this.concurrency) start();
      else this.waiting.push(start);
    });
  }
}
