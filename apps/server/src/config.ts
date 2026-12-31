import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { DISTRIBUTED, WS_LIMITS } from '@kritzel/shared';

/** Optional distributed 2-replica configuration (spec 018). Null when unset (default). */
export interface DistributedConfig {
  storeUrl: string;
  replicaId: string;
  peers: ReadonlyMap<string, string>;
  peerSharedSecret: string;
  leaseTtlMs: number;
}

/** Environment configuration (specs 012, 014 and 015). Every variable is optional. */
export interface Config {
  port: number;
  adminPort: number;
  adminHost: string;
  adminToken: string | null;
  host: string;
  maxRooms: number;
  /** `true` believes every forwarded address; a list only those sent by these proxies. */
  trustProxy: ProxyTrust;
  /** Explicit WebSocket Origin allowlist; empty means same-origin against the effective request host. */
  allowedOrigins: string[];
  /** Whether `/ws` upgrades without an Origin header are accepted. */
  allowAbsentOrigin: boolean;
  maxWsConnections: number;
  maxWsConnectionsPerIp: number;
  preJoinTimeoutMs: number;
  heartbeatIntervalMs: number;
  maxBufferedBytes: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  /** Null when telemetry is off, which is the default (spec 015). */
  telemetry: TelemetrySettings | null;
  /** Browser measurements are offered; only ever true when telemetry is on. */
  rum: boolean;
  /** Optional distributed 2-replica mode (spec 018); null keeps zero-config in-memory default. */
  distributed: DistributedConfig | null;
}

/** What Fastify's `trustProxy` accepts, narrowed to what `TRUST_PROXY` can express (spec 012). */
export type ProxyTrust = boolean | string[];

export const OTLP_PROTOCOLS = ['http/protobuf', 'http/json'] as const;
const SAMPLERS = [
  'always_on',
  'always_off',
  'traceidratio',
  'parentbased_always_on',
  'parentbased_always_off',
  'parentbased_traceidratio',
] as const;

/** The subset of the standard `OTEL_*` variables the server interprets itself (spec 015). */
export interface TelemetrySettings {
  protocol: (typeof OTLP_PROTOCOLS)[number];
  traces: boolean;
  metrics: boolean;
  logs: boolean;
  metricIntervalMs: number;
  sampler: { parentBased: boolean; ratio: number };
}

