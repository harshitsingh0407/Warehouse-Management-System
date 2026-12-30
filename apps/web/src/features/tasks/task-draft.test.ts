import { describe, expect, it } from 'vitest';
import { clearDraft, readDraft, writeDraft } from './task-draft';

/** A Storage stand-in: the draft helpers only need get / set / remove. */
function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('task drafts (sessionStorage safety net)', () => {
  const fallback = { key: 'fresh-key', bin: null as { id: string } | null, found: [] as number[] };

  it('round-trips a draft, keeping the Idempotency-Key for a safe retry after a reload', () => {
    const storage = memoryStorage();
    writeDraft(storage, 'task-1', { key: 'key-A', bin: { id: 'bin-1' }, found: [3] });
    expect(readDraft(storage, 'task-1', fallback)).toEqual({
      key: 'key-A',
      bin: { id: 'bin-1' },
      found: [3],
    });
  });

  it('keeps drafts of different tasks apart', () => {
    const storage = memoryStorage();
    writeDraft(storage, 'task-1', { key: 'key-A' });
    expect(readDraft(storage, 'task-2', fallback)).toBe(fallback);
  });

  it('fills fields missing from an older stored shape with the fallback', () => {
    const storage = memoryStorage();
    writeDraft(storage, 'task-1', { key: 'key-A' });
    expect(readDraft(storage, 'task-1', fallback)).toEqual({ ...fallback, key: 'key-A' });
  });

  it('ignores corrupt or non-object data instead of breaking the screen', () => {
    const storage = memoryStorage();
    for (const raw of ['{not json', '[1,2]', '"text"', 'null']) {
      storage.data.set('wms:task-draft:v1:task-1', raw);
      expect(readDraft(storage, 'task-1', fallback)).toBe(fallback);
    }
  });

  it('survives storage that throws (private mode, quota) and missing storage', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readDraft(broken, 'task-1', fallback)).toBe(fallback);
    expect(() => writeDraft(broken, 'task-1', { key: 'x' })).not.toThrow();
    expect(() => clearDraft(broken, 'task-1')).not.toThrow();
    expect(readDraft(undefined, 'task-1', fallback)).toBe(fallback);
  });

  it('clears a finished task’s draft', () => {
    const storage = memoryStorage();
    writeDraft(storage, 'task-1', { key: 'key-A' });
    clearDraft(storage, 'task-1');
    expect(storage.data.size).toBe(0);
  });
});
