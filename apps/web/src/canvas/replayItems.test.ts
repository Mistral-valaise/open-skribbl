import type { DrawItem } from '@kritzel/shared';
import { describe, expect, it } from 'vitest';
import { sliceItemsForProgress, totalReplaySteps } from './replayItems.js';

const STROKE_A: DrawItem = {
  kind: 'stroke',
  id: 's1',
  tool: 'brush',
  color: '#111111',
  size: 8,
  points: [10, 10, 20, 20, 30, 30, 40, 40],
  done: true,
};

const FILL_OP: DrawItem = {
  kind: 'fill',
  x: 100,
  y: 100,
  color: '#FF0000',
};

const STROKE_B: DrawItem = {
  kind: 'stroke',
  id: 's2',
  tool: 'eraser',
  color: '#FFFFFF',
  size: 14,
  points: [50, 50, 60, 60],
  done: true,
};

describe('replayItems (spec 013)', () => {
  it('AC-013-13: slices strokes point-by-point and preserves fills across replay progress', () => {
    const items: DrawItem[] = [STROKE_A, FILL_OP, STROKE_B];
    // 4 points + 6 fill weight + 2 points = 12 steps.
    expect(totalReplaySteps(items)).toBe(12);
    expect(sliceItemsForProgress([], 0.5)).toEqual([]);
    expect(sliceItemsForProgress(items, 0)).toEqual([]);
    expect(sliceItemsForProgress(items, 1)).toEqual(items);

    // Early progress slices the first stroke mid-way with done=false.
    const early = sliceItemsForProgress(items, 2 / 12);
    expect(early).toHaveLength(1);
    expect(early[0]).toMatchObject({
      kind: 'stroke',
      id: 's1',
      points: [10, 10, 20, 20],
      done: false,
    });

    // Mid progress includes first stroke complete and fill op.
    const mid = sliceItemsForProgress(items, 6 / 12);
    expect(mid).toHaveLength(2);
    expect(mid[0]).toEqual(STROKE_A);
    expect(mid[1]).toEqual(FILL_OP);
  });
});
