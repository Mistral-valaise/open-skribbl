import { DISTRIBUTED } from '@kritzel/shared';
import type { Redis } from 'ioredis';
import type { Clock } from '../clock.js';

export class StoreUnavailableError extends Error {
  constructor(message = 'Distributed room store is unavailable') {
    super(message);
    this.name = 'StoreUnavailableError';
  }
}

export type ClaimResult =
  | {
      kind: 'mine';
      fencingToken: number;
      revision: number;
      leaseExpiresAt: number;
      payload: string | null;
      takeover: boolean;
    }
  | { kind: 'remote'; ownerId: string }
  | { kind: 'collision' | 'missing' };

export type CommitResult =
  { ok: true; revision: number; leaseExpiresAt: number } | { ok: false; reason: 'fenced' };

export type LookupResult =
  { kind: 'owner'; ownerId: string } | { kind: 'unowned'; payload: string } | { kind: 'missing' };

export interface DistributedStore {
  readonly ownerId: string;
  readonly leaseTtlMs: number;
  readonly leaseRenewMs: number;
  claim(code: string, create: boolean): Promise<ClaimResult>;
  commit(
    code: string,
    fencingToken: number,
    expectedRevision: number,
    payload: string,
  ): Promise<CommitResult>;
  renew(
    code: string,
    fencingToken: number,
  ): Promise<{ ok: true; leaseExpiresAt: number } | { ok: false }>;
  release(code: string, fencingToken: number): Promise<void>;
  lookup(code: string): Promise<LookupResult>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * Atomic Lua scripts for Valkey/Redis (spec 018, AC-018-09):
 * - KEYS[1] = kritzel:room:{CODE}:epoch (monotonic fencing counter, independent of lease TTL)
 * - KEYS[2] = kritzel:room:{CODE}:lease (expiring hash: owner, token, rev)
 * - KEYS[3] = kritzel:room:{CODE}:data  (latest durable checkpoint JSON)
 * Uses Redis/Valkey TIME for expiration checks so clock skew between replicas cannot break fencing.
 */
const CLAIM_LUA = `
local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local ownerId = ARGV[1]
local create = ARGV[2]
local leaseTtlMs = tonumber(ARGV[3])
local dataTtlMs = tonumber(ARGV[4])
local epochTtlMs = tonumber(ARGV[5])

local curOwner = redis.call('HGET', KEYS[2], 'owner')
local payload = redis.call('GET', KEYS[3])
local hasData = payload ~= false and payload ~= ''

if create == '1' then
  if curOwner ~= false or hasData then
    return {'collision'}
  end
  local epoch = redis.call('INCR', KEYS[1])
  redis.call('PEXPIRE', KEYS[1], epochTtlMs)
  redis.call('HSET', KEYS[2], 'owner', ownerId, 'token', tostring(epoch), 'rev', '0')
  redis.call('PEXPIRE', KEYS[2], leaseTtlMs)
  return {'mine', tostring(epoch), '0', tostring(nowMs + leaseTtlMs), '', '0'}
end

if curOwner ~= false and curOwner ~= ownerId then
  return {'remote', curOwner}
end

if curOwner == false and not hasData then
  return {'missing'}
end

local takeover = (curOwner == false and hasData) and '1' or '0'
local prevRev = tonumber(redis.call('HGET', KEYS[2], 'rev')) or 0
local epoch = redis.call('INCR', KEYS[1])
redis.call('PEXPIRE', KEYS[1], epochTtlMs)
redis.call('HSET', KEYS[2], 'owner', ownerId, 'token', tostring(epoch), 'rev', tostring(prevRev))
redis.call('PEXPIRE', KEYS[2], leaseTtlMs)
if hasData then
  redis.call('PEXPIRE', KEYS[3], dataTtlMs)
end
return {'mine', tostring(epoch), tostring(prevRev), tostring(nowMs + leaseTtlMs), hasData and payload or '', takeover}
`;

const COMMIT_LUA = `
local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local ownerId = ARGV[1]
local token = ARGV[2]
local expectedRev = tonumber(ARGV[3])
local payload = ARGV[4]
local leaseTtlMs = tonumber(ARGV[5])
local dataTtlMs = tonumber(ARGV[6])

if redis.call('EXISTS', KEYS[2]) == 0 then
  return {'fenced'}
end
if redis.call('HGET', KEYS[2], 'owner') ~= ownerId then
  return {'fenced'}
end
if redis.call('HGET', KEYS[2], 'token') ~= token then
  return {'fenced'}
end
local curRev = tonumber(redis.call('HGET', KEYS[2], 'rev'))
if not curRev or not expectedRev or curRev ~= expectedRev then
  return {'fenced'}
end

local nextRev = curRev + 1
redis.call('HSET', KEYS[2], 'rev', tostring(nextRev))
redis.call('PEXPIRE', KEYS[2], leaseTtlMs)
redis.call('SET', KEYS[3], payload, 'PX', dataTtlMs)
return {'ok', tostring(nextRev), tostring(nowMs + leaseTtlMs)}
`;

const RENEW_LUA = `
local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local ownerId = ARGV[1]
local token = ARGV[2]
local leaseTtlMs = tonumber(ARGV[3])
local dataTtlMs = tonumber(ARGV[4])

if redis.call('EXISTS', KEYS[2]) == 0 then
  return {'fenced'}
end
if redis.call('HGET', KEYS[2], 'owner') ~= ownerId then
  return {'fenced'}
end
if redis.call('HGET', KEYS[2], 'token') ~= token then
  return {'fenced'}
end
redis.call('PEXPIRE', KEYS[2], leaseTtlMs)
if redis.call('EXISTS', KEYS[3]) == 1 then
  redis.call('PEXPIRE', KEYS[3], dataTtlMs)
end
return {'ok', tostring(nowMs + leaseTtlMs)}
`;

const RELEASE_LUA = `
local ownerId = ARGV[1]
local token = ARGV[2]
if redis.call('HGET', KEYS[2], 'owner') == ownerId and redis.call('HGET', KEYS[2], 'token') == token then
  redis.call('DEL', KEYS[2], KEYS[3])
end
return 1
`;

const LOOKUP_LUA = `
local owner = redis.call('HGET', KEYS[2], 'owner')
if owner ~= false then
  return {'owner', owner}
end
local payload = redis.call('GET', KEYS[3])
if payload ~= false and payload ~= '' then
  return {'unowned', payload}
end
return {'missing'}
`;

const EPOCH_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

function roomKeys(code: string): [string, string, string] {
  const id = code.trim().toUpperCase();
  return [`kritzel:room:{${id}}:epoch`, `kritzel:room:{${id}}:lease`, `kritzel:room:{${id}}:data`];
}

export interface ValkeyStoreOptions {
  ownerId: string;
  leaseTtlMs?: number;
  leaseRenewMs?: number;
  dataTtlMs?: number;
}

export class ValkeyRoomStore implements DistributedStore {
  readonly ownerId: string;
  readonly leaseTtlMs: number;
  readonly leaseRenewMs: number;
  private readonly dataTtlMs: number;

