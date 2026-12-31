import { createApp } from './app.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { createLogger } from './log.js';
import { createValkeyStore, type DistributedStore } from './rooms/store.js';
import type { StartedTelemetry } from './telemetry/sdk.js';
import { noopTelemetry } from './telemetry/telemetry.js';

/** Replaced by the build; the development server has no version. */
declare const __KRITZEL_VERSION__: string | undefined;
const version = typeof __KRITZEL_VERSION__ === 'string' ? __KRITZEL_VERSION__ : '0.0.0-dev';

let config: Config;
try {
  config = loadConfig();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  createLogger('error')('error', error.message);
  process.exit(1);
}

// The SDK is loaded only when telemetry is on (spec 015, ADR 0006).
let started: StartedTelemetry | undefined;
if (config.telemetry) {
  const { startTelemetry } = await import('./telemetry/sdk.js');
  started = startTelemetry(config.telemetry, {
    version,
    rum: config.rum,
    warn: (message) =>
      createLogger('warn')('warn', 'telemetry export problem', { reason: message }),
  });
}
const telemetry = started?.telemetry ?? noopTelemetry;

let store: DistributedStore | undefined;
if (config.distributed) {
  store = await createValkeyStore(config.distributed.storeUrl, {
    ownerId: config.distributed.replicaId,
    leaseTtlMs: config.distributed.leaseTtlMs,
  });
}

const log = createLogger(config.logLevel, telemetry);
const { adminToken, telemetry: settings, distributed: distConfig, ...listening } = config;
const { server, adminServer } = await createApp({
  maxRooms: config.maxRooms,
  adminToken,
  trustProxy: config.trustProxy,
  allowedOrigins: config.allowedOrigins,
  allowAbsentOrigin: config.allowAbsentOrigin,
  maxWsConnections: config.maxWsConnections,
  maxWsConnectionsPerIp: config.maxWsConnectionsPerIp,
  preJoinTimeoutMs: config.preJoinTimeoutMs,
  heartbeatIntervalMs: config.heartbeatIntervalMs,
  maxBufferedBytes: config.maxBufferedBytes,
  log,
  telemetry,
  rum: config.rum,
  store,
  peerRelay:
    config.distributed && config.distributed.peers.size > 0
      ? {
          replicaId: config.distributed.replicaId,
          peers: config.distributed.peers,
          sharedSecret: config.distributed.peerSharedSecret,
        }
      : undefined,
});
await server.listen({ port: config.port, host: config.host });
if (config.adminPort > 0) {
  await adminServer.listen({ port: config.adminPort, host: config.adminHost });
}
log('info', 'listening', {
  ...listening,
  telemetry: settings !== null,
  distributed: distConfig !== null,
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    log('info', 'shutting down', { signal });
    void Promise.all([
      server.close(),
      config.adminPort > 0 ? adminServer.close() : Promise.resolve(),
      store?.close() ?? Promise.resolve(),
    ])
      .then(() => started?.shutdown())
      .then(() => process.exit(0));
  });
}
