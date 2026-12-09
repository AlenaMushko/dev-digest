import { describe, it, expect } from 'vitest';
import { RunBus } from '../src/platform/sse.js';
import type { Container } from '../src/platform/container.js';
import { ReviewService } from '../src/modules/reviews/service.js';

function build(wasRunning: boolean) {
  const runBus = new RunBus();
  const service = new ReviewService({ db: {}, runBus } as unknown as Container);
  (service as unknown as { repo: unknown }).repo = { cancelRunIfRunning: async () => wasRunning };
  return { service, runBus };
}

describe('ReviewService.cancelRun', () => {
  it('leaves no cancelled flag for a finished or unknown run', async () => {
    const { service, runBus } = build(false);
    await service.cancelRun('r1');
    expect(runBus.isCancelled('r1')).toBe(false);
  });
  it('keeps the cancelled flag for a live runner of a running run', async () => {
    const { service, runBus } = build(true);
    await service.cancelRun('r1');
    expect(runBus.isCancelled('r1')).toBe(true);
  });
});
