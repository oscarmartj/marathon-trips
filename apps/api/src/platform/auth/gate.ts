/**
 * Task 22.4 (review round 1): at most `max` of these run at once, the rest wait their turn in memory, holding neither a
 * database connection nor a thread. Anyone may ask for a staff sign-in, so without it a burst takes every connection of the
 * pool and every core for password hashes, and unrelated requests fail.
 */
export class Gate {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running++;
    try {
      return await fn();
    } finally {
      // The place passes straight to the next in line, so a newcomer cannot slip in between.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
