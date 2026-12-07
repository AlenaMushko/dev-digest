/** Time source injected into waits so tests run on virtual time. */
import { ApiAbortedError } from '../api/errors.js';

export interface Clock {
  now(): number;
  /** Resolves after `ms`; rejects with ApiAbortedError as soon as `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new ApiAbortedError(signal.reason));
      const onAbort = () => {
        clearTimeout(timer);
        reject(new ApiAbortedError(signal?.reason));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};
