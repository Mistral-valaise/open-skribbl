import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  HTTP_RATE_LIMITS,
  PROTOCOL_VERSION,
  RATE_LIMITS,
  ROOM_CODE_ALPHABET,
} from '@kritzel/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { type ClientOptions } from 'ws';
import { createApp, type App } from './app.js';
import { handleConnection } from './gateway.js';
import { BoundedBucketMap } from './rateLimit.js';
import { RoomRegistry } from './rooms/registry.js';
import { startTestServer, type TestServer } from './testing/client.js';
import { ManualClock } from './testing/manualClock.js';

/** Attempts a WebSocket upgrade and returns the HTTP rejection status code, or 101 if upgraded. */
function attemptUpgrade(
  url: string,
  options?: ClientOptions,
): Promise<{ status: number; ws?: WebSocket }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, options);
    ws.once('open', () => resolve({ status: 101, ws }));
    ws.once('unexpected-response', (_req, res) => {
      res.resume();
      ws.terminate();
      resolve({ status: res.statusCode ?? 0 });
    });
    ws.once('error', (err) => {
      // `unexpected-response` already resolves when an HTTP rejection status is returned.
      if (ws.readyState === WebSocket.CLOSED) return;
      reject(err);
    });
  });
}

describe('transport security and origin checks (spec 014)', () => {
  let server: TestServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('AC-014-01: validates Origin against same-origin Host and rejects disallowed or malformed origins with 403', async () => {
    server = await startTestServer();
    const ok = await attemptUpgrade(server.wsUrl, { headers: { origin: server.url } });
    expect(ok.status).toBe(101);
    ok.ws?.close();

    // Absent Origin is allowed by default for non-browser clients / tests.
    const absent = await attemptUpgrade(server.wsUrl);
    expect(absent.status).toBe(101);
    absent.ws?.close();

    // Disallowed, null, malformed, or non-HTTP origins are rejected before upgrade with 403.
    for (const badOrigin of [
      'https://evil.example',
      'http://127.0.0.1:9999',
      'null',
      'not-a-url',
      'file:///etc/passwd',
    ]) {
      const rejected = await attemptUpgrade(server.wsUrl, { headers: { origin: badOrigin } });
      expect(rejected.status, badOrigin).toBe(403);
    }
  });

  it('AC-014-01: enforces explicit ALLOWED_ORIGINS allowlist and strict absent-Origin handling', async () => {
    server = await startTestServer({
      allowedOrigins: ['https://kritzel.example.com'],
    });
    // Allowed origin passes.
    const allowed = await attemptUpgrade(server.wsUrl, {
      headers: { origin: 'https://kritzel.example.com' },
    });
    expect(allowed.status).toBe(101);
    allowed.ws?.close();

    // Even same-host origin is rejected if not in ALLOWED_ORIGINS.
    expect((await attemptUpgrade(server.wsUrl, { headers: { origin: server.url } })).status).toBe(
      403,
    );
    // Absent Origin is rejected in strict mode when ALLOWED_ORIGINS is configured.
    expect((await attemptUpgrade(server.wsUrl)).status).toBe(403);

    await server.close();

    // Explicit allowAbsentOrigin: false rejects absent Origin even without ALLOWED_ORIGINS.
    server = await startTestServer({ allowAbsentOrigin: false });
    expect((await attemptUpgrade(server.wsUrl)).status).toBe(403);
    const sameOrigin = await attemptUpgrade(server.wsUrl, { headers: { origin: server.url } });
    expect(sameOrigin.status).toBe(101);
    sameOrigin.ws?.close();
  });

  it('AC-014-02: honours X-Forwarded-Host and X-Forwarded-Proto only when TRUST_PROXY trusts the peer', async () => {
    // Untrusted by default: forged forwarded headers are ignored.
    server = await startTestServer({ trustProxy: false });
    expect(
      (
        await attemptUpgrade(server.wsUrl, {
          headers: {
            origin: 'https://forged.example',
            'x-forwarded-host': 'forged.example',
            'x-forwarded-proto': 'https',
          },
        })
      ).status,
    ).toBe(403);
    // Genuine same-origin still works even if a client sends a forged x-forwarded-proto: https.
    const unaffected = await attemptUpgrade(server.wsUrl, {
      headers: { origin: server.url, 'x-forwarded-proto': 'https' },
    });
    expect(unaffected.status).toBe(101);
    unaffected.ws?.close();
    await server.close();

    // Peer 127.0.0.1 is NOT in the trusted proxy CIDR: forged headers still ignored.
    server = await startTestServer({ trustProxy: ['10.0.0.0/8'] });
    expect(
      (
        await attemptUpgrade(server.wsUrl, {
          headers: {
            origin: 'https://forged.example',
            'x-forwarded-host': 'forged.example',
            'x-forwarded-proto': 'https',
          },
        })
      ).status,
    ).toBe(403);
    await server.close();

    // Peer 127.0.0.1 IS trusted: forwarded host and proto are honoured, and http downgrade is blocked.
    server = await startTestServer({ trustProxy: ['127.0.0.1'] });
    const proxied = await attemptUpgrade(server.wsUrl, {
      headers: {
        origin: 'https://play.example.com',
        'x-forwarded-host': 'play.example.com',
        'x-forwarded-proto': 'https',
      },
    });
    expect(proxied.status).toBe(101);
    proxied.ws?.close();

    // Scheme downgrade (http Origin when trusted proxy says https) is rejected with 403.
    expect(
      (
        await attemptUpgrade(server.wsUrl, {
          headers: {
            origin: 'http://play.example.com',
            'x-forwarded-host': 'play.example.com',
            'x-forwarded-proto': 'https',
          },
        })
      ).status,
    ).toBe(403);
  });
});