export class ConfigError extends Error {}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}, got "${raw}"`);
  }
  return value;
}

function oneOf<T extends string>(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: T,
  allowed: readonly T[],
): T {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!allowed.includes(raw as T)) {
    throw new ConfigError(`${name} must be one of ${allowed.join(', ')}, got "${raw}"`);
  }
  return raw as T;
}

/** `10.128.0.0/14`, `fd00::/8` or a single address. */
function isNetwork(value: string): boolean {
  const [address, prefix, ...rest] = value.split('/');
  const family = isIP(address ?? '');
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

/**
 * Spec 012, "Configuration": `true`, `false`, or a comma-separated list of
 * proxy addresses and networks. With a list, forwarded addresses are believed
 * only when the connection comes from one of those proxies, and the address
 * the proxy appended counts, whatever the client wrote into the header.
 *
 * A bare hop count is not offered: it cannot tell a proxy from a client that
 * connects directly, and Fastify refuses it for that reason.
 */
function proxyTrust(env: NodeJS.ProcessEnv): ProxyTrust {
  const raw = (env.TRUST_PROXY ?? '').trim();
  if (raw === '' || raw === 'false') return false;
  if (raw === 'true') return true;
  const networks = raw.split(',').map((entry) => entry.trim());
  if (networks.every(isNetwork)) return networks;
  throw new ConfigError(
    `TRUST_PROXY must be true, false, or a comma-separated list of proxy addresses and networks such as 10.128.0.0/14, got "${raw}"`,
  );
}

function ratio(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new ConfigError(`${name} must be a number between 0 and 1, got "${raw}"`);
  }
  return value;
}

function loadTelemetry(env: NodeJS.ProcessEnv): TelemetrySettings | null {
  const enabled = oneOf(env, 'TELEMETRY_ENABLED', 'false', ['true', 'false']) === 'true';
  // The standard switch wins over the opt-in (spec 015, "Configuration").
  const disabled = oneOf(env, 'OTEL_SDK_DISABLED', 'false', ['true', 'false']) === 'true';
  if (!enabled || disabled) return null;

  const protocol = oneOf(env, 'OTEL_EXPORTER_OTLP_PROTOCOL', 'http/protobuf', [
    ...OTLP_PROTOCOLS,
    'grpc',
  ]);
  if (protocol === 'grpc') {
    throw new ConfigError(
      'OTEL_EXPORTER_OTLP_PROTOCOL=grpc is not supported; use http/protobuf or http/json',
    );
  }
  // One protocol for all signals: a per-signal variable may repeat it, nothing else.
  for (const signal of ['TRACES', 'METRICS', 'LOGS']) {
    const name = `OTEL_EXPORTER_OTLP_${signal}_PROTOCOL`;
    const value = env[name];
    if (value !== undefined && value !== '' && value !== protocol) {
      throw new ConfigError(
        `${name}="${value}" is not supported; all signals use OTEL_EXPORTER_OTLP_PROTOCOL (${protocol})`,
      );
    }
  }
  const exporter = (name: string) => oneOf(env, name, 'otlp', ['otlp', 'none']) === 'otlp';
  const sampler = oneOf(env, 'OTEL_TRACES_SAMPLER', 'parentbased_always_on', SAMPLERS);
  return {
    protocol,
    traces: exporter('OTEL_TRACES_EXPORTER'),
    metrics: exporter('OTEL_METRICS_EXPORTER'),
    logs: exporter('OTEL_LOGS_EXPORTER'),
    metricIntervalMs: integer(env, 'OTEL_METRIC_EXPORT_INTERVAL', 15_000, 1_000, 3_600_000),
    sampler: {
      parentBased: sampler.startsWith('parentbased_'),
      ratio: sampler.endsWith('always_off')
        ? 0
        : sampler.endsWith('traceidratio')
          ? ratio(env, 'OTEL_TRACES_SAMPLER_ARG', 1)
          : 1,
    },
  };
}

function allowedOrigins(env: NodeJS.ProcessEnv): string[] {
  const raw = (env.ALLOWED_ORIGINS ?? '').trim();
  if (raw === '') return [];
  const entries = raw.split(',').map((entry) => entry.trim());
  const normalized: string[] = [];
  for (const entry of entries) {
    let parsed: URL;
    try {
      parsed = new URL(entry);
    } catch {
      throw new ConfigError(
        `ALLOWED_ORIGINS must be a comma-separated list of http(s) origins such as https://kritzel.example.com, got "${raw}"`,
      );
    }
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    const hasExtra =
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== '' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      entry.endsWith('/');
    if (!isHttp || hasExtra) {
      throw new ConfigError(
        `ALLOWED_ORIGINS must contain bare http(s) origins without path, query or credentials, got "${entry}"`,
      );
    }
    normalized.push(parsed.origin);
  }
  return normalized;
}

