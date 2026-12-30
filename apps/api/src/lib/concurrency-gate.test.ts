import { describe, expect, it } from 'vitest';
import { AppError } from './errors.js';
import { createConcurrencyGate } from './concurrency-gate.js';

/** A task we finish by hand, to hold a slot open. */
function deferred() {
  let resolve!: (v: string) => void;
  const promise = new Promise<string>((r) => (resolve = r));
  return { promise, resolve };
}

describe('createConcurrencyGate', () => {
  it('runs up to `concurrency` at once, queues up to `queue`, refuses the rest with 503', async () => {
    const gate = createConcurrencyGate({ concurrency: 2, queue: 1, busyDetail: 'busy' });
    const a = deferred();
    const b = deferred();
    const c = deferred();
    const started: string[] = [];
    const run = (name: string, d: ReturnType<typeof deferred>) =>
      gate.run(() => {
        started.push(name);
        return d.promise;
      });

    const pa = run('a', a);
    const pb = run('b', b);
    const pc = run('c', c); // waits
    await Promise.resolve();
    expect(started).toEqual(['a', 'b']);
    expect(gate.stats()).toEqual({ active: 2, waiting: 1 });

    // Room full and queue full: refused at once, never started.
    const refused = await gate.run(() => Promise.resolve('d')).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(AppError);
    expect(refused).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
    expect((refused as AppError).headers).toEqual({ 'Retry-After': '5' });

    // a finishes → c takes its slot (first come, first served).
    a.resolve('A');
    expect(await pa).toBe('A');
    await Promise.resolve();
    expect(started).toEqual(['a', 'b', 'c']);
    expect(gate.stats()).toEqual({ active: 2, waiting: 0 });

    b.resolve('B');
    c.resolve('C');
    expect(await Promise.all([pb, pc])).toEqual(['B', 'C']);
    expect(gate.stats()).toEqual({ active: 0, waiting: 0 });
  });

  it('frees the slot when a task fails', async () => {
    const gate = createConcurrencyGate({ concurrency: 1, queue: 0, busyDetail: 'busy' });
    await expect(gate.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(gate.stats()).toEqual({ active: 0, waiting: 0 });
    expect(await gate.run(() => Promise.resolve(1))).toBe(1);
  });
});
