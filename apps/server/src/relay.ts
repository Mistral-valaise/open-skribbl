import { createHmac, timingSafeEqual } from 'node:crypto';
import { MAX_FRAME_BYTES } from '@kritzel/shared';
import WebSocket from 'ws';
import type { Logger } from './app.js';

export const RELAY_HOP_HEADER = 'x-kritzel-relay-hop';
export const RELAY_FROM_HEADER = 'x-kritzel-relay-from';
export const RELAY_TS_HEADER = 'x-kritzel-peer-ts';
export const RELAY_AUTH_HEADER = 'x-kritzel-peer-auth';

const RELAY_CLOCK_SKEW_MS = 60_000;

export interface PeerRelayConfig {
  replicaId: string;
  /** Static allowlist mapping known peer replica IDs to internal ws(s)://base URLs. */
  peers: ReadonlyMap<string, string>;
  sharedSecret: string;
}

export function signPeerRelay(params: {
  fromReplica: string;
  targetReplica: string;
  timestampMs: number;
  secret: string;
}): string {
  return createHmac('sha256', params.secret)
    .update(`${params.fromReplica}:${params.targetReplica}:${params.timestampMs}`)
    .digest('hex');
}

export function verifyPeerRelayHeaders(params: {
  headers: Record<string, string | string[] | undefined>;
  config: PeerRelayConfig;
  nowMs: number;
}): { ok: true; fromReplica: string; hop: number } | { ok: false; reason: string } {
  const hopRaw = singleHeader(params.headers[RELAY_HOP_HEADER]);
  const from = singleHeader(params.headers[RELAY_FROM_HEADER]);
  const tsRaw = singleHeader(params.headers[RELAY_TS_HEADER]);
  const auth = singleHeader(params.headers[RELAY_AUTH_HEADER]);
  if (!hopRaw || !from || !tsRaw || !auth) return { ok: false, reason: 'missing_headers' };
  const hop = Number(hopRaw);
  if (hop !== 1) return { ok: false, reason: 'hop_limit' };
  if (!params.config.peers.has(from) && from !== params.config.replicaId) {
    return { ok: false, reason: 'unknown_peer' };
  }
  const timestampMs = Number(tsRaw);
  if (!Number.isFinite(timestampMs) || Math.abs(params.nowMs - timestampMs) > RELAY_CLOCK_SKEW_MS) {
    return { ok: false, reason: 'stale_timestamp' };
  }
  const expected = signPeerRelay({
    fromReplica: from,
    targetReplica: params.config.replicaId,
    timestampMs,
    secret: params.config.sharedSecret,
  });
  const a = Buffer.from(auth, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_signature' };
  }
  return { ok: true, fromReplica: from, hop };
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

/** Maps reserved RFC 6455 close codes (e.g. 1005/1006/1015) to a valid sendable code. */
export function safeCloseCode(code: number): number {
  if (
    code === 1000 ||
    (code >= 1001 && code <= 1003) ||
    (code >= 1007 && code <= 1011) ||
    (code >= 3000 && code <= 4999)
  ) {
    return code;
  }
  return 1011;
}

function closeSocketSafely(ws: WebSocket, code: number): void {
  if (ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING) return;
  try {
    ws.close(safeCloseCode(code));
  } catch {
    ws.terminate();
  }
}

/**
 * Relays a single client WebSocket to an allowlisted peer owner over one authenticated hop
 * (spec 018, AC-018-09). Enforces frame size bounds and closes both ends on any error or close.
 */
export function openPeerRelay(params: {
  clientSocket: WebSocket;
  initialRawFrame: string;
  targetOwnerId: string;
  config: PeerRelayConfig;
  nowMs: number;
  log: Logger;
  onCleanup: () => void;
}): boolean {
  const peerBase = params.config.peers.get(params.targetOwnerId);
  if (!peerBase || !params.config.sharedSecret) return false;

  const url = `${peerBase.replace(/\/$/, '')}/ws`;
  const signature = signPeerRelay({
    fromReplica: params.config.replicaId,
    targetReplica: params.targetOwnerId,
    timestampMs: params.nowMs,
    secret: params.config.sharedSecret,
  });

  const upstream = new WebSocket(url, {
    maxPayload: MAX_FRAME_BYTES * 4,
    handshakeTimeout: 1_500,
    headers: {
      [RELAY_HOP_HEADER]: '1',
      [RELAY_FROM_HEADER]: params.config.replicaId,
      [RELAY_TS_HEADER]: String(params.nowMs),
      [RELAY_AUTH_HEADER]: signature,
    },
  });

  const pendingToUpstream: string[] = [params.initialRawFrame];
  let tornDown = false;

  const closeBoth = (code = 1011) => {
    if (tornDown) return;
    tornDown = true;
    params.onCleanup();
    closeSocketSafely(params.clientSocket, code);
    closeSocketSafely(upstream, code);
  };

  upstream.on('open', () => {
    for (const frame of pendingToUpstream) {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(frame);
    }
    pendingToUpstream.length = 0;
  });

  upstream.on('message', (data, isBinary) => {
    if (tornDown || isBinary || params.clientSocket.readyState !== WebSocket.OPEN) return;
    const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    if (raw.byteLength > MAX_FRAME_BYTES * 4) {
      closeBoth(1009);
      return;
    }
    params.clientSocket.send(raw.toString('utf8'));
  });

  params.clientSocket.on('message', (data, isBinary) => {
    if (tornDown) return;
    const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    if (isBinary || raw.byteLength > MAX_FRAME_BYTES) {
      closeBoth(1009);
      return;
    }
    const text = raw.toString('utf8');
    if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
    else if (upstream.readyState === WebSocket.CONNECTING && pendingToUpstream.length < 32) {
      pendingToUpstream.push(text);
    } else {
      closeBoth(1011);
    }
  });

  upstream.on('close', (code) => closeBoth(safeCloseCode(code)));
  upstream.on('error', () => {
    params.log('warn', 'peer relay upstream error', { reason: 'relay_failed' });
    closeBoth(1011);
  });
  params.clientSocket.on('close', () => closeBoth(1000));
  params.clientSocket.on('error', () => closeBoth(1011));

  return true;
}
