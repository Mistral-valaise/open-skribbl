import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { loadWordLists } from '@kritzel/content';
import {
  DRAIN_LIMITS,
  HTTP_RATE_LIMITS,
  LANGUAGES,
  MAX_FRAME_BYTES,
  WS_LIMITS,
  type Difficulty,
  type Language,
} from '@kritzel/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { createAdminServer } from './admin.js';
import { systemClock, type Clock } from './clock.js';
import type { ProxyTrust } from './config.js';
import { handleConnection } from './gateway.js';
import { BoundedBucketMap } from './rateLimit.js';
import { RELAY_HOP_HEADER, verifyPeerRelayHeaders, type PeerRelayConfig } from './relay.js';
import { RoomRegistry, ServerDrainingError, ServerFullError } from './rooms/registry.js';
import { StoreUnavailableError, type DistributedStore } from './rooms/store.js';
import { SPANS } from './telemetry/contract.js';
import { instrumentHttp } from './telemetry/http.js';
import { registerRum } from './telemetry/rum.js';
import { noopTelemetry, type Telemetry } from './telemetry/telemetry.js';

/** Structured log sink; the default discards everything (tests). */
export type Logger = (
  level: 'debug' | 'info' | 'warn' | 'error',
  msg: string,
  context?: Record<string, unknown>,
) => void;

export interface AppOptions {
  maxRooms?: number;
  adminToken?: string | null;
  trustProxy?: ProxyTrust;
  /** Explicit WebSocket Origin allowlist; empty means same-origin against the effective request host (spec 014). */
  allowedOrigins?: readonly string[];
  /** Whether `/ws` upgrades without an Origin header are accepted (spec 014). */
  allowAbsentOrigin?: boolean;
  /** Global concurrent WebSocket connection cap (spec 014). */
  maxWsConnections?: number;
  /** Per-IP concurrent WebSocket connection cap (spec 014). */
  maxWsConnectionsPerIp?: number;
  /** Pre-join handshake deadline in milliseconds (spec 014). */
  preJoinTimeoutMs?: number;
  /** Keepalive ping/pong interval in milliseconds (spec 014). */
  heartbeatIntervalMs?: number;
  /** Outbound buffered bytes ceiling before terminating a slow client (spec 014). */
  maxBufferedBytes?: number;
  log?: Logger;
  /** Records nothing unless given (spec 015). */
  telemetry?: Telemetry;
  /** Offer and accept browser measurements (spec 015). */
  rum?: boolean;
  clock?: Clock;
  random?: () => number;
  words?: (language: Language, difficulty: Difficulty) => readonly string[];
  /** Directory of the built web app; served when it exists. */
  webDir?: string;
  /** Optional distributed lease/checkpoint store (spec 018). Unset keeps single-container default. */
  store?: DistributedStore;
  /** Optional 1-hop authenticated internal peer relay config (spec 018). */
  peerRelay?: PeerRelayConfig;
}

export interface App {
  server: FastifyInstance;
  adminServer: FastifyInstance;
  registry: RoomRegistry;
}

/** Specs 012 & 014: only the app's own origin, plus data and blob images for avatars and exports. */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=()';

/**
 * Validates the WebSocket upgrade `Origin` header against an explicit allowlist
 * or the effective request host and protocol (spec 014, AC-014-01 and AC-014-02).
 */