function loadDistributed(env: NodeJS.ProcessEnv): DistributedConfig | null {
  const storeUrl = (env.DISTRIBUTED_STORE_URL ?? '').trim();
  if (storeUrl === '') return null;
  let parsedStore: URL;
  try {
    parsedStore = new URL(storeUrl);
  } catch {
    throw new ConfigError(`DISTRIBUTED_STORE_URL must be a valid redis(s):// URL`);
  }
  if (parsedStore.protocol !== 'redis:' && parsedStore.protocol !== 'rediss:') {
    throw new ConfigError(`DISTRIBUTED_STORE_URL must use redis:// or rediss://`);
  }

  const replicaId = (env.REPLICA_ID ?? env.HOSTNAME ?? '').trim() || randomUUID();
  const peers = new Map<string, string>();
  const rawPeers = (env.PEER_ENDPOINTS ?? '').trim();
  if (rawPeers !== '') {
    for (const entry of rawPeers
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)) {
      const eq = entry.indexOf('=');
      if (eq <= 0 || eq === entry.length - 1) {
        throw new ConfigError(`PEER_ENDPOINTS entries must be <replicaId>=<ws(s)://host:port>`);
      }
      const id = entry.slice(0, eq).trim();
      const target = entry.slice(eq + 1).trim();
      let parsed: URL;
      try {
        parsed = new URL(target);
      } catch {
        throw new ConfigError(`PEER_ENDPOINTS target for "${id}" must be a valid ws(s):// URL`);
      }
      if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
        throw new ConfigError(`PEER_ENDPOINTS target for "${id}" must use ws:// or wss://`);
      }
      peers.set(id, parsed.origin);
    }
  }
  const peerSharedSecret = (env.PEER_SHARED_SECRET ?? '').trim();
  if (peers.size > 0 && peerSharedSecret.length < 16) {
    throw new ConfigError(
      'PEER_SHARED_SECRET (min 16 characters) is required when PEER_ENDPOINTS is configured',
    );
  }
  return {
    storeUrl,
    replicaId,
    peers,
    peerSharedSecret,
    leaseTtlMs: integer(env, 'LEASE_TTL_MS', DISTRIBUTED.leaseTtlMs, 500, 60_000),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const telemetry = loadTelemetry(env);
  const distributed = loadDistributed(env);
  const origins = allowedOrigins(env);
  const defaultAbsent = origins.length === 0 ? 'true' : 'false';
  const adminPort = integer(env, 'ADMIN_PORT', 0, 0, 65535);
  const adminHost = env.ADMIN_HOST || '127.0.0.1';
  const adminToken = env.ADMIN_TOKEN || null;
  if (!isIP(adminHost)) throw new ConfigError('ADMIN_HOST must be an IP address');
  if (adminPort > 0 && !/^[A-Za-z0-9_-]{32,}$/.test(adminToken ?? '')) {
    throw new ConfigError('ADMIN_TOKEN must be at least 32 URL-safe characters');
  }
  return {
    port: integer(env, 'PORT', 3000, 0, 65535),
    adminPort,
    adminHost,
    adminToken,
    host: env.HOST || '0.0.0.0',
    maxRooms: integer(env, 'MAX_ROOMS', 500, 1, 100_000),
    trustProxy: proxyTrust(env),
    allowedOrigins: origins,
    allowAbsentOrigin:
      oneOf(env, 'ALLOW_ABSENT_ORIGIN', defaultAbsent, ['true', 'false']) === 'true',
    maxWsConnections: integer(env, 'MAX_WS_CONNECTIONS', WS_LIMITS.maxConnections, 1, 100_000),
    maxWsConnectionsPerIp: integer(
      env,
      'MAX_WS_CONNECTIONS_PER_IP',
      WS_LIMITS.maxConnectionsPerIp,
      1,
      10_000,
    ),
    preJoinTimeoutMs: integer(
      env,
      'PRE_JOIN_TIMEOUT_MS',
      WS_LIMITS.preJoinTimeoutMs,
      1_000,
      120_000,
    ),
    heartbeatIntervalMs: integer(
      env,
      'HEARTBEAT_INTERVAL_MS',
      WS_LIMITS.heartbeatIntervalMs,
      1_000,
      300_000,
    ),
    maxBufferedBytes: integer(
      env,
      'MAX_BUFFERED_BYTES',
      WS_LIMITS.maxBufferedBytes,
      4_096,
      64 * 1024 * 1024,
    ),
    logLevel: oneOf(env, 'LOG_LEVEL', 'info', ['debug', 'info', 'warn', 'error']),
    telemetry,
    rum: oneOf(env, 'RUM_ENABLED', 'false', ['true', 'false']) === 'true' && telemetry !== null,
    distributed,
  };
}
