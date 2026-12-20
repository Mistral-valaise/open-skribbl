import { z } from './zod.js';
import {
  CHAT_MAX_LENGTH,
  CUSTOM_WORDS_MAX,
  GAME_MODES,
  GAME_PRESETS,
  REACTION_EMOJI,
  ROOM_PASSWORD_MAX_LENGTH,
  TEAMS,
  WORD_MAX_LENGTH,
} from './constants.js';
import { drawOpSchema, type DrawItem, type DrawOp } from './drawing.js';
import type { Avatar } from './identity.js';

/**
 * Client/server message protocol (docs/ARCHITECTURE.md §4). This file is the
 * authoritative definition. Client and server refuse to talk when their
 * versions differ.
 */
export const PROTOCOL_VERSION = 1;

export const LANGUAGES = ['en', 'de', 'es', 'fr'] as const;
export type Language = (typeof LANGUAGES)[number];
export const DIFFICULTIES = ['easy', 'medium', 'hard', 'mixed'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];
export type GameMode = (typeof GAME_MODES)[number];
export type Team = (typeof TEAMS)[number];
export type GamePresetId = keyof typeof GAME_PRESETS;
export type Role = 'player' | 'spectator';
export type Phase = 'lobby' | 'choosing' | 'drawing' | 'turnEnd' | 'gameEnd';
export type TurnEndReason =
  'time_up' | 'all_guessed' | 'drawer_left' | 'not_enough_players' | 'host_skipped';

/** Spec 001, "Settings" and spec 013 ("Game modes"). */
export const settingsSchema = z.object({
  language: z.enum(LANGUAGES),
  mode: z.enum(GAME_MODES),
  rounds: z.number().int().min(1).max(10),
  drawTime: z
    .number()
    .int()
    .min(30)
    .max(180)
    .refine((value) => value % 10 === 0, 'steps of 10'),
  wordChoices: z.number().int().min(2).max(5),
  hints: z.number().int().min(0).max(5),
  difficulty: z.enum(DIFFICULTIES),
  maxPlayers: z.number().int().min(2).max(12),
  customWords: z.array(z.string().min(1).max(WORD_MAX_LENGTH)).max(CUSTOM_WORDS_MAX),
  customWordsOnly: z.boolean(),
});
export type Settings = z.infer<typeof settingsSchema>;

export function defaultSettings(language: Language = 'en'): Settings {
  return {
    language,
    mode: GAME_PRESETS.classic.mode,
    rounds: GAME_PRESETS.classic.rounds,
    drawTime: GAME_PRESETS.classic.drawTime,
    wordChoices: GAME_PRESETS.classic.wordChoices,
    hints: GAME_PRESETS.classic.hints,
    difficulty: GAME_PRESETS.classic.difficulty,
    maxPlayers: 8,
    customWords: [],
    customWordsOnly: false,
  };
}

