import { describe, expect, it } from 'vitest';
import { GAME_PRESETS, TIMING } from '../constants.js';
import { defaultSettings } from '../protocol.js';
import { createHarness } from '../testing/harness.js';

describe('game modes, presets, Team Battle and match awards (spec 013)', () => {
  it('AC-013-16: game presets share one pure rules engine, classic stays unchanged, quick sets 2 rounds / 60s / 3 choices', () => {
    expect(GAME_PRESETS.classic.mode).toBe('classic');
    expect(GAME_PRESETS.quick).toMatchObject({
      mode: 'classic',
      rounds: 2,
      drawTime: 60,
      wordChoices: 3,
    });
    expect(GAME_PRESETS.team.mode).toBe('team');
    expect(defaultSettings().mode).toBe('classic');

    const h = createHarness();
    const host = h.join('Mara');
    h.join('Noa');
    h.dispatch({
      type: 'updateSettings',
      participantId: host.id,
      patch: { ...GAME_PRESETS.quick },
    });
    expect(h.state.settings.rounds).toBe(2);
    expect(h.state.settings.drawTime).toBe(60);
    expect(h.state.settings.wordChoices).toBe(3);
    expect(h.state.settings.mode).toBe('classic');
  });

  it('AC-013-18: Team Battle auto-balances on enable/join and supports lobby team switching and deterministic shuffle', () => {
    const h = createHarness();
    const p1 = h.join('Mara');
    const p2 = h.join('Noa');
    const p3 = h.join('Luca');
    const p4 = h.join('Tessa');

    // Classic mode assigns no teams.
    expect(h.view(p1).participants.every((p) => p.team === null)).toBe(true);

    // Switching to Team Battle balances players a, b, a, b.
    h.dispatch({ type: 'updateSettings', participantId: p1.id, patch: { mode: 'team' } });
    const teamsAfterEnable = Object.fromEntries(h.view(p1).participants.map((p) => [p.id, p.team]));
    expect(teamsAfterEnable).toEqual({
      [p1.id]: 'a',
      [p2.id]: 'b',
      [p3.id]: 'a',
      [p4.id]: 'b',
    });

    // Player switches own team; host can move another player; non-host cannot move others.
    h.dispatch({ type: 'setTeam', participantId: p2.id, team: 'a' });
    expect(h.state.seats.find((s) => s.id === p2.id)?.team).toBe('a');

    h.clearInbox();
    h.dispatch({ type: 'setTeam', participantId: p2.id, team: 'b', targetId: p3.id });
    expect(h.errors(p2)).toEqual(['not_allowed']);

    h.dispatch({ type: 'setTeam', participantId: p1.id, team: 'b', targetId: p3.id });
    expect(h.state.seats.find((s) => s.id === p3.id)?.team).toBe('b');

    // Non-host cannot shuffle; host shuffle balances teams deterministically.
    h.clearInbox();
    h.dispatch({ type: 'shuffleTeams', participantId: p2.id });
    expect(h.errors(p2)).toEqual(['not_allowed']);

    h.dispatch({ type: 'shuffleTeams', participantId: p1.id });
    const shuffled = h.state.seats.filter((s) => s.role === 'player');
    expect(shuffled.filter((s) => s.team === 'a')).toHaveLength(2);
    expect(shuffled.filter((s) => s.team === 'b')).toHaveLength(2);

    // Switching back to classic clears team assignments.
    h.dispatch({ type: 'updateSettings', participantId: p1.id, patch: { mode: 'classic' } });
    expect(h.state.seats.every((s) => s.team === null)).toBe(true);
  });

  it('AC-013-19: drawers alternate teams, only teammates guess/score, and opposing team cannot see or leak the secret word', () => {
    const h = createHarness({ settings: { mode: 'team', rounds: 1, drawTime: 60 } });
    const a1 = h.join('Mara'); // team a
    const b1 = h.join('Noa'); // team b
    const a2 = h.join('Luca'); // team a
    const b2 = h.join('Tessa'); // team b
    const spec = h.join('Watcher', { role: 'spectator' });

    h.dispatch({ type: 'startGame', participantId: a1.id });

    // Turn 1: Team A draws (a1).
    expect(h.state.turn?.drawerId).toBe(a1.id);
    h.dispatch({ type: 'chooseWord', participantId: a1.id, index: 0 });
    const word1 = h.state.turn!.word!;

    // Strictly only a2 is a guesser; b1, b2 and spectator cannot see the word.
    expect(h.state.turn?.guesserIds).toEqual([a2.id]);
    expect(h.view(a1).word).toBe(word1);
    expect(h.view(a2).word).toBeNull();
    expect(h.view(b1).word).toBeNull();
    expect(h.view(b2).word).toBeNull();
    expect(h.view(spec).word).toBeNull();

    // Opposing team member typing the exact word is blocked and earns 0 points.
    h.clearInbox();
    h.dispatch({ type: 'chat', participantId: b1.id, text: word1 });
    expect(h.errors(b1)).toEqual(['message_blocked']);
    expect(h.state.seats.find((s) => s.id === b1.id)?.score).toBe(0);
    expect(h.view(b1).word).toBeNull();

    // Teammate a2 guesses correctly -> ends turn (all teammates guessed) and scores for Team A.
    h.advance(4_000);
    h.dispatch({ type: 'chat', participantId: a2.id, text: word1 });
    expect(h.state.phase).toBe('turnEnd');
    expect(h.state.turn?.end?.reason).toBe('all_guessed');
    expect(h.view(a1).teamScores.a).toBeGreaterThan(0);
    expect(h.view(a1).teamScores.b).toBe(0);

    // Turn 2 alternates to Team B (b1).
    h.advance(TIMING.turnEndMs);
    expect(h.state.phase).toBe('choosing');
    expect(h.state.turn?.drawerId).toBe(b1.id);
    h.dispatch({ type: 'chooseWord', participantId: b1.id, index: 0 });
    expect(h.state.turn?.guesserIds).toEqual([b2.id]);
    const word2 = h.state.turn!.word!;
    expect(h.view(a1).word).toBeNull();
    expect(h.view(a2).word).toBeNull();

    // Team A member cannot guess on Team B's turn.
    h.clearInbox();
    h.dispatch({ type: 'chat', participantId: a2.id, text: word2 });
    expect(h.errors(a2)).toEqual(['message_blocked']);

    // Team B teammate guesses correctly.
    h.advance(2_000);
    h.dispatch({ type: 'chat', participantId: b2.id, text: word2 });
    expect(h.state.phase).toBe('turnEnd');
    expect(h.view(b1).teamScores.b).toBeGreaterThan(0);

    // Turn 3 alternates back to Team A (a2), Turn 4 to Team B (b2).
    h.advance(TIMING.turnEndMs);
    expect(h.state.turn?.drawerId).toBe(a2.id);
    h.dispatch({ type: 'skipTurn', participantId: a1.id });
    h.advance(TIMING.turnEndMs);
    expect(h.state.turn?.drawerId).toBe(b2.id);
  });

  it('AC-013-20: handles odd player counts, late joins, disconnect/reconnect, host migration, spectators, and rematches', () => {
    const h = createHarness({ settings: { mode: 'team', rounds: 2, drawTime: 60 } });
    const p1 = h.join('Mara'); // a
    const p2 = h.join('Noa'); // b
    const p3 = h.join('Luca'); // a
    const p4 = h.join('Tessa'); // b
    const p5 = h.join('Finn'); // a (3v2 odd!)
    const spec = h.join('Spectator', { role: 'spectator' });
    expect(h.state.seats.find((s) => s.id === spec.id)?.team).toBeNull();

    // Spectator switching to player in lobby gets smaller team ('b').
    h.dispatch({ type: 'setRole', participantId: spec.id, role: 'player' });
    expect(h.state.seats.find((s) => s.id === spec.id)?.team).toBe('b');
    // Switch back to spectator clears team.
    h.dispatch({ type: 'setRole', participantId: spec.id, role: 'spectator' });
    expect(h.state.seats.find((s) => s.id === spec.id)?.team).toBeNull();

    // Start 3v2 game: round 1 order alternates A, B, A, B, A.
    h.dispatch({ type: 'startGame', participantId: p1.id });
    expect(h.state.game?.order).toEqual([p1.id, p2.id, p3.id, p4.id, p5.id]);

    // Mid-turn late join is auto-assigned to smaller team ('b') and marked waiting.
    h.dispatch({ type: 'chooseWord', participantId: p1.id, index: 0 });
    const late = h.join('LateJoin');
    const lateSeat = h.state.seats.find((s) => s.id === late.id)!;
    expect(lateSeat.team).toBe('b');
    expect(lateSeat.waiting).toBe(true);

    // Disconnect and reconnect preserves team.
    h.disconnect(p4);
    const reconnectedP4 = h.join('Tessa', { sessionToken: p4.token });
    expect(h.state.seats.find((s) => s.id === reconnectedP4.id)?.team).toBe('b');

    // Host migration when host leaves preserves game and teams.
    h.dispatch({ type: 'leave', participantId: p1.id });
    expect(h.state.hostId).toBe(p2.id);

    // Return to lobby & rematch preserves teams while clearing scores.
    h.dispatch({ type: 'returnToLobby', participantId: p2.id });
    expect(h.state.phase).toBe('lobby');
    expect(h.state.seats.find((s) => s.id === p2.id)?.team).toBe('b');
    expect(h.state.seats.find((s) => s.id === p3.id)?.team).toBe('a');
    expect(h.state.seats.every((s) => s.score === 0 && !s.waiting)).toBe(true);

    // Can start a rematch cleanly.
    h.dispatch({ type: 'startGame', participantId: p2.id });
    expect(h.state.phase).toBe('choosing');
  });

  it('AC-013-21: crowns winning team with deterministic tie-breakers and computes deterministic match awards', () => {
    const h = createHarness({ settings: { mode: 'team', rounds: 1, drawTime: 60 } });
    const a1 = h.join('Mara'); // a
    const b1 = h.join('Noa'); // b
    const a2 = h.join('Luca'); // a
    const b2 = h.join('Tessa'); // b

    h.dispatch({ type: 'startGame', participantId: a1.id });

    // Turn 1 (a1 draws, a2 guesses in 5s and likes the drawing).
    h.dispatch({ type: 'chooseWord', participantId: a1.id, index: 0 });
    const w1 = h.state.turn!.word!;
    h.advance(5_000);
    h.dispatch({ type: 'like', participantId: a2.id, value: 'up' });
    h.dispatch({ type: 'chat', participantId: a2.id, text: w1 });
    expect(h.state.phase).toBe('turnEnd');

    // Turn 2 (b1 draws, b2 guesses in 3s -> faster, earns more points).
    h.advance(TIMING.turnEndMs);
    h.dispatch({ type: 'chooseWord', participantId: b1.id, index: 0 });
    const w2 = h.state.turn!.word!;
    h.advance(3_000);
    h.dispatch({ type: 'chat', participantId: b2.id, text: w2 });

    // Skip remaining 2 turns so game ends cleanly.
    h.advance(TIMING.turnEndMs);
    h.dispatch({ type: 'skipTurn', participantId: a1.id });
    h.advance(TIMING.turnEndMs);
    h.dispatch({ type: 'skipTurn', participantId: a1.id });
    h.advance(TIMING.turnEndMs);

    expect(h.state.phase).toBe('gameEnd');
    const results = h.view(a1).results!;
    expect(results.teams).not.toBeNull();
    expect(results.teams!.winner).toBe('b');
    expect(results.teams!.tieBreaker).toBe('score');
    expect(results.teams!.scores.b).toBeGreaterThan(results.teams!.scores.a);
    expect(results.teams!.avgGuessMs).toEqual({ a: 5_000, b: 3_000 });

    // Deterministic awards: Fastest Guesser = b2 (3000ms), Crowd Favorite = a1 (1 like), Sharpshooter = b2 (tie broken by faster avg).
    const fastest = results.awards.find((award) => award.id === 'fastest_guesser');
    const crowd = results.awards.find((award) => award.id === 'crowd_favorite');
    const sharp = results.awards.find((award) => award.id === 'sharpshooter');
    expect(fastest).toMatchObject({ playerId: b2.id, value: 3_000, team: 'b' });
    expect(crowd).toMatchObject({ playerId: a1.id, value: 1, team: 'a' });
    expect(sharp).toMatchObject({ playerId: b2.id, value: 1, team: 'b' });

    // Verify exact tie-breaker on identical team scores: faster average guess time wins, equal average ties.
    const hTie = createHarness({ settings: { mode: 'team', rounds: 1, drawTime: 60 } });
    const ta1 = hTie.join('A1');
    const tb1 = hTie.join('B1');
    const ta2 = hTie.join('A2');
    const tb2 = hTie.join('B2');
    hTie.dispatch({ type: 'startGame', participantId: ta1.id });
    hTie.dispatch({ type: 'chooseWord', participantId: ta1.id, index: 0 });
    hTie.advance(10_000);
    hTie.dispatch({ type: 'chat', participantId: ta2.id, text: hTie.state.turn!.word! });
    hTie.advance(TIMING.turnEndMs);
    hTie.dispatch({ type: 'chooseWord', participantId: tb1.id, index: 0 });
    hTie.advance(10_000);
    hTie.dispatch({ type: 'chat', participantId: tb2.id, text: hTie.state.turn!.word! });
    hTie.advance(TIMING.turnEndMs);
    hTie.dispatch({ type: 'skipTurn', participantId: ta1.id });
    hTie.advance(TIMING.turnEndMs);
    hTie.dispatch({ type: 'skipTurn', participantId: ta1.id });
    hTie.advance(TIMING.turnEndMs);
    const tied = hTie.view(ta1).results!.teams!;
    expect(tied.scores.a).toBe(tied.scores.b);
    expect(tied.winner).toBe('tie');
    expect(tied.tieBreaker).toBe('tie');
  });
});
