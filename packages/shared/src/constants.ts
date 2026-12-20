/**
 * Every number that appears in a spec is defined here, once.
 * Each group names the spec it comes from.
 */

/** Spec 001 — rooms and lobby. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;
export const MAX_SPECTATORS = 8;
export const MIN_PLAYERS_TO_START = 2;

/** Spec 013 — game modes, teams, and one-click lobby presets. */
export const GAME_MODES = ['classic', 'team'] as const;
export const TEAMS = ['a', 'b'] as const;
export const GAME_PRESETS = {
  classic: {
    mode: 'classic',
    rounds: 3,
    drawTime: 80,
    wordChoices: 3,
    hints: 2,
    difficulty: 'mixed',
  },
  quick: {
    mode: 'classic',
    rounds: 2,
    drawTime: 60,
    wordChoices: 3,
    hints: 2,
    difficulty: 'mixed',
  },
  custom: {
    mode: 'classic',
    rounds: 3,
    drawTime: 80,
    wordChoices: 3,
    hints: 2,
    difficulty: 'mixed',
  },
  team: {
    mode: 'team',
    rounds: 3,
    drawTime: 80,
    wordChoices: 3,
    hints: 2,
    difficulty: 'mixed',
  },
} as const;

/** Spec 002, 007 and 013 — phase, presence and pause timing, in milliseconds. */
export const TIMING = {
  choosingMs: 15_000,
  turnEndMs: 6_000,
  seatGraceMs: 60_000,
  drawerGraceMs: 10_000,
  tooFewPlayersGraceMs: 10_000,
  emptyRoomMs: 5 * 60_000,
  pauseMaxMs: 5 * 60_000,
} as const;

/** Spec 014 — room password maximum length in UTF-16 code units. */
export const ROOM_PASSWORD_MAX_LENGTH = 64;

/** Spec 007 — client reconnect backoff: the listed delays, then `steadyMs` for every further try. */
export const RECONNECT = { delaysMs: [500, 1_000, 2_000, 4_000], steadyMs: 5_000 } as const;

/** Spec 003 — drawing. */
export const CANVAS_WIDTH = 800;
export const CANVAS_HEIGHT = 600;
export const CANVAS_BACKGROUND = '#FFFFFF';
export const BRUSH_SIZES = [4, 8, 14, 24, 40] as const;
export const DRAW_LIMITS = {
  pointsPerStroke: 5_000,
  itemsPerTurn: 2_000,
  pointsPerTurn: 200_000,
} as const;
export const FILL_TOLERANCE = 32;
/** Capture: drop points closer than `minPointDistance`, send batches every `batchMs`. */
export const CAPTURE = { minPointDistance: 2, batchMs: 33 } as const;

/** Spec 004 — chat. */
export const CHAT_MAX_LENGTH = 100;

/** Spec 005 — scoring. */
export const SCORING = {
  base: 100,
  timeBonus: 400,
  firstGuessBonus: 50,
  /** The drawer earns the guessers' average divided by this, so a game for two is not a permanent tie. */
  drawerDivisor: 2,
} as const;

/** Spec 006 — words. */
export const WORD_MAX_LENGTH = 30;
export const CUSTOM_WORDS_MAX = 500;
export const CUSTOM_WORDS_ONLY_MIN = 10;

/** Spec 010 — identity. */
export const NICKNAME_MAX_LENGTH = 16;
export const AVATAR_PARTS = { body: 12, eyes: 8, mouth: 8, accessory: 8 } as const;

/** Architecture §4 and spec 014 — transport limits. */
/** Large enough for a settings update carrying 500 custom words. */
export const MAX_FRAME_BYTES = 32 * 1024;
export const RATE_LIMITS = {
  draw: { burst: 90, perSecond: 90 },
  chat: { burst: 5, perSecond: 1 },
  gallery: { burst: 10, perSecond: 2 },
  settings: { burst: 10, perSecond: 2 },
  like: { burst: 5, perSecond: 1 },
  reaction: { burst: 5, perSecond: 1 },
  control: { burst: 10, perSecond: 2 },
  /** Dropped messages within `windowMs` that close the connection. */
  dropsToClose: 50,
  dropWindowMs: 10_000,
} as const;

/** Spec 014 — HTTP and room-auth rate-limiting and bucket-table bounds. */
export const HTTP_RATE_LIMITS = {
  roomCreatePerMinute: 10,
  roomLookupPerMinute: 30,
  roomAuthPerMinute: 5,
  maxBuckets: 10_000,
  bucketTtlMs: 10 * 60_000,
} as const;

/** Spec 014 — WebSocket connection, lifecycle and backpressure defaults. */
export const WS_LIMITS = {
  maxConnections: 2_000,
  maxConnectionsPerIp: 32,
  preJoinTimeoutMs: 10_000,
  heartbeatIntervalMs: 30_000,
  maxBufferedBytes: 1024 * 1024,
} as const;

/** Spec 012 — Rollout admission draining lock bounds (max 30 minutes per attempt). */
export const DRAIN_LIMITS = {
  minLockMs: 1_000,
  maxLockMs: 30 * 60_000,
  retryAfterSeconds: 30,
} as const;

/** Spec 014 — per-room memory budgets enforced in the pure reducer. */
export const GALLERY_LIMITS = {
  /** Maximum total stroke points retained across completed gallery turns in one room. */
  maxPointsPerRoom: 500_000,
  /** Maximum completed turns whose drawing items are retained in full. */
  maxStoredTurns: 60,
  /** Maximum kicked client ids remembered per room (FIFO eviction). */
  maxBannedClientIds: 256,
} as const;

/** Spec 008 — reactions. */
export const REACTION_EMOJI = ['😂', '😍', '👏', '🔥', '🤔', '💀'] as const;
export const REACTION_COOLDOWN_MS = 1_500;
/** How long a reaction floats over the canvas (design guideline §6). */
export const REACTION_FLOAT_MS = 1_600;
/** Spec 008 — PNG export size. */
export const EXPORT_WIDTH = 1600;
export const EXPORT_HEIGHT = 1200;

/** Spec 009 — solo mode. */
export const SOLO = {
  drawingsPerRun: 10,
  timePerDrawingMs: 30_000,
  replayMs: 15_000,
  strokePauseMs: 150,
  revealMs: 2_500,
  hints: 2,
  /** Run totals kept per language next to the personal best. */
  recentRuns: 5,
  /** Free space kept around a replayed drawing, as a fraction of the canvas. */
  margin: 0.1,
  /** Coordinate range of the dataset drawings. */
  sourceSize: 256,
  color: '#14151C',
  brushSize: 8,
} as const;

/** Spec 015 — browser measurements. */
export const RUM = {
  /** Events in one report. */
  maxEvents: 20,
  /** Size of one report. */
  maxBytes: 4096,
  /** Reports per minute and address. */
  reportsPerMinute: 30,
  /** Largest duration a browser may report, in milliseconds. */
  maxDurationMs: 600_000,
  /** Key of the player's choice in browser storage. */
  storageKey: 'kritzel.rum',
} as const;

/** Spec 018 — optional distributed 2-replica room failover defaults. */
export const DISTRIBUTED = {
  leaseTtlMs: 4_000,
  leaseRenewMs: 1_200,
  checkpointTtlMs: 30 * 60_000,
  recoveryDrawerGraceMs: 15_000,
  checkpointSchemaVersion: 2,
} as const;
