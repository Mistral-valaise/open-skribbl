import {
  DISTRIBUTED,
  EMPTY_OP_LOG,
  settingsSchema,
  wordKey,
  type CompletedTurn,
  type Game,
  type GuessRecord,
  type LeftPlayer,
  type Phase,
  type RoomState,
  type Seat,
  type Turn,
  type TurnEndReason,
} from '@kritzel/shared';
import { z } from 'zod';

export const CURRENT_CHECKPOINT_SCHEMA_VERSION = DISTRIBUTED.checkpointSchemaVersion;

export class UnsupportedCheckpointVersionError extends Error {
  constructor(
    readonly foundVersion: number,
    readonly maxSupportedVersion: number,
  ) {
    super(
      `Unsupported checkpoint schemaVersion ${foundVersion} (max supported: ${maxSupportedVersion})`,
    );
    this.name = 'UnsupportedCheckpointVersionError';
  }
}

export class InvalidCheckpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidCheckpointError';
  }
}

export interface PasswordRecord {
  salt: Buffer;
  hash: Buffer;
}

const avatarSchema = z.object({
  body: z.number().int(),
  eyes: z.number().int(),
  mouth: z.number().int(),
  accessory: z.number().int(),
});

const seatV1Schema = z.object({
  id: z.string(),
  clientId: z.string(),
  token: z.string(),
  nickname: z.string(),
  avatar: avatarSchema,
  role: z.enum(['player', 'spectator']),
  team: z.enum(['a', 'b']).nullable(),
  joinedSeq: z.number().int(),
  score: z.number().int(),
  waiting: z.boolean(),
  lastReactionAt: z.number(),
});

const seatV2Schema = seatV1Schema.extend({
  previousToken: z.string().nullable(),
  committedScore: z.number().int(),
});

const leftPlayerSchema = z.object({
  id: z.string(),
  nickname: z.string(),
  avatar: avatarSchema,
  team: z.enum(['a', 'b']).nullable(),
  score: z.number().int(),
  joinedSeq: z.number().int(),
});

const guessRecordSchema = z.object({
  playerId: z.string(),
  nickname: z.string(),
  avatar: avatarSchema,
  team: z.enum(['a', 'b']).nullable(),
  joinedSeq: z.number().int(),
  elapsedMs: z.number(),
  turnIndex: z.number().int(),
});

const completedTurnSchema = z.object({
  round: z.number().int(),
  drawerId: z.string(),
  drawerName: z.string(),
  drawerAvatar: avatarSchema.nullable(),
  word: z.string(),
  items: z.array(z.unknown()),
  guessedCount: z.number().int(),
  guesserCount: z.number().int(),
  likesUp: z.number().int(),
  likesDown: z.number().int(),
});

const turnEndSchema = z.object({
  reason: z.enum(['time_up', 'all_guessed', 'drawer_left', 'not_enough_players', 'host_skipped']),
  deltas: z.record(z.string(), z.number()),
});

const checkpointTurnSchema = z.object({
  drawerId: z.string(),
  /** Present only when the turn already completed (`phase === 'turnEnd'`). */
  completedWord: z.string().nullable(),
  completedIndex: z.number().int().nullable(),
  end: turnEndSchema.nullable(),
});

const passwordRecordSchema = z
  .object({
    salt: z.string(),
    hash: z.string(),
  })
  .nullable();

const gameV1Schema = z.object({
  round: z.number().int(),
  order: z.array(z.string()),
  orderIndex: z.number().int(),
  usedWords: z.array(z.string()),
  turns: z.array(completedTurnSchema),
  leftPlayers: z.array(leftPlayerSchema),
  guessRecords: z.array(guessRecordSchema).optional(),
  lastDrawerTeam: z.enum(['a', 'b']).nullable(),
  endAfterTurn: z.boolean(),
});

