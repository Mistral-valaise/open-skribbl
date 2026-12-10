import type { DrawTool } from '../store/toolStore.js';

export interface PointerButtonLike {
  readonly pointerType: string;
  readonly button: number;
  readonly buttons: number;
}

/**
 * W3C Pointer Events: a stylus pen's barrel/tail eraser reports
 * `pointerType === 'pen'` with `button === 5` or `(buttons & 32) !== 0` (spec 013, AC-013-09).
 */
export function isPenBarrelEraser(event: PointerButtonLike): boolean {
  return event.pointerType === 'pen' && (event.button === 5 || (event.buttons & 32) !== 0);
}

/** Resolves the effective drawing tool for a pointer event without mutating the selected tool. */
export function resolvePointerTool(event: PointerButtonLike, selected: DrawTool): DrawTool {
  return isPenBarrelEraser(event) ? 'eraser' : selected;
}

/** Whether a pointerdown event should initiate a canvas action. */
export function isPrimaryDrawStart(
  event: PointerButtonLike & { readonly isPrimary: boolean },
): boolean {
  if (!event.isPrimary) return false;
  return event.button === 0 || isPenBarrelEraser(event);
}
