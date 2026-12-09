import { z } from './zod.js';
import { BRUSH_SIZES, CANVAS_HEIGHT, CANVAS_WIDTH, DRAW_LIMITS } from './constants.js';

/**
 * Drawing model (spec 003): ops sent by the drawer and the effective items
 * they reduce to. Server and clients run the same `applyOp`, so everyone
 * arrives at the same items.
 */

const x = z.number().int().min(0).max(CANVAS_WIDTH);
const y = z.number().int().min(0).max(CANVAS_HEIGHT);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const size = z.union(BRUSH_SIZES.map((value) => z.literal(value)));
const strokeId = z.string().min(1).max(24);

const flatPoints = z
  .array(z.number().int().min(0))
  .min(2)
  .max(DRAW_LIMITS.pointsPerStroke * 2)
  .refine((values) => values.length % 2 === 0, 'points must be x,y pairs')
  .refine(
    (values) =>
      values.every((value, index) => value <= (index % 2 === 0 ? CANVAS_WIDTH : CANVAS_HEIGHT)),
    'point outside the canvas',
  );

export const drawOpSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stroke.start'),
    id: strokeId,
    tool: z.enum(['brush', 'eraser']),
    color,
    size,
    x,
    y,
  }),
  z.object({ type: z.literal('stroke.points'), id: strokeId, points: flatPoints }),
  z.object({ type: z.literal('stroke.end'), id: strokeId }),
  z.object({ type: z.literal('fill'), x, y, color }),
  z.object({ type: z.literal('clear') }),
  z.object({ type: z.literal('undo') }),
  z.object({ type: z.literal('redo') }),
]);

export type DrawOp = z.infer<typeof drawOpSchema>;
export type Tool = 'brush' | 'eraser';
export type BrushSize = (typeof BRUSH_SIZES)[number];

export interface StrokeItem {
  kind: 'stroke';
  id: string;
  tool: Tool;
  color: string;
  size: BrushSize;
  /** Flat list: x0, y0, x1, y1, … */
  points: readonly number[];
  done: boolean;
}
export interface FillItem {
  kind: 'fill';
  x: number;
  y: number;
  color: string;
}
export interface ClearItem {
  kind: 'clear';
}
export type DrawItem = StrokeItem | FillItem | ClearItem;

export interface OpLog {
  /** Effective items, in drawing order. */
  readonly items: readonly DrawItem[];
  /** Undone items; the last one is restored first. */
  readonly redo: readonly DrawItem[];
  /** Total stroke points in `items`. */
  readonly pointCount: number;
}

export const EMPTY_OP_LOG: OpLog = { items: [], redo: [], pointCount: 0 };

export type ApplyOpResult =
  { ok: true; log: OpLog } | { ok: false; code: 'drawing_limit' | 'invalid_op' };

interface ChunkNode {
  readonly chunk: readonly number[];
  readonly prev: ChunkNode | null;
  readonly length: number;
}

/** Persistent chunk chains for open strokes, avoiding O(N^2) copying on point batches (spec 014). */
const openChunks = new WeakMap<StrokeItem, ChunkNode>();

function flattenChunks(tail: ChunkNode): number[] {
  const parts: (readonly number[])[] = [];
  for (let node: ChunkNode | null = tail; node !== null; node = node.prev) {
    parts.push(node.chunk);
  }
  const result = new Array<number>(tail.length);
  let offset = 0;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]!;
    for (let i = 0; i < part.length; i += 1) {
      result[offset++] = part[i]!;
    }
  }
  return result;
}

function makeOpenStroke(
  base: Pick<StrokeItem, 'kind' | 'id' | 'tool' | 'color' | 'size'>,
  tail: ChunkNode,
): StrokeItem {
  let materialized: number[] | null = null;
  const stroke: StrokeItem = {
    kind: base.kind,
    id: base.id,
    tool: base.tool,
    color: base.color,
    size: base.size,
    done: false,
    get points(): readonly number[] {
      if (materialized === null) materialized = flattenChunks(tail);
      return materialized;
    },
  };
  openChunks.set(stroke, tail);
  return stroke;
}

const strokeCoordLength = (item: StrokeItem) => openChunks.get(item)?.length ?? item.points.length;

