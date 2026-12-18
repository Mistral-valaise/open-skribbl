import { randomBytes, randomUUID } from 'node:crypto';
import {
  clientMessageSchema,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  RATE_LIMITS,
  WS_LIMITS,
  type ClientMessage,
  type ErrorCode,
  type JoinMessage,
  type RoomEvent,
  type ServerMessage,
} from '@kritzel/shared';
import { SpanKind } from '@opentelemetry/api';
import type { WebSocket } from 'ws';
import type { Logger } from './app.js';
import type { Clock } from './clock.js';
import { TokenBucket, WindowCounter, type BoundedBucketMap } from './rateLimit.js';
import type { RoomRegistry } from './rooms/registry.js';
import type { Room } from './rooms/room.js';
import {
  bounded,
  DRAW_SPAN_SAMPLE_EVERY,
  EXCLUDED_JOIN_REASONS,
  spanNameForWs,
} from './telemetry/contract.js';
import type { Signal } from './telemetry/observe.js';
import { noopTelemetry, type Telemetry } from './telemetry/telemetry.js';
import { remoteParent } from './telemetry/traceparent.js';

export interface GatewayOptions {
  telemetry?: Telemetry;
  /** Accept a W3C `traceparent` on join (spec 015, "Browser measurements"). */
  acceptTraceparent?: boolean;
  /** Milliseconds an unjoined socket has to send `join` before closing (spec 014). */
  preJoinTimeoutMs?: number;
  /** Milliseconds between server ping frames (spec 014). */
  heartbeatIntervalMs?: number;
  /** Outbound buffered bytes ceiling before terminating a slow client (spec 014). */
  maxBufferedBytes?: number;
  /** Connecting client IP for per-IP/room password rate limiting (spec 014). */
  clientIp?: string;
  /** Shared bounded rate-limit table for room password authentication attempts (spec 014). */
  authBuckets?: BoundedBucketMap;
}

/** What handling one inbound frame came to. */
interface Handled {
  /** The error code sent back, if the message was refused. */
  code?: ErrorCode;
  signals: readonly Signal[];
}

/**
 * One WebSocket connection: parses, validates and rate-limits inbound
 * messages and turns them into room events (docs/ARCHITECTURE.md §4, spec 014).
 */
