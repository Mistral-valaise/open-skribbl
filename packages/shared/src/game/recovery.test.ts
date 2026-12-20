import { describe, expect, it } from 'vitest';
import { TIMING } from '../constants.js';
import {
  createHarness,
  seededRandom,
  startedGame,
  type Harness,
  type Participant,
} from '../testing/harness.js';
import { reduce } from './reduce.js';
import type { RoomState } from './state.js';
import { viewFor } from './view.js';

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
const ctx = (now: number, seed = 99, words: readonly string[] = WORDS) => ({
  now,
  random: seededRandom(seed),
  words: () => words,
});
const scoresOf = (state: RoomState): Record<string, number> =>
  Object.fromEntries(state.seats.map((seat) => [seat.id, seat.score]));
const drawFill = (h: Harness, participantId: string) =>
  h.dispatch({
    type: 'drawOp',
    participantId,
    op: { type: 'fill', x: 1, y: 1, color: '#000000' },
  });
const completeTurn = (h: Harness, g1: Participant, g2: Participant) => {
  const word = h.choose();
  h.advance(3_000);
  h.chat(g1, word);
  h.chat(g2, word);
  return word;
};

describe('crash recovery (spec 018)', () => {
  it('AC-018-02, AC-018-10: rolls back provisional scores and strokes, keeps drawer, excludes interrupted word, and resets timer', () => {
    const { h, players } = startedGame(3, {
      words: WORDS,
      seed: 1,
      settings: { rounds: 2, drawTime: 60, wordChoices: 3 },
    });
    const [p1, p2, p3] = players as [Participant, Participant, Participant];
    const w1 = completeTurn(h, p2, p3);
    h.advance(TIMING.turnEndMs);
    const priorScores = scoresOf(h.state);
    expect(priorScores[p1.id]!).toBeGreaterThan(0);
    expect(h.state.turnSeq).toBe(1);

    const w2 = h.choose();
    drawFill(h, p2.id);
    h.advance(4_000);
    h.chat(p1, w2);
    // Late join during drawing + another player kicked/removed must preserve membership accurately
    const late = h.join('LatePlayer');
    expect(h.state.phase).toBe('drawing');
    expect(scoresOf(h.state)[p1.id]!).toBeGreaterThan(priorScores[p1.id]!);
    expect(h.state.seats.find((seat) => seat.id === p1.id)?.committedScore).toBe(
      priorScores[p1.id],
    );

    const { state, effects } = reduce(h.state, { type: 'recover' }, ctx(h.now));
    expect(state).toMatchObject({
      phase: 'choosing',
      turn: { drawerId: p2.id, word: null },
      phaseEndsAt: h.now + TIMING.choosingMs,
      recoveryNotice: 'turn_restarted',
      turnSeq: 1,
    });
    expect(state.turn!.choices).toHaveLength(3);
    expect(new Set(state.turn!.choices).size).toBe(3);
    expect(state.turn!.choices).not.toContain(w2);
    expect(state.turn!.opLog.items).toEqual([]);
    expect(state.turn!.guessed).toEqual({});
    expect(scoresOf(state)[p1.id]).toBe(priorScores[p1.id]);
    expect(scoresOf(state)[p2.id]).toBe(priorScores[p2.id]);
    expect(scoresOf(state)[p3.id]).toBe(priorScores[p3.id]);
    expect(scoresOf(state)[late.id]).toBe(0);
    expect(state.game!.turns.map((turn) => turn.word)).toEqual([w1]);
    expect(state.game!.guessRecords).toEqual(state.game!.committedGuessRecords);
    expect(effects.some((effect) => effect.type === 'setTimer' && effect.key === 'phase')).toBe(
      true,
    );
    expect(
      effects.some((effect) => effect.type === 'setTimer' && effect.key === 'drawerGrace'),
    ).toBe(true);

    // Private exclusion keys and secret words never leak through viewFor
    const guesserView = JSON.stringify(viewFor(state, p1.id, h.now));
    expect(guesserView).not.toContain('excludedWordKeys');
    expect(guesserView).not.toContain(w2);
  });

  it('AC-018-03: preserves completed team scores and rotation while rolling back an interrupted team turn', () => {
    const h = createHarness({
      words: WORDS,
      seed: 2,
      settings: { mode: 'team', rounds: 1, drawTime: 60, wordChoices: 3 },
    });
    const [a1, b1, a2, b2, a3] = [
      h.join('A1'),
      h.join('B1'),
      h.join('A2'),
      h.join('B2'),
      h.join('A3'),
    ] as const;
    h.join('B3');
    h.start(a1);
    const w1 = completeTurn(h, a2, a3);
    h.advance(TIMING.turnEndMs);
    const priorScores = scoresOf(h.state);
    const priorTeams = h.view(a1).teamScores;
    expect(priorTeams.a).toBeGreaterThan(0);
    expect(priorTeams.b).toBe(0);

    const w2 = h.choose();
    drawFill(h, b1.id);
    h.advance(2_000);
    h.chat(b2, w2);
    expect(h.state.phase).toBe('drawing');
    expect(h.view(a1).teamScores.b).toBeGreaterThan(0);

    const { state } = reduce(h.state, { type: 'recover' }, ctx(h.now));
    expect(state).toMatchObject({ phase: 'choosing', turn: { drawerId: b1.id, word: null } });
    expect(state.turn!.choices).not.toContain(w2);
    expect(state.turn!.opLog.items).toEqual([]);
    expect(state.turn!.guessed).toEqual({});
    expect(scoresOf(state)).toEqual(priorScores);
    expect(viewFor(state, a1.id, h.now).teamScores).toEqual(priorTeams);
    expect(state.game!.turns.map((turn) => turn.word)).toEqual([w1]);
  });

  it('AC-018-02, AC-018-10: does not duplicate completed turns or scores on post-commit crash before notification', () => {
    const { h, players } = startedGame(3, {
      words: WORDS,
      seed: 3,
      settings: { rounds: 1, drawTime: 60, wordChoices: 3 },
    });
    const [p1, p2, p3] = players as [Participant, Participant, Participant];
    completeTurn(h, p2, p3);
    expect(h.state.phase).toBe('turnEnd');
    const preScores = scoresOf(h.state);
    const preTurns = h.state.game!.turns;
    const preSeq = h.state.turnSeq;

    const recovered = reduce(h.state, { type: 'recover' }, ctx(h.now));
    expect(recovered.state.phase).toBe('turnEnd');
    expect(recovered.state.turnSeq).toBe(preSeq);
    expect(recovered.state.game!.turns).toEqual(preTurns);
    expect(scoresOf(recovered.state)).toEqual(preScores);

    // Reconnect players so nextTurn can proceed cleanly
    let cur = recovered.state;
    for (const [index, player] of [p1, p2, p3].entries()) {
      cur = reduce(
        cur,
        {
          type: 'join',
          connId: `re-${index}`,
          newId: `unused-${index}`,
          newToken: `rot-${index}`,
          nickname: `Player${index + 1}`,
          avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
          role: 'player',
          clientId: `client-${index + 1}`,
          resumedSeatId: player.id,
        },
        ctx(h.now),
      ).state;
    }

    const timer = recovered.effects.find(
      (effect): effect is Extract<(typeof recovered.effects)[number], { type: 'setTimer' }> =>
        effect.type === 'setTimer' && effect.key === 'phase',
    );
    const after = reduce(
      cur,
      { type: 'timer', key: 'phase' },
      ctx(timer?.at ?? h.now + TIMING.turnEndMs, 101),
    ).state;
    expect(after).toMatchObject({ phase: 'choosing', turn: { drawerId: p2.id } });
    expect(after.game!.turns).toHaveLength(1);
    expect(scoresOf(after)).toEqual(preScores);
  });

  it('AC-018-10: pauses cleanly with recovery_no_words when no alternate word exists', () => {
    const tiny = ['onlyword'];
    const { h } = startedGame(2, {
      words: tiny,
      seed: 1,
      settings: { rounds: 1, drawTime: 60, wordChoices: 2 },
    });
    h.choose('onlyword');
    const { state } = reduce(h.state, { type: 'recover' }, ctx(h.now, 5, tiny));
    expect(state.phase).toBe('choosing');
    expect(state.pause).not.toBeNull();
    expect(state.turn?.choices).toEqual([]);
    expect(state.recoveryNotice).toBe('recovery_no_words');
  });

  it('AC-018-04, AC-018-10: rotates token verifiers on rejoin, blocks concurrent reuse, handles lost ack, and never returns stored verifiers', () => {
    const h = createHarness();
    const initial = reduce(
      h.state,
      {
        type: 'join',
        connId: 'c1',
        newId: 'seat1',
        newToken: 'plain-1',
        newTokenVerifier: 'hash-1',
        nickname: 'Mara',
        avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
        role: 'player',
        clientId: 'cli-1',
      },
      ctx(h.now),
    );
    expect(initial.state.seats[0]!.token).toBe('hash-1');
    const joined1 = initial.effects.find(
      (effect) => effect.type === 'send' && effect.message.type === 'joined',
    );
    expect(
      joined1?.type === 'send' && joined1.message.type === 'joined' && joined1.message.sessionToken,
    ).toBe('plain-1');

    // Valid rejoin rotates verifier and fences old connection
    const resumed = reduce(
      initial.state,
      {
        type: 'join',
        connId: 'c2',
        newId: 'unused',
        newToken: 'plain-2',
        newTokenVerifier: 'hash-2',
        nickname: 'Mara',
        avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
        role: 'player',
        clientId: 'cli-1',
        resumedSeatId: 'seat1',
      },
      ctx(h.now + 100),
    );
    expect(resumed.state.seats[0]!.token).toBe('hash-2');
    expect(resumed.state.seats[0]!.previousToken).toBe('hash-1');
    expect(
      resumed.effects.some((effect) => effect.type === 'close' && effect.connId === 'c1'),
    ).toBe(true);
    const joined2 = resumed.effects.find(
      (effect) =>
        effect.type === 'send' && effect.message.type === 'joined' && effect.conns.includes('c2'),
    );
    expect(
      joined2?.type === 'send' && joined2.message.type === 'joined' && joined2.message.sessionToken,
    ).toBe('plain-2');
    // Stored verifier must never appear in outbound messages
    expect(JSON.stringify(resumed.effects)).not.toContain('hash-2');

    // Concurrent reuse of superseded verifier while c2 is connected does NOT hijack seat1
    const concurrent = reduce(
      resumed.state,
      {
        type: 'join',
        connId: 'c-attacker',
        newId: 'seat2',
        newToken: 'plain-3',
        newTokenVerifier: 'hash-3',
        nickname: 'Intruder',
        avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
        role: 'player',
        clientId: 'cli-2',
        sessionToken: 'hash-1',
      },
      ctx(h.now + 200),
    );
    expect(concurrent.state.seats[0]!.connId).toBe('c2');
    expect(concurrent.state.seats).toHaveLength(2);

    // Lost acknowledgment: c2 disconnects before receiving plain-2 -> retry with previousToken succeeds once
    const disconnected = reduce(
      resumed.state,
      { type: 'disconnect', connId: 'c2' },
      ctx(h.now + 300),
    );
    const rescued = reduce(
      disconnected.state,
      {
        type: 'join',
        connId: 'c3',
        newId: 'unused-2',
        newToken: 'plain-4',
        newTokenVerifier: 'hash-4',
        nickname: 'Mara',
        avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
        role: 'player',
        clientId: 'cli-1',
        sessionToken: 'hash-1',
      },
      ctx(h.now + 400),
    );
    expect(rescued.state.seats).toHaveLength(1);
    expect(rescued.state.seats[0]!.id).toBe('seat1');
    expect(rescued.state.seats[0]!.token).toBe('hash-4');
    expect(rescued.state.seats[0]!.previousToken).toBeNull();
  });
});