describe('connection caps, handshake timeout, heartbeat and backpressure (spec 014)', () => {
  let server: TestServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('AC-014-03: enforces global MAX_WS_CONNECTIONS (503) and per-IP MAX_WS_CONNECTIONS_PER_IP (429) and frees slots on close', async () => {
    // Global cap test.
    server = await startTestServer({ maxWsConnections: 2, maxWsConnectionsPerIp: 10 });
    const c1 = await server.connect();
    const c2 = await server.connect();
    expect((await attemptUpgrade(server.wsUrl)).status).toBe(503);

    c1.close();
    await c1.until(() => c1.closed, 'c1 closed');
    await expect
      .poll(async () => {
        const attempt = await attemptUpgrade(server!.wsUrl);
        attempt.ws?.close();
        return attempt.status;
      })
      .toBe(101);
    c2.close();
    await server.close();

    // Per-IP cap test behind a trusted proxy.
    server = await startTestServer({
      trustProxy: ['127.0.0.1'],
      maxWsConnections: 10,
      maxWsConnectionsPerIp: 2,
    });
    const ipA = { headers: { 'x-forwarded-for': '203.0.113.10' } };
    const ipB = { headers: { 'x-forwarded-for': '203.0.113.11' } };
    const a1 = await server.connect(ipA);
    const a2 = await server.connect(ipA);
    expect((await attemptUpgrade(server.wsUrl, ipA)).status).toBe(429);

    // Different IP is unaffected.
    const b1 = await server.connect(ipB);
    expect(b1.closed).toBe(false);

    // Closing one socket from IP A frees its slot.
    a1.close();
    await a1.until(() => a1.closed, 'a1 closed');
    await expect
      .poll(async () => {
        const attempt = await attemptUpgrade(server!.wsUrl, ipA);
        attempt.ws?.close();
        return attempt.status;
      })
      .toBe(101);
    a2.close();
    b1.close();
  });

  it('AC-014-04: closes unjoined /ws sockets after PRE_JOIN_TIMEOUT_MS while keeping joined sockets open', async () => {
    server = await startTestServer({ preJoinTimeoutMs: 5_000, heartbeatIntervalMs: 60_000 });
    const code = await server.createRoom();

    const idle = await server.connect();
    const active = await server.connect();
    await active.join(code, 'Mara');

    server.clock.advance(4_999);
    expect(idle.closed).toBe(false);
    expect(active.closed).toBe(false);

    server.clock.advance(1);
    await idle.until(() => idle.closed, 'idle socket timeout');
    expect(idle.closeCode).toBe(1008);
    expect(active.closed).toBe(false);
  });

  it('AC-014-05: ping/pong heartbeat keeps live sockets open, reaps unresponsive sockets, and leaves zero orphaned timers', async () => {
    server = await startTestServer({ preJoinTimeoutMs: 10_000, heartbeatIntervalMs: 5_000 });
    const code = await server.createRoom();

    // Responsive client (ws autoPong: true by default).
    const healthy = await server.connect();
    await healthy.join(code, 'Healthy');

    // Unresponsive / half-open client (autoPong: false ignores pings).
    const zombie = await server.connect({ autoPong: false });
    await zombie.join(code, 'Zombie');

    // First heartbeat tick: server sends ping to both.
    server.clock.advance(5_000);
    await healthy.until(() => healthy.pingsReceived === 1, 'healthy ping 1');
    await zombie.until(() => zombie.pingsReceived === 1, 'zombie ping 1');
    // Allow healthy client's automatic pong frame to reach the server.
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Second heartbeat tick: healthy replied pong so stays open; zombie did not and is terminated.
    server.clock.advance(5_000);
    await zombie.until(() => zombie.closed, 'zombie terminated');
    await healthy.until(() => healthy.pingsReceived === 2, 'healthy ping 2');
    expect(healthy.closed).toBe(false);

    // Dispose server & close healthy client -> zero orphaned timers on the injected clock.
    await server.close();
    await healthy.until(() => healthy.closed, 'healthy closed');
    expect(server.clock.pendingCount).toBe(0);
    server = undefined;
  });

  it('AC-014-06: evicts slow clients deterministically when outbound bufferedAmount exceeds MAX_BUFFERED_BYTES', () => {
    const clock = new ManualClock();
    const registry = new RoomRegistry(
      { clock, random: () => 0.1, words: () => ['lighthouse', 'windmill', 'suitcase'] },
      10,
    );
    const room = registry.create('en');

    // Minimal WebSocket-like emitter to test bufferedAmount deterministically.
    class FakeSocket extends EventEmitter {
      readonly OPEN = 1;
      readyState = 1;
      bufferedAmount = 0;
      sent: string[] = [];
      terminated = false;
      closed = false;
      send(data: string) {
        this.sent.push(data);
      }
      ping() {}
      close() {
        this.closed = true;
        this.readyState = 3;
        this.emit('close');
      }
      terminate() {
        this.terminated = true;
        this.readyState = 3;
        this.emit('close');
      }
    }

    const slow = new FakeSocket();
    const fast = new FakeSocket();
    handleConnection(slow as unknown as WebSocket, registry, clock, () => undefined, {
      maxBufferedBytes: 1_024,
    });
    handleConnection(fast as unknown as WebSocket, registry, clock, () => undefined, {
      maxBufferedBytes: 1_024,
    });

    const joinPayload = (nickname: string, clientId: string) =>
      Buffer.from(
        JSON.stringify({
          type: 'join',
          protocolVersion: PROTOCOL_VERSION,
          roomCode: room.code,
          nickname,
          avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
          role: 'player',
          clientId,
        }),
      );

    slow.emit('message', joinPayload('Slow', 'slow-client-id'), false);
    fast.emit('message', joinPayload('Fast', 'fast-client-id'), false);
    expect(slow.terminated).toBe(false);

    // Simulate slow client's TCP send buffer filling beyond maxBufferedBytes.
    slow.bufferedAmount = 2_048;
    const sentBefore = slow.sent.length;
    fast.emit(
      'message',
      Buffer.from(JSON.stringify({ type: 'chat.send', text: 'hello everyone' })),
      false,
    );

    expect(slow.terminated).toBe(true);
    // Outbound message was NOT queued onto the overloaded socket.
    expect(slow.sent.length).toBe(sentBefore);
    // Fast client still received the chat message.
    expect(fast.sent.some((frame) => frame.includes('hello everyone'))).toBe(true);
    // Cleanup leaves fast client intact and slow client detached.
    expect(room.state.seats.find((s) => s.nickname === 'Slow')?.connId).toBeNull();
    fast.close();
    registry.shutdown();
    expect(clock.pendingCount).toBe(0);
  });
});

