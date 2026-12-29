import { PROTOCOL_VERSION, TIMING } from '@kritzel/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp, type App } from '../app.js';
import { loadConfig } from '../config.js';
import {
  RELAY_AUTH_HEADER,
  RELAY_FROM_HEADER,
  RELAY_HOP_HEADER,
  RELAY_TS_HEADER,
  type PeerRelayConfig,
} from '../relay.js';
import { TestClient, type TestServer } from '../testing/client.js';
import { ManualClock } from '../testing/manualClock.js';
import { createTestTelemetry, total, type TestTelemetry } from '../testing/telemetry.js';
import { CURRENT_CHECKPOINT_SCHEMA_VERSION } from './checkpoint.js';
import { MemoryStoreCluster } from './store.js';

function seededRandom(seed = 1): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Advances a ManualClock in small increments so async lease renewals run between ticks. */
async function advanceSmoothly(clock: ManualClock, totalMs: number, stepMs = 1_000): Promise<void> {
  let remaining = totalMs;
  while (remaining > 0) {
    const chunk = Math.min(stepMs, remaining);
    clock.advance(chunk);
    remaining -= chunk;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const WORDS = [
  'apple',
  'banana',
  'cherry',
  'dolphin',
  'eagle',
  'forest',
  'guitar',
  'harbor',
  'island',
  'jacket',
  'kettle',
  'lantern',
];
const SECRET = 'unit-test-peer-hmac-key';

interface RunningReplica {
  id: string;
  app: App;
  url: string;
  wsUrl: string;
  clients: TestClient[];
  connect: () => Promise<TestClient>;
  createRoom: (language?: string) => Promise<string>;
  close: () => Promise<void>;
}

const activeReplicas: RunningReplica[] = [];
const activeProbes: TestTelemetry[] = [];

afterEach(async () => {
  while (activeReplicas.length > 0) {
    await activeReplicas.pop()!.close();
  }
  while (activeProbes.length > 0) {
    await activeProbes.pop()!.shutdown();
  }
});

async function startReplicaPair(options: {
  clock: ManualClock;
  cluster: MemoryStoreCluster;
  telemetryA?: TestTelemetry;
  telemetryB?: TestTelemetry;
  leaseTtlMs?: number;
}): Promise<{ a: RunningReplica; b: RunningReplica }> {
  const peersA = new Map<string, string>();
  const peersB = new Map<string, string>();
  const peerRelayA: PeerRelayConfig = {
    replicaId: 'replica-a',
    peers: peersA,
    sharedSecret: SECRET,
  };
  const peerRelayB: PeerRelayConfig = {
    replicaId: 'replica-b',
    peers: peersB,
    sharedSecret: SECRET,
  };

  const make = async (
    id: string,
    peerRelay: PeerRelayConfig,
    telemetry?: TestTelemetry,
  ): Promise<RunningReplica> => {
    const app = await createApp({
      clock: options.clock,
      random: seededRandom(id === 'replica-a' ? 11 : 29),
      words: () => WORDS,
      telemetry: telemetry?.telemetry,
      store: options.cluster.replica(id, { leaseTtlMs: options.leaseTtlMs ?? 4_000 }),
      peerRelay,
    });
    await app.server.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.server.address();
    if (!address || typeof address === 'string') throw new Error('expected port');
    const url = `http://127.0.0.1:${address.port}`;
    const wsUrl = `ws://127.0.0.1:${address.port}`;
    const clients: TestClient[] = [];
    const replica: RunningReplica = {
      id,
      app,
      url,
      wsUrl,
      clients,
      async connect() {
        const client = await TestClient.open(`${wsUrl}/ws`);
        clients.push(client);
        return client;
      },
      async createRoom(language = 'en') {
        const res = await fetch(`${url}/api/rooms`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ language }),
        });
        if (res.status !== 201) throw new Error(`create failed: ${res.status}`);
        return ((await res.json()) as { code: string }).code;
      },
      async close() {
        for (const client of clients) client.close();
        await app.server.close();
      },
    };
    activeReplicas.push(replica);
    return replica;
  };

  const a = await make('replica-a', peerRelayA, options.telemetryA);
  const b = await make('replica-b', peerRelayB, options.telemetryB);
  peersA.set('replica-b', b.wsUrl);
  peersB.set('replica-a', a.wsUrl);
  return { a, b };
}