const pointsOf = (item: DrawItem) => (item.kind === 'stroke' ? strokeCoordLength(item) / 2 : 0);

function openStroke(log: OpLog): StrokeItem | null {
  const last = log.items[log.items.length - 1];
  return last?.kind === 'stroke' && !last.done ? last : null;
}

/** Ends a stroke that is still being drawn (turn end, disconnect, next item). */
export function finishOpenStroke(log: OpLog): OpLog {
  const open = openStroke(log);
  if (!open) return log;
  const tail = openChunks.get(open);
  const finished: StrokeItem = {
    kind: 'stroke',
    id: open.id,
    tool: open.tool,
    color: open.color,
    size: open.size,
    points: tail ? flattenChunks(tail) : open.points,
    done: true,
  };
  const items = log.items.slice();
  items[items.length - 1] = finished;
  return { ...log, items };
}

function addItem(log: OpLog, item: DrawItem): ApplyOpResult {
  const base = finishOpenStroke(log);
  if (base.items.length >= DRAW_LIMITS.itemsPerTurn) return { ok: false, code: 'drawing_limit' };
  const pointCount = base.pointCount + pointsOf(item);
  if (pointCount > DRAW_LIMITS.pointsPerTurn) return { ok: false, code: 'drawing_limit' };
  return { ok: true, log: { items: [...base.items, item], redo: [], pointCount } };
}

export function applyOp(log: OpLog, op: DrawOp): ApplyOpResult {
  switch (op.type) {
    case 'stroke.start':
      return addItem(
        log,
        makeOpenStroke(
          {
            kind: 'stroke',
            id: op.id,
            tool: op.tool,
            color: op.color,
            size: op.size,
          },
          { chunk: [op.x, op.y], prev: null, length: 2 },
        ),
      );
    case 'stroke.points': {
      const open = openStroke(log);
      if (!open || open.id !== op.id) return { ok: false, code: 'invalid_op' };
      const added = op.points.length / 2;
      const currentCoords = strokeCoordLength(open);
      if (currentCoords / 2 + added > DRAW_LIMITS.pointsPerStroke) {
        return { ok: false, code: 'drawing_limit' };
      }
      if (log.pointCount + added > DRAW_LIMITS.pointsPerTurn) {
        return { ok: false, code: 'drawing_limit' };
      }
      const prevTail: ChunkNode = openChunks.get(open) ?? {
        chunk: open.points,
        prev: null,
        length: open.points.length,
      };
      const nextTail: ChunkNode = {
        chunk: op.points.slice(),
        prev: prevTail,
        length: prevTail.length + op.points.length,
      };
      const stroke = makeOpenStroke(open, nextTail);
      const items = log.items.slice();
      items[items.length - 1] = stroke;
      return {
        ok: true,
        log: {
          ...log,
          items,
          pointCount: log.pointCount + added,
        },
      };
    }
    case 'stroke.end': {
      const open = openStroke(log);
      if (!open || open.id !== op.id) return { ok: false, code: 'invalid_op' };
      return { ok: true, log: finishOpenStroke(log) };
    }
    case 'fill':
      return addItem(log, { kind: 'fill', x: op.x, y: op.y, color: op.color });
    case 'clear':
      return addItem(log, { kind: 'clear' });
    case 'undo': {
      const base = finishOpenStroke(log);
      const last = base.items[base.items.length - 1];
      if (!last) return { ok: true, log: base };
      return {
        ok: true,
        log: {
          items: base.items.slice(0, -1),
          redo: [...base.redo, last],
          pointCount: base.pointCount - pointsOf(last),
        },
      };
    }
    case 'redo': {
      const base = finishOpenStroke(log);
      const restored = base.redo[base.redo.length - 1];
      if (!restored) return { ok: true, log: base };
      return {
        ok: true,
        log: {
          items: [...base.items, restored],
          redo: base.redo.slice(0, -1),
          pointCount: base.pointCount + pointsOf(restored),
        },
      };
    }
  }
}

/** Reduces a list of ops to an op log, skipping rejected ops. */
export function reduceOps(ops: readonly DrawOp[], start: OpLog = EMPTY_OP_LOG): OpLog {
  return ops.reduce((log, op) => {
    const result = applyOp(log, op);
    return result.ok ? result.log : log;
  }, start);
}