const avatarSchema = z.object({
  body: z.number(),
  eyes: z.number(),
  mouth: z.number(),
  accessory: z.number(),
});

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('join'),
    protocolVersion: z.number(),
    roomCode: z.string().max(32),
    nickname: z.string().max(64),
    avatar: avatarSchema,
    role: z.enum(['player', 'spectator']),
    clientId: z.string().min(8).max(64),
    sessionToken: z.string().max(64).optional(),
    /** Optional room password (spec 014); never logged, echoed or stored in plaintext. */
    password: z.string().max(ROOM_PASSWORD_MAX_LENGTH).optional(),
    /** W3C trace context of the browser's join measurement (spec 015); ignored unless well-formed. */
    traceparent: z.string().max(64).optional(),
  }),
  z.object({ type: z.literal('leave') }),
  z.object({ type: z.literal('settings.update'), settings: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('game.start') }),
  z.object({ type: z.literal('game.playAgain') }),
  z.object({ type: z.literal('game.pause') }),
  z.object({ type: z.literal('game.resume') }),
  z.object({ type: z.literal('game.returnToLobby') }),
  z.object({ type: z.literal('turn.skip') }),
  z.object({ type: z.literal('room.lock'), locked: z.boolean() }),
  z.object({
    type: z.literal('room.password.set'),
    password: z.string().max(ROOM_PASSWORD_MAX_LENGTH).nullable(),
  }),
  z.object({ type: z.literal('host.transfer'), playerId: z.string().max(32) }),
  z.object({ type: z.literal('player.role.set'), role: z.enum(['player', 'spectator']) }),
  z.object({
    type: z.literal('player.team.set'),
    team: z.enum(TEAMS),
    playerId: z.string().max(32).optional(),
  }),
  z.object({ type: z.literal('teams.shuffle') }),
  z.object({ type: z.literal('player.kick'), playerId: z.string().max(32) }),
  z.object({ type: z.literal('word.choose'), index: z.number().int().min(0).max(9) }),
  z.object({ type: z.literal('draw.op'), op: drawOpSchema }),
  // Length is checked by the rules so the sender gets `invalid_message` (spec 004).
  z.object({ type: z.literal('chat.send'), text: z.string().max(CHAT_MAX_LENGTH * 20) }),
  z.object({ type: z.literal('reaction.send'), emoji: z.enum(REACTION_EMOJI) }),
  z.object({ type: z.literal('like.set'), value: z.enum(['up', 'down']) }),
  z.object({ type: z.literal('gallery.get'), turnIndex: z.number().int().min(0).max(10_000) }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type JoinMessage = Extract<ClientMessage, { type: 'join' }>;

export type ErrorCode =
  | 'bad_request'
  | 'version_mismatch'
  | 'room_not_found'
  | 'room_full'
  | 'room_locked'
  | 'password_required'
  | 'wrong_password'
  | 'server_full'
  | 'server_draining'
  | 'store_unavailable'
  | 'kicked'
  | 'replaced'
  | 'invalid_nickname'
  | 'invalid_avatar'
  | 'not_allowed'
  | 'not_enough_players'
  | 'invalid_settings'
  | 'invalid_custom_words'
  | 'invalid_message'
  | 'message_blocked'
  | 'rate_limited'
  | 'drawing_limit'
  | 'invalid_op';

export type SystemMessageKey =
  | 'joined'
  | 'left'
  | 'guessed'
  | 'turn_ended'
  | 'turn_skipped'
  | 'drawer_left'
  | 'new_host'
  | 'kicked'
  | 'game_paused'
  | 'game_resumed'
  | 'returned_to_lobby'
  | 'teams_shuffled'
  | 'turn_restarted'
  | 'recovery_no_words';

export type ChatChannel = 'all' | 'guessed';
export type ReactionEmoji = (typeof REACTION_EMOJI)[number];
export type LikeValue = 'up' | 'down';

/** One drawing of the finished game (spec 008). */
export interface GalleryEntry {
  turnIndex: number;
  round: number;
  drawerId: string;
  drawerName: string;
  drawerAvatar: Avatar | null;
  word: string;
  likesUp: number;
  likesDown: number;
  guessedCount: number;
  guesserCount: number;
}

export type ChatMessage =
  | {
      type: 'chat.message';
      id: number;
      kind: 'chat';
      channel: ChatChannel;
      from: string;
      name: string;
      text: string;
    }
  | {
      type: 'chat.message';
      id: number;
      kind: 'system';
      channel: 'all';
      key: SystemMessageKey;
      params: Record<string, string>;
    };

export interface ParticipantView {
  id: string;
  nickname: string;
  avatar: Avatar;
  role: Role;
  /** Team assignment in Team Battle (`null` in classic mode or for spectators). */
  team: Team | null;
  connected: boolean;
  /** Joined during the current turn and watches until the next one (spec 007). */
  waiting: boolean;
  score: number;
  /** Null for spectators. */
  rank: number | null;
  hasGuessed: boolean;
}

export interface RankingEntry {
  id: string;
  nickname: string;
  avatar: Avatar;
  team: Team | null;
  score: number;
  rank: number;
  left: boolean;
}

export type AwardId = 'fastest_guesser' | 'crowd_favorite' | 'sharpshooter';

export interface MatchAward {
  id: AwardId;
  playerId: string;
  nickname: string;
  avatar: Avatar | null;
  team: Team | null;
  /** Numeric stat backing the award (elapsed ms, likes count, or correct guess count). */
  value: number;
}

export interface TeamResults {
  scores: Record<Team, number>;
  avgGuessMs: Record<Team, number | null>;
  winner: Team | 'tie';
  tieBreaker: 'score' | 'avg_guess_time' | 'tie';
}

/** What one participant may see of the room (spec 002, "Snapshot contents"). */
export interface RoomView {
  code: string;
  phase: Phase;
  hostId: string | null;
  /** Whether new joins are blocked (spec 014). */
  locked: boolean;
  /** Whether a room password is set (spec 014); the password itself is never exposed. */
  hasPassword: boolean;
  /** Whether the current game phase is paused by the host (spec 013). */
  paused: boolean;
  /** Frozen remaining phase milliseconds while paused; null when running. */
  pauseRemainingMs: number | null;
  /** `like` is this participant's own like for the current drawing. */
  you: { id: string; role: Role; like: LikeValue | null };
  /** `customWords` is filled for the host only; everyone gets the count. */
  settings: Settings;
  customWordCount: number;
  participants: ParticipantView[];
  /** Cumulative team totals (spec 013, AC-013-21). */
  teamScores: Record<Team, number>;
  round: number;
  totalRounds: number;
  drawerId: string | null;
  /** Present from the drawing phase on. */
  mask: string | null;
  /** The secret word, only for those allowed to see it. */
  word: string | null;
  phaseEndsAt: number | null;
  serverNow: number;
  turnEnd: {
    reason: TurnEndReason;
    deltas: Record<string, number>;
    /** Like totals for the drawing; individual likes are never disclosed. */
    likes: { up: number; down: number };
  } | null;
  results: {
    ranking: RankingEntry[];
    gallery: GalleryEntry[];
    /** `turnIndex` of the crowd favourite, or null when no drawing got a thumbs-up. */
    favorite: number | null;
    /** Team totals and winner when `settings.mode === 'team'`, otherwise null. */
    teams: TeamResults | null;
    /** Deterministic match awards (spec 013, AC-013-21). */
    awards: MatchAward[];
  } | null;
}

export type ServerMessage =
  | {
      type: 'joined';
      participantId: string;
      sessionToken: string;
      state: RoomView;
      /** Effective drawing items of the current turn. */
      items: readonly DrawItem[];
      /** Undone items, so a resumed drawer can still redo them. */
      redo: readonly DrawItem[];
    }
  | { type: 'room.state'; state: RoomView }
  | { type: 'word.choices'; words: string[] }
  | { type: 'draw.op'; op: DrawOp }
  | ChatMessage
  | { type: 'guess.feedback'; kind: 'correct' | 'close'; text: string }
  | { type: 'reaction'; participantId: string; emoji: ReactionEmoji }
  | { type: 'gallery.drawing'; turnIndex: number; items: readonly DrawItem[] }
  | { type: 'kicked' }
  | { type: 'server.shutdown' }
  | { type: 'error'; code: ErrorCode };