describe('WebSocket and HTTP rate limiting (spec 014)', () => {
  let server: TestServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('AC-014-07: rate-limits gallery.get, settings.update, like.set, reaction.send, draw.op, chat.send and control messages', async () => {
    server = await startTestServer();
    const code = await server.createRoom();
    const host = await server.connect();
    const guest = await server.connect();
    await host.join(code, 'Host');
    await guest.join(code, 'Guest');

    // 1. settings.update rate limit (burst 10).
    for (let i = 0; i < RATE_LIMITS.settings.burst + 1; i += 1) {
      host.send({ type: 'settings.update', settings: { rounds: 1 } });
    }
    await host.until(() => host.errors.includes('rate_limited'), 'settings rate_limited');

    // Advance clock to refill buckets and start game.
    server.clock.advance(10_000);
    const hostErrorsBefore = host.errors.length;
    host.send({ type: 'game.start' });
    const choices = await host.next('word.choices');
    host.send({ type: 'word.choose', index: 0 });
    await guest.until(() => guest.lastState?.phase === 'drawing', 'drawing');

    // 2. draw.op rate limit (burst 90).
    const fill = { type: 'fill', x: 10, y: 10, color: '#2F6BFF' } as const;
    for (let i = 0; i < RATE_LIMITS.draw.burst + 1; i += 1) {
      host.send({ type: 'draw.op', op: fill });
    }
    await host.until(
      () => host.errors.slice(hostErrorsBefore).includes('rate_limited'),
      'draw rate_limited',
    );

    // 3. like.set rate limit (burst 5).
    const guestErrors1 = guest.errors.length;
    for (let i = 0; i < RATE_LIMITS.like.burst + 1; i += 1) {
      guest.send({ type: 'like.set', value: i % 2 === 0 ? 'up' : 'down' });
    }
    await guest.until(
      () => guest.errors.slice(guestErrors1).includes('rate_limited'),
      'like rate_limited',
    );

    // 4. reaction.send rate limit (burst 5).
    const guestErrors2 = guest.errors.length;
    for (let i = 0; i < RATE_LIMITS.reaction.burst + 1; i += 1) {
      guest.send({ type: 'reaction.send', emoji: '🔥' });
    }
    await guest.until(
      () => guest.errors.slice(guestErrors2).includes('rate_limited'),
      'reaction rate_limited',
    );

    // 5. chat.send rate limit (burst 5).
    const guestErrors3 = guest.errors.length;
    for (let i = 0; i < RATE_LIMITS.chat.burst + 1; i += 1) {
      guest.send({ type: 'chat.send', text: `wrong ${i}` });
    }
    await guest.until(
      () => guest.errors.slice(guestErrors3).includes('rate_limited'),
      'chat rate_limited',
    );

    // Advance clock to refill and finish the 1-round game to reach gameEnd for gallery.get.
    server.clock.advance(10_000);
    guest.send({ type: 'chat.send', text: choices.words[0]! });
    await guest.until(() => guest.lastState?.phase === 'turnEnd', 'turn 1 end');
    server.clock.advance(6_000);
    const guestChoices = await guest.next('word.choices');
    guest.send({ type: 'word.choose', index: 0 });
    await host.until(() => host.lastState?.phase === 'drawing', 'turn 2 drawing');
    server.clock.advance(5_000);
    host.send({ type: 'chat.send', text: guestChoices.words[0]! });
    await host.until(() => host.lastState?.phase === 'turnEnd', 'turn 2 end');
    server.clock.advance(6_000);
    await host.until(() => host.lastState?.phase === 'gameEnd', 'gameEnd');

    // 6. gallery.get rate limit (burst 10) — prevents amplification.
    const guestErrors4 = guest.errors.length;
    for (let i = 0; i < RATE_LIMITS.gallery.burst + 1; i += 1) {
      guest.send({ type: 'gallery.get', turnIndex: 0 });
    }
    await guest.until(
      () => guest.errors.slice(guestErrors4).includes('rate_limited'),
      'gallery rate_limited',
    );
    expect(guest.of('gallery.drawing')).toHaveLength(RATE_LIMITS.gallery.burst);

    // 7. Control message rate limit (burst 10) on player.kick.
    const guestErrors5 = guest.errors.length;
    for (let i = 0; i < RATE_LIMITS.control.burst + 1; i += 1) {
      guest.send({ type: 'player.kick', playerId: 'nonexistent' });
    }
    await guest.until(
      () => guest.errors.slice(guestErrors5).includes('rate_limited'),
      'control rate_limited',
    );
  });

  it('AC-014-08: rate-limits GET /api/rooms/:code to deter enumeration and uses bounded TTL/LRU eviction', async () => {
    server = await startTestServer();
    const code = await server.createRoom();

    const statuses: number[] = [];
    for (let i = 0; i < HTTP_RATE_LIMITS.roomLookupPerMinute + 1; i += 1) {
      const res = await fetch(`${server.url}/api/rooms/${i === 0 ? code : 'ZZZZZZ'}`);
      statuses.push(res.status);
    }
    expect(statuses[0]).toBe(200);
    expect(statuses.slice(1, HTTP_RATE_LIMITS.roomLookupPerMinute).every((s) => s === 404)).toBe(
      true,
    );
    expect(statuses[HTTP_RATE_LIMITS.roomLookupPerMinute]).toBe(429);

    // Refills after advancing the clock.
    server.clock.advance(5_000);
    const afterRefill = await fetch(`${server.url}/api/rooms/${code}`);
    expect(afterRefill.status).toBe(200);

    // BoundedBucketMap evicts oldest/expired entries by LRU + TTL without wiping active keys.
    const map = new BoundedBucketMap({
      burst: 2,
      perSecond: 0.01,
      maxEntries: 5,
      ttlMs: 10_000,
    });
    // Attacker exhausts their bucket at t=1000.
    expect(map.take('attacker', 1_000)).toBe(true);
    expect(map.take('attacker', 1_000)).toBe(true);
    expect(map.take('attacker', 1_000)).toBe(false);

    // Churn 50 other IPs while keeping attacker active -> attacker stays limited, size stays <= 5.
    for (let i = 0; i < 50; i += 1) {
      map.take(`other-${i}`, 1_000 + i);
      if (i % 3 === 0) expect(map.take('attacker', 1_000 + i)).toBe(false);
    }
    expect(map.size).toBe(5);
    expect(map.take('attacker', 1_100)).toBe(false);

    // After TTL elapses with no activity, stale entries are evicted cleanly.
    expect(map.take('fresh-after-ttl', 20_000)).toBe(true);
    expect(map.size).toBe(1);
  });
});

