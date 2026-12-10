import { CANVAS_BACKGROUND, CANVAS_HEIGHT, CANVAS_WIDTH, type BrushSize } from '@kritzel/shared';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { t } from '../i18n/index.js';
import { useRoomStore } from '../store/roomStore.js';
import { drawOp } from '../store/session.js';
import { useToolStore, type DrawTool } from '../store/toolStore.js';
import { toLogicalPoint, type Point } from './geometry.js';
import { isPrimaryDrawStart, resolvePointerTool } from './pointerTool.js';
import { BUFFER_HEIGHT, BUFFER_WIDTH, DrawingRenderer } from './renderer.js';
import {
  abandonStroke,
  beginStroke,
  endStroke,
  extendStroke,
  isStrokeActive,
} from './strokeCapture.js';

interface DrawingCanvasProps {
  /** True for the drawer during the drawing phase; everyone else only watches. */
  interactive: boolean;
}

interface CursorPreview {
  x: number;
  y: number;
  diameter: number;
  tool: DrawTool;
  color: string;
}

interface LineDraft {
  start: Point;
  end: Point;
  tool: 'brush' | 'eraser';
  color: string;
  size: BrushSize;
}

/**
 * The canvas of the current turn. It follows the op log in the store and, for
 * the drawer, turns pointer input into ops (spec 003, spec 013 AC-013-09).
 */
export function DrawingCanvas({ interactive }: DrawingCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<DrawingRenderer | null>(null);
  const lineDraftRef = useRef<LineDraft | null>(null);
  const [cursor, setCursor] = useState<CursorPreview | null>(null);
  const [lineDraft, setLineDraft] = useState<LineDraft | null>(null);
  const selectedTool = useToolStore((state) => state.tool);
  const selectedColor = useToolStore((state) => state.color);
  const selectedSize = useToolStore((state) => state.size);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new DrawingRenderer(canvas);
    rendererRef.current = renderer;
    renderer.render(useRoomStore.getState().opLog.items);
    return useRoomStore.subscribe((state, previous) => {
      if (state.opLog !== previous.opLog) renderer.render(state.opLog.items);
    });
  }, []);

  // The turn can end while the pointer is still down.
  useEffect(() => {
    if (!interactive) {
      setCursor(null);
      lineDraftRef.current = null;
      setLineDraft(null);
      return;
    }
    return () => {
      lineDraftRef.current = null;
      abandonStroke();
    };
  }, [interactive]);

  const pointOf = (event: ReactPointerEvent<HTMLCanvasElement>) =>
    toLogicalPoint(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());

  const updateCursor = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!interactive || event.pointerType === 'touch') {
      setCursor(null);
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    const effectiveTool = resolvePointerTool(event, selectedTool);
    const scale = box.width / CANVAS_WIDTH;
    setCursor({
      x: event.clientX - box.left,
      y: event.clientY - box.top,
      diameter: Math.max(6, selectedSize * scale),
      tool: effectiveTool,
      color: effectiveTool === 'eraser' ? CANVAS_BACKGROUND : selectedColor,
    });
  };

  const commitLineDraft = () => {
    const draft = lineDraftRef.current;
    if (!draft) return;
    lineDraftRef.current = null;
    setLineDraft(null);
    if (beginStroke(draft.start, draft.tool, draft.color, draft.size)) {
      extendStroke(draft.end);
      endStroke();
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!interactive || !isPrimaryDrawStart(event)) return;
    const point = pointOf(event);
    const { tool: storedTool, color, size } = useToolStore.getState();
    const effectiveTool = resolvePointerTool(event, storedTool);

    if (effectiveTool === 'fill') {
      // A fill that would change nothing is not an op (spec 003, "Fill").
      if (rendererRef.current?.wouldFill(point.x, point.y, color)) {
        drawOp({ type: 'fill', x: point.x, y: point.y, color });
      }
      return;
    }

    // Shift + drag constrains brush/eraser to a straight line (spec 013, AC-013-09).
    if (event.shiftKey) {
      const draft: LineDraft = { start: point, end: point, tool: effectiveTool, color, size };
      lineDraftRef.current = draft;
      setLineDraft(draft);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }

    if (beginStroke(point, effectiveTool, color, size)) {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    updateCursor(event);
    if (!event.isPrimary) return;
    if (lineDraftRef.current) {
      const end = pointOf(event);
      const next = { ...lineDraftRef.current, end };
      lineDraftRef.current = next;
      setLineDraft(next);
      return;
    }
    if (!isStrokeActive()) return;
    const box = event.currentTarget.getBoundingClientRect();
    // Browsers merge fast pointer moves into one event; the merged ones keep the stroke smooth.
    const native = event.nativeEvent;
    const moves =
      typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [];
    for (const move of moves.length > 0 ? moves : [native]) {
      extendStroke(toLogicalPoint(move.clientX, move.clientY, box));
    }
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!event.isPrimary) return;
    if (lineDraftRef.current) {
      commitLineDraft();
      return;
    }
    endStroke();
  };

  const handlePointerLeave = () => {
    setCursor(null);
  };

  return (
    <div className="relative h-full w-full">
      <canvas
        ref={canvasRef}
        data-testid="canvas"
        role="img"
        aria-label={t('canvas.label')}
        width={BUFFER_WIDTH}
        height={BUFFER_HEIGHT}
        className={`block h-full w-full touch-none select-none bg-paper ${
          interactive ? (selectedTool === 'fill' ? 'cursor-crosshair' : 'cursor-none') : ''
        }`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
        onPointerLeave={handlePointerLeave}
      />
      {lineDraft ? (
        <svg
          data-testid="line-preview"
          aria-hidden
          viewBox={`0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`}
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <line
            x1={lineDraft.start.x}
            y1={lineDraft.start.y}
            x2={lineDraft.end.x}
            y2={lineDraft.end.y}
            stroke={lineDraft.tool === 'eraser' ? CANVAS_BACKGROUND : lineDraft.color}
            strokeWidth={lineDraft.size}
            strokeLinecap="round"
            opacity={0.75}
          />
        </svg>
      ) : null}
      {interactive && cursor && cursor.tool !== 'fill' ? (
        <span
          aria-hidden
          data-testid="brush-cursor"
          className="pointer-events-none absolute top-0 left-0 rounded-full border-2 border-ink/80 shadow-sm ring-1 ring-paper"
          style={{
            width: cursor.diameter,
            height: cursor.diameter,
            transform: `translate(${cursor.x - cursor.diameter / 2}px, ${cursor.y - cursor.diameter / 2}px)`,
            backgroundColor: cursor.tool === 'brush' ? cursor.color : undefined,
            opacity: cursor.tool === 'brush' ? 0.35 : 0.85,
          }}
        />
      ) : null}
    </div>
  );
}
