import { describe, it, expect } from 'vitest';
import { KeyedLock } from '../src/modules/project-context/keyed-lock.js';

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('KeyedLock', () => {
  it('serialises callers of the same key', async () => {
    const lock = new KeyedLock();
    const order: string[] = [];
    const a = lock.run('k', async () => {
      order.push('a1');
      await tick();
      order.push('a2');
    });
    const b = lock.run('k', async () => {
      order.push('b1');
      order.push('b2');
    });
    await Promise.all([a, b]);
    expect(order).toEqual(['a1', 'a2', 'b1', 'b2']);
  });

  it('runs different keys in parallel', async () => {
    const lock = new KeyedLock();
    const order: string[] = [];
    const a = lock.run('a', async () => {
      order.push('a1');
      await tick();
      order.push('a2');
    });
    const b = lock.run('b', async () => {
      order.push('b1');
    });
    await Promise.all([a, b]);
    expect(order).toEqual(['a1', 'b1', 'a2']);
  });

  it('releases the key after a rejection and propagates the error', async () => {
    const lock = new KeyedLock();
    await expect(lock.run('k', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(lock.run('k', async () => 7)).resolves.toBe(7);
  });
});
