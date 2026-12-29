import { DISTRIBUTED } from '@kritzel/shared';
import Redis from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { createValkeyStore } from './store.js';

vi.mock('ioredis', () => ({ default: vi.fn() }));

describe('Valkey client availability policy', () => {
  it('AC-018-06: bounds commands and refuses deferred replay during an outage', async () => {
    await createValkeyStore('redis://localhost:6379', { ownerId: 'replica-a' });
    expect(Redis).toHaveBeenLastCalledWith(
      'redis://localhost:6379',
      expect.objectContaining({
        commandTimeout: Math.min(1_000, Math.floor(DISTRIBUTED.leaseTtlMs / 4)),
        enableOfflineQueue: false,
        autoResendUnfulfilledCommands: false,
      }),
    );

    await createValkeyStore('redis://localhost:6379', { ownerId: 'replica-b', leaseTtlMs: 500 });
    expect(Redis).toHaveBeenLastCalledWith(
      'redis://localhost:6379',
      expect.objectContaining({ commandTimeout: 125 }),
    );
  });
});
