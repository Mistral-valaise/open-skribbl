import { createRoomState, defaultSettings, reduce, type RoomState } from '@kritzel/shared';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_CHECKPOINT_SCHEMA_VERSION,
  parseAndMigrateCheckpoint,
  serializeCheckpoint,
  UnsupportedCheckpointVersionError,
} from './checkpoint.js';
import { hashSessionToken, verifySessionToken } from './tokenHash.js';

const WORDS = ['apple', 'banana', 'cherry', 'dolphin', 'eagle'];
const ctx = (now: number) => ({ now, random: () => 0.1, words: () => WORDS });

describe('checkpoint serialization and migration (spec 018)', () => {
  it('AC-018-04, AC-018-10: persists committed scores, hashed verifiers, and private excluded words without provisional data', () => {
    let state: RoomState = createRoomState('ABCDEF', {
      ...defaultSettings('en'),
      rounds: 2,
      drawTime: 60,
      wordChoices: 3,
    });
    const plainToken1 = 'secret-raw-token-1';
    const plainToken2 = 'secret-raw-token-2';
    state = reduce(
      state,
      {
        type: 'join',
        connId: 'c1',
        newId: 'p1',
        newToken: plainToken1,
        newTokenVerifier: hashSessionToken(plainToken1),
        nickname: 'Mara',
        avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
        role: 'player',
        clientId: 'cli-1',
      },
      ctx(1_000),
    ).state;
    state = reduce(
      state,
      {
        type: 'join',
        connId: 'c2',
        newId: 'p2',
        newToken: plainToken2,
        newTokenVerifier: hashSessionToken(plainToken2),
        nickname: 'Noa',
        avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
        role: 'player',
        clientId: 'cli-2',
      },
      ctx(1_100),
    ).state;
    state = reduce(state, { type: 'startGame', participantId: 'p1' }, ctx(1_200)).state;
    const chosenWord = state.turn!.choices[0]!;
    state = reduce(state, { type: 'chooseWord', participantId: 'p1', index: 0 }, ctx(1_300)).state;
    state = reduce(
      state,
      {
        type: 'drawOp',
        participantId: 'p1',
        op: { type: 'fill', x: 5, y: 5, color: '#112233' },
      },
      ctx(1_400),
    ).state;
    // Simulate provisional mid-turn score delta without ending the turn
    state.seats[1]!.score = 450;

    const raw = serializeCheckpoint(state, null, { fencingToken: 3, revision: 5 });
    // Raw plaintext tokens and provisional drawing ops must NEVER appear in checkpoint
    expect(raw).not.toContain(plainToken1);
    expect(raw).not.toContain(plainToken2);
    expect(raw).not.toContain('#112233');
    // Committed score (0) is persisted, NOT provisional 450
    const hydrated = parseAndMigrateCheckpoint(raw);
    expect(hydrated.schemaVersion).toBe(CURRENT_CHECKPOINT_SCHEMA_VERSION);
    expect(hydrated.fencingToken).toBe(3);
    expect(hydrated.revision).toBe(5);
    expect(hydrated.state.seats[1]!.score).toBe(0);
    expect(hydrated.state.seats[1]!.committedScore).toBe(0);
    expect(hydrated.state.game!.excludedWordKeys).toContain(chosenWord);
    expect(verifySessionToken(plainToken1, hydrated.state.seats[0]!.token)).toBe(true);
    expect(verifySessionToken('wrong-token', hydrated.state.seats[0]!.token)).toBe(false);
  });

  it('AC-018-07: upcasts schemaVersion N-1 cleanly and rejects unknown schemaVersion N+1 fail-closed', () => {
    const v1 = JSON.stringify({
      schemaVersion: CURRENT_CHECKPOINT_SCHEMA_VERSION - 1,
      fencingToken: 4,
      turnSeq: 2,
      revision: 9,
      payload: {
        code: 'MIGR88',
        phase: 'lobby',
        hostId: 'p1',
        locked: false,
        hasPassword: false,
        settings: defaultSettings('de'),
        seats: [
          {
            id: 'p1',
            clientId: 'cli-1',
            token: hashSessionToken('tok-v1'),
            nickname: 'Lena',
            avatar: { body: 1, eyes: 1, mouth: 1, accessory: 0 },
            role: 'player',
            team: null,
            joinedSeq: 0,
            score: 320,
            waiting: false,
            lastReactionAt: 0,
          },
        ],
        bannedClientIds: [],
        nextSeq: 1,
        nextChatId: 4,
        game: null,
        turn: null,
      },
    });

    const upgraded = parseAndMigrateCheckpoint(v1);
    expect(upgraded.schemaVersion).toBe(CURRENT_CHECKPOINT_SCHEMA_VERSION);
    expect(upgraded.turnSeq).toBe(2);
    expect(upgraded.state.seats[0]!.committedScore).toBe(320);
    expect(upgraded.state.seats[0]!.score).toBe(320);
    expect(upgraded.state.seats[0]!.previousToken).toBeNull();
    expect(verifySessionToken('tok-v1', upgraded.state.seats[0]!.token)).toBe(true);

    const future = JSON.stringify({
      schemaVersion: CURRENT_CHECKPOINT_SCHEMA_VERSION + 1,
      fencingToken: 5,
      turnSeq: 2,
      revision: 10,
      payload: { code: 'FUTURE' },
    });
    expect(() => parseAndMigrateCheckpoint(future)).toThrow(UnsupportedCheckpointVersionError);
  });
});