describe('distributed 2-replica failover (spec 018)', () => {
  it('AC-018-01: single-container default requires no store and keeps distributed disabled', async () => {
    const config = loadConfig({});
    expect(config.distributed).toBeNull();
    const app = await createApp({ words: () => WORDS });
    try {
      expect(app.registry.isDistributed).toBe(false);
      const ready = await app.server.inject({ method: 'GET', url: '/readyz' });
      expect(ready.statusCode).toBe(200);
      expect(ready.json()).toEqual({ status: 'ok', mode: 'single' });
    } finally {
      await app.server.close();
    }
  });

  it('AC-018-02, AC-018-04, AC-018-09, AC-018-10, AC-018-11: relays non-owner joins, survives mid-turn crash with fresh word and rotated tokens, and records bounded telemetry', async () => {
    const clock = new ManualClock(1_000_000);
    const cluster = new MemoryStoreCluster(clock);
    const probeA = createTestTelemetry();
    const probeB = createTestTelemetry();
    activeProbes.push(probeA, probeB);
    const { a, b } = await startReplicaPair({
      clock,
      cluster,
      telemetryA: probeA,
      telemetryB: probeB,
    });

    // Create room on replica A; player 1 joins A, player 2 joins via replica B (1-hop relay!), player 3 joins A
    const code = await a.createRoom('en');
    const p1 = await a.connect();
    const p2 = await b.connect();
    const p3 = await a.connect();

    const j1 = await p1.join(code, 'Mara');
    const j2 = await p2.join(code, 'Noa');
    const j3 = await p3.join(code, 'Oli');
    await p1.until(() => p1.lastState?.participants.length === 3, '3 joined via relay');

    // Play turn 1 to completion so durable scores exist
    p1.send({ type: 'settings.update', settings: { rounds: 2, drawTime: 60, wordChoices: 3 } });
    await p1.until(() => p1.lastState?.settings.rounds === 2, 'settings updated');
    p1.send({ type: 'game.start' });
    await p1.until(() => p1.lastState?.phase === 'choosing', 'turn 1 choosing');
    await p1.until(() => p1.of('word.choices').length > 0, 'turn 1 word choices');
    const w1 = p1.of('word.choices').at(-1)!.words[0]!;
    p1.send({ type: 'word.choose', index: 0 });
    await p2.until(() => p2.lastState?.phase === 'drawing', 'turn 1 drawing');
    p2.send({ type: 'chat.send', text: w1 });
    p3.send({ type: 'chat.send', text: w1 });
    await p1.until(() => p1.lastState?.phase === 'turnEnd', 'turn 1 ended');
    await a.app.registry.get(code)!.flush();

    // Advance to turn 2 (drawer = p2/Noa)
    await advanceSmoothly(clock, TIMING.turnEndMs);
    await p2.until(() => p2.lastState?.phase === 'choosing', 'turn 2 choosing');
    const committedScores = Object.fromEntries(
      p1.lastState!.participants.map((p) => [p.id, p.score]),
    );
    expect(committedScores[j1.participantId]!).toBeGreaterThan(0);

    const w2Choices = p2.of('word.choices').at(-1)!;
    const w2 = w2Choices.words[0]!;
    p2.send({ type: 'word.choose', index: 0 });
    await p1.until(() => p1.lastState?.phase === 'drawing', 'turn 2 drawing');
    p2.send({ type: 'draw.op', op: { type: 'fill', x: 2, y: 2, color: '#FF0000' } });
    p1.send({ type: 'chat.send', text: w2 });
    await p1.until(
      () =>
        p1.lastState!.participants.find((p) => p.id === j1.participantId)!.score >
        committedScores[j1.participantId]!,
      'provisional guess scored',
    );
    await a.app.registry.get(code)!.flush();
    const initialToken = a.app.registry.get(code)!.currentFencingToken;

    // Simulate SIGKILL on replica A (abrupt crash without graceful release) + lease TTL expiry
    await a.close();
    cluster.expireLease(code);
    clock.advance(4_500);

    // Forged reconnect token must NOT reclaim a seat on surviving replica B (lock/auth guard)
    const p1Back = await b.connect();
    const p2Back = await b.connect();
    const p3Back = await b.connect();

    const r1 = await p1Back.join(code, 'Mara', { sessionToken: j1.sessionToken });
    const r2 = await p2Back.join(code, 'Noa', { sessionToken: j2.sessionToken });
    const r3 = await p3Back.join(code, 'Oli', { sessionToken: j3.sessionToken });

    // Reclaimed exact seat IDs and rotated tokens (never identical to previous token)
    expect(r1.participantId).toBe(j1.participantId);
    expect(r2.participantId).toBe(j2.participantId);
    expect(r3.participantId).toBe(j3.participantId);
    expect(r1.sessionToken).not.toBe(j1.sessionToken);
    expect(r2.sessionToken).not.toBe(j2.sessionToken);

    const recoveredRoom = b.app.registry.get(code)!;
    expect(recoveredRoom.currentFencingToken).toBeGreaterThan(initialToken);
    expect(r2.state.phase).toBe('choosing');
    expect(r2.state.drawerId).toBe(j2.participantId);
    expect(r2.items).toEqual([]);
    // Provisional points rolled back; completed turn 1 scores preserved exactly
    for (const participant of r1.state.participants) {
      expect(participant.score).toBe(committedScores[participant.id]);
    }
    // Fresh word choices exclude interrupted word w2; guesser cannot see secret word
    await p2Back.until(() => p2Back.of('word.choices').length > 0, 'fresh choices on takeover');
    const freshChoices = p2Back.of('word.choices').at(-1)!.words;
    expect(freshChoices).not.toContain(w2);
    expect(r1.state.word).toBeNull();
    // Reconnecting players see localized turn_restarted notice
    expect(
      p1Back.of('chat.message').some((m) => m.kind === 'system' && m.key === 'turn_restarted'),
    ).toBe(true);

    // Bounded distributed telemetry recorded on replica B without leaking secrets
    const metricsB = await probeB.metrics();
    expect(
      total(metricsB, 'kritzel.distributed.lease.events', { 'kritzel.lease.event': 'taken_over' }),
    ).toBe(1);
    expect(total(metricsB, 'kritzel.distributed.turn.retries')).toBe(1);
    expect(total(metricsB, 'kritzel.distributed.recovery.reconnect.duration')).toBe(1);
    const exported = JSON.stringify(metricsB);
    expect(exported).not.toContain(j1.sessionToken);
    expect(exported).not.toContain(w2);
    expect(exported).not.toContain(code);
  });

  it('AC-018-03: survives mid-turn crash in Team Battle mode with team scores and drawer rotation preserved', async () => {
    const clock = new ManualClock(2_000_000);
    const cluster = new MemoryStoreCluster(clock);
    const { a, b } = await startReplicaPair({ clock, cluster });

    const code = await a.createRoom('en');
    const clients = await Promise.all([a.connect(), a.connect(), a.connect(), a.connect()]);
    const joined = await Promise.all([
      clients[0]!.join(code, 'A1'),
      clients[1]!.join(code, 'B1'),
      clients[2]!.join(code, 'A2'),
      clients[3]!.join(code, 'B2'),
    ]);

    clients[0]!.send({
      type: 'settings.update',
      settings: { mode: 'team', rounds: 1, drawTime: 60 },
    });
    await clients[0]!.until(() => clients[0]!.lastState?.settings.mode === 'team', 'team mode');
    clients[0]!.send({ type: 'game.start' });
    await clients[0]!.until(() => clients[0]!.lastState?.phase === 'choosing', 'team turn 1');

    // Complete team A's turn
    const drawer1Idx = clients.findIndex((c) => c.lastState?.drawerId === c.lastState?.you.id);
    await clients[drawer1Idx]!.until(
      () => clients[drawer1Idx]!.of('word.choices').length > 0,
      'team turn 1 choices',
    );
    const word1 = clients[drawer1Idx]!.of('word.choices').at(-1)!.words[0]!;
    clients[drawer1Idx]!.send({ type: 'word.choose', index: 0 });
    await clients[0]!.until(() => clients[0]!.lastState?.phase === 'drawing', 'team draw 1');
    for (let i = 0; i < clients.length; i += 1) {
      if (i !== drawer1Idx) clients[i]!.send({ type: 'chat.send', text: word1 });
    }
    await clients[0]!.until(() => clients[0]!.lastState?.phase === 'turnEnd', 'team turn 1 end');
    await a.app.registry.get(code)!.flush();
    const committedTeams = { ...clients[0]!.lastState!.teamScores };
    expect(committedTeams.a).toBeGreaterThan(0);

    // Start team B's turn, then crash mid-turn
    await advanceSmoothly(clock, TIMING.turnEndMs);
    await clients[0]!.until(() => clients[0]!.lastState?.phase === 'choosing', 'team turn 2');
    const drawer2Id = clients[0]!.lastState!.drawerId!;
    const drawer2Idx = joined.findIndex((j) => j.participantId === drawer2Id);
    const word2 = clients[drawer2Idx]!.of('word.choices').at(-1)!.words[0]!;
    clients[drawer2Idx]!.send({ type: 'word.choose', index: 0 });
    await clients[0]!.until(() => clients[0]!.lastState?.phase === 'drawing', 'team draw 2');
    await a.app.registry.get(code)!.flush();

    await a.close();
    cluster.expireLease(code);
    clock.advance(4_500);

    const resumed = await Promise.all(
      joined.map(async (j, idx) => {
        const c = await b.connect();
        await c.join(code, `P${idx}`, { sessionToken: j.sessionToken });
        return c;
      }),
    );
    expect(resumed[0]!.lastState!.teamScores).toEqual(committedTeams);
    expect(resumed[0]!.lastState!.drawerId).toBe(drawer2Id);
    expect(resumed[0]!.lastState!.phase).toBe('choosing');
    const newChoices = resumed[drawer2Idx]!.of('word.choices').at(-1)!.words;
    expect(newChoices).not.toContain(word2);

    // Finish retried team B turn and verify team B is credited exactly once
    resumed[drawer2Idx]!.send({ type: 'word.choose', index: 0 });
    await resumed[0]!.until(() => resumed[0]!.lastState?.phase === 'drawing', 'retried draw');
    for (let i = 0; i < resumed.length; i += 1) {
      if (i !== drawer2Idx) resumed[i]!.send({ type: 'chat.send', text: newChoices[0]! });
    }
    await resumed[0]!.until(() => resumed[0]!.lastState?.phase === 'turnEnd', 'retried turn end');
    expect(resumed[0]!.lastState!.teamScores.a).toBe(committedTeams.a);
    expect(resumed[0]!.lastState!.teamScores.b).toBeGreaterThan(0);
  });

  it('AC-018-05: stale owner halts dispatch, clears timers, closes sockets, and emits zero post-fencing broadcasts', async () => {
    const clock = new ManualClock(3_000_000);
    const cluster = new MemoryStoreCluster(clock);
    const probeA = createTestTelemetry();
    activeProbes.push(probeA);
    const { a, b } = await startReplicaPair({ clock, cluster, telemetryA: probeA });

    const code = await a.createRoom('en');
    const p1 = await a.connect();
    const p2 = await a.connect();
    const j1 = await p1.join(code, 'Mara');
    await p2.join(code, 'Noa');
    await a.app.registry.get(code)!.flush();

    // Simulate partition: expire A's lease in the store and let B take over with fencingToken + 1
    cluster.expireLease(code);
    const p1OnB = await b.connect();
    await p1OnB.join(code, 'Mara', { sessionToken: j1.sessionToken });

    const preCount = p2.messages.length;
    // Stale owner A tries a durable mutation -> CAS fails -> immediate fencing, socket close, dispose
    p1.send({ type: 'room.lock', locked: true });
    await p2.until(() => p2.closed, 'stale owner closed socket');
    expect(a.app.registry.get(code)).toBeUndefined();
    // Zero post-fencing room.state broadcasts to stale sockets
    const postStates = p2.messages.slice(preCount).filter((m) => m.type === 'room.state');
    expect(postStates).toEqual([]);
    const metricsA = await probeA.metrics();
    expect(total(metricsA, 'kritzel.distributed.fencing.rejections')).toBeGreaterThanOrEqual(1);
    expect(
      total(metricsA, 'kritzel.distributed.lease.events', { 'kritzel.lease.event': 'lost' }),
    ).toBe(1);
  });

  it('AC-018-06: fails closed during store outage (rejects creates, blocks awards, emits telemetry, disposes on TTL)', async () => {
    const clock = new ManualClock(4_000_000);
    const cluster = new MemoryStoreCluster(clock);
    const probeA = createTestTelemetry();
    activeProbes.push(probeA);
    const { a } = await startReplicaPair({ clock, cluster, telemetryA: probeA, leaseTtlMs: 3_000 });

    const code = await a.createRoom('en');
    const p1 = await a.connect();
    const p2 = await a.connect();
    await p1.join(code, 'Mara');
    await p2.join(code, 'Noa');
    p1.send({ type: 'game.start' });
    const word = (await p1.next('word.choices')).words[0]!;
    p1.send({ type: 'word.choose', index: 0 });
    await p2.until(() => p2.lastState?.phase === 'drawing', 'drawing');
    await a.app.registry.get(code)!.flush();

    // Sever store connectivity
    cluster.setAvailable(false);

    // /readyz reports 503 and POST /api/rooms fails cleanly with 503 store_unavailable
    const ready = await fetch(`${a.url}/readyz`);
    expect(ready.status).toBe(503);
    const createRes = await fetch(`${a.url}/api/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language: 'en' }),
    });
    expect(createRes.status).toBe(503);
    expect(await createRes.json()).toEqual({ error: 'store_unavailable' });

    // Completing turn during store outage MUST fail closed (no turnEnd award committed)
    p2.send({ type: 'chat.send', text: word });
    await a.app.registry.get(code)!.flush();
    expect(a.app.registry.get(code)!.state.phase).toBe('drawing');
    expect(a.app.registry.get(code)!.state.turnSeq).toBe(0);

    // Advance past local lease TTL -> room disposes so dual writers cannot form
    clock.advance(4_000);
    await p1.until(() => p1.closed, 'room disposed on lease expiry');
    expect(a.app.registry.get(code)).toBeUndefined();

    const metricsA = await probeA.metrics();
    expect(total(metricsA, 'kritzel.distributed.store.outages')).toBeGreaterThanOrEqual(2);
  });

  it('AC-018-06, AC-018-09: closes only the failed gateway and skips queued frames', async () => {
    const clock = new ManualClock(4_500_000);
    const cluster = new MemoryStoreCluster(clock);
    const { a } = await startReplicaPair({ clock, cluster });
    const code = await a.createRoom();
    const resolveForJoin = vi
      .spyOn(a.app.registry, 'resolveForJoin')
      .mockRejectedValueOnce(new Error('unexpected gateway failure'));

    const client = await a.connect();
    const join = {
      type: 'join',
      protocolVersion: PROTOCOL_VERSION,
      roomCode: code,
      nickname: 'Mara',
      avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
      role: 'player',
      clientId: 'client-Mara',
    } as const;
    client.send(join);
    client.send(join);
    await client.until(() => client.closed, 'unexpected gateway failure closed the socket');
    expect(client.closeCode).toBe(1011);
    expect(resolveForJoin).toHaveBeenCalledTimes(1);

    // Other connections still use the same registry normally.
    const other = await a.connect();
    await other.join(code, 'Noa');
    expect(resolveForJoin).toHaveBeenCalledTimes(2);
  });

  it('AC-018-07: rejects unknown future schemaVersion N+1 without overwriting stored checkpoint', async () => {
    const clock = new ManualClock(5_000_000);
    const cluster = new MemoryStoreCluster(clock);
    const { b } = await startReplicaPair({ clock, cluster });

    const futurePayload = JSON.stringify({
      schemaVersion: CURRENT_CHECKPOINT_SCHEMA_VERSION + 1,
      fencingToken: 9,
      turnSeq: 3,
      revision: 12,
      payload: { code: 'FUTUR9' },
    });
    cluster.seedRawCheckpoint('FUTUR9', futurePayload);

    const client = await b.connect();
    await expect(client.join('FUTUR9', 'Mara')).rejects.toThrow('store_unavailable');
    // Stored checkpoint remains untouched
    expect(cluster.readRawCheckpoint('FUTUR9')).toBe(futurePayload);
  });

  it('AC-018-09: rejects unauthorized or multi-hop peer relay upgrade attempts', async () => {
    const clock = new ManualClock(6_000_000);
    const cluster = new MemoryStoreCluster(clock);
    const { a } = await startReplicaPair({ clock, cluster });

    const openRaw = (headers: Record<string, string>) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`${a.wsUrl}/ws`, { headers });
        ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.once('open', () => {
          ws.close();
          resolve(101);
        });
      });

    // Forged signature rejected with 403
    expect(
      await openRaw({
        [RELAY_HOP_HEADER]: '1',
        [RELAY_FROM_HEADER]: 'replica-b',
        [RELAY_TS_HEADER]: String(clock.now()),
        [RELAY_AUTH_HEADER]: 'forged-signature',
      }),
    ).toBe(403);

    // Hop > 1 rejected with 403
    expect(
      await openRaw({
        [RELAY_HOP_HEADER]: '2',
        [RELAY_FROM_HEADER]: 'replica-b',
        [RELAY_TS_HEADER]: String(clock.now()),
        [RELAY_AUTH_HEADER]: 'anything',
      }),
    ).toBe(403);
  });
});

// Keep type reference to avoid unused import warning
export type _TestServerRef = TestServer;