  constructor(
    private readonly redis: Redis,
    options: ValkeyStoreOptions,
  ) {
    this.ownerId = options.ownerId;
    this.leaseTtlMs = options.leaseTtlMs ?? DISTRIBUTED.leaseTtlMs;
    this.leaseRenewMs = options.leaseRenewMs ?? Math.max(250, Math.floor(this.leaseTtlMs / 3));
    this.dataTtlMs = options.dataTtlMs ?? DISTRIBUTED.checkpointTtlMs;
  }

  private async runEval(script: string, code: string, args: string[]): Promise<unknown> {
    const [epochKey, leaseKey, dataKey] = roomKeys(code);
    try {
      return await this.redis.eval(script, 3, epochKey, leaseKey, dataKey, ...args);
    } catch (error) {
      throw new StoreUnavailableError(
        error instanceof Error ? error.message : 'Valkey evaluation failed',
      );
    }
  }

  async claim(code: string, create: boolean): Promise<ClaimResult> {
    const res = await this.runEval(CLAIM_LUA, code, [
      this.ownerId,
      create ? '1' : '0',
      String(this.leaseTtlMs),
      String(this.dataTtlMs),
      String(EPOCH_TTL_MS),
    ]);
    if (!Array.isArray(res)) throw new StoreUnavailableError('Unexpected claim response');
    const [kind, a, b, c, d, e] = res as unknown[];
    if (kind === 'mine') {
      return {
        kind: 'mine',
        fencingToken: Number(a),
        revision: Number(b),
        leaseExpiresAt: Number(c),
        payload: typeof d === 'string' && d.length > 0 ? d : null,
        takeover: e === '1',
      };
    }
    if (kind === 'remote' && typeof a === 'string') return { kind: 'remote', ownerId: a };
    if (kind === 'collision' || kind === 'missing') return { kind };
    throw new StoreUnavailableError('Unexpected claim response');
  }

