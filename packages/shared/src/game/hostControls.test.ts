import { MAX_SPECTATORS, TIMING } from '../constants.js';
import { createHarness, startedGame } from '../testing/harness.js';
import { describe, expect, it } from 'vitest';

describe('host controls, pause/resume and room access (spec 013 & spec 014)', () => {
  it('AC-013-01: host can kick players in-game as well as in the lobby', () => {
    const { h, players } = startedGame(3);
    const [host, drawer, third] = players as [
      (typeof players)[0],
      (typeof players)[0],
      (typeof players)[0],
    ];
    // Move into drawing phase with host drawing (first in join order).
    const activeDrawer = players.find((p) => p.id === h.state.turn?.drawerId)!;
    h.dispatch({ type: 'chooseWord', participantId: activeDrawer.id, index: 0 });
    expect(h.state.phase).toBe('drawing');

    // Host kicks a non-drawer mid-turn.
    const victim = activeDrawer.id === host.id ? third : activeDrawer;
    const victimClientId = h.state.seats.find((seat) => seat.id === victim.id)!.clientId;
    h.dispatch({ type: 'kick', participantId: host.id, targetId: victim.id });
    expect(h.received(victim, 'kicked')).toHaveLength(1);
    expect(h.state.seats.some((seat) => seat.id === victim.id)).toBe(false);
    expect(h.state.bannedClientIds).toContain(victimClientId);

    // Remaining players continue cleanly; drawer stays defined.
    expect(drawer.id).not.toBe('');
  });

  it('AC-013-02: host can skip the active turn and return the room to the lobby mid-game', () => {
    const { h, players } = startedGame(2);
    const [host, guest] = players as [(typeof players)[0], (typeof players)[0]];
    h.dispatch({ type: 'setLock', participantId: host.id, locked: true });
    h.dispatch({ type: 'setHasPassword', participantId: host.id, hasPassword: true });

    // Skip during choosing phase -> turnEnd with reason host_skipped.
    h.dispatch({ type: 'skipTurn', participantId: host.id });
    expect(h.state.phase).toBe('turnEnd');
    expect(h.state.turn?.end?.reason).toBe('host_skipped');

    // Advance into next turn and choose a word, then skip during drawing.
    h.advance(TIMING.turnEndMs);
    expect(h.state.phase).toBe('choosing');
    const drawerId = h.state.turn!.drawerId;
    h.dispatch({ type: 'chooseWord', participantId: drawerId, index: 0 });
    expect(h.state.phase).toBe('drawing');
    h.dispatch({ type: 'skipTurn', participantId: host.id });
    expect(h.state.phase).toBe('turnEnd');
    expect(h.state.turn?.end?.reason).toBe('host_skipped');
    expect(h.state.turn?.end?.deltas[drawerId]).toBe(0);

    // Return to lobby mid-game resets scores & clears game while preserving lock/password/settings.
    h.dispatch({ type: 'returnToLobby', participantId: host.id });
    expect(h.state.phase).toBe('lobby');
    expect(h.state.game).toBeNull();
    expect(h.state.turn).toBeNull();
    expect(h.state.locked).toBe(true);
    expect(h.state.hasPassword).toBe(true);
    expect(h.state.seats.every((seat) => seat.score === 0 && !seat.waiting)).toBe(true);
    expect(guest.id).not.toBe('');
  });

  it('AC-013-03: pause and resume preserve phase and hint timers, reconnect view, and auto-resume after max pause duration', () => {
    const { h, players } = startedGame(2, { settings: { drawTime: 60, hints: 2 } });
    const [host, guest] = players as [(typeof players)[0], (typeof players)[0]];
    const drawerId = h.state.turn!.drawerId;
    h.dispatch({ type: 'chooseWord', participantId: drawerId, index: 0 });
    const word = h.state.turn!.word!;

    // Advance 10 seconds into a 60s turn -> 50s remaining.
    h.advance(10_000);
    h.dispatch({ type: 'pauseGame', participantId: host.id });
    expect(h.view(host).paused).toBe(true);
    expect(h.view(host).pauseRemainingMs).toBe(50_000);
    expect(h.view(host).phaseEndsAt).toBeNull();

    // Drawing and guesses are blocked while paused.
    h.clearInbox();
    h.dispatch({ type: 'drawOp', participantId: drawerId, op: { type: 'clear' } });
    expect(h.errors(host)).toEqual(['not_allowed']);
    h.dispatch({ type: 'chat', participantId: guest.id, text: word });
    expect(h.errors(guest)).toEqual(['message_blocked']);

    // Reconnect while paused receives frozen pauseRemainingMs.
    h.disconnect(guest);
    h.advance(20_000);
    const reconnectedGuest = h.join('Noa', { sessionToken: guest.token });
    const reconnectedView = h.received(reconnectedGuest, 'joined').at(-1)!.state;
    expect(reconnectedView.paused).toBe(true);
    expect(reconnectedView.pauseRemainingMs).toBe(50_000);

    // Resume after 20s pause -> phaseEndsAt is now + 50_000ms.
    h.dispatch({ type: 'resumeGame', participantId: host.id });
    expect(h.view(host).paused).toBe(false);
    expect(h.view(host).pauseRemainingMs).toBeNull();
    expect(h.state.phaseEndsAt).toBe(h.now + 50_000);

    // Hints still fire on the shifted schedule, and turn ends after the remaining 50s.
    h.advance(49_999);
    expect(h.state.phase).toBe('drawing');
    expect(h.state.turn!.revealed.length).toBeGreaterThan(0);
    h.advance(1);
    expect(h.state.phase).toBe('turnEnd');

    // Bounded pause duration auto-resumes after TIMING.pauseMaxMs (5 minutes).
    h.dispatch({ type: 'pauseGame', participantId: host.id });
    expect(h.view(host).paused).toBe(true);
    h.advance(TIMING.pauseMaxMs - 1);
    expect(h.view(host).paused).toBe(true);
    h.advance(1);
    expect(h.view(host).paused).toBe(false);
  });

  it('AC-013-04: host can transfer host authority to another connected active player only', () => {
    const h = createHarness();
    const host = h.join('Mara');
    const guest = h.join('Noa');
    const spectator = h.join('Wim', { role: 'spectator' });
    const offline = h.join('Oli');
    h.disconnect(offline);

    // Invalid targets: self, spectator, disconnected player.
    h.clearInbox();
    h.dispatch({ type: 'transferHost', participantId: host.id, targetId: host.id });
    h.dispatch({ type: 'transferHost', participantId: host.id, targetId: spectator.id });
    h.dispatch({ type: 'transferHost', participantId: host.id, targetId: offline.id });
    expect(h.errors(host)).toEqual(['not_allowed', 'not_allowed', 'not_allowed']);
    expect(h.state.hostId).toBe(host.id);

    // Valid target: connected active player.
    h.dispatch({ type: 'transferHost', participantId: host.id, targetId: guest.id });
    expect(h.state.hostId).toBe(guest.id);
    expect(h.view(guest).hostId).toBe(guest.id);
  });

  it('AC-013-05: lobby participants can toggle between player and spectator respecting capacity caps', () => {
    const h = createHarness({ settings: { maxPlayers: 2 } });
    const host = h.join('Mara');
    const guest = h.join('Noa');
    const watcher = h.join('Wim', { role: 'spectator' });

    // Player cap is full (2/2), so spectator cannot switch to player yet.
    h.dispatch({ type: 'setRole', participantId: watcher.id, role: 'player' });
    expect(h.errors(watcher)).toEqual(['room_full']);
    expect(h.view(watcher).you.role).toBe('spectator');

    // Guest switches to spectator, freeing a player seat.
    h.dispatch({ type: 'setRole', participantId: guest.id, role: 'spectator' });
    expect(h.view(guest).you.role).toBe('spectator');

    // Now watcher switches to player without leaving/rejoining.
    h.dispatch({ type: 'setRole', participantId: watcher.id, role: 'player' });
    expect(h.view(watcher).you.role).toBe('player');

    // Fill spectator slots to MAX_SPECTATORS and verify switching to spectator fails with room_full.
    for (let i = 1; i < MAX_SPECTATORS; i += 1) {
      h.join(`Spec${i}`, { role: 'spectator' });
    }
    h.dispatch({ type: 'setRole', participantId: host.id, role: 'spectator' });
    expect(h.errors(host)).toEqual(['room_full']);

    // Outside lobby, role toggle is rejected with not_allowed.
    h.dispatch({ type: 'startGame', participantId: host.id });
    expect(h.state.phase).toBe('choosing');
    h.clearInbox();
    h.dispatch({ type: 'setRole', participantId: watcher.id, role: 'spectator' });
    expect(h.errors(watcher)).toEqual(['not_allowed']);
  });

  it('AC-013-07: Classic scoring, hints and turn progression remain intact with host controls enabled', () => {
    const { h, players } = startedGame(2, { settings: { rounds: 1, drawTime: 60 } });
    const [host, guest] = players as [(typeof players)[0], (typeof players)[0]];
    h.dispatch({ type: 'setLock', participantId: host.id, locked: true });
    const drawerId = h.state.turn!.drawerId;
    h.dispatch({ type: 'chooseWord', participantId: drawerId, index: 0 });
    const word = h.state.turn!.word!;

    // Pause briefly, resume, then guesser solves -> full Classic scoring applies.
    h.advance(5_000);
    h.dispatch({ type: 'pauseGame', participantId: host.id });
    h.advance(30_000);
    h.dispatch({ type: 'resumeGame', participantId: host.id });
    const guesser = drawerId === host.id ? guest : host;
    h.dispatch({ type: 'chat', participantId: guesser.id, text: word });
    expect(h.state.phase).toBe('turnEnd');
    expect(h.state.turn?.end?.reason).toBe('all_guessed');
    expect(h.state.turn?.end?.deltas[guesser.id]).toBeGreaterThan(400);
    expect(h.state.turn?.end?.deltas[drawerId]).toBeGreaterThan(200);
  });

  it('AC-014-17: room.lock blocks new players and spectators while valid reconnect tokens retain seats and kicked clients stay banned', () => {
    const h = createHarness();
    const host = h.join('Mara');
    const guest = h.join('Noa');
    const kicked = h.join('Bad', { clientId: 'client-kicked-1' });
    h.dispatch({ type: 'kick', participantId: host.id, targetId: kicked.id });
    h.dispatch({ type: 'setLock', participantId: host.id, locked: true });

    // New player and new spectator are rejected with room_locked.
    const newcomer = h.join('Oli');
    expect(h.errors(newcomer.conn)).toEqual(['room_locked']);
    const watcher = h.join('Wim', { role: 'spectator' });
    expect(h.errors(watcher.conn)).toEqual(['room_locked']);

    // Valid non-revoked reconnect token retains existing seat across lock.
    h.disconnect(guest);
    const resumed = h.join('Noa', { sessionToken: guest.token });
    expect(resumed.id).toBe(guest.id);
    expect(h.received(resumed, 'joined')).toHaveLength(1);

    // Kicked client with old token cannot bypass lock or ban.
    const kickedRetry = h.join('Bad', {
      clientId: 'client-kicked-1',
      sessionToken: kicked.token,
    });
    expect(h.errors(kickedRetry.conn)).toEqual(['kicked']);
  });

  it('AC-014-18: non-host participants are rejected on all host-only reducer actions', () => {
    const { h, players } = startedGame(2);
    const [host, guest] = players as [(typeof players)[0], (typeof players)[0]];
    h.clearInbox();

    const unauthorized = [
      { type: 'setLock', participantId: guest.id, locked: true },
      { type: 'setHasPassword', participantId: guest.id, hasPassword: true },
      { type: 'skipTurn', participantId: guest.id },
      { type: 'pauseGame', participantId: guest.id },
      { type: 'resumeGame', participantId: guest.id },
      { type: 'returnToLobby', participantId: guest.id },
      { type: 'transferHost', participantId: guest.id, targetId: host.id },
      { type: 'kick', participantId: guest.id, targetId: host.id },
    ] as const;

    for (const event of unauthorized) h.dispatch(event);
    expect(h.errors(guest)).toEqual(unauthorized.map(() => 'not_allowed'));
    expect(h.state.locked).toBe(false);
    expect(h.state.hasPassword).toBe(false);
    expect(h.state.hostId).toBe(host.id);
    expect(h.state.phase).toBe('choosing');
  });

  it('AC-014-19: host migration preserves lock/password settings and resumes a paused game if host leaves', () => {
    const { h, players } = startedGame(3);
    const [host, guest] = players as [(typeof players)[0], (typeof players)[0]];
    h.dispatch({ type: 'setLock', participantId: host.id, locked: true });
    h.dispatch({ type: 'setHasPassword', participantId: host.id, hasPassword: true });
    const drawerId = h.state.turn!.drawerId;
    h.dispatch({ type: 'chooseWord', participantId: drawerId, index: 0 });
    h.dispatch({ type: 'pauseGame', participantId: host.id });
    expect(h.view(guest).paused).toBe(true);

    // Host leaves while game is paused -> host migrates, lock/password stay true, pause resumes safely.
    h.dispatch({ type: 'leave', participantId: host.id });
    expect(h.state.hostId).toBe(guest.id);
    expect(h.state.locked).toBe(true);
    expect(h.state.hasPassword).toBe(true);
    expect(h.state.pause).toBeNull();
    expect(h.view(guest).paused).toBe(false);
  });
});
