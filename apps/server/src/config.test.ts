import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

describe('configuration (spec 012)', () => {
  it('uses the documented defaults when nothing is set', () => {
    expect(loadConfig({})).toEqual({
      port: 3000,
      adminPort: 0,
      adminHost: '127.0.0.1',
      adminToken: null,
      host: '0.0.0.0',
      maxRooms: 500,
      trustProxy: false,
      allowedOrigins: [],
      allowAbsentOrigin: true,
      maxWsConnections: 2000,
      maxWsConnectionsPerIp: 32,
      preJoinTimeoutMs: 10_000,
      heartbeatIntervalMs: 30_000,
      maxBufferedBytes: 1_048_576,
      logLevel: 'info',
      telemetry: null,
      rum: false,
      distributed: null,
    });
  });

  it('AC-012-18: rollout control defaults to loopback and requires a valid token', () => {
    const token = 'test-token-for-rollout-control-only';
    expect(loadConfig({ ADMIN_PORT: '9091', ADMIN_TOKEN: token })).toMatchObject({
      adminPort: 9091,
      adminHost: '127.0.0.1',
      adminToken: token,
    });
    expect(
      loadConfig({ ADMIN_PORT: '9091', ADMIN_HOST: '0.0.0.0', ADMIN_TOKEN: token }).adminHost,
    ).toBe('0.0.0.0');
    expect(() => loadConfig({ ADMIN_PORT: '9091' })).toThrow(/ADMIN_TOKEN/);
    expect(() => loadConfig({ ADMIN_PORT: '9091', ADMIN_TOKEN: 'short' })).toThrow(/ADMIN_TOKEN/);
    expect(() => loadConfig({ ADMIN_HOST: 'invalid' })).toThrow(/ADMIN_HOST/);
  });

  it('AC-012-02: PORT sets the listening port', () => {
    expect(loadConfig({ PORT: '8080' }).port).toBe(8080);
  });

  it('AC-012-04: an invalid value stops start-up with a message naming the variable', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(ConfigError);
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ MAX_ROOMS: '0' })).toThrow(/MAX_ROOMS/);
    expect(() => loadConfig({ TRUST_PROXY: 'yes' })).toThrow(/TRUST_PROXY/);
    expect(() => loadConfig({ LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });
});

describe('proxy trust (spec 012)', () => {
  it('AC-016-15: TRUST_PROXY accepts a list of proxy addresses and networks', () => {
    expect(loadConfig({ TRUST_PROXY: 'true' }).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: 'false' }).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: '10.128.0.0/14, 172.30.0.1' }).trustProxy).toEqual([
      '10.128.0.0/14',
      '172.30.0.1',
    ]);
    expect(loadConfig({ TRUST_PROXY: 'fd00::/8' }).trustProxy).toEqual(['fd00::/8']);
  });

  it('AC-016-15: anything else, a bare hop count included, names the variable', () => {
    for (const value of ['1', 'yes', '10.0.0.0/33', '10.0.0/8', 'proxy.example', ',']) {
      expect(() => loadConfig({ TRUST_PROXY: value }), value).toThrow(/TRUST_PROXY/);
    }
  });
});

