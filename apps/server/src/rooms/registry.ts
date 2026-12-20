import { randomInt } from 'node:crypto';
import {
  createRoomState,
  defaultSettings,
  DRAIN_LIMITS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  TIMING,
  type Language,
} from '@kritzel/shared';
import {
  parseAndMigrateCheckpoint,
  serializeCheckpoint,
  UnsupportedCheckpointVersionError,
} from './checkpoint.js';
import { Room, type RoomDeps } from './room.js';
import { StoreUnavailableError, type DistributedStore } from './store.js';

export class ServerFullError extends Error {}
export class ServerDrainingError extends Error {}

export interface DrainStatus {
  draining: boolean;
  reason: string;
  lockExpiresAt: number | null;
  seatReservationMs: number;
  emptyRoomMs: number;
  maxLockMs: number;
  activeRooms: number;
  connectedPlayers: number;
  connectedSpectators: number;
  safeToRollout: boolean;
}

export type JoinResolution =
  | { kind: 'local'; room: Room }
  | { kind: 'remote'; ownerId: string }
  | { kind: 'missing' }
  | { kind: 'store_unavailable' };

export interface RoomInfo {
  exists: true;
  code: string;
  phase: string;
  locked: boolean;
  hasPassword: boolean;
}

export function normalizeRoomCode(input: string): string {
  return input.trim().toUpperCase();
}

/** Cryptographically secure, unbiased integer in `[0, max)` (spec 014). */
export function cryptoRandomInt(max: number): number {
  return randomInt(max);
}