  async commit(
    code: string,
    fencingToken: number,
    expectedRevision: number,
    payload: string,
  ): Promise<CommitResult> {
    const res = await this.runEval(COMMIT_LUA, code, [
      this.ownerId,
      String(fencingToken),
      String(expectedRevision),
      payload,
      String(this.leaseTtlMs),
      String(this.dataTtlMs),
    ]);
    if (!Array.isArray(res)) throw new StoreUnavailableError('Unexpected commit response');
    const [kind, rev, expires] = res as unknown[];
    if (kind === 'ok') {
      return { ok: true, revision: Number(rev), leaseExpiresAt: Number(expires) };
    }
    return { ok: false, reason: 'fenced' };
  }

  async renew(
    code: string,
    fencingToken: number,
  ): Promise<{ ok: true; leaseExpiresAt: number } | { ok: false }> {
    const res = await this.runEval(RENEW_LUA, code, [
      this.ownerId,
      String(fencingToken),
      String(this.leaseTtlMs),
      String(this.dataTtlMs),
    ]);
    if (!Array.isArray(res)) throw new StoreUnavailableError('Unexpected renew response');
    const [kind, expires] = res as unknown[];
    if (kind === 'ok') return { ok: true, leaseExpiresAt: Number(expires) };
    return { ok: false };
  }

  async release(code: string, fencingToken: number): Promise<void> {
    await this.runEval(RELEASE_LUA, code, [this.ownerId, String(fencingToken)]);
  }

  async lookup(code: string): Promise<LookupResult> {
    const res = await this.runEval(LOOKUP_LUA, code, []);
    if (!Array.isArray(res)) throw new StoreUnavailableError('Unexpected lookup response');
    const [kind, value] = res as unknown[];
    if (kind === 'owner' && typeof value === 'string') return { kind: 'owner', ownerId: value };
    if (kind === 'unowned' && typeof value === 'string') return { kind: 'unowned', payload: value };
    return { kind: 'missing' };
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.redis.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    try {
      await this.redis.quit();
    } catch {
      this.redis.disconnect();
    }
  }
}

interface MemoryRecord {
  epoch: number;
  lease: { ownerId: string; token: number; rev: number; expiresAt: number } | null;
  data: { payload: string; expiresAt: number } | null;
}

/**
 * Shared in-memory backend backing one or more `MemoryDistributedStore` replica views.
 * Mirrors Valkey's exact atomic fencing and TTL semantics for deterministic tests.
 */
export class MemoryStoreCluster {
  private readonly rooms = new Map<string, MemoryRecord>();
  private available = true;

  constructor(private readonly clock: Clock) {}

  setAvailable(value: boolean): void {
    this.available = value;
  }

  isAvailable(): boolean {
    return this.available;
  }

  /** Directly injects raw checkpoint data (e.g., to test schemaVersion N-1 or N+1 migration). */
  seedRawCheckpoint(code: string, payload: string, ttlMs = DISTRIBUTED.checkpointTtlMs): void {
    const id = code.trim().toUpperCase();
    const rec = this.rooms.get(id) ?? { epoch: 1, lease: null, data: null };
    rec.data = { payload, expiresAt: this.clock.now() + ttlMs };
    this.rooms.set(id, rec);
  }

  readRawCheckpoint(code: string): string | null {
    const rec = this.rooms.get(code.trim().toUpperCase());
    if (!rec?.data) return null;
    if (this.clock.now() >= rec.data.expiresAt) return null;
    return rec.data.payload;
  }

  /** Forces the current lease to expire immediately (simulating a partitioned/frozen owner). */
  expireLease(code: string): void {
    const rec = this.rooms.get(code.trim().toUpperCase());
    if (rec) rec.lease = null;
  }

