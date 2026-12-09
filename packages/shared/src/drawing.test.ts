import { describe, expect, it } from 'vitest';
import { DRAW_LIMITS } from './constants.js';
import { applyOp, drawOpSchema, EMPTY_OP_LOG, reduceOps, type DrawOp } from './drawing.js';

const stroke = (id: string): DrawOp[] => [
  { type: 'stroke.start', id, tool: 'brush', color: '#14151C', size: 8, x: 10, y: 10 },
  { type: 'stroke.points', id, points: [20, 20, 30, 30] },
  { type: 'stroke.end', id },
];
const ids = (ops: DrawOp[]) =>
  reduceOps(ops).items.map((item) => (item.kind === 'stroke' ? item.id : item.kind));

describe('op log (spec 003)', () => {
  it('AC-003-04: undo removes the latest item and redo restores it', () => {
    expect(ids([...stroke('A'), ...stroke('B'), { type: 'undo' }])).toEqual(['A']);
    expect(ids([...stroke('A'), ...stroke('B'), { type: 'undo' }, { type: 'redo' }])).toEqual([
      'A',
      'B',
    ]);
  });

  it('AC-003-05: a new item empties the redo stack', () => {
    expect(ids([...stroke('A'), { type: 'undo' }, ...stroke('C'), { type: 'redo' }])).toEqual([
      'C',
    ]);
  });

  it('AC-003-06: clear is undoable', () => {
    expect(ids([...stroke('A'), { type: 'clear' }])).toEqual(['A', 'clear']);
    expect(ids([...stroke('A'), { type: 'clear' }, { type: 'undo' }])).toEqual(['A']);
  });

  it('AC-003-07: undo on an empty canvas and redo on an empty stack change nothing', () => {
    expect(ids([{ type: 'undo' }])).toEqual([]);
    expect(ids([...stroke('A'), { type: 'redo' }])).toEqual(['A']);
  });

  it('AC-003-03: coordinates outside the canvas, unknown sizes and malformed colours fail validation', () => {
    const valid = {
      type: 'stroke.start',
      id: 'a',
      tool: 'brush',
      color: '#14151C',
      size: 8,
      x: 1,
      y: 1,
    };
    expect(drawOpSchema.safeParse(valid).success).toBe(true);
    expect(drawOpSchema.safeParse({ ...valid, x: 801 }).success).toBe(false);
    expect(drawOpSchema.safeParse({ ...valid, y: -1 }).success).toBe(false);
    expect(drawOpSchema.safeParse({ ...valid, x: 1.5 }).success).toBe(false);
    expect(drawOpSchema.safeParse({ ...valid, size: 9 }).success).toBe(false);
    expect(drawOpSchema.safeParse({ ...valid, color: 'red' }).success).toBe(false);
    expect(
      drawOpSchema.safeParse({ type: 'stroke.points', id: 'a', points: [10, 601] }).success,
    ).toBe(false);
    expect(drawOpSchema.safeParse({ type: 'fill', x: 5, y: 5, color: '#12345' }).success).toBe(
      false,
    );
  });

  it('AC-003-10: a stroke beyond 5,000 points and an item beyond 2,000 are rejected', () => {
    let log = reduceOps([stroke('A')[0]!]);
    const chunk = Array.from({ length: 4_998 }, () => [5, 5]).flat();
    const filled = applyOp(log, { type: 'stroke.points', id: 'A', points: chunk });
    expect(filled.ok).toBe(true);
    if (filled.ok) log = filled.log;
    expect(applyOp(log, { type: 'stroke.points', id: 'A', points: [1, 1, 2, 2] })).toEqual({
      ok: false,
      code: 'drawing_limit',
    });

    let full = EMPTY_OP_LOG;
    for (let index = 0; index < DRAW_LIMITS.itemsPerTurn; index += 1) {
      const next = applyOp(full, { type: 'fill', x: 1, y: 1, color: '#000000' });
      if (next.ok) full = next.log;
    }
    expect(full.items).toHaveLength(DRAW_LIMITS.itemsPerTurn);
    expect(applyOp(full, { type: 'clear' })).toEqual({ ok: false, code: 'drawing_limit' });
  });

  it('points for a stroke that is not open are rejected', () => {
    const log = reduceOps(stroke('A'));
    expect(applyOp(log, { type: 'stroke.points', id: 'A', points: [1, 1] }).ok).toBe(false);
    expect(applyOp(log, { type: 'stroke.end', id: 'B' }).ok).toBe(false);
  });

  it('tracks the point count across undo and redo', () => {
    const log = reduceOps([...stroke('A'), ...stroke('B')]);
    expect(log.pointCount).toBe(6);
    expect(reduceOps([{ type: 'undo' }], log).pointCount).toBe(3);
  });

  it('AC-014-11: stroke point batching avoids O(N^2) copying while keeping prior snapshots immutable', () => {
    const start = applyOp(EMPTY_OP_LOG, {
      type: 'stroke.start',
      id: 'long',
      tool: 'brush',
      color: '#14151C',
      size: 8,
      x: 0,
      y: 0,
    });
    expect(start.ok).toBe(true);
    let log = start.ok ? start.log : EMPTY_OP_LOG;

    const snapshots: { batch: number; log: typeof log }[] = [];
    const totalBatches = 2_499; // 1 start point + 2,499 * 2 = 4,999 points
    for (let batch = 1; batch <= totalBatches; batch += 1) {
      const x1 = batch % 800;
      const y1 = batch % 600;
      const x2 = (batch + 1) % 800;
      const y2 = (batch + 1) % 600;
      const input = [x1, y1, x2, y2];
      const next = applyOp(log, { type: 'stroke.points', id: 'long', points: input });
      expect(next.ok).toBe(true);
      if (next.ok) log = next.log;
      // Mutating caller input array after applyOp must not mutate stored stroke points.
      input[0] = 799;
      if (batch === 10 || batch === 500) snapshots.push({ batch, log });
    }

    const ended = applyOp(log, { type: 'stroke.end', id: 'long' });
    expect(ended.ok).toBe(true);
    const finalLog = ended.ok ? ended.log : log;
    expect(finalLog.pointCount).toBe(1 + totalBatches * 2);

    const finished = finalLog.items[0]!;
    expect(finished.kind).toBe('stroke');
    if (finished.kind === 'stroke') {
      expect(finished.done).toBe(true);
      expect(finished.points).toHaveLength((1 + totalBatches * 2) * 2);
      expect(finished.points.slice(0, 6)).toEqual([0, 0, 1, 1, 2, 2]);
      expect(finished.points.slice(-4)).toEqual([
        totalBatches % 800,
        totalBatches % 600,
        (totalBatches + 1) % 800,
        (totalBatches + 1) % 600,
      ]);
    }

    // Prior snapshots remain pure, immutable, and JSON-serializable.
    for (const snap of snapshots) {
      const item = snap.log.items[0]!;
      expect(item.kind).toBe('stroke');
      if (item.kind === 'stroke') {
        expect(item.done).toBe(false);
        expect(item.points).toHaveLength((1 + snap.batch * 2) * 2);
        const roundTrip = JSON.parse(JSON.stringify(item)) as { points: number[] };
        expect(roundTrip.points).toHaveLength((1 + snap.batch * 2) * 2);
        expect(roundTrip.points.slice(0, 6)).toEqual([0, 0, 1, 1, 2, 2]);
      }
    }
  });
});