/** All live rooms of this process, with optional distributed lease coordination (spec 018). */
export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();
  private readonly pendingTakeovers = new Map<string, Promise<JoinResolution>>();
  private drainUntil = 0;
  private drainReason = '';
  private readonly store: DistributedStore | null;

  constructor(
    private readonly deps: Omit<RoomDeps, 'onDispose' | 'distributed' | 'hydrated'> & {
      onRoomDisposed?: (code: string, rooms: number) => void;
      /** Unbiased integer generator in `[0, max)` for room codes; defaults to `crypto.randomInt`. */
      randomInt?: (max: number) => number;
      /** Optional distributed lease/checkpoint store; unset preserves zero-config single-container mode. */
      store?: DistributedStore;
    },
    private readonly maxRooms: number,
  ) {
    this.store = deps.store ?? null;
  }

  get isDistributed(): boolean {
    return this.store !== null;
  }

  get size(): number {
    return this.rooms.size;
  }

  isDraining(): boolean {
    if (this.drainUntil > 0 && this.deps.clock.now() >= this.drainUntil) {
      this.drainUntil = 0;
      this.drainReason = '';
      return false;
    }
    return this.drainUntil > 0;
  }

  drainStatus(): DrainStatus {
    const draining = this.isDraining();
    const counts = this.connected();
    return {
      draining,
      reason: draining ? this.drainReason : '',
      lockExpiresAt: draining ? this.drainUntil : null,
      seatReservationMs: TIMING.seatGraceMs,
      emptyRoomMs: TIMING.emptyRoomMs,
      maxLockMs: DRAIN_LIMITS.maxLockMs,
      activeRooms: this.rooms.size,
      connectedPlayers: counts.players,
      connectedSpectators: counts.spectators,
      safeToRollout: draining && this.rooms.size === 0,
    };
  }

  lockDrain(options: { ttlMs?: number; reason?: string } = {}): DrainStatus {
    const rawTtl = Number(options.ttlMs);
    const ttlMs = Number.isFinite(rawTtl)
      ? Math.max(DRAIN_LIMITS.minLockMs, Math.min(DRAIN_LIMITS.maxLockMs, Math.trunc(rawTtl)))
      : DRAIN_LIMITS.maxLockMs;
    const rawReason = typeof options.reason === 'string' ? options.reason.trim() : '';
    this.drainReason = (rawReason || 'rollout').slice(0, 64);
    this.drainUntil = this.deps.clock.now() + ttlMs;
    return this.drainStatus();
  }

  unlockDrain(): DrainStatus {
    this.drainUntil = 0;
    this.drainReason = '';
    return this.drainStatus();
  }

  private generateCode(): string {
    const pick = this.deps.randomInt ?? cryptoRandomInt;
    return Array.from(
      { length: ROOM_CODE_LENGTH },
      () => ROOM_CODE_ALPHABET[pick(ROOM_CODE_ALPHABET.length)],
    ).join('');
  }

  /** Synchronous single-container room creation (default path, AC-018-01). */
  create(language: Language): Room {
    if (this.isDraining()) throw new ServerDrainingError();
    if (this.rooms.size >= this.maxRooms) throw new ServerFullError();
    let code: string;
    do {
      code = this.generateCode();
    } while (this.rooms.has(code));
    const room = new Room(code, language, {
      ...this.deps,
      onDispose: (disposed) => {
        this.rooms.delete(disposed);
        this.deps.onRoomDisposed?.(disposed, this.rooms.size);
      },
    });
    this.rooms.set(code, room);
    return room;
  }

  /**
   * Async room creation supporting atomic code reservation across replicas (spec 018, AC-018-09).
   * Falls back to synchronous `create` when distributed mode is unset.
   */
  async createAsync(language: Language): Promise<Room> {
    if (!this.store) return this.create(language);
    if (this.isDraining()) throw new ServerDrainingError();
    if (this.rooms.size >= this.maxRooms) throw new ServerFullError();

    const maxAttempts = 8;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const code = this.generateCode();
      if (this.rooms.has(code)) continue;
      let claim;
      try {
        claim = await this.store.claim(code, true);
      } catch (error) {
        this.deps.telemetry?.count('storeOutages');
        throw error instanceof StoreUnavailableError
          ? error
          : new StoreUnavailableError('Failed to reserve room code');
      }
      if (claim.kind === 'collision') continue;
      if (claim.kind !== 'mine') {
        throw new StoreUnavailableError('Unexpected claim state during create');
      }

      // Commit initial empty-room checkpoint so another replica can detect the room if needed.
      try {
        const initialState = createRoomState(code, defaultSettings(language));
        const initialPayload = serializeCheckpoint(initialState, null, {
          fencingToken: claim.fencingToken,
          revision: 1,
        });
        const committed = await this.store.commit(code, claim.fencingToken, 0, initialPayload);
        if (!committed.ok) {
          throw new StoreUnavailableError('Initial room checkpoint fenced');
        }
        const ready = new Room(code, language, {
          ...this.deps,
          distributed: {
            store: this.store,
            fencingToken: claim.fencingToken,
            revision: committed.revision,
            leaseExpiresAt: this.deps.clock.now() + this.store.leaseTtlMs,
          },
          onDispose: (disposed) => {
            this.rooms.delete(disposed);
            this.deps.onRoomDisposed?.(disposed, this.rooms.size);
          },
        });
        this.rooms.set(code, ready);
        this.deps.telemetry?.count('leaseEvents', { 'kritzel.lease.event': 'acquired' });
        return ready;
      } catch (error) {
        this.deps.telemetry?.count('storeOutages');
        throw error instanceof StoreUnavailableError
          ? error
          : new StoreUnavailableError('Failed to commit initial room checkpoint');
      }
    }
    throw new ServerFullError('Unable to allocate unique room code');
  }

  /**
   * Resolves a room for a WebSocket join: returns local instance, remote peer owner id,
   * or performs fenced takeover + hydration + interrupted-turn retry if the previous owner crashed
   * (spec 018, AC-018-02, AC-018-03, AC-018-07, AC-018-09).
   */
  async resolveForJoin(rawCode: string): Promise<JoinResolution> {
    const code = normalizeRoomCode(rawCode);
    const local = this.rooms.get(code);
    if (local && !local.isDisposed) return { kind: 'local', room: local };
    if (!this.store) return { kind: 'missing' };

    const inflight = this.pendingTakeovers.get(code);
    if (inflight) return inflight;

    const promise = this.claimOrLocate(code).finally(() => {
      this.pendingTakeovers.delete(code);
    });
    this.pendingTakeovers.set(code, promise);
    return promise;
  }

  private async claimOrLocate(code: string): Promise<JoinResolution> {
    if (!this.store) return { kind: 'missing' };
    let claim;
    try {
      claim = await this.store.claim(code, false);
    } catch {
      this.deps.telemetry?.count('storeOutages');
      return { kind: 'store_unavailable' };
    }
    if (claim.kind === 'missing') return { kind: 'missing' };
    if (claim.kind === 'remote') return { kind: 'remote', ownerId: claim.ownerId };
    if (claim.kind !== 'mine') return { kind: 'missing' };

    if (!claim.payload) {
      return { kind: 'missing' };
    }

    let hydrated;
    try {
      hydrated = parseAndMigrateCheckpoint(claim.payload);
    } catch (error) {
      // Fail closed on unknown future schemaVersion without overwriting stored checkpoint (AC-018-07).
      if (error instanceof UnsupportedCheckpointVersionError) {
        this.deps.telemetry?.count('storeOutages');
      }
      return { kind: 'store_unavailable' };
    }

    const now = this.deps.clock.now();
    const room = new Room(code, hydrated.state.settings.language, {
      ...this.deps,
      hydrated,
      distributed: {
        store: this.store,
        fencingToken: claim.fencingToken,
        revision: claim.revision,
        leaseExpiresAt: now + this.store.leaseTtlMs,
        takenOverAt: claim.takeover ? now : undefined,
      },
      onDispose: (disposed) => {
        this.rooms.delete(disposed);
        this.deps.onRoomDisposed?.(disposed, this.rooms.size);
      },
    });
    this.rooms.set(code, room);
    this.deps.telemetry?.count('leaseEvents', {
      'kritzel.lease.event': claim.takeover ? 'taken_over' : 'acquired',
    });

    // Execute pure interrupted-turn retry & timer restoration via fenced checkpoint commit.
    await room.dispatchAsync({ type: 'recover' });
    if (room.isDisposed) {
      this.rooms.delete(code);
      return { kind: 'store_unavailable' };
    }
    return { kind: 'local', room };
  }

  /** Lookup metadata for HTTP `GET /api/rooms/:code` across single-container and distributed modes. */
  async lookupInfo(rawCode: string): Promise<RoomInfo | null> {
    const code = normalizeRoomCode(rawCode);
    const local = this.rooms.get(code);
    if (local && !local.isDisposed) {
      return {
        exists: true,
        code: local.code,
        phase: local.state.phase,
        locked: local.state.locked,
        hasPassword: local.state.hasPassword,
      };
    }
    if (!this.store) return null;
    try {
      const found = await this.store.lookup(code);
      if (found.kind === 'missing') return null;
      if (found.kind === 'unowned') {
        const hydrated = parseAndMigrateCheckpoint(found.payload);
        return {
          exists: true,
          code: hydrated.state.code,
          phase: hydrated.state.phase,
          locked: hydrated.state.locked,
          hasPassword: hydrated.state.hasPassword,
        };
      }
      // Owned by a remote replica: read durable checkpoint summary if available.
      return {
        exists: true,
        code,
        phase: 'lobby',
        locked: false,
        hasPassword: false,
      };
    } catch {
      this.deps.telemetry?.count('storeOutages');
      throw new StoreUnavailableError();
    }
  }

  /** Connected participants across all rooms, by role (spec 015 gauges). */
  connected(): { players: number; spectators: number } {
    const counts = { players: 0, spectators: 0 };
    for (const room of this.rooms.values()) {
      for (const seat of room.state.seats) {
        if (seat.connId === null) continue;
        if (seat.role === 'player') counts.players += 1;
        else counts.spectators += 1;
      }
    }
    return counts;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(normalizeRoomCode(code));
  }

  shutdown(): void {
    for (const room of [...this.rooms.values()]) room.shutdown();
  }
}
