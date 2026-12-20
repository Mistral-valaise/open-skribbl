import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  createRoomState,
  defaultSettings,
  reduce,
  TIMER,
  TIMING,
  viewFor,
  type Difficulty,
  type Effect,
  type Language,
  type RoomEvent,
  type RoomState,
  type ServerMessage,
} from '@kritzel/shared';
import type { Clock } from '../clock.js';
import { RoomObserver, type Signal } from '../telemetry/observe.js';
import { noopTelemetry, type Telemetry } from '../telemetry/telemetry.js';
import { serializeCheckpoint, type HydratedCheckpoint, type PasswordRecord } from './checkpoint.js';
import { StoreUnavailableError, type DistributedStore } from './store.js';
import { verifySessionToken } from './tokenHash.js';

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const SCRYPT_KEY_LEN = 32;
const SCRYPT_SALT_LEN = 16;

/** The open socket of one participant, as far as a room cares. */
export interface Connection {
  id: string;
  send(message: ServerMessage): void;
  close(): void;
}

export interface DistributedLease {
  store: DistributedStore;
  fencingToken: number;
  revision: number;
  leaseExpiresAt: number;
  /** Timestamp when this replica took over an abandoned/crashed room, for recovery telemetry. */
  takenOverAt?: number;
}

export interface RoomDeps {
  clock: Clock;
  random: () => number;
  words: (language: Language, difficulty: Difficulty) => readonly string[];
  onDispose: (code: string) => void;
  telemetry?: Telemetry;
  /** Present only when optional distributed mode is enabled (spec 018). */
  distributed?: DistributedLease;
  /** Optional hydrated checkpoint when recovering a room after failover. */
  hydrated?: HydratedCheckpoint;
}

function shouldCheckpoint(previous: RoomState, event: RoomEvent, next: RoomState): boolean {
  switch (event.type) {
    case 'drawOp':
    case 'reaction':
    case 'galleryGet':
      return false;
    case 'chat':
      // Only checkpoint chat if it ended the turn (all guessed -> durable score commit).
      return previous.turnSeq !== next.turnSeq || previous.phase !== next.phase;
    case 'like':
      return next.phase === 'turnEnd';
    case 'disconnect':
      return false;
    case 'timer':
      return (
        previous.turnSeq !== next.turnSeq ||
        previous.phase !== next.phase ||
        previous.seats.length !== next.seats.length
      );
    case 'join':
    case 'recover':
    case 'leave':
    case 'kick':
    case 'updateSettings':
    case 'startGame':
    case 'playAgain':
    case 'pauseGame':
    case 'resumeGame':
    case 'returnToLobby':
    case 'skipTurn':
    case 'setLock':
    case 'setHasPassword':
    case 'transferHost':
    case 'setRole':
    case 'setTeam':
    case 'shuffleTeams':
    case 'chooseWord':
      return true;
  }
}

/**
 * Runtime of one room: owns the state, feeds events to the reducer one at a
 * time and executes the effects (docs/ARCHITECTURE.md §6, spec 018).
 */
export class Room {
  private current: RoomState;
  private readonly conns = new Map<string, Connection>();
  private readonly timers = new Map<string, () => void>();
  private disposed = false;
  private fenced = false;
  private passwordRecord: PasswordRecord | null = null;
  private readonly telemetry: Telemetry;
  private readonly observer = new RoomObserver();