const gameV2Schema = z.object({
  round: z.number().int(),
  order: z.array(z.string()),
  orderIndex: z.number().int(),
  usedWords: z.array(z.string()),
  excludedWordKeys: z.array(z.string()),
  turns: z.array(completedTurnSchema),
  leftPlayers: z.array(leftPlayerSchema),
  committedGuessRecords: z.array(guessRecordSchema),
  turnSeq: z.number().int().min(0),
  lastDrawerTeam: z.enum(['a', 'b']).nullable(),
  endAfterTurn: z.boolean(),
});

const payloadV1Schema = z.object({
  code: z.string(),
  phase: z.enum(['lobby', 'choosing', 'drawing', 'turnEnd', 'gameEnd']),
  hostId: z.string().nullable(),
  locked: z.boolean(),
  hasPassword: z.boolean(),
  passwordRecord: passwordRecordSchema.optional(),
  settings: settingsSchema,
  seats: z.array(seatV1Schema),
  bannedClientIds: z.array(z.string()),
  nextSeq: z.number().int(),
  nextChatId: z.number().int(),
  game: gameV1Schema.nullable(),
  turn: checkpointTurnSchema.nullable(),
});

const payloadV2Schema = z.object({
  code: z.string(),
  phase: z.enum(['lobby', 'choosing', 'drawing', 'turnEnd', 'gameEnd']),
  hostId: z.string().nullable(),
  locked: z.boolean(),
  hasPassword: z.boolean(),
  passwordRecord: passwordRecordSchema,
  settings: settingsSchema,
  seats: z.array(seatV2Schema),
  bannedClientIds: z.array(z.string()),
  nextSeq: z.number().int(),
  nextChatId: z.number().int(),
  turnSeq: z.number().int().min(0),
  game: gameV2Schema.nullable(),
  turn: checkpointTurnSchema.nullable(),
});

const envelopeSchema = z.object({
  schemaVersion: z.number().int().min(1),
  fencingToken: z.number().int().min(0),
  turnSeq: z.number().int().min(0),
  revision: z.number().int().min(0),
  payload: z.unknown(),
});

export type CheckpointPayloadV2 = z.infer<typeof payloadV2Schema>;

export interface HydratedCheckpoint {
  schemaVersion: number;
  fencingToken: number;
  turnSeq: number;
  revision: number;
  state: RoomState;
  passwordRecord: PasswordRecord | null;
}

/**
 * Serializes ONLY durable room milestones (membership, hashed verifiers, committed score ledger,
 * completed turns, excluded interrupted words, monotonic turnSeq). Never persists provisional
 * mid-turn points, guesses, strokes, or undisclosed words (spec 018, AC-018-02, AC-018-07, AC-018-10).
 */
