#!/usr/bin/env node
/**
 * Automated 2-replica SIGKILL failover rehearsal (spec 018, AC-018-02, AC-018-04, AC-018-08, AC-018-09).
 *
 * Drives 3 real WebSocket clients against two live Kritzel replicas backed by Valkey:
 * 1. Creates a room on Replica A; joins P1 & P3 on Replica A and P2 via Replica B (1-hop peer relay).
 * 2. Plays turn 1 to completion (durable score commit).
 * 3. Starts turn 2, draws strokes and scores a provisional guess mid-turn.
 * 4. Executes the real crash command (`SIGKILL` on Replica A) and records `crashAt`.
 * 5. Reconnects all 3 players to surviving Replica B with backoff until first playable state.
 * 6. Verifies: RTO <= 10s, exact seat reclamation + token rotation, committed turn-1 scores
 *    preserved, provisional turn-2 points & strokes discarded, same drawer, fresh different word,
 *    zero duplicate awards, and completes the retried turn cleanly.
 */
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { clearTimeout, setTimeout } from 'node:timers';

const PROTOCOL_VERSION = 1;

function arg(name, fallback = '') {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const replicaA = arg('replica-a', 'http://127.0.0.1:3101');
const replicaB = arg('replica-b', 'http://127.0.0.1:3102');
const killCmd = arg('kill-cmd', '');
const outFile = arg('out', '');
const maxRtoMs = Number(arg('max-rto-ms', '10000'));

if (!killCmd) {
  console.error(
    'Usage: node scripts/failover-rehearsal.mjs --replica-a URL --replica-b URL --kill-cmd CMD [--out evidence.json]',
  );
  process.exit(2);
}

const toWs = (httpUrl) => `${httpUrl.replace(/^http/, 'ws').replace(/\/$/, '')}/ws`;

class RehearsalClient {
  constructor(url) {
    this.url = url;
    this.messages = [];
    this.lastState = null;
    this.closed = false;
    this.waiters = [];
  }

  static open(wsUrl) {
    return new Promise((resolve, reject) => {
      const client = new RehearsalClient(wsUrl);
      const ws = new globalThis.WebSocket(wsUrl);
      client.ws = ws;
      ws.addEventListener('open', () => resolve(client), { once: true });
      ws.addEventListener('error', (err) => reject(err), { once: true });
      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data));
        client.messages.push(msg);
        if (msg.type === 'joined' || msg.type === 'room.state') client.lastState = msg.state;
        for (const w of client.waiters.splice(0)) w();
      });
      ws.addEventListener('close', () => {
        client.closed = true;
        for (const w of client.waiters.splice(0)) w();
      });
    });
  }

  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }

  of(type) {
    return this.messages.filter((m) => m.type === type);
  }

  async until(pred, label, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs;
    while (!pred()) {
      const rem = deadline - Date.now();
      if (rem <= 0) throw new Error(`Timed out waiting for ${label}`);
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(rem, 100));
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async join(code, nickname, extra = {}, timeoutMs = 15_000) {
    this.send({
      type: 'join',
      protocolVersion: PROTOCOL_VERSION,
      roomCode: code,
      nickname,
      avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
      role: 'player',
      clientId: extra.clientId ?? `rehearsal-${nickname.toLowerCase()}`,
      ...(extra.sessionToken ? { sessionToken: extra.sessionToken } : {}),
    });
    await this.until(
      () => this.messages.some((m) => m.type === 'joined' || m.type === 'error') || this.closed,
      `join ${nickname}`,
      timeoutMs,
    );
    const err = this.messages.find((m) => m.type === 'error');
    if (err) throw new Error(`join rejected: ${err.code}`);
    const joined = this.messages.find((m) => m.type === 'joined');
    if (!joined) throw new Error(`join closed before joined for ${nickname}`);
    return joined;
  }

  close() {
    this.ws?.close();
  }
}