describe('cryptographic room codes, headers, privacy and docs (spec 014)', () => {
  let app: App | undefined;
  let server: TestServer | undefined;
  afterEach(async () => {
    await app?.server.close();
    app = undefined;
    await server?.close();
    server = undefined;
  });

  it('AC-014-09: RoomRegistry defaults to crypto.randomInt independent of Math.random and supports injectable RNG', () => {
    const clock = new ManualClock();
    const mathRandomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const registry = new RoomRegistry(
        { clock, random: Math.random, words: () => ['lighthouse'] },
        100,
      );
      const codes = new Set<string>();
      for (let i = 0; i < 20; i += 1) {
        const room = registry.create('en');
        expect(room.code).toHaveLength(6);
        expect([...room.code].every((char) => ROOM_CODE_ALPHABET.includes(char))).toBe(true);
        codes.add(room.code);
      }
      // If Math.random() had been used, all calls would have collided on 'AAAAAA'.
      expect(codes.size).toBe(20);
      expect(mathRandomSpy).not.toHaveBeenCalled();
    } finally {
      mathRandomSpy.mockRestore();
    }

    // Injectable deterministic RNG retries cleanly on collision.
    const sequence = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6];
    let cursor = 0;
    const deterministic = new RoomRegistry(
      {
        clock,
        random: () => 0,
        randomInt: () => sequence[cursor++] ?? 0,
        words: () => ['lighthouse'],
      },
      10,
    );
    const first = deterministic.create('en');
    const second = deterministic.create('en');
    expect(first.code).toBe(ROOM_CODE_ALPHABET[0]!.repeat(6));
    expect(second.code).toBe([1, 2, 3, 4, 5, 6].map((i) => ROOM_CODE_ALPHABET[i]).join(''));
  });

  it('AC-014-12: HTTP responses include Permissions-Policy, X-Frame-Options: DENY and form-action self in CSP', async () => {
    app = await createApp({ webDir: '/nonexistent' });
    const created = await app.server.inject({ method: 'POST', url: '/api/rooms' });
    const { code } = created.json() as { code: string };

    for (const url of ['/healthz', `/api/rooms/${code}`, '/api/unknown']) {
      const res = await app.server.inject({ method: 'GET', url });
      expect(res.headers['x-frame-options'], url).toBe('DENY');
      expect(res.headers['permissions-policy'], url).toContain('camera=()');
      expect(res.headers['permissions-policy'], url).toContain('microphone=()');
      expect(res.headers['permissions-policy'], url).toContain('geolocation=()');
      expect(res.headers['content-security-policy'], url).toContain("form-action 'self'");
      expect(res.headers['content-security-policy'], url).toContain("frame-ancestors 'none'");
      expect(res.headers['x-content-type-options'], url).toBe('nosniff');
      expect(res.headers['referrer-policy'], url).toBe('no-referrer');
    }
  });

  it('AC-014-13: sentinel secrets never leak into debug server logs, HTTP responses or unauthorised WS views', async () => {
    const SENTINEL_WORD_1 = 'xyloquantalpha';
    const SENTINEL_WORD_2 = 'xyloquantbeta';
    const SENTINEL_WORD_3 = 'xyloquantgamma';
    const SENTINEL_CUSTOM_1 = 'secretcustomone';
    const SENTINEL_CUSTOM_2 = 'secretcustomtwo';
    const SENTINEL_HOST = 'NickHostPriv';
    const SENTINEL_GUEST = 'NickGuestPriv';
    const SENTINEL_WATCHER = 'NickWatchPriv';
    const SENTINEL_CHAT_PUBLIC = 'public-chat-sentinel-8472';
    const SENTINEL_CHAT_GUESSED = 'guessed-channel-sentinel-9183';
    const SENTINEL_WRONG_GUESS = 'wrong-guess-sentinel-5510';

    const logLines: string[] = [];
    server = await startTestServer({
      words: () => [SENTINEL_WORD_1, SENTINEL_WORD_2, SENTINEL_WORD_3],
      log: (level, msg, context) => logLines.push(JSON.stringify({ level, msg, ...context })),
    });

    const createRes = await fetch(`${server.url}/api/rooms`, { method: 'POST' });
    const createBody = await createRes.text();
    const { code } = JSON.parse(createBody) as { code: string };

    const host = await server.connect();
    const guest = await server.connect();
    const watcher = await server.connect();
    const hostJoined = await host.join(code, SENTINEL_HOST);
    const guestJoined = await guest.join(code, SENTINEL_GUEST);
    const watcherJoined = await watcher.join(code, SENTINEL_WATCHER, { role: 'spectator' });

    host.send({
      type: 'settings.update',
      settings: { rounds: 1, customWords: [SENTINEL_CUSTOM_1, SENTINEL_CUSTOM_2] },
    });
    await guest.until(() => guest.lastState?.customWordCount === 2, 'custom words synced');

    // Unauthorised WS views must never see host's customWords or other users' session tokens.
    const guestLobbyWire = JSON.stringify(guest.messages);
    const watcherLobbyWire = JSON.stringify(watcher.messages);
    for (const secret of [
      SENTINEL_CUSTOM_1,
      SENTINEL_CUSTOM_2,
      hostJoined.sessionToken,
      watcherJoined.sessionToken,
    ]) {
      expect(guestLobbyWire).not.toContain(secret);
    }
    for (const secret of [
      SENTINEL_CUSTOM_1,
      SENTINEL_CUSTOM_2,
      hostJoined.sessionToken,
      guestJoined.sessionToken,
    ]) {
      expect(watcherLobbyWire).not.toContain(secret);
    }

    // Start game and enter drawing phase (host draws).
    host.send({ type: 'game.start' });
    const choices = await host.next('word.choices');
    const chosenWord = choices.words[0]!;
    host.send({ type: 'word.choose', index: 0 });
    await guest.until(() => guest.lastState?.phase === 'drawing', 'drawing');

    // Drawer chats on guessed-only channel; guest sends wrong guess and public chat.
    host.send({ type: 'chat.send', text: SENTINEL_CHAT_GUESSED });
    guest.send({ type: 'chat.send', text: SENTINEL_WRONG_GUESS });
    watcher.send({ type: 'chat.send', text: SENTINEL_CHAT_PUBLIC });
    await host.until(() =>
      host.of('chat.message').some((m) => m.kind === 'chat' && m.text === SENTINEL_CHAT_PUBLIC),
    );

    // Before guessing: neither guest nor spectator sees the secret word, word choices, or guessed-only chat.
    const guestBeforeGuess = JSON.stringify(guest.messages);
    const watcherBeforeGuess = JSON.stringify(watcher.messages);
    for (const secret of [
      chosenWord,
      SENTINEL_WORD_1,
      SENTINEL_WORD_2,
      SENTINEL_WORD_3,
      SENTINEL_CHAT_GUESSED,
    ]) {
      expect(guestBeforeGuess).not.toContain(secret);
      expect(watcherBeforeGuess).not.toContain(secret);
    }

    // Trigger error logs as well (malformed frame, blocked word from spectator).
    watcher.send({ type: 'chat.send', text: chosenWord });
    await watcher.until(() => watcher.errors.includes('message_blocked'), 'blocked');
    guest.sendRaw('malformed-sentinel-frame');
    await guest.until(() => guest.errors.includes('bad_request'), 'bad_request');

    // Complete turn and check HTTP responses.
    guest.send({ type: 'chat.send', text: chosenWord });
    await guest.until(() => guest.lastState?.phase === 'turnEnd', 'turnEnd');

    const httpBodies = [
      createBody,
      await (await fetch(`${server.url}/healthz`)).text(),
      await (await fetch(`${server.url}/api/rooms/${code}`)).text(),
      await (await fetch(`${server.url}/api/config`)).text(),
    ].join('\n');

    const allLogs = logLines.join('\n');
    expect(logLines.length).toBeGreaterThan(3);

    const allSentinels = [
      SENTINEL_WORD_1,
      SENTINEL_WORD_2,
      SENTINEL_WORD_3,
      SENTINEL_CUSTOM_1,
      SENTINEL_CUSTOM_2,
      SENTINEL_HOST,
      SENTINEL_GUEST,
      SENTINEL_WATCHER,
      SENTINEL_CHAT_PUBLIC,
      SENTINEL_CHAT_GUESSED,
      SENTINEL_WRONG_GUESS,
      'malformed-sentinel-frame',
      hostJoined.sessionToken,
      guestJoined.sessionToken,
      watcherJoined.sessionToken,
    ];
    for (const secret of allSentinels) {
      expect(allLogs, `log leaked ${secret}`).not.toContain(secret);
      expect(httpBodies, `http leaked ${secret}`).not.toContain(secret);
    }
  });

  it('AC-014-14: SECURITY.md and docs/HOSTING.md document threat model, origin allowlist, proxy hardening and limits', () => {
    const root = fileURLToPath(new URL('../../..', import.meta.url));
    const securityMd = readFileSync(`${root}SECURITY.md`, 'utf8');
    const hostingMd = readFileSync(`${root}docs/HOSTING.md`, 'utf8');

    for (const doc of [securityMd, hostingMd]) {
      expect(doc).toContain('ALLOWED_ORIGINS');
      expect(doc).toContain('ALLOW_ABSENT_ORIGIN');
      expect(doc).toContain('TRUST_PROXY');
      expect(doc).toContain('MAX_WS_CONNECTIONS');
      expect(doc).toContain('MAX_WS_CONNECTIONS_PER_IP');
      expect(doc).toContain('PRE_JOIN_TIMEOUT_MS');
      expect(doc).toContain('HEARTBEAT_INTERVAL_MS');
      expect(doc).toContain('MAX_BUFFERED_BYTES');
    }
    expect(securityMd).toMatch(/threat model/i);
    expect(hostingMd).toMatch(/security hardening/i);
  });
});

