import type { MatchAward, Team, TeamResults } from '../protocol.js';
import type { RoomState } from './state.js';

/** Sums individual scores per team, including players who left after scoring (spec 013, AC-013-21). */
export function computeTeamScores(state: RoomState): Record<Team, number> {
  const scores: Record<Team, number> = { a: 0, b: 0 };
  for (const seat of state.seats) {
    if (seat.role === 'player' && seat.team) scores[seat.team] += seat.score;
  }
  for (const left of state.game?.leftPlayers ?? []) {
    if (left.team) scores[left.team] += left.score;
  }
  return scores;
}

/**
 * Computes deterministic Team Battle results (spec 013, AC-013-21):
 * 1. Highest total team score wins (`tieBreaker: 'score'`).
 * 2. Tied score: lowest average correct guess time wins (`tieBreaker: 'avg_guess_time'`; finite beats `null`).
 * 3. Otherwise `'tie'` (`tieBreaker: 'tie'`).
 */
export function computeTeamResults(state: RoomState): TeamResults | null {
  if (state.settings.mode !== 'team') return null;
  const scores = computeTeamScores(state);
  const records = state.game?.guessRecords ?? [];

  const avgFor = (team: Team): number | null => {
    const teamRecords = records.filter((record) => record.team === team);
    if (teamRecords.length === 0) return null;
    const sum = teamRecords.reduce((total, record) => total + record.elapsedMs, 0);
    return Math.round(sum / teamRecords.length);
  };

  const avgGuessMs: Record<Team, number | null> = {
    a: avgFor('a'),
    b: avgFor('b'),
  };

  if (scores.a !== scores.b) {
    return {
      scores,
      avgGuessMs,
      winner: scores.a > scores.b ? 'a' : 'b',
      tieBreaker: 'score',
    };
  }

  const aAvg = avgGuessMs.a;
  const bAvg = avgGuessMs.b;
  if (aAvg !== null && bAvg !== null && aAvg !== bAvg) {
    return {
      scores,
      avgGuessMs,
      winner: aAvg < bAvg ? 'a' : 'b',
      tieBreaker: 'avg_guess_time',
    };
  }
  if (aAvg !== null && bAvg === null) {
    return { scores, avgGuessMs, winner: 'a', tieBreaker: 'avg_guess_time' };
  }
  if (bAvg !== null && aAvg === null) {
    return { scores, avgGuessMs, winner: 'b', tieBreaker: 'avg_guess_time' };
  }

  return { scores, avgGuessMs, winner: 'tie', tieBreaker: 'tie' };
}

/**
 * Computes deterministic match awards with documented tie-breakers (spec 013, AC-013-21):
 * - `fastest_guesser`: lowest single correct guess elapsed ms (ties: earlier turn, then record order).
 * - `crowd_favorite`: drawer of the favorite drawing with `likesUp > 0` (ties: earlier turn).
 * - `sharpshooter`: most correct guesses (ties: lowest average guess time, then highest score, then lowest `joinedSeq`).
 */
export function computeMatchAwards(
  state: RoomState,
  favoriteTurnIndex: number | null,
): MatchAward[] {
  const awards: MatchAward[] = [];
  const game = state.game;
  if (!game) return awards;

  const teamOf = (playerId: string): Team | null =>
    state.seats.find((seat) => seat.id === playerId)?.team ??
    game.leftPlayers.find((left) => left.id === playerId)?.team ??
    null;

  const scoreOf = (playerId: string): number =>
    state.seats.find((seat) => seat.id === playerId)?.score ??
    game.leftPlayers.find((left) => left.id === playerId)?.score ??
    0;

  if (game.guessRecords.length > 0) {
    let fastest = game.guessRecords[0]!;
    for (let i = 1; i < game.guessRecords.length; i += 1) {
      const candidate = game.guessRecords[i]!;
      if (
        candidate.elapsedMs < fastest.elapsedMs ||
        (candidate.elapsedMs === fastest.elapsedMs && candidate.turnIndex < fastest.turnIndex)
      ) {
        fastest = candidate;
      }
    }
    awards.push({
      id: 'fastest_guesser',
      playerId: fastest.playerId,
      nickname: fastest.nickname,
      avatar: fastest.avatar,
      team: fastest.team,
      value: fastest.elapsedMs,
    });
  }

  if (favoriteTurnIndex !== null) {
    const turn = game.turns[favoriteTurnIndex];
    if (turn && turn.likesUp > 0) {
      awards.push({
        id: 'crowd_favorite',
        playerId: turn.drawerId,
        nickname: turn.drawerName,
        avatar: turn.drawerAvatar,
        team: teamOf(turn.drawerId),
        value: turn.likesUp,
      });
    }
  }

  if (game.guessRecords.length > 0) {
    const byPlayer = new Map<
      string,
      {
        playerId: string;
        nickname: string;
        avatar: MatchAward['avatar'];
        team: Team | null;
        joinedSeq: number;
        count: number;
        totalElapsedMs: number;
      }
    >();
    for (const record of game.guessRecords) {
      const existing = byPlayer.get(record.playerId);
      if (existing) {
        existing.count += 1;
        existing.totalElapsedMs += record.elapsedMs;
      } else {
        byPlayer.set(record.playerId, {
          playerId: record.playerId,
          nickname: record.nickname,
          avatar: record.avatar,
          team: record.team,
          joinedSeq: record.joinedSeq,
          count: 1,
          totalElapsedMs: record.elapsedMs,
        });
      }
    }
    const candidates = [...byPlayer.values()].sort(
      (a, b) =>
        b.count - a.count ||
        a.totalElapsedMs / a.count - b.totalElapsedMs / b.count ||
        scoreOf(b.playerId) - scoreOf(a.playerId) ||
        a.joinedSeq - b.joinedSeq,
    );
    const best = candidates[0];
    if (best) {
      awards.push({
        id: 'sharpshooter',
        playerId: best.playerId,
        nickname: best.nickname,
        avatar: best.avatar,
        team: best.team,
        value: best.count,
      });
    }
  }

  return awards;
}
