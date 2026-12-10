import type { DrawItem } from '@kritzel/shared';

/** Weight of a non-stroke op (fill or clear) in replay steps, so it visibly pauses for a beat. */
const OP_WEIGHT = 6;

function itemWeight(item: DrawItem): number {
  if (item.kind !== 'stroke') return OP_WEIGHT;
  return Math.max(1, Math.floor(item.points.length / 2));
}

export function totalReplaySteps(items: readonly DrawItem[]): number {
  let total = 0;
  for (const item of items) total += itemWeight(item);
  return total;
}

/**
 * Produces the prefix of `items` visible at `progress` (`0..1`), slicing the active
 * stroke point-by-point so `DrawingRenderer` animates the drawing stroke by stroke
 * (spec 013, AC-013-13).
 */
export function sliceItemsForProgress(items: readonly DrawItem[], progress: number): DrawItem[] {
  if (items.length === 0) return [];
  const clamped = Math.min(1, Math.max(0, progress));
  if (clamped <= 0) return [];
  if (clamped >= 1) return [...items];

  const total = totalReplaySteps(items);
  let remaining = Math.max(1, Math.round(total * clamped));
  const result: DrawItem[] = [];

  for (const item of items) {
    if (remaining <= 0) break;
    const weight = itemWeight(item);
    if (remaining >= weight) {
      result.push(item);
      remaining -= weight;
      continue;
    }
    if (item.kind === 'stroke') {
      const pointCount = Math.max(1, Math.min(Math.floor(item.points.length / 2), remaining));
      result.push({
        ...item,
        points: item.points.slice(0, pointCount * 2),
        done: pointCount * 2 >= item.points.length ? item.done : false,
      });
    } else {
      result.push(item);
    }
    remaining = 0;
  }

  return result;
}
