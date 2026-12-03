import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { originReadiness } from './readiness.js';

type Tx = { execute: () => Promise<unknown[]> };

function fakeDb(writable: () => boolean) {
  let probes = 0;
  const db = {
    transaction: async <T>(work: (tx: Tx) => Promise<T>): Promise<T> => {
      probes += 1;
      return work({ execute: async () => (writable() ? [{ singleton: true }] : []) });
    },
  };
  return { db: db as unknown as PostgresJsDatabase, probes: () => probes };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('Origin readiness probe', () => {
  it('reuses a healthy result for 30 seconds by default before writing again', async () => {
    const { db, probes } = fakeDb(() => true);
    const ready = originReadiness(db, async () => true);
    expect(await ready()).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(await ready()).toBe(true);
    vi.advanceTimersByTime(19_999);
    expect(await ready()).toBe(true);
    expect(probes()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(await ready()).toBe(true);
    expect(probes()).toBe(2);
  });

  it('honours a configured healthy window', async () => {
    const { db, probes } = fakeDb(() => true);
    const ready = originReadiness(db, async () => true, false, 60_000);
    await ready();
    vi.advanceTimersByTime(59_999);
    await ready();
    expect(probes()).toBe(1);
    vi.advanceTimersByTime(1);
    await ready();
    expect(probes()).toBe(2);
  });

  it('retries a failed write after one second so a recovered origin rejoins quickly', async () => {
    let writable = false;
    const { db, probes } = fakeDb(() => writable);
    const ready = originReadiness(db, async () => true);
    expect(await ready()).toBe(false);
    vi.advanceTimersByTime(999);
    expect(await ready()).toBe(false);
    expect(probes()).toBe(1);
    writable = true;
    vi.advanceTimersByTime(1);
    expect(await ready()).toBe(true);
    expect(probes()).toBe(2);
  });

  it('reports not ready when the worker probe fails or rejects', async () => {
    const { db } = fakeDb(() => true);
    expect(await originReadiness(db, async () => false)()).toBe(false);
    expect(await originReadiness(db, async () => { throw new Error('queue down'); })()).toBe(false);
  });
});
