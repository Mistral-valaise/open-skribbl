import { describe, expect, it } from 'vitest';
import { GALLERY_LIMITS } from '../constants.js';
import type { DrawItem } from '../drawing.js';
import { enforceGalleryBudget } from './reduce.js';
import type { CompletedTurn } from './state.js';
import { createHarness } from '../testing/harness.js';

function makeStroke(id: string, pointCount: number): DrawItem {
  const points = new Array<number>(pointCount * 2).fill(10);
  return { kind: 'stroke', id, tool: 'brush', color: '#14151C', size: 8, points, done: true };
}

function makeCompletedTurn(index: number, pointCount: number): CompletedTurn {
  return {
    round: Math.floor(index / 2) + 1,
    drawerId: `drawer-${index % 2}`,
    drawerName: `Drawer ${index % 2}`,
    drawerAvatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
    word: `word-${index}`,
    items: pointCount > 0 ? [makeStroke(`s-${index}`, pointCount)] : [],
    guessedCount: 1,
    guesserCount: 2,
    likesUp: index % 3,
    likesDown: 0,
  };
}

describe('per-room memory budgets (spec 014)', () => {
  it('AC-014-10: enforces GALLERY_LIMITS.maxPointsPerRoom by compacting oldest turn items while preserving metadata', () => {
    // 4 turns * 180,000 points = 720,000 > 500,000 maxPointsPerRoom.
    const turns = [0, 1, 2, 3].map((index) => makeCompletedTurn(index, 180_000));
    const compacted = enforceGalleryBudget(turns);

    expect(compacted).toHaveLength(4);
    // Oldest two turns compacted so remaining two turns = 360,000 <= 500,000.
    expect(compacted[0]!.items).toEqual([]);
    expect(compacted[1]!.items).toEqual([]);
    expect(compacted[2]!.items).toHaveLength(1);
    expect(compacted[3]!.items).toHaveLength(1);

    // Metadata on compacted turns is preserved intact.
    expect(compacted[0]).toMatchObject({
      word: 'word-0',
      drawerName: 'Drawer 0',
      guessedCount: 1,
      guesserCount: 2,
      likesUp: 0,
    });
    expect(compacted[1]).toMatchObject({
      word: 'word-1',
      drawerName: 'Drawer 1',
      likesUp: 1,
    });
  });

  it('AC-014-10: enforces GALLERY_LIMITS.maxStoredTurns by compacting oldest turn items beyond the turn cap', () => {
    const total = GALLERY_LIMITS.maxStoredTurns + 5;
    const turns = Array.from({ length: total }, (_, index) => makeCompletedTurn(index, 10));
    const compacted = enforceGalleryBudget(turns);

    expect(compacted).toHaveLength(total);
    for (let i = 0; i < 5; i += 1) {
      expect(compacted[i]!.items).toEqual([]);
      expect(compacted[i]!.word).toBe(`word-${i}`);
    }
    for (let i = 5; i < total; i += 1) {
      expect(compacted[i]!.items).toHaveLength(1);
    }
  });

  it('AC-014-10: enforces gallery memory budget end-to-end in reducer without altering scores or gallery entries', () => {
    const h = createHarness({
      words: Array.from({ length: 40 }, (_, i) => `budgetword${i}`),
    });
    const mara = h.join('Mara');
    const noa = h.join('Noa');
    h.dispatch({ type: 'updateSettings', participantId: mara.id, patch: { rounds: 2 } });
    h.dispatch({ type: 'startGame', participantId: mara.id });

    // Play 4 turns (2 rounds * 2 players), each with 180,000 points (36 strokes of 5,000 points).
    // Total across 4 turns = 720,000 > GALLERY_LIMITS.maxPointsPerRoom (500,000).
    const chunk = new Array<number>(4_999 * 2).fill(20);
    for (let turnIdx = 0; turnIdx < 4; turnIdx += 1) {
      const drawerId = h.state.turn!.drawerId;
      const guesserId = drawerId === mara.id ? noa.id : mara.id;
      h.dispatch({ type: 'chooseWord', participantId: drawerId, index: 0 });
      const word = h.state.turn!.word!;
      for (let s = 0; s < 36; s += 1) {
        const id = `t${turnIdx}-s${s}`;
        h.dispatch({
          type: 'drawOp',
          participantId: drawerId,
          op: { type: 'stroke.start', id, tool: 'brush', color: '#14151C', size: 8, x: 10, y: 10 },
        });
        h.dispatch({
          type: 'drawOp',
          participantId: drawerId,
          op: { type: 'stroke.points', id, points: chunk },
        });
        h.dispatch({ type: 'drawOp', participantId: drawerId, op: { type: 'stroke.end', id } });
      }
      h.dispatch({ type: 'chat', participantId: guesserId, text: word });
      h.advance(6_000);
    }

    expect(h.state.phase).toBe('gameEnd');
    expect(h.state.game!.turns).toHaveLength(4);
    const retainedPoints = h.state.game!.turns.reduce(
      (sum, t) =>
        sum +
        t.items.reduce((s, item) => s + (item.kind === 'stroke' ? item.points.length / 2 : 0), 0),
      0,
    );
    expect(retainedPoints).toBeLessThanOrEqual(GALLERY_LIMITS.maxPointsPerRoom);
    // Oldest turn items compacted, newest turns preserved, scores & gallery metadata intact.
    expect(h.state.game!.turns[0]!.items).toEqual([]);
    expect(h.state.game!.turns[3]!.items.length).toBeGreaterThan(0);
    const view = h.view(mara);
    expect(view.results!.gallery).toHaveLength(4);
    expect(view.results!.ranking.every((entry) => entry.score > 0)).toBe(true);
  });

  it('AC-014-10: bounds bannedClientIds to GALLERY_LIMITS.maxBannedClientIds in FIFO order', () => {
    const h = createHarness();
    const host = h.join('Host', { clientId: 'host-client-id' });
    const totalKicks = GALLERY_LIMITS.maxBannedClientIds + 3;

    for (let i = 0; i < totalKicks; i += 1) {
      const guest = h.join(`Guest${i}`, { clientId: `banned-client-${i}` });
      h.dispatch({ type: 'kick', participantId: host.id, targetId: guest.id });
    }

    expect(h.state.bannedClientIds).toHaveLength(GALLERY_LIMITS.maxBannedClientIds);
    // Oldest 3 evicted (FIFO), newest retained.
    expect(h.state.bannedClientIds).not.toContain('banned-client-0');
    expect(h.state.bannedClientIds).not.toContain('banned-client-2');
    expect(h.state.bannedClientIds).toContain('banned-client-3');
    expect(h.state.bannedClientIds).toContain(`banned-client-${totalKicks - 1}`);
  });
});