  private readonly store: DistributedStore | null;
  private fencingToken: number;
  private revision: number;
  private leaseExpiresAt: number;
  private takenOverAt: number | null;
  private cancelLeaseTimer: (() => void) | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    readonly code: string,
    language: Language,
    private readonly deps: RoomDeps,
  ) {
    this.telemetry = deps.telemetry ?? noopTelemetry;
    this.store = deps.distributed?.store ?? null;
    this.fencingToken = deps.distributed?.fencingToken ?? 0;
    this.revision = deps.distributed?.revision ?? 0;
    this.leaseExpiresAt = deps.distributed?.leaseExpiresAt ?? Number.POSITIVE_INFINITY;
    this.takenOverAt = deps.distributed?.takenOverAt ?? null;

    if (deps.hydrated) {
      this.current = deps.hydrated.state;
      this.passwordRecord = deps.hydrated.passwordRecord;
    } else {
      this.current = createRoomState(code, defaultSettings(language));
      // A room nobody joins is disposed like an abandoned one (spec 001).
      this.setTimer(TIMER.empty, deps.clock.now() + TIMING.emptyRoomMs);
    }

    if (this.store) {
      this.armLeaseRenewal();
    }
  }

  get state(): RoomState {
    return this.current;
  }

  get isDistributed(): boolean {
    return this.store !== null;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get currentFencingToken(): number {
    return this.fencingToken;
  }

  get currentRevision(): number {
    return this.revision;
  }

  attach(conn: Connection): void {
    if (this.disposed) {
      conn.close();
      return;
    }
    this.conns.set(conn.id, conn);
  }

  /** Called when a socket closes. */
  detach(connId: string): void {
    if (!this.conns.delete(connId)) return;
    if (this.store) {
      void this.dispatchAsync({ type: 'disconnect', connId });
    } else {
      this.dispatch({ type: 'disconnect', connId });
    }
  }

  participantOf(connId: string): string | undefined {
    return this.current.seats.find((seat) => seat.connId === connId)?.id;
  }

  get hasPassword(): boolean {
    return this.passwordRecord !== null;
  }

  /**
   * Constant-time session token verification against stored hashed verifiers (spec 018, AC-018-04).
   * Returns the matching non-banned seat id, or `undefined` when invalid/forged.
   */
  matchSessionToken(sessionToken: string | undefined): string | undefined {
    if (!sessionToken) return undefined;
    for (const seat of this.current.seats) {
      if (this.current.bannedClientIds.includes(seat.clientId)) continue;
      if (verifySessionToken(sessionToken, seat.token)) return seat.id;
      if (
        seat.connId === null &&
        seat.previousToken !== null &&
        verifySessionToken(sessionToken, seat.previousToken)
      ) {
        return seat.id;
      }
    }
    return undefined;
  }

  /** Whether `sessionToken` belongs to a live, non-banned seat that may bypass lock/password. */
  canResume(sessionToken: string | undefined): boolean {
    return this.matchSessionToken(sessionToken) !== undefined;
  }

  isBanned(clientId: string): boolean {
    return this.current.bannedClientIds.includes(clientId);
  }

  /** Constant-time salted scrypt verification (spec 014, AC-014-15). */
  verifyPassword(candidate: string): boolean {
    if (!this.passwordRecord) return true;
    const derived = scryptSync(candidate, this.passwordRecord.salt, SCRYPT_KEY_LEN, SCRYPT_PARAMS);
    return (
      derived.length === this.passwordRecord.hash.length &&
      timingSafeEqual(derived, this.passwordRecord.hash)
    );
  }

  /** Host-only password setter/clearer; hash stays strictly on this Room instance (spec 014). */
  setPassword(participantId: string, rawPassword: string | null): Signal[] {
    if (this.disposed) return [];
    const prepared = this.preparePassword(participantId, rawPassword);
    if (!prepared.ok) return prepared.signals;
    this.passwordRecord = prepared.record;
    return this.dispatch({
      type: 'setHasPassword',
      participantId,
      hasPassword: prepared.record !== null,
    });
  }

  async setPasswordAsync(participantId: string, rawPassword: string | null): Promise<Signal[]> {
    if (!this.store) return this.setPassword(participantId, rawPassword);
    return this.enqueue(async () => {
      if (this.disposed) return [];
      const prepared = this.preparePassword(participantId, rawPassword);
      if (!prepared.ok) return prepared.signals;
      return this.applyDistributed(
        { type: 'setHasPassword', participantId, hasPassword: prepared.record !== null },
        prepared.record,
      );
    });
  }

  private preparePassword(
    participantId: string,
    rawPassword: string | null,
  ): { ok: true; record: PasswordRecord | null } | { ok: false; signals: Signal[] } {
    const seat = this.current.seats.find((candidate) => candidate.id === participantId);
    if (!seat || this.current.hostId !== participantId) {
      if (seat?.connId) this.conns.get(seat.connId)?.send({ type: 'error', code: 'not_allowed' });
      return { ok: false, signals: [{ kind: 'rejected', code: 'not_allowed' }] };
    }
    const normalized = rawPassword === null ? '' : rawPassword.trim();
    if (normalized.length === 0) return { ok: true, record: null };
    const salt = randomBytes(SCRYPT_SALT_LEN);
    const hash = scryptSync(normalized, salt, SCRYPT_KEY_LEN, SCRYPT_PARAMS);
    return { ok: true, record: { salt, hash } };
  }

  /**
   * Synchronous single-container dispatch path (unchanged default, AC-018-01).
   */
  dispatch(event: RoomEvent): Signal[] {
    if (this.disposed) return [];
    const { clock, random, words } = this.deps;
    const startedAt = this.telemetry.now();
    const now = clock.now();
    const previous = this.current;
    const { state, effects } = reduce(previous, event, { now, random, words });
    this.current = state;
    return this.runEffectsAndObserve(previous, event, state, effects, now, startedAt);
  }

  /**
   * Serialized, lease-fenced async dispatch (spec 018, AC-018-05, AC-018-06, AC-018-09).
   * In single-container mode, executes synchronously and resolves immediately.
   */
  async dispatchAsync(event: RoomEvent): Promise<Signal[]> {
    if (!this.store) return this.dispatch(event);
    return this.enqueue(() => this.applyDistributed(event, this.passwordRecord));
  }

  /**
   * Waits for all queued async room operations to finish (used by tests and takeover orchestration).
   */
  async flush(): Promise<void> {
    await this.queue;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async applyDistributed(
    event: RoomEvent,
    candidatePassword: PasswordRecord | null,
  ): Promise<Signal[]> {
    if (this.disposed || this.fenced || !this.store) return [];
    const { clock, random, words } = this.deps;
    const now = clock.now();
    if (now >= this.leaseExpiresAt) {
      this.handleFencingLoss('expired');
      return [];
    }

    const startedAt = this.telemetry.now();
    const previous = this.current;
    const { state, effects } = reduce(previous, event, { now, random, words });

    if (shouldCheckpoint(previous, event, state)) {
      const checkpointStarted = this.telemetry.now();
      const payload = serializeCheckpoint(state, candidatePassword, {
        fencingToken: this.fencingToken,
        revision: this.revision + 1,
      });
      try {
        const result = await this.store.commit(
          this.code,
          this.fencingToken,
          this.revision,
          payload,
        );
        const seconds = (this.telemetry.now() - checkpointStarted) / 1000;
        if (!result.ok) {
          this.telemetry.record('checkpointDuration', seconds, { 'kritzel.outcome': 'rejected' });
          this.telemetry.count('fencingRejections');
          this.handleFencingLoss('lost');
          return [];
        }
        this.telemetry.record('checkpointDuration', seconds, { 'kritzel.outcome': 'ok' });
        this.revision = result.revision;
        this.leaseExpiresAt = Math.max(this.leaseExpiresAt, clock.now() + this.store.leaseTtlMs);
      } catch (error) {
        const seconds = (this.telemetry.now() - checkpointStarted) / 1000;
        this.telemetry.record('checkpointDuration', seconds, { 'kritzel.outcome': 'failed' });
        this.telemetry.count('storeOutages');
        // Fail closed: do NOT commit `this.current`, do NOT execute effects or award points (AC-018-06).
        if (event.type === 'join') {
          const conn = this.conns.get(event.connId);
          conn?.send({ type: 'error', code: 'store_unavailable' });
          this.conns.delete(event.connId);
          conn?.close();
        }
        if (clock.now() >= this.leaseExpiresAt) {
          this.handleFencingLoss('expired');
        }
        if (error instanceof StoreUnavailableError) {
          return [{ kind: 'rejected', code: 'store_unavailable' }];
        }
        return [{ kind: 'rejected', code: 'store_unavailable' }];
      }
    }

    // Re-check after awaiting I/O in case a concurrent lease renewal fenced or disposed us.
    if (this.disposed || this.fenced) return [];

    this.passwordRecord = candidatePassword;
    this.current = state;

    if (event.type === 'recover' && previous.phase === 'drawing') {
      this.telemetry.count('turnRetries');
    }
    if (event.type === 'join' && this.takenOverAt !== null && event.resumedSeatId) {
      const recoverySeconds = Math.max(0, clock.now() - this.takenOverAt) / 1000;
      this.telemetry.record('recoveryReconnectDuration', recoverySeconds);
      this.takenOverAt = null;
    }

    return this.runEffectsAndObserve(previous, event, state, effects, clock.now(), startedAt);
  }

  private runEffectsAndObserve(
    previous: RoomState,
    event: RoomEvent,
    state: RoomState,
    effects: readonly Effect[],
    now: number,
    startedAt: number,
  ): Signal[] {
    let disposing = false;
    for (const effect of effects) {
      if (disposing || this.disposed || this.fenced) break;
      switch (effect.type) {
        case 'send':
          for (const connId of effect.conns) this.conns.get(connId)?.send(effect.message);
          break;
        case 'broadcastState':
          for (const seat of state.seats) {
            if (!seat.connId) continue;
            this.conns
              .get(seat.connId)
              ?.send({ type: 'room.state', state: viewFor(state, seat.id, now) });
          }
          break;
        case 'close': {
          const conn = this.conns.get(effect.connId);
          this.conns.delete(effect.connId);
          conn?.close();
          break;
        }
        case 'setTimer':
          this.setTimer(effect.key, effect.at);
          break;
        case 'clearTimer':
          this.clearTimer(effect.key);
          break;
        case 'dispose':
          disposing = true;
          break;
      }
    }

    // Recorded after the fan-out, so durations and spans include it.
    const signals = this.telemetry.enabled
      ? this.observer.observe(previous, event, state, effects, now)
      : [];
    this.telemetry.roomSignals(signals, startedAt);
    if (disposing) {
      const store = this.store;
      const token = this.fencingToken;
      this.dispose();
      if (store && !this.fenced) {
        void store.release(this.code, token).catch(() => undefined);
      }
    }
    return signals;
  }

  private armLeaseRenewal(): void {
    this.clearLeaseRenewal();
    if (this.disposed || this.fenced || !this.store) return;
    const store = this.store;
    this.cancelLeaseTimer = this.deps.clock.setTimer(
      this.deps.clock.now() + store.leaseRenewMs,
      () => {
        this.cancelLeaseTimer = null;
        void this.enqueue(async () => {
          if (this.disposed || this.fenced) return;
          try {
            const res = await store.renew(this.code, this.fencingToken);
            if (!res.ok) {
              this.telemetry.count('fencingRejections');
              this.handleFencingLoss('lost');
              return;
            }
            this.leaseExpiresAt = this.deps.clock.now() + store.leaseTtlMs;
            this.armLeaseRenewal();
          } catch {
            this.telemetry.count('storeOutages');
            if (this.deps.clock.now() >= this.leaseExpiresAt) {
              this.handleFencingLoss('expired');
            } else {
              this.armLeaseRenewal();
            }
          }
        });
      },
    );
  }

  private clearLeaseRenewal(): void {
    this.cancelLeaseTimer?.();
    this.cancelLeaseTimer = null;
  }

  /**
   * Immediately fences this stale owner: halts dispatch, cancels all timers, closes every socket
   * without broadcasting stale state, and disposes the room (spec 018, AC-018-05, AC-018-06).
   */
  private handleFencingLoss(cause: 'lost' | 'expired'): void {
    if (this.disposed) return;
    this.fenced = true;
    this.telemetry.count('leaseEvents', { 'kritzel.lease.event': cause });
    this.dispose();
  }

  /** Tells everyone the server is stopping and closes the room. */
  shutdown(): void {
    if (this.disposed) return;
    this.telemetry.roomSignals(
      this.observer.closed(this.current, 'shutdown', this.deps.clock.now()),
      this.telemetry.now(),
    );
    for (const conn of this.conns.values()) conn.send({ type: 'server.shutdown' });
    this.dispose();
  }

  private setTimer(key: string, at: number): void {
    this.clearTimer(key);
    const cancel = this.deps.clock.setTimer(at, () => {
      this.timers.delete(key);
      if (this.store) {
        void this.dispatchAsync({ type: 'timer', key });
      } else {
        this.dispatch({ type: 'timer', key });
      }
    });
    this.timers.set(key, cancel);
  }

  private clearTimer(key: string): void {
    this.timers.get(key)?.();
    this.timers.delete(key);
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearLeaseRenewal();
    this.passwordRecord = null;
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
    for (const conn of this.conns.values()) conn.close();
    this.conns.clear();
    this.deps.onDispose(this.code);
  }
}