export function serializeCheckpoint(
  state: RoomState,
  passwordRecord: PasswordRecord | null,
  meta: { fencingToken: number; revision: number },
): string {
  const excludedWordKeys = new Set(state.game?.excludedWordKeys ?? []);
  // Persist private exclusion key for the active word before it is ever disclosed (AC-018-10).
  if ((state.phase === 'drawing' || state.phase === 'choosing') && state.turn?.word) {
    excludedWordKeys.add(wordKey(state.turn.word));
  }

  const payload: CheckpointPayloadV2 = {
    code: state.code,
    phase: state.phase,
    hostId: state.hostId,
    locked: state.locked,
    hasPassword: state.hasPassword,
    passwordRecord: passwordRecord
      ? {
          salt: passwordRecord.salt.toString('base64'),
          hash: passwordRecord.hash.toString('base64'),
        }
      : null,
    settings: state.settings,
    // Always persist committedScore — never provisional mid-turn score deltas (AC-018-10).
    seats: state.seats.map((seat) => ({
      id: seat.id,
      clientId: seat.clientId,
      token: seat.token,
      previousToken: seat.previousToken,
      nickname: seat.nickname,
      avatar: seat.avatar,
      role: seat.role,
      team: seat.team,
      joinedSeq: seat.joinedSeq,
      score: seat.committedScore,
      committedScore: seat.committedScore,
      waiting: seat.waiting,
      lastReactionAt: seat.lastReactionAt,
    })),
    bannedClientIds: [...state.bannedClientIds],
    nextSeq: state.nextSeq,
    nextChatId: state.nextChatId,
    turnSeq: state.turnSeq,
    game: state.game
      ? {
          round: state.game.round,
          order: [...state.game.order],
          orderIndex: state.game.orderIndex,
          usedWords: [...state.game.usedWords],
          excludedWordKeys: [...excludedWordKeys],
          turns: state.game.turns.map((turn) => ({
            ...turn,
            // Strip bulky stroke vectors from durable checkpoints to keep payloads bounded.
            items: [],
          })),
          leftPlayers: [...state.game.leftPlayers],
          committedGuessRecords: [...state.game.committedGuessRecords],
          turnSeq: state.game.turnSeq,
          lastDrawerTeam: state.game.lastDrawerTeam,
          endAfterTurn: state.game.endAfterTurn,
        }
      : null,
    turn: state.turn
      ? {
          drawerId: state.turn.drawerId,
          completedWord: state.phase === 'turnEnd' ? state.turn.word : null,
          completedIndex: state.phase === 'turnEnd' ? state.turn.completedIndex : null,
          end: state.phase === 'turnEnd' ? state.turn.end : null,
        }
      : null,
  };

  return JSON.stringify({
    schemaVersion: CURRENT_CHECKPOINT_SCHEMA_VERSION,
    fencingToken: meta.fencingToken,
    turnSeq: state.turnSeq,
    revision: meta.revision,
    payload,
  });
}

function upcastV1ToV2(rawPayload: unknown, envelopeTurnSeq: number): CheckpointPayloadV2 {
  const parsed = payloadV1Schema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new InvalidCheckpointError(`Invalid v1 checkpoint payload: ${parsed.error.message}`);
  }
  const v1 = parsed.data;
  const turnSeq = Math.max(envelopeTurnSeq, v1.game?.turns.length ?? 0);
  return {
    code: v1.code,
    phase: v1.phase,
    hostId: v1.hostId,
    locked: v1.locked,
    hasPassword: v1.hasPassword,
    passwordRecord: v1.passwordRecord ?? null,
    settings: v1.settings,
    seats: v1.seats.map((seat) => ({
      ...seat,
      previousToken: null,
      committedScore: seat.score,
    })),
    bannedClientIds: v1.bannedClientIds,
    nextSeq: v1.nextSeq,
    nextChatId: v1.nextChatId,
    turnSeq,
    game: v1.game
      ? {
          round: v1.game.round,
          order: v1.game.order,
          orderIndex: v1.game.orderIndex,
          usedWords: v1.game.usedWords,
          excludedWordKeys: [],
          turns: v1.game.turns,
          leftPlayers: v1.game.leftPlayers,
          committedGuessRecords: v1.game.guessRecords ?? [],
          turnSeq,
          lastDrawerTeam: v1.game.lastDrawerTeam,
          endAfterTurn: v1.game.endAfterTurn,
        }
      : null,
    turn: v1.turn,
  };
}

/**
 * Validates and migrates a serialized checkpoint (spec 018, AC-018-07):
 * - schemaVersion N-1 (1) upcasts deterministically to N (2)
 * - schemaVersion > N fails closed with `UnsupportedCheckpointVersionError` without overwriting data
 */
