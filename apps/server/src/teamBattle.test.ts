import { TIMING } from '@kritzel/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './testing/client.js';

let server: TestServer;
afterEach(() => server?.close());

describe('Team Battle WebSocket protocol round-trip (spec 013)', () => {
  it('AC-013-18, AC-013-19, AC-013-21: plays a Team Battle match over WebSockets with team isolation, scoring and awards', async () => {
    server = await startTestServer();
    const code = await server.createRoom();
    const a1 = await server.connect();
    const b1 = await server.connect();
    const a2 = await server.connect();
    const b2 = await server.connect();

    await a1.join(code, 'Mara');
    await b1.join(code, 'Noa');
    await a2.join(code, 'Luca');
    await b2.join(code, 'Tessa');

    // Host enables Team Battle and 1 round.
    a1.send({ type: 'settings.update', settings: { mode: 'team', rounds: 1, drawTime: 60 } });
    await a1.until(() => a1.lastState?.settings.mode === 'team', 'team mode enabled');
    expect(a1.lastState!.participants.filter((p) => p.team === 'a')).toHaveLength(2);
    expect(a1.lastState!.participants.filter((p) => p.team === 'b')).toHaveLength(2);

    // Host shuffles teams cleanly via WS message.
    a1.send({ type: 'teams.shuffle' });
    await a1.until(
      () => a1.of('chat.message').some((m) => m.kind === 'system' && m.key === 'teams_shuffled'),
      'teams shuffled system message',
    );

    // Pin deterministic teams using player.team.set so a1 & a2 are Team A, b1 & b2 are Team B.
    const seats = server.app.registry.get(code)!.state.seats;
    const idOf = (name: string) => seats.find((s) => s.nickname === name)!.id;
    a1.send({ type: 'player.team.set', team: 'a', playerId: idOf('Mara') });
    a1.send({ type: 'player.team.set', team: 'a', playerId: idOf('Luca') });
    a1.send({ type: 'player.team.set', team: 'b', playerId: idOf('Noa') });
    a1.send({ type: 'player.team.set', team: 'b', playerId: idOf('Tessa') });
    await a1.until(
      () =>
        a1.lastState?.participants.find((p) => p.nickname === 'Mara')?.team === 'a' &&
        a1.lastState?.participants.find((p) => p.nickname === 'Luca')?.team === 'a' &&
        a1.lastState?.participants.find((p) => p.nickname === 'Noa')?.team === 'b' &&
        a1.lastState?.participants.find((p) => p.nickname === 'Tessa')?.team === 'b',
      'pinned teams',
    );

    // Start game -> Mara (Team A) draws first.
    const choicesPromise = a1.next('word.choices');
    a1.send({ type: 'game.start' });
    const choices = await choicesPromise;
    const chosenWord = choices.words[0]!;
    a1.send({ type: 'word.choose', index: 0 });
    await b1.until(() => b1.lastState?.phase === 'drawing', 'drawing phase for opposing team');
    expect(b1.lastState!.word).toBeNull();

    // Opposing player Noa (Team B) cannot guess or leak the word.
    const blockedPromise = b1.next('error');
    b1.send({ type: 'chat.send', text: chosenWord });
    const blocked = await blockedPromise;
    expect(blocked.code).toBe('message_blocked');

    // Teammate Luca (Team A) guesses correctly and scores for Team A.
    server.clock.advance(2_000);
    a2.send({ type: 'chat.send', text: chosenWord });
    await a1.until(() => a1.lastState?.phase === 'turnEnd', 'turnEnd after teammate guess');
    expect(a1.lastState!.teamScores.a).toBeGreaterThan(0);
    expect(a1.lastState!.teamScores.b).toBe(0);

    // Finish remaining turns quickly via host skip to verify gameEnd team results & awards.
    for (let i = 0; i < 3; i += 1) {
      server.clock.advance(TIMING.turnEndMs);
      await a1.until(() => a1.lastState?.phase === 'choosing', `choosing turn ${i + 2}`);
      a1.send({ type: 'turn.skip' });
      await a1.until(() => a1.lastState?.phase === 'turnEnd', `turnEnd skip ${i + 2}`);
    }
    server.clock.advance(TIMING.turnEndMs);
    await a1.until(() => a1.lastState?.phase === 'gameEnd', 'gameEnd');
    const final = a1.lastState!;
    expect(final.results?.teams?.winner).toBe('a');
    expect(final.results?.awards.some((award) => award.id === 'fastest_guesser')).toBe(true);
  });
});