  replica(
    ownerId: string,
    options: { leaseTtlMs?: number; leaseRenewMs?: number; dataTtlMs?: number } = {},
  ): DistributedStore {
    const leaseTtlMs = options.leaseTtlMs ?? DISTRIBUTED.leaseTtlMs;
    const leaseRenewMs = options.leaseRenewMs ?? Math.max(250, Math.floor(leaseTtlMs / 3));
    const dataTtlMs = options.dataTtlMs ?? DISTRIBUTED.checkpointTtlMs;

    const ensureUp = () => {
      if (!this.available) throw new StoreUnavailableError('Simulated store outage');
    };

    const load = (code: string): { id: string; rec: MemoryRecord } => {
      const id = code.trim().toUpperCase();
      const now = this.clock.now();
      let rec = this.rooms.get(id);
      if (!rec) {
        rec = { epoch: 0, lease: null, data: null };
        this.rooms.set(id, rec);
      }
      if (rec.lease && now >= rec.lease.expiresAt) rec.lease = null;
      if (rec.data && now >= rec.data.expiresAt) rec.data = null;
      return { id, rec };
    };

    return {
      ownerId,
      leaseTtlMs,
      leaseRenewMs,
      claim: async (code, create) => {
        ensureUp();
        const now = this.clock.now();
        const { rec } = load(code);
        const hasData = rec.data !== null && rec.data.payload.length > 0;
        if (create) {
          if (rec.lease !== null || hasData) return { kind: 'collision' };
          rec.epoch += 1;
          rec.lease = { ownerId, token: rec.epoch, rev: 0, expiresAt: now + leaseTtlMs };
          return {
            kind: 'mine',
            fencingToken: rec.epoch,
            revision: 0,
            leaseExpiresAt: rec.lease.expiresAt,
            payload: null,
            takeover: false,
          };
        }
        if (rec.lease !== null && rec.lease.ownerId !== ownerId) {
          return { kind: 'remote', ownerId: rec.lease.ownerId };
        }
        if (rec.lease === null && !hasData) return { kind: 'missing' };
        const takeover = rec.lease === null && hasData;
        const prevRev = rec.lease?.rev ?? 0;
        rec.epoch += 1;
        rec.lease = { ownerId, token: rec.epoch, rev: prevRev, expiresAt: now + leaseTtlMs };
        if (rec.data) rec.data.expiresAt = now + dataTtlMs;
        return {
          kind: 'mine',
          fencingToken: rec.epoch,
          revision: prevRev,
          leaseExpiresAt: rec.lease.expiresAt,
          payload: rec.data?.payload ?? null,
          takeover,
        };
      },
      commit: async (code, fencingToken, expectedRevision, payload) => {
        ensureUp();
        const now = this.clock.now();
        const { rec } = load(code);
        if (
          !rec.lease ||
          rec.lease.ownerId !== ownerId ||
          rec.lease.token !== fencingToken ||
          rec.lease.rev !== expectedRevision
        ) {
          return { ok: false, reason: 'fenced' };
        }
        rec.lease.rev += 1;
        rec.lease.expiresAt = now + leaseTtlMs;
        rec.data = { payload, expiresAt: now + dataTtlMs };
        return { ok: true, revision: rec.lease.rev, leaseExpiresAt: rec.lease.expiresAt };
      },
      renew: async (code, fencingToken) => {
        ensureUp();
        const now = this.clock.now();
        const { rec } = load(code);
        if (!rec.lease || rec.lease.ownerId !== ownerId || rec.lease.token !== fencingToken) {
          return { ok: false };
        }
        rec.lease.expiresAt = now + leaseTtlMs;
        if (rec.data) rec.data.expiresAt = now + dataTtlMs;
        return { ok: true, leaseExpiresAt: rec.lease.expiresAt };
      },
      release: async (code, fencingToken) => {
        ensureUp();
        const { rec } = load(code);
        if (rec.lease && rec.lease.ownerId === ownerId && rec.lease.token === fencingToken) {
          rec.lease = null;
          rec.data = null;
        }
      },
      lookup: async (code) => {
        ensureUp();
        const { rec } = load(code);
        if (rec.lease) return { kind: 'owner', ownerId: rec.lease.ownerId };
        if (rec.data && rec.data.payload.length > 0) {
          return { kind: 'unowned', payload: rec.data.payload };
        }
        return { kind: 'missing' };
      },
      ping: async () => this.available,
      close: async () => undefined,
    };
  }
}

export async function createValkeyStore(
  url: string,
  options: ValkeyStoreOptions,
): Promise<ValkeyRoomStore> {
  const { default: RedisClient } = await import('ioredis');
  const leaseTtlMs = options.leaseTtlMs ?? DISTRIBUTED.leaseTtlMs;
  const commandTimeout = Math.max(1, Math.min(1_000, Math.floor(leaseTtlMs / 4)));
  const redis = new RedisClient(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3_000,
    // Leave time for lease renewal and fail closed when a connected store stalls.
    commandTimeout,
    // A caller whose command failed must not unknowingly enqueue a later write.
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    enableReadyCheck: true,
    lazyConnect: false,
  });
  return new ValkeyRoomStore(redis, options);
}
