import { ServiceUnavailableError } from './errors.js';

/**
 * A bounded "waiting room" for expensive work (Phase 10 security review, M2).
 *
 * Why: each password check (argon2id) needs ~19 MiB of RAM and ~30 ms of CPU on Node's small
 * libuv thread pool (4 threads by default). A flood of logins would otherwise queue thousands
 * of checks, use gigabytes of memory, and stall everything else that needs those threads
 * (file reads, DNS, crypto). With a gate:
 *
 *   at most `concurrency` checks run at once
 *   at most `queue` more wait their turn (first come, first served)
 *   anyone beyond that gets 503 + Retry-After immediately: cheap to refuse, and the client
 *   knows to try again shortly. Nothing was saved, so retrying is safe.
 *
 * Per process. At scale each API instance has its own gate, which is what we want: it protects
 * that instance's CPU and memory.
 */
export interface ConcurrencyGate {
  run<T>(task: () => Promise<T>): Promise<T>;
  /** For tests and metrics. */
  stats(): { active: number; waiting: number };
}

export function createConcurrencyGate(options: {
  concurrency: number;
  queue: number;
  /** Shown to the client when the gate is full. */
  busyDetail: string;
  retryAfterSeconds?: number;
}): ConcurrencyGate {
  const { concurrency, queue, busyDetail, retryAfterSeconds = 5 } = options;
  let active = 0;
  const waiting: (() => void)[] = [];

  function release(): void {
    const nextInLine = waiting.shift();
    if (nextInLine) {
      nextInLine(); // hand our slot straight over: `active` stays the same
    } else {
      active--;
    }
  }

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (active < concurrency) {
        active++;
      } else if (waiting.length < queue) {
        await new Promise<void>((resolve) => waiting.push(resolve));
      } else {
        throw new ServiceUnavailableError({
          detail: busyDetail,
          headers: { 'Retry-After': String(retryAfterSeconds) },
        });
      }
      try {
        return await task();
      } finally {
        release();
      }
    },
    stats: () => ({ active, waiting: waiting.length }),
  };
}