export function handleConnection(
  socket: WebSocket,
  registry: RoomRegistry,
  clock: Clock,
  log: Logger = () => undefined,
  options: GatewayOptions = {},
): void {
  const telemetry = options.telemetry ?? noopTelemetry;
  const preJoinTimeoutMs = options.preJoinTimeoutMs ?? WS_LIMITS.preJoinTimeoutMs;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? WS_LIMITS.heartbeatIntervalMs;
  const maxBufferedBytes = options.maxBufferedBytes ?? WS_LIMITS.maxBufferedBytes;

  const connId = randomUUID();
  const startedClock = clock.now();
  const buckets = {
    draw: new TokenBucket(RATE_LIMITS.draw.burst, RATE_LIMITS.draw.perSecond, startedClock),
    chat: new TokenBucket(RATE_LIMITS.chat.burst, RATE_LIMITS.chat.perSecond, startedClock),
    gallery: new TokenBucket(
      RATE_LIMITS.gallery.burst,
      RATE_LIMITS.gallery.perSecond,
      startedClock,
    ),
    settings: new TokenBucket(
      RATE_LIMITS.settings.burst,
      RATE_LIMITS.settings.perSecond,
      startedClock,
    ),
    like: new TokenBucket(RATE_LIMITS.like.burst, RATE_LIMITS.like.perSecond, startedClock),
    reaction: new TokenBucket(
      RATE_LIMITS.reaction.burst,
      RATE_LIMITS.reaction.perSecond,
      startedClock,
    ),
    control: new TokenBucket(
      RATE_LIMITS.control.burst,
      RATE_LIMITS.control.perSecond,
      startedClock,
    ),
  };
  const drops = new WindowCounter(RATE_LIMITS.dropWindowMs);
  let room: Room | undefined;
  let drawOps = 0;
  let closed = false;

  let cancelPreJoin: (() => void) | null = null;
  let cancelHeartbeat: (() => void) | null = null;
  let alive = true;

  const clearPreJoin = () => {
    cancelPreJoin?.();
    cancelPreJoin = null;
  };
  const clearHeartbeat = () => {
    cancelHeartbeat?.();
    cancelHeartbeat = null;
  };
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearPreJoin();
    clearHeartbeat();
    room?.detach(connId);
  };

  // Pre-join handshake deadline (AC-014-04): close sockets that connect and never join.
  cancelPreJoin = clock.setTimer(startedClock + preJoinTimeoutMs, () => {
    cancelPreJoin = null;
    if (!room && !closed && socket.readyState === socket.OPEN) {
      log('debug', 'pre-join timeout');
      socket.close(1008, 'join timeout');
    }
  });

  // Server-initiated ping/pong keepalive (AC-014-05): reap half-open/unresponsive sockets.
  const armHeartbeat = () => {
    clearHeartbeat();
    if (closed) return;
    cancelHeartbeat = clock.setTimer(clock.now() + heartbeatIntervalMs, () => {
      cancelHeartbeat = null;
      if (closed || socket.readyState !== socket.OPEN) return;
      if (!alive) {
        log('debug', 'heartbeat timeout', { room: room?.code });
        socket.terminate();
        return;
      }
      alive = false;
      socket.ping();
      armHeartbeat();
    });
  };
  socket.on('pong', () => {
    alive = true;
  });
  armHeartbeat();

  const send = (message: ServerMessage) => {
    if (socket.readyState !== socket.OPEN) return;
    // Slow-client backpressure protection (AC-014-06).
    if (socket.bufferedAmount > maxBufferedBytes) {
      log('warn', 'slow client evicted', { room: room?.code });
      socket.terminate();
      return;
    }
    socket.send(JSON.stringify(message));
  };
  const drop = (code: ErrorCode): Handled => {
    log('debug', 'message rejected', { code, room: room?.code });
    send({ type: 'error', code });
    if (drops.add(clock.now()) >= RATE_LIMITS.dropsToClose)
      socket.close(1008, 'too many rejected messages');
    return { code, signals: [] };
  };
  /** Refuses a join before it reaches a room; the room's observer never sees it. */
  const refuse = (code: ErrorCode, message: JoinMessage, startedAt: number): Handled => {
    send({ type: 'error', code });
    socket.close(1008, code);
    const signals: Signal[] = [
      {
        kind: 'join',
        outcome: 'rejected',
        reason: code,
        role: message.role,
        validity: EXCLUDED_JOIN_REASONS.includes(code) ? 'excluded' : 'valid',
      },
    ];
    telemetry.roomSignals(signals, startedAt);
    return { code, signals };
  };

  const handle = (message: ClientMessage | undefined, startedAt: number): Handled => {
    if (!message) return drop('bad_request');

    if (message.type === 'join') {
      if (room) return drop('bad_request');
      if (message.protocolVersion !== PROTOCOL_VERSION) {
        return refuse('version_mismatch', message, startedAt);
      }
      const target = registry.get(message.roomCode);
      if (!target) return refuse('room_not_found', message, startedAt);

      const resuming = target.canResume(message.sessionToken);
      if (!resuming) {
        if (target.isBanned(message.clientId)) {
          return refuse('kicked', message, startedAt);
        }
        if (target.state.locked) {
          return refuse('room_locked', message, startedAt);
        }
        if (target.hasPassword) {
          const authKey = `${options.clientIp ?? 'unknown'}:${target.code}`;
          if (options.authBuckets && !options.authBuckets.take(authKey, clock.now())) {
            telemetry.count('rateLimitHits', { 'kritzel.scope': 'control' });
            return refuse('rate_limited', message, startedAt);
          }
          const candidate = message.password?.trim() ?? '';
          if (candidate.length === 0) {
            return refuse('password_required', message, startedAt);
          }
          if (!target.verifyPassword(candidate)) {
            return refuse('wrong_password', message, startedAt);
          }
        }
      }

      clearPreJoin();
      room = target;
      room.attach({ id: connId, send, close: () => socket.close(1000) });
      log('info', 'participant connecting', { room: room.code, seats: room.state.seats.length });
      const signals = room.dispatch({
        type: 'join',
        connId,
        newId: randomBytes(6).toString('base64url'),
        newToken: randomBytes(16).toString('base64url'),
        nickname: message.nickname,
        avatar: message.avatar,
        role: message.role,
        clientId: message.clientId,
        sessionToken: message.sessionToken,
      });
      const join = signals.find((signal) => signal.kind === 'join');
      return {
        code: join?.outcome === 'rejected' && join.reason !== 'none' ? join.reason : undefined,
        signals,
      };
    }

    const participantId = room?.participantOf(connId);
    if (!room || !participantId) return drop('bad_request');

    const scope = rateLimitScope(message.type);
    if (scope !== null && !buckets[scope].take(clock.now())) {
      telemetry.count('rateLimitHits', { 'kritzel.scope': scope });
      return drop('rate_limited');
    }

    if (message.type === 'room.password.set') {
      const signals = room.setPassword(participantId, message.password);
      return { code: signals.find((signal) => signal.kind === 'rejected')?.code, signals };
    }

    const signals = room.dispatch(toEvent(message, participantId));
    return { code: signals.find((signal) => signal.kind === 'rejected')?.code, signals };
  };

  socket.on('message', (data, isBinary) => {
    const startedAt = telemetry.now();
    const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    let message: ClientMessage | undefined;
    if (!isBinary && raw.byteLength <= MAX_FRAME_BYTES) {
      try {
        message = clientMessageSchema.parse(JSON.parse(raw.toString('utf8')));
      } catch {
        message = undefined;
      }
    }
    if (!telemetry.enabled) {
      handle(message, startedAt);
      return;
    }

    const type = message?.type ?? 'invalid';
    // Drawing is by far the most frequent message; only a sample of it is traced.
    const traced = type !== 'draw.op' || drawOps++ % DRAW_SPAN_SAMPLE_EVERY === 0;
    const labels = { 'kritzel.ws.message.type': type } as const;
    const handled = traced
      ? telemetry.span(
          spanNameForWs(type),
          {
            kind: SpanKind.SERVER,
            labels: {
              ...labels,
              'network.protocol.name': 'websocket',
            },
            parent:
              options.acceptTraceparent && message?.type === 'join'
                ? remoteParent(message.traceparent)
                : undefined,
          },
          (span) => {
            const result = handle(message, startedAt);
            span.setAttribute('kritzel.outcome', result.code ? 'rejected' : 'accepted');
            if (result.code)
              span.setAttribute('kritzel.reason', bounded('kritzel.reason', result.code));
            if (room) {
              let players = 0;
              let spectators = 0;
              for (const seat of room.state.seats) {
                if (seat.role === 'spectator') spectators += 1;
                else players += 1;
              }
              span.setAttribute('kritzel.room.phase', room.state.phase);
              span.setAttribute('kritzel.language', room.state.settings.language);
              span.setAttribute('kritzel.game.mode', room.state.settings.mode);
              span.setAttribute('kritzel.players.count', players);
              span.setAttribute('kritzel.spectators.count', spectators);
            }
            return result;
          },
        )
      : handle(message, startedAt);

    const seconds = (telemetry.now() - startedAt) / 1000;
    telemetry.count('wsMessages', {
      ...labels,
      'kritzel.outcome': handled.code ? 'rejected' : 'accepted',
    });
    if (handled.code) {
      telemetry.count('messagesRejected', { ...labels, 'kritzel.reason': handled.code });
    }
    telemetry.record('wsMessageDuration', seconds, labels);
    for (const signal of handled.signals) {
      if (signal.kind === 'join' && signal.outcome !== 'rejected') {
        telemetry.record('joinDuration', seconds, { 'kritzel.outcome': signal.outcome });
      } else if (signal.kind === 'drawRelayed') {
        telemetry.record('drawingRelayDuration', seconds);
      }
    }
  });

  socket.on('close', cleanup);
  socket.on('error', () => {
    cleanup();
    socket.terminate();
  });
}