describe('room passwords, lock and host controls (spec 014 & spec 013)', () => {
  let server: TestServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('AC-014-15: host sets and clears an optional room password; plaintext and hash never leak into state, views, HTTP or logs', async () => {
    const logLines: string[] = [];
    server = await startTestServer({
      log: (level, msg, context) => {
        logLines.push(JSON.stringify({ level, msg, ...context }));
      },
    });
    const code = await server.createRoom();
    const host = await server.connect();
    await host.join(code, 'Mara');

    const roomPassphrase = 'example-room-passphrase';
    host.send({ type: 'room.password.set', password: roomPassphrase });
    await host.until(() => host.lastState?.hasPassword === true, 'password set');

    // Room lookup returns metadata only, never secrets.
    const lookupRes = await fetch(`${server.url}/api/rooms/${code}`);
    expect(lookupRes.status).toBe(200);
    const lookupBody = (await lookupRes.json()) as Record<string, unknown>;
    expect(lookupBody).toEqual({
      exists: true,
      code,
      phase: 'lobby',
      locked: false,
      hasPassword: true,
    });

    // Correct password allows joining; wrong password fails.
    const guest = await server.connect();
    await guest.join(code, 'Noa', { password: roomPassphrase });
    expect(guest.lastState?.hasPassword).toBe(true);

    // Pure RoomState, all WebSocket messages, HTTP response, and logs contain ZERO plaintext password.
    const room = server.app.registry.get(code)!;
    const serializedState = JSON.stringify(room.state);
    const serializedMessages = JSON.stringify([...host.messages, ...guest.messages]);
    const serializedLogs = logLines.join('\n');
    expect(serializedState).not.toContain(roomPassphrase);
    expect(serializedMessages).not.toContain(roomPassphrase);
    expect(serializedLogs).not.toContain(roomPassphrase);
    expect(JSON.stringify(lookupBody)).not.toContain(roomPassphrase);

    // Host can clear the password (works during a game too).
    host.send({ type: 'game.start' });
    await host.until(() => host.lastState?.phase === 'choosing', 'choosing');
    host.send({ type: 'room.password.set', password: null });
    await host.until(() => host.lastState?.hasPassword === false, 'password cleared');

    const lateJoiner = await server.connect();
    await lateJoiner.join(code, 'Oli');
    expect(lateJoiner.lastState?.hasPassword).toBe(false);
  });

  it('AC-014-16: missing password returns password_required, wrong password returns wrong_password, and repeated attempts trigger per-IP/room rate limiting', async () => {
    server = await startTestServer();
    const code = await server.createRoom();
    const host = await server.connect();
    await host.join(code, 'Mara');
    host.send({ type: 'room.password.set', password: 'correct-horse-battery' });
    await host.until(() => host.lastState?.hasPassword === true, 'password set');

    // Attempt 1: missing password -> password_required.
    const c1 = await server.connect();
    await expect(c1.join(code, 'G1')).rejects.toThrow('password_required');

    // Attempts 2..5: wrong password -> wrong_password.
    for (let i = 2; i <= HTTP_RATE_LIMITS.roomAuthPerMinute; i += 1) {
      const c = await server.connect();
      await expect(c.join(code, `G${i}`, { password: `wrong-${i}` })).rejects.toThrow(
        'wrong_password',
      );
    }

    // Attempt 6 within the same minute -> brute-force rate_limited.
    const c6 = await server.connect();
    await expect(c6.join(code, 'G6', { password: 'correct-horse-battery' })).rejects.toThrow(
      'rate_limited',
    );

    // Advancing clock refills the per-IP/room bucket so the right password works again.
    server.clock.advance(60_000);
    const c7 = await server.connect();
    await c7.join(code, 'G7', { password: 'correct-horse-battery' });
    expect(c7.lastState?.code).toBe(code);
  });

  it('AC-014-17: room.lock blocks new players and spectators, allows valid reconnect tokens across lock and password, and blocks kicked clients', async () => {
    server = await startTestServer();
    const code = await server.createRoom();
    const host = await server.connect();
    await host.join(code, 'Mara');
    const guest = await server.connect();
    const guestJoined = await guest.join(code, 'Noa');
    const bad = await server.connect();
    const badJoined = await bad.join(code, 'Bad');

    // Kick `bad`, then lock AND password-protect the room.
    host.send({ type: 'player.kick', playerId: badJoined.participantId });
    await bad.next('kicked');
    host.send({ type: 'room.lock', locked: true });
    host.send({ type: 'room.password.set', password: 'vault-password' });
    await host.until(
      () => host.lastState?.locked === true && host.lastState?.hasPassword === true,
      'locked and passworded',
    );

    const lookup = (await (await fetch(`${server.url}/api/rooms/${code}`)).json()) as {
      locked: boolean;
      hasPassword: boolean;
    };
    expect(lookup).toMatchObject({ locked: true, hasPassword: true });

    // New player and spectator are blocked with room_locked even with the right password.
    const newPlayer = await server.connect();
    await expect(newPlayer.join(code, 'NewP', { password: 'vault-password' })).rejects.toThrow(
      'room_locked',
    );
    const newSpec = await server.connect();
    await expect(
      newSpec.join(code, 'NewS', { role: 'spectator', password: 'vault-password' }),
    ).rejects.toThrow('room_locked');

    // Valid non-revoked reconnect token retains seat across BOTH lock and password without resending password.
    guest.close();
    await guest.until(() => guest.closed, 'guest closed');
    const resumed = await server.connect();
    await resumed.join(code, 'Noa', { sessionToken: guestJoined.sessionToken });
    expect(resumed.lastState?.you.id).toBe(guestJoined.participantId);

    // Kicked client cannot bypass lock or password even with its old token or right password.
    const badRetry = await server.connect();
    await expect(
      badRetry.join(code, 'Bad', {
        clientId: 'client-Bad',
        sessionToken: badJoined.sessionToken,
        password: 'vault-password',
      }),
    ).rejects.toThrow('kicked');
  });

  it('AC-014-18: non-host participants are rejected server-side on all host-only WebSocket commands', async () => {
    server = await startTestServer();
    const code = await server.createRoom();
    const host = await server.connect();
    const hostJoined = await host.join(code, 'Mara');
    const guest = await server.connect();
    await guest.join(code, 'Noa');

    host.send({ type: 'game.start' });
    await guest.until(() => guest.lastState?.phase === 'choosing', 'choosing');

    const commands = [
      { type: 'room.lock', locked: true },
      { type: 'room.password.set', password: 'hacked' },
      { type: 'turn.skip' },
      { type: 'game.pause' },
      { type: 'game.resume' },
      { type: 'game.returnToLobby' },
      { type: 'host.transfer', playerId: hostJoined.participantId },
      { type: 'player.kick', playerId: hostJoined.participantId },
    ] as const;

    for (const cmd of commands) guest.send(cmd);
    await guest.until(() => guest.errors.length === commands.length, 'all rejected');
    expect(guest.errors).toEqual(commands.map(() => 'not_allowed'));
    expect(host.lastState?.locked).toBe(false);
    expect(host.lastState?.hasPassword).toBe(false);
    expect(host.lastState?.paused).toBe(false);
    expect(host.lastState?.hostId).toBe(hostJoined.participantId);
  });

  it('AC-014-19: host migration preserves room lock and password and safely resumes a paused game', async () => {
    server = await startTestServer();
    const code = await server.createRoom();
    const host = await server.connect();
    await host.join(code, 'Mara');
    const guest = await server.connect();
    const guestJoined = await guest.join(code, 'Noa');
    const third = await server.connect();
    await third.join(code, 'Oli');

    host.send({ type: 'room.lock', locked: true });
    host.send({ type: 'room.password.set', password: 'keep-secret' });
    await host.until(
      () => host.lastState?.locked === true && host.lastState?.hasPassword === true,
      'locked + passworded',
    );
    host.send({ type: 'game.start' });
    await guest.until(() => guest.lastState?.phase === 'choosing', 'choosing');
    host.send({ type: 'game.pause' });
    await guest.until(() => guest.lastState?.paused === true, 'paused');

    // Original host leaves -> guest becomes host, game auto-resumes, lock and password remain enforced!
    host.send({ type: 'leave' });
    await guest.until(
      () =>
        guest.lastState?.hostId === guestJoined.participantId && guest.lastState?.paused === false,
      'migrated and resumed',
    );
    expect(guest.lastState?.locked).toBe(true);
    expect(guest.lastState?.hasPassword).toBe(true);

    // Unlock as new host -> password is still enforced for newcomers!
    guest.send({ type: 'room.lock', locked: false });
    await guest.until(() => guest.lastState?.locked === false, 'unlocked');
    const newcomer = await server.connect();
    await expect(newcomer.join(code, 'Newcomer')).rejects.toThrow('password_required');
    const newcomerOk = await server.connect();
    await newcomerOk.join(code, 'Newcomer', { password: 'keep-secret' });
    expect(newcomerOk.lastState?.code).toBe(code);
  });
});
