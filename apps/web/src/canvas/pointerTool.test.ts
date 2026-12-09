import { describe, expect, it } from 'vitest';
import { isPenBarrelEraser, isPrimaryDrawStart, resolvePointerTool } from './pointerTool.js';

describe('pointerTool (spec 013)', () => {
  it('AC-013-09: detects stylus pen barrel-eraser input without mutating selected tool', () => {
    const barrelByButton = { pointerType: 'pen', button: 5, buttons: 0 };
    const barrelByMask = { pointerType: 'pen', button: 0, buttons: 32 };
    const normalPen = { pointerType: 'pen', button: 0, buttons: 1 };
    const mouse = { pointerType: 'mouse', button: 5, buttons: 32 };
    const touch = { pointerType: 'touch', button: 0, buttons: 1 };

    expect(isPenBarrelEraser(barrelByButton)).toBe(true);
    expect(isPenBarrelEraser(barrelByMask)).toBe(true);
    expect(isPenBarrelEraser(normalPen)).toBe(false);
    expect(isPenBarrelEraser(mouse)).toBe(false);
    expect(isPenBarrelEraser(touch)).toBe(false);

    expect(resolvePointerTool(barrelByButton, 'brush')).toBe('eraser');
    expect(resolvePointerTool(barrelByMask, 'fill')).toBe('eraser');
    expect(resolvePointerTool(normalPen, 'brush')).toBe('brush');
    expect(resolvePointerTool(normalPen, 'fill')).toBe('fill');
    expect(resolvePointerTool(mouse, 'brush')).toBe('brush');
  });

  it('AC-013-09: allows primary button and pen barrel-eraser to start drawing', () => {
    expect(
      isPrimaryDrawStart({ isPrimary: true, pointerType: 'mouse', button: 0, buttons: 1 }),
    ).toBe(true);
    expect(
      isPrimaryDrawStart({ isPrimary: true, pointerType: 'mouse', button: 2, buttons: 2 }),
    ).toBe(false);
    expect(
      isPrimaryDrawStart({ isPrimary: false, pointerType: 'touch', button: 0, buttons: 1 }),
    ).toBe(false);
    expect(isPrimaryDrawStart({ isPrimary: true, pointerType: 'pen', button: 5, buttons: 0 })).toBe(
      true,
    );
  });
});
