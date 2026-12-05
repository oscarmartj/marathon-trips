import { mediaErrors } from './media-errors';

/**
 * Task 15.2a (plan 15.2, section 2.4): one image pipeline at a time and one waiting; any further upload gets 503 media_busy
 * at once. A caller gives up after `timeoutMs` (503 too), but the slot is released only when the work really finishes, so
 * timeouts can never pile decodes up in memory.
 */
export class MediaGate {
  private running = false;
  private readonly waiters: Array<{ start: () => void }> = [];
  /** For tests and the status route. */
  get busy(): boolean {
    return this.running;
  }
  get waiting(): number {
    return this.waiters.length;
  }

  constructor(
    private readonly maxWaiting = 1,
    private readonly timeoutMs = 30_000,
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.running && this.waiters.length >= this.maxWaiting) throw mediaErrors.busy();
    const deadline = Date.now() + this.timeoutMs;
    if (this.running) {
      await new Promise<void>((resolve, reject) => {
        const waiter = { start: () => { clearTimeout(timer); resolve(); } };
        const timer = setTimeout(() => {
          const at = this.waiters.indexOf(waiter);
          if (at >= 0) this.waiters.splice(at, 1);
          reject(mediaErrors.busy());
        }, this.timeoutMs);
        timer.unref?.();
        this.waiters.push(waiter);
      });
    } else {
      this.running = true;
    }
    // The slot is ours. It is released when the task settles, whatever the caller does meanwhile.
    let work: Promise<T>;
    try {
      work = task();
    } catch (err) {
      this.release();
      throw err;
    }
    void work.then(() => this.release(), () => this.release());
    const remaining = Math.max(0, deadline - Date.now());
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(mediaErrors.busy()), remaining);
      timer.unref?.();
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) next.start();
    else this.running = false;
  }
}