export function parseAndMigrateCheckpoint(raw: string): HydratedCheckpoint {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new InvalidCheckpointError('Checkpoint is not valid JSON');
  }
  const envelopeParsed = envelopeSchema.safeParse(json);
  if (!envelopeParsed.success) {
    throw new InvalidCheckpointError(
      `Invalid checkpoint envelope: ${envelopeParsed.error.message}`,
    );
  }
  const envelope = envelopeParsed.data;
  if (envelope.schemaVersion > CURRENT_CHECKPOINT_SCHEMA_VERSION) {
    throw new UnsupportedCheckpointVersionError(
      envelope.schemaVersion,
      CURRENT_CHECKPOINT_SCHEMA_VERSION,
    );
  }

  let payload: CheckpointPayloadV2;
  if (envelope.schemaVersion === 1) {
    payload = upcastV1ToV2(envelope.payload, envelope.turnSeq);
  } else if (envelope.schemaVersion === CURRENT_CHECKPOINT_SCHEMA_VERSION) {
    const parsed = payloadV2Schema.safeParse(envelope.payload);
    if (!parsed.success) {
      throw new InvalidCheckpointError(`Invalid v2 checkpoint payload: ${parsed.error.message}`);
    }
    payload = parsed.data;
  } else {
    throw new UnsupportedCheckpointVersionError(
      envelope.schemaVersion,
      CURRENT_CHECKPOINT_SCHEMA_VERSION,
    );
  }

  const seats: Seat[] = payload.seats.map((seat) => ({
    id: seat.id,
    clientId: seat.clientId,
    token: seat.token,
    previousToken: seat.previousToken,
    connId: null,
    nickname: seat.nickname,
    avatar: seat.avatar,
    role: seat.role,
    team: seat.team,
    joinedSeq: seat.joinedSeq,
    score: seat.committedScore,
    committedScore: seat.committedScore,
    waiting: seat.waiting,
    lastReactionAt: seat.lastReactionAt,
  }));

  const game: Game | null = payload.game
    ? {
        round: payload.game.round,
        order: payload.game.order,
        orderIndex: payload.game.orderIndex,
        usedWords: payload.game.usedWords,
        excludedWordKeys: payload.game.excludedWordKeys,
        turns: payload.game.turns as CompletedTurn[],
        leftPlayers: payload.game.leftPlayers as LeftPlayer[],
        guessRecords: payload.game.committedGuessRecords as GuessRecord[],
        committedGuessRecords: payload.game.committedGuessRecords as GuessRecord[],
        turnSeq: payload.game.turnSeq,
        lastDrawerTeam: payload.game.lastDrawerTeam,
        endAfterTurn: payload.game.endAfterTurn,
      }
    : null;

  const turn: Turn | null = payload.turn
    ? {
        drawerId: payload.turn.drawerId,
        choices: [],
        word: payload.turn.completedWord,
        revealed: [],
        hintsTotal: 0,
        guesserIds: [],
        guessed: {},
        startedAt: 0,
        endsAt: 0,
        opLog: EMPTY_OP_LOG,
        likes: {},
        completedIndex: payload.turn.completedIndex,
        end: payload.turn.end
          ? {
              reason: payload.turn.end.reason as TurnEndReason,
              deltas: payload.turn.end.deltas,
            }
          : null,
      }
    : null;

  const state: RoomState = {
    code: payload.code,
    phase: payload.phase as Phase,
    hostId: payload.hostId,
    locked: payload.locked,
    hasPassword: payload.hasPassword,
    pause: null,
    settings: payload.settings,
    seats,
    bannedClientIds: payload.bannedClientIds,
    nextSeq: payload.nextSeq,
    nextChatId: payload.nextChatId,
    game,
    turn,
    phaseEndsAt: null,
    turnSeq: payload.turnSeq,
    recoveryNotice: null,
  };

  const passwordRecord: PasswordRecord | null = payload.passwordRecord
    ? {
        salt: Buffer.from(payload.passwordRecord.salt, 'base64'),
        hash: Buffer.from(payload.passwordRecord.hash, 'base64'),
      }
    : null;

  return {
    schemaVersion: CURRENT_CHECKPOINT_SCHEMA_VERSION,
    fencingToken: envelope.fencingToken,
    turnSeq: payload.turnSeq,
    revision: envelope.revision,
    state,
    passwordRecord,
  };
}