export function isOriginAllowed(params: {
  originHeader: string | undefined;
  requestHost: string;
  requestProtocol: string;
  allowedOrigins: ReadonlySet<string>;
  allowAbsentOrigin: boolean;
}): boolean {
  const { originHeader, requestHost, requestProtocol, allowedOrigins, allowAbsentOrigin } = params;
  if (originHeader === undefined) return allowAbsentOrigin;

  let originUrl: URL;
  try {
    originUrl = new URL(originHeader);
  } catch {
    return false;
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false;

  if (allowedOrigins.size > 0) {
    return allowedOrigins.has(originUrl.origin);
  }

  if (!requestHost) return false;
  const proto = requestProtocol === 'https' ? 'https' : 'http';
  let expectedUrl: URL;
  try {
    expectedUrl = new URL(`${proto}://${requestHost}`);
  } catch {
    return false;
  }
  if (originUrl.host !== expectedUrl.host) return false;
  if (proto === 'https' && originUrl.protocol !== 'https:') return false;
  return true;
}

/** Next to the source in development (`apps/web/dist`), next to the bundle in production. */
function defaultWebDir(): string {
  const candidates = ['./web', '../../web/dist'].map((path) =>
    fileURLToPath(new URL(path, import.meta.url)),
  );
  return candidates.find((path) => existsSync(join(path, 'index.html'))) ?? candidates[0]!;
}

/** HTTP API, static files and the WebSocket endpoint (docs/ARCHITECTURE.md §4 and §6). */
export async function createApp(options: AppOptions = {}): Promise<App> {
  const clock = options.clock ?? systemClock;
  const log: Logger = options.log ?? (() => undefined);
  const telemetry = options.telemetry ?? noopTelemetry;
  const wordLists = options.words ? null : loadWordLists();
  const allowedOriginSet = new Set(
    (options.allowedOrigins ?? []).map((entry) => new URL(entry).origin),
  );
  const allowAbsentOrigin = options.allowAbsentOrigin ?? allowedOriginSet.size === 0;
  const maxWsConnections = options.maxWsConnections ?? WS_LIMITS.maxConnections;
  const maxWsConnectionsPerIp = options.maxWsConnectionsPerIp ?? WS_LIMITS.maxConnectionsPerIp;
  const preJoinTimeoutMs = options.preJoinTimeoutMs ?? WS_LIMITS.preJoinTimeoutMs;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? WS_LIMITS.heartbeatIntervalMs;
  const maxBufferedBytes = options.maxBufferedBytes ?? WS_LIMITS.maxBufferedBytes;

  const registry = new RoomRegistry(
    {
      onRoomDisposed: (code, rooms) => log('info', 'room disposed', { room: code, rooms }),
      clock,
      random: options.random ?? Math.random,
      randomInt: options.random ? (max) => Math.floor(options.random!() * max) : undefined,
      words: options.words ?? ((language, difficulty) => wordLists!.get(language, difficulty)),
      telemetry,
      store: options.store,
    },
    options.maxRooms ?? 500,
  );

  const server = Fastify({ trustProxy: options.trustProxy ?? false });
  // Before any route, so every route inherits the hooks.
  const http = instrumentHttp(server, telemetry, {
    activeRooms: () => registry.size,
    wsConnections: () => server.websocketServer?.clients.size ?? 0,
  });
  await server.register(fastifyWebsocket, {
    options: { maxPayload: MAX_FRAME_BYTES * 4 },
    // Tell participants before their sockets close (spec 007, "Shutdown").
    preClose(done) {
      registry.shutdown();
      for (const client of server.websocketServer.clients) client.close(1001);
      done();
    },
  });

  server.addHook('onSend', async (_request, reply) => {
    reply.header('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Permissions-Policy', PERMISSIONS_POLICY);
  });

  server.get('/healthz', async () => ({ status: 'ok' }));

  server.get('/readyz', async (_request, reply) => {
    if (!options.store) return { status: 'ok', mode: 'single' };
    const reachable = await options.store.ping();
    if (!reachable)
      return reply.code(503).send({ status: 'store_unavailable', mode: 'distributed' });
    return { status: 'ok', mode: 'distributed' };
  });

  const creationBuckets = new BoundedBucketMap({
    burst: HTTP_RATE_LIMITS.roomCreatePerMinute,
    perSecond: HTTP_RATE_LIMITS.roomCreatePerMinute / 60,
    maxEntries: HTTP_RATE_LIMITS.maxBuckets,
    ttlMs: HTTP_RATE_LIMITS.bucketTtlMs,
  });
  const lookupBuckets = new BoundedBucketMap({
    burst: HTTP_RATE_LIMITS.roomLookupPerMinute,
    perSecond: HTTP_RATE_LIMITS.roomLookupPerMinute / 60,
    maxEntries: HTTP_RATE_LIMITS.maxBuckets,
    ttlMs: HTTP_RATE_LIMITS.bucketTtlMs,
  });
  const authBuckets = new BoundedBucketMap({
    burst: HTTP_RATE_LIMITS.roomAuthPerMinute,
    perSecond: HTTP_RATE_LIMITS.roomAuthPerMinute / 60,
    maxEntries: HTTP_RATE_LIMITS.maxBuckets,
    ttlMs: HTTP_RATE_LIMITS.bucketTtlMs,
  });

  server.post('/api/rooms', async (request, reply) =>
    http.within(request, async () =>
      telemetry.span(SPANS.roomCreate, {}, async (span) => {
        const refused = (
          reason: 'rate_limited' | 'server_full' | 'server_draining' | 'store_unavailable',
        ) => {
          span.setAttribute('kritzel.outcome', 'rejected');
          span.setAttribute('kritzel.reason', reason);
          telemetry.count('roomsCreated', {
            'kritzel.outcome': 'rejected',
            'kritzel.reason': reason,
          });
        };
        const now = clock.now();
        if (!creationBuckets.take(request.ip, now)) {
          refused('rate_limited');
          telemetry.count('rateLimitHits', { 'kritzel.scope': 'room_create' });
          return reply.code(429).send({ error: 'rate_limited' });
        }

        const body = (request.body ?? {}) as { language?: unknown };
        const language = LANGUAGES.find((candidate) => candidate === body.language) ?? 'en';
        span.setAttribute('kritzel.language', language);
        try {
          const room = registry.isDistributed
            ? await registry.createAsync(language)
            : registry.create(language);
          span.setAttribute('kritzel.outcome', 'created');
          span.setAttribute('kritzel.rooms.active', registry.size);
          telemetry.count('roomsCreated', {
            'kritzel.outcome': 'created',
            'kritzel.reason': 'none',
          });
          log('info', 'room created', { room: room.code, rooms: registry.size });
          return reply.code(201).send({ code: room.code });
        } catch (error) {
          if (error instanceof ServerDrainingError) {
            refused('server_draining');
            log('info', 'room refused', { reason: 'server_draining', rooms: registry.size });
            return reply
              .header('Retry-After', String(DRAIN_LIMITS.retryAfterSeconds))
              .code(503)
              .send({ error: 'server_draining' });
          }
          if (error instanceof StoreUnavailableError) {
            refused('store_unavailable');
            log('warn', 'room refused', { reason: 'store_unavailable', rooms: registry.size });
            return reply.code(503).send({ error: 'store_unavailable' });
          }
          if (error instanceof ServerFullError) {
            refused('server_full');
            log('warn', 'room refused', { reason: 'server_full', rooms: registry.size });
            return reply.code(503).send({ error: 'server_full' });
          }
          throw error;
        }
      }),
    ),
  );

  server.get<{ Params: { code: string } }>('/api/rooms/:code', async (request, reply) => {
    if (!lookupBuckets.take(request.ip, clock.now())) {
      telemetry.count('rateLimitHits', { 'kritzel.scope': 'room_lookup' });
      return reply.code(429).send({ error: 'rate_limited' });
    }
    try {
      const info = await registry.lookupInfo(request.params.code);
      if (!info) return reply.code(404).send({ error: 'room_not_found' });
      return info;
    } catch (error) {
      if (error instanceof StoreUnavailableError) {
        return reply.code(503).send({ error: 'store_unavailable' });
      }
      throw error;
    }
  });

  const rum = (options.rum ?? false) && telemetry.enabled;
  registerRum(server, { telemetry, clock, enabled: rum });

  let activeWsTotal = 0;
  const activeWsByIp = new Map<string, number>();
  const wsReleases = new WeakMap<object, () => void>();
  const wsRelayHops = new WeakMap<object, number>();

  server.get(
    '/ws',
    {
      websocket: true,
      preValidation: async (request, reply) => {
        const hasRelayHeader = request.headers[RELAY_HOP_HEADER] !== undefined;
        if (hasRelayHeader) {
          if (!options.peerRelay) {
            log('warn', 'peer relay rejected', { reason: 'relay_disabled' });
            return reply.code(403).send({ error: 'forbidden_origin' });
          }
          const verified = verifyPeerRelayHeaders({
            headers: request.headers,
            config: options.peerRelay,
            nowMs: clock.now(),
          });
          if (!verified.ok) {
            log('warn', 'peer relay rejected', { reason: verified.reason });
            return reply.code(403).send({ error: 'forbidden_origin' });
          }
          wsRelayHops.set(request.raw, verified.hop);
        } else {
          const originHeader =
            typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
          if (
            !isOriginAllowed({
              originHeader,
              requestHost: request.host,
              requestProtocol: request.protocol,
              allowedOrigins: allowedOriginSet,
              allowAbsentOrigin,
            })
          ) {
            log('warn', 'websocket origin rejected', { reason: 'forbidden_origin' });
            return reply.code(403).send({ error: 'forbidden_origin' });
          }
        }

        if (activeWsTotal >= maxWsConnections) {
          log('warn', 'websocket connection refused', { reason: 'server_full' });
          return reply.code(503).send({ error: 'server_full' });
        }

        const ip = request.ip;
        const perIp = activeWsByIp.get(ip) ?? 0;
        if (perIp >= maxWsConnectionsPerIp) {
          log('warn', 'websocket connection refused', { reason: 'too_many_connections' });
          return reply.code(429).send({ error: 'too_many_connections' });
        }

        activeWsTotal += 1;
        activeWsByIp.set(ip, perIp + 1);
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          activeWsTotal = Math.max(0, activeWsTotal - 1);
          const current = (activeWsByIp.get(ip) ?? 1) - 1;
          if (current <= 0) activeWsByIp.delete(ip);
          else activeWsByIp.set(ip, current);
        };
        wsReleases.set(request.raw, release);
        request.raw.socket?.once('close', release);
      },
    },
    (socket, request) => {
      const release = wsReleases.get(request.raw);
      if (release) socket.once('close', release);
      handleConnection(socket, registry, clock, log, {
        telemetry,
        acceptTraceparent: rum,
        preJoinTimeoutMs,
        heartbeatIntervalMs,
        maxBufferedBytes,
        clientIp: request.ip,
        authBuckets,
        peerRelay: options.peerRelay,
        relayHop: wsRelayHops.get(request.raw) ?? 0,
      });
    },
  );

  if (telemetry.enabled) {
    telemetry.observe('roomsActive', () => registry.size);
    telemetry.observe('playersConnected', () => registry.connected().players);
    telemetry.observe('spectatorsConnected', () => registry.connected().spectators);
    telemetry.observe('wsConnectionsActive', () => server.websocketServer.clients.size);
  }

  const webDir = options.webDir ?? defaultWebDir();
  const hasWeb = existsSync(join(webDir, 'index.html'));
  if (hasWeb) {
    await server.register(fastifyStatic, {
      root: webDir,
      // Hashed assets never change; everything else is revalidated.
      cacheControl: false,
      setHeaders(reply, path) {
        const immutable = path.includes('/assets/');
        reply.header(
          'Cache-Control',
          immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    });
  }
  server.setNotFoundHandler((request, reply) => {
    const isPage =
      request.method === 'GET' &&
      !request.url.startsWith('/api/') &&
      !request.url.startsWith('/internal/');
    if (hasWeb && isPage) return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    return reply.code(404).send({ error: 'not_found' });
  });

  const adminServer = createAdminServer(registry, options.adminToken);
  return { server, adminServer, registry };
}