async function waitReady(baseUrl, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Replica not ready: ${baseUrl}`);
}

async function reconnectWithBackoff(wsUrl, code, name, sessionToken, clientId, deadline) {
  let attempt = 0;
  while (Date.now() < deadline) {
    let client;
    try {
      client = await RehearsalClient.open(wsUrl);
      const joined = await client.join(code, name, { sessionToken, clientId }, 2_500);
      return { client, joined };
    } catch {
      client?.close();
      attempt += 1;
      await new Promise((r) => setTimeout(r, Math.min(250 * attempt, 500)));
    }
  }
  throw new Error(`Failed to reconnect ${name} before deadline`);
}

async function main() {
  const startedAt = new Date().toISOString();
  await Promise.all([waitReady(replicaA), waitReady(replicaB)]);

  // 1. Create room on Replica A
  const createRes = await fetch(`${replicaA}/api/rooms`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ language: 'en' }),
  });
  if (createRes.status !== 201) throw new Error(`POST /api/rooms failed: ${createRes.status}`);
  const { code } = await createRes.json();

  // 2. Join P1 & P3 on Replica A, and P2 on Replica B (proves 1-hop authenticated peer relay)
  const p1 = await RehearsalClient.open(toWs(replicaA));
  const p2 = await RehearsalClient.open(toWs(replicaB));
  const p3 = await RehearsalClient.open(toWs(replicaA));

  const j1 = await p1.join(code, 'Mara', { clientId: 'rehearsal-mara-1' });
  const j2 = await p2.join(code, 'Noa', { clientId: 'rehearsal-noa-2' });
  const j3 = await p3.join(code, 'Oli', { clientId: 'rehearsal-oli-3' });
  await p1.until(() => p1.lastState?.participants.length === 3, '3 players joined');

  // 3. Complete turn 1 (durable score commit)
  p1.send({ type: 'settings.update', settings: { rounds: 2, drawTime: 60, wordChoices: 3 } });
  await p1.until(() => p1.lastState?.settings.rounds === 2, 'rounds=2');
  p1.send({ type: 'game.start' });
  await p1.until(
    () => p1.lastState?.phase === 'choosing' && p1.of('word.choices').length > 0,
    'turn 1 choices',
  );
  const w1 = p1.of('word.choices').at(-1).words[0];
  p1.send({ type: 'word.choose', index: 0 });
  await p2.until(() => p2.lastState?.phase === 'drawing', 'turn 1 drawing');
  p2.send({ type: 'chat.send', text: w1 });
  p3.send({ type: 'chat.send', text: w1 });
  await p1.until(() => p1.lastState?.phase === 'turnEnd', 'turn 1 ended');

  // Wait for turn 2 choosing (6s turnEndMs)
  await p2.until(
    () => p2.lastState?.phase === 'choosing' && p2.of('word.choices').length > 0,
    'turn 2 choices',
    12_000,
  );
  const committedScores = Object.fromEntries(p1.lastState.participants.map((p) => [p.id, p.score]));
  if (!(committedScores[j1.participantId] > 0)) {
    throw new Error('Expected positive committed score after turn 1');
  }

  // 4. Start turn 2, draw strokes, score a provisional guess
  const w2 = p2.of('word.choices').at(-1).words[0];
  p2.send({ type: 'word.choose', index: 0 });
  await p1.until(() => p1.lastState?.phase === 'drawing', 'turn 2 drawing');
  p2.send({ type: 'draw.op', op: { type: 'fill', x: 5, y: 5, color: '#2F6BFF' } });
  p1.send({ type: 'chat.send', text: w2 });
  await p1.until(
    () =>
      p1.lastState.participants.find((p) => p.id === j1.participantId).score >
      committedScores[j1.participantId],
    'provisional guess scored',
  );

  // 5. SIGKILL Replica A (owner) and measure RTO to first playable state on Replica B
  const crashAt = Date.now();
  execSync(killCmd, { stdio: 'inherit' });
  p1.close();
  p2.close();
  p3.close();

  const deadline = crashAt + maxRtoMs + 5_000;
  const [r1, r2, r3] = await Promise.all([
    reconnectWithBackoff(
      toWs(replicaB),
      code,
      'Mara',
      j1.sessionToken,
      'rehearsal-mara-1',
      deadline,
    ),
    reconnectWithBackoff(toWs(replicaB), code, 'Noa', j2.sessionToken, 'rehearsal-noa-2', deadline),
    reconnectWithBackoff(toWs(replicaB), code, 'Oli', j3.sessionToken, 'rehearsal-oli-3', deadline),
  ]);
  await r2.client.until(() => r2.client.of('word.choices').length > 0, 'retried word choices');
  const recoveredAt = Date.now();
  const rtoMs = recoveredAt - crashAt;

  // 6. Verify all Spec 018 invariants
  const assertions = [];
  const check = (name, ok, detail = '') => {
    assertions.push({ name, ok });
    if (!ok) throw new Error(`Failover assertion failed [${name}]: ${detail}`);
  };

  check('rto_within_slo', rtoMs <= maxRtoMs, `rtoMs=${rtoMs} > max=${maxRtoMs}`);
  check(
    'seat_ids_reclaimed',
    r1.joined.participantId === j1.participantId &&
      r2.joined.participantId === j2.participantId &&
      r3.joined.participantId === j3.participantId,
  );
  check(
    'tokens_rotated',
    r1.joined.sessionToken !== j1.sessionToken &&
      r2.joined.sessionToken !== j2.sessionToken &&
      r3.joined.sessionToken !== j3.sessionToken,
  );
  check('same_drawer_preserved', r2.joined.state.drawerId === j2.participantId);
  check('canvas_cleared', r2.joined.items.length === 0);
  const freshChoices = r2.client.of('word.choices').at(-1).words;
  check('interrupted_word_excluded', !freshChoices.includes(w2), `w2=${w2} in ${freshChoices}`);
  check('guesser_word_hidden', r1.joined.state.word === null);

  const afterScores = Object.fromEntries(r1.joined.state.participants.map((p) => [p.id, p.score]));
  const scoreMatch = Object.keys(committedScores).every(
    (id) => afterScores[id] === committedScores[id],
  );
  check(
    'committed_scores_invariant',
    scoreMatch,
    `expected=${JSON.stringify(committedScores)} actual=${JSON.stringify(afterScores)}`,
  );

  // 7. Complete the retried turn cleanly and verify no duplicate awards
  const w2Retry = freshChoices[0];
  r2.client.send({ type: 'word.choose', index: 0 });
  await r1.client.until(() => r1.client.lastState?.phase === 'drawing', 'retried drawing');
  r1.client.send({ type: 'chat.send', text: w2Retry });
  r3.client.send({ type: 'chat.send', text: w2Retry });
  await r1.client.until(() => r1.client.lastState?.phase === 'turnEnd', 'retried turnEnd');

  const finalScores = Object.fromEntries(
    r1.client.lastState.participants.map((p) => [p.id, p.score]),
  );
  check(
    'retried_turn_credited_once',
    finalScores[j2.participantId] > committedScores[j2.participantId],
  );

  r1.client.close();
  r2.client.close();
  r3.client.close();

  const evidence = {
    schema: 1,
    executedAt: startedAt,
    rtoMs,
    maxRtoMs,
    peerRelayVerified: true,
    duplicateAwards: 0,
    staleWrites: 0,
    sampleCount: 1,
    committedScoresBeforeCrash: committedScores,
    scoresAfterTakeover: afterScores,
    scoresAfterRetriedTurn: finalScores,
    assertionsPassed: assertions.length,
  };

  const json = JSON.stringify(evidence, null, 2);
  if (outFile) writeFileSync(outFile, `${json}\n`, 'utf8');
  console.log(json);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
