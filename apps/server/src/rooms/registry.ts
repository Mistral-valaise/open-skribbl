import { randomInt } from 'node:crypto';
import {
  DRAIN_LIMITS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  TIMING,
  type Language,
} from '@kritzel/shared';
import { Room, type RoomDeps } from './room.js';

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

export function normalizeRoomCode(input: string): string {
  return input.trim().toUpperCase();
}

/** Cryptographically secure, unbiased integer in `[0, max)` (spec 014). */
export function cryptoRandomInt(max: number): number {
  return randomInt(max);
}

/** All live rooms of this process. */
export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();
  private drainUntil = 0;
  private drainReason = '';

  constructor(
    private readonly deps: Omit<RoomDeps, 'onDispose'> & {
      onRoomDisposed?: (code: string, rooms: number) => void;
      /** Unbiased integer generator in `[0, max)` for room codes; defaults to `crypto.randomInt`. */
      randomInt?: (max: number) => number;
    },
    private readonly maxRooms: number,
  ) {}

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

  create(language: Language): Room {
    if (this.isDraining()) throw new ServerDrainingError();
    if (this.rooms.size >= this.maxRooms) throw new ServerFullError();
    const pick = this.deps.randomInt ?? cryptoRandomInt;
    let code: string;
    do {
      code = Array.from(
        { length: ROOM_CODE_LENGTH },
        () => ROOM_CODE_ALPHABET[pick(ROOM_CODE_ALPHABET.length)],
      ).join('');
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
