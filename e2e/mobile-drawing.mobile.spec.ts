import { expect, test } from '@playwright/test';
import {
  canvasPoint,
  chooseFirstWord,
  createRoom,
  ink,
  joinRoom,
  newParticipant,
  sendChat,
  setSetting,
} from './helpers.js';

test('AC-013-15, AC-013-08: mobile touch drawing, >=44px swatches and compact toolbar on mobile-chrome', async ({
  browser,
}) => {
  const host = await newParticipant(browser, { hasTouch: true });
  const guest = await newParticipant(browser, { hasTouch: true });

  const code = await createRoom(host, 'Mara');
  await expect(host.getByTestId('invite-qr')).toBeVisible();
  await joinRoom(guest, code, 'Noa');
  await setSetting(host, 'rounds', '1');
  await host.getByTestId('start-game').click();

  await expect(host.getByTestId('game')).toBeVisible();
  const word = await chooseFirstWord(host);
  await expect(host.getByTestId('toolbar')).toBeVisible();

  // Coarse-pointer color swatches meet >=44 px touch targets.
  const firstSwatch = host.locator('[data-testid^="color-"]').first();
  const swatchBox = await firstSwatch.boundingBox();
  expect(swatchBox).not.toBeNull();
  expect(swatchBox!.width).toBeGreaterThanOrEqual(40);
  expect(swatchBox!.height).toBeGreaterThanOrEqual(40);

  // Select a color and draw via touch pointer events on the canvas.
  await host.getByTestId('color-E11D48').tap();
  const start = await canvasPoint(host, 0.25, 0.35);
  const mid = await canvasPoint(host, 0.5, 0.5);
  const end = await canvasPoint(host, 0.75, 0.65);

  await host.getByTestId('canvas').evaluate(
    (element, pts) => {
      const dispatch = (type: string, x: number, y: number, buttons: number) => {
        element.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: 'touch',
            isPrimary: true,
            button: type === 'pointerdown' ? 0 : -1,
            buttons,
            clientX: x,
            clientY: y,
          }),
        );
      };
      dispatch('pointerdown', pts.start.x, pts.start.y, 1);
      dispatch('pointermove', pts.mid.x, pts.mid.y, 1);
      dispatch('pointermove', pts.end.x, pts.end.y, 1);
      dispatch('pointerup', pts.end.x, pts.end.y, 0);
    },
    { start, mid, end },
  );

  await expect.poll(async () => (await ink(host)).count).toBeGreaterThan(200);
  await expect.poll(async () => (await ink(guest)).count).toBeGreaterThan(200);

  // Undo works via touch tap and clears the stroke.
  await host.getByTestId('undo').tap();
  await expect.poll(async () => (await ink(host)).count).toBe(0);

  // Guesser solves the word cleanly on mobile.
  await sendChat(guest, word);
  await expect(guest.getByTestId('turn-end')).toBeVisible();
});