type RateScope = 'draw' | 'chat' | 'gallery' | 'settings' | 'like' | 'reaction' | 'control';

function rateLimitScope(type: Exclude<ClientMessage, { type: 'join' }>['type']): RateScope | null {
  switch (type) {
    case 'leave':
      return null;
    case 'draw.op':
      return 'draw';
    case 'chat.send':
      return 'chat';
    case 'gallery.get':
      return 'gallery';
    case 'settings.update':
      return 'settings';
    case 'like.set':
      return 'like';
    case 'reaction.send':
      return 'reaction';
    case 'game.start':
    case 'game.playAgain':
    case 'game.pause':
    case 'game.resume':
    case 'game.returnToLobby':
    case 'turn.skip':
    case 'room.lock':
    case 'room.password.set':
    case 'host.transfer':
    case 'player.role.set':
    case 'player.team.set':
    case 'teams.shuffle':
    case 'player.kick':
    case 'word.choose':
      return 'control';
  }
}

function toEvent(
  message: Exclude<ClientMessage, { type: 'join' } | { type: 'room.password.set' }>,
  participantId: string,
): RoomEvent {
  switch (message.type) {
    case 'leave':
      return { type: 'leave', participantId };
    case 'settings.update':
      return { type: 'updateSettings', participantId, patch: message.settings };
    case 'game.start':
      return { type: 'startGame', participantId };
    case 'game.playAgain':
      return { type: 'playAgain', participantId };
    case 'game.pause':
      return { type: 'pauseGame', participantId };
    case 'game.resume':
      return { type: 'resumeGame', participantId };
    case 'game.returnToLobby':
      return { type: 'returnToLobby', participantId };
    case 'turn.skip':
      return { type: 'skipTurn', participantId };
    case 'room.lock':
      return { type: 'setLock', participantId, locked: message.locked };
    case 'host.transfer':
      return { type: 'transferHost', participantId, targetId: message.playerId };
    case 'player.role.set':
      return { type: 'setRole', participantId, role: message.role };
    case 'player.team.set':
      return {
        type: 'setTeam',
        participantId,
        team: message.team,
        ...(message.playerId === undefined ? {} : { targetId: message.playerId }),
      };
    case 'teams.shuffle':
      return { type: 'shuffleTeams', participantId };
    case 'player.kick':
      return { type: 'kick', participantId, targetId: message.playerId };
    case 'word.choose':
      return { type: 'chooseWord', participantId, index: message.index };
    case 'draw.op':
      return { type: 'drawOp', participantId, op: message.op };
    case 'chat.send':
      return { type: 'chat', participantId, text: message.text };
    case 'reaction.send':
      return { type: 'reaction', participantId, emoji: message.emoji };
    case 'like.set':
      return { type: 'like', participantId, value: message.value };
    case 'gallery.get':
      return { type: 'galleryGet', participantId, turnIndex: message.turnIndex };
  }
}