describe('telemetry configuration (spec 015)', () => {
  const on = { TELEMETRY_ENABLED: 'true' };

  it('is off by default and on with TELEMETRY_ENABLED, using the standard defaults', () => {
    expect(
      loadConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318' }).telemetry,
    ).toBeNull();
    expect(loadConfig(on).telemetry).toEqual({
      protocol: 'http/protobuf',
      traces: true,
      metrics: true,
      logs: true,
      metricIntervalMs: 15_000,
      sampler: { parentBased: true, ratio: 1 },
    });
  });

  it('AC-015-03: OTEL_SDK_DISABLED wins over TELEMETRY_ENABLED, and RUM needs telemetry', () => {
    expect(loadConfig({ ...on, OTEL_SDK_DISABLED: 'true' }).telemetry).toBeNull();
    expect(loadConfig({ ...on, OTEL_SDK_DISABLED: 'true', RUM_ENABLED: 'true' }).rum).toBe(false);
    expect(loadConfig({ RUM_ENABLED: 'true' }).rum).toBe(false);
    expect(loadConfig({ ...on, RUM_ENABLED: 'true' }).rum).toBe(true);
  });

  it('AC-015-04: unsupported or invalid telemetry values name their variable', () => {
    expect(() => loadConfig({ ...on, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' })).toThrow(
      /OTEL_EXPORTER_OTLP_PROTOCOL/,
    );
    expect(() => loadConfig({ ...on, OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'grpc' })).toThrow(
      /OTEL_EXPORTER_OTLP_TRACES_PROTOCOL/,
    );
    expect(
      loadConfig({ ...on, OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/protobuf' }).telemetry?.protocol,
    ).toBe('http/protobuf');
    expect(() => loadConfig({ TELEMETRY_ENABLED: 'maybe' })).toThrow(/TELEMETRY_ENABLED/);
    expect(() =>
      loadConfig({ ...on, OTEL_TRACES_SAMPLER_ARG: '2', OTEL_TRACES_SAMPLER: 'traceidratio' }),
    ).toThrow(/OTEL_TRACES_SAMPLER_ARG/);
    expect(() => loadConfig({ ...on, OTEL_LOGS_EXPORTER: 'console' })).toThrow(
      /OTEL_LOGS_EXPORTER/,
    );
  });

  it('reads the per-signal exporters, the sampler and the export interval', () => {
    const settings = loadConfig({
      ...on,
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
      OTEL_TRACES_EXPORTER: 'none',
      OTEL_TRACES_SAMPLER: 'traceidratio',
      OTEL_TRACES_SAMPLER_ARG: '0.25',
      OTEL_METRIC_EXPORT_INTERVAL: '5000',
    }).telemetry!;
    expect(settings).toMatchObject({
      protocol: 'http/json',
      traces: false,
      metrics: true,
      metricIntervalMs: 5000,
      sampler: { parentBased: false, ratio: 0.25 },
    });
  });
});

describe('security and resilience configuration (spec 014)', () => {
  it('AC-014-01: ALLOWED_ORIGINS parses valid origins and defaults ALLOW_ABSENT_ORIGIN to strict false', () => {
    const cfg = loadConfig({
      ALLOWED_ORIGINS: 'https://kritzel.example.com, http://localhost:5173',
    });
    expect(cfg.allowedOrigins).toEqual(['https://kritzel.example.com', 'http://localhost:5173']);
    expect(cfg.allowAbsentOrigin).toBe(false);

    const explicit = loadConfig({
      ALLOWED_ORIGINS: 'https://kritzel.example.com',
      ALLOW_ABSENT_ORIGIN: 'true',
    });
    expect(explicit.allowAbsentOrigin).toBe(true);

    const strictNoList = loadConfig({ ALLOW_ABSENT_ORIGIN: 'false' });
    expect(strictNoList.allowedOrigins).toEqual([]);
    expect(strictNoList.allowAbsentOrigin).toBe(false);
  });

  it('AC-014-01, AC-014-03: rejects malformed security configuration values and names the variable', () => {
    for (const bad of [
      'not-a-url',
      'https://kritzel.example.com/path',
      'https://kritzel.example.com/',
      'https://kritzel.example.com?a=1',
      'ftp://kritzel.example.com',
      'https://user:pass@kritzel.example.com',
    ]) {
      expect(() => loadConfig({ ALLOWED_ORIGINS: bad }), bad).toThrow(/ALLOWED_ORIGINS/);
    }
    expect(() => loadConfig({ ALLOW_ABSENT_ORIGIN: 'yes' })).toThrow(/ALLOW_ABSENT_ORIGIN/);
    expect(() => loadConfig({ MAX_WS_CONNECTIONS: '0' })).toThrow(/MAX_WS_CONNECTIONS/);
    expect(() => loadConfig({ MAX_WS_CONNECTIONS_PER_IP: '0' })).toThrow(
      /MAX_WS_CONNECTIONS_PER_IP/,
    );
    expect(() => loadConfig({ PRE_JOIN_TIMEOUT_MS: '100' })).toThrow(/PRE_JOIN_TIMEOUT_MS/);
    expect(() => loadConfig({ HEARTBEAT_INTERVAL_MS: '100' })).toThrow(/HEARTBEAT_INTERVAL_MS/);
    expect(() => loadConfig({ MAX_BUFFERED_BYTES: '100' })).toThrow(/MAX_BUFFERED_BYTES/);
  });
});
