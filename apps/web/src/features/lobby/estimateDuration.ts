import { MIN_PLAYERS_TO_START, TIMING, type Settings } from '@kritzel/shared';

/**
 * Estimates total game duration in whole minutes from the lobby settings and
 * current player count (spec 013, AC-013-12).
 */
export function estimateGameMinutes(
  settings: Pick<Settings, 'rounds' | 'drawTime'>,
  playerCount: number,
): number {
  const players = Math.max(MIN_PLAYERS_TO_START, playerCount);
  const turns = settings.rounds * players;
  const overheadSeconds = (TIMING.choosingMs / 2 + TIMING.turnEndMs) / 1000;
  const totalSeconds = turns * (settings.drawTime + overheadSeconds);
  return Math.max(1, Math.round(totalSeconds / 60));
}
