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
  const host = await newParticipant(browser, {
    viewport: { width: 412, height: 915 },
    hasTouch: true,
    isMobile: true,
  });
  const guest = await newParticipant(browser, {
    viewport: { width: 412, height: 915 },
    hasTouch: true,
    isMobile: true,
  });

  const code = await createRoom(host, 'Mara');
  await expect(host.getByTestId('invite-qr')).toBeVisible();
  await joinRoom(guest, code, 'Noa');
  await setSetting(host, 'rounds', '1');
  await host.getByTestId('start-game').click();

  await expect(host.getByTestId('game')).toBeVisible();
  const word = await chooseFirstWord(host);
  await expect(host.getByTestId('toolbar')).toBeVisible();

  // Coarse-pointer color swatches meet >=44 px touch targets on mobile.
  const firstSwatch = host.locator('[data-testid^="color-"]').first();
  const swatchBox = await firstSwatch.boundingBox();
  expect(swatchBox).not.toBeNull();
  expect(swatchBox!.width).toBeGreaterThanOrEqual(44);
  expect(swatchBox!.height).toBeGreaterThanOrEqual(44);

  // Select red swatch (#E5383B) via tap and draw via real touch events on the canvas.
  await host.getByTestId('color-E5383B').tap();
  await host.getByTestId('canvas').scrollIntoViewIfNeeded();
  const from = await canvasPoint(host, 0.25, 0.35);
  const to = await canvasPoint(host, 0.75, 0.65);
  const session = await host.context().newCDPSession(host);
  const touch = (type: string, point?: { x: number; y: number }) =>
    session.send('Input.dispatchTouchEvent', {
      type: type as 'touchStart',
      touchPoints: point ? [{ id: 1, x: Math.round(point.x), y: Math.round(point.y) }] : [],
    });
  await touch('touchStart', from);
  for (let step = 1; step <= 8; step += 1) {
    await touch('touchMove', {
      x: from.x + ((to.x - from.x) * step) / 8,
      y: from.y + ((to.y - from.y) * step) / 8,
    });
  }
  await touch('touchEnd');
  await session.detach();

  await expect.poll(async () => (await ink(host)).count).toBeGreaterThan(200);
  await expect.poll(async () => (await ink(guest)).count).toBeGreaterThan(200);

  // Undo clears the stroke cleanly on mobile.
  const undoButton = host.getByTestId('undo');
  await expect(undoButton).toBeEnabled();
  await undoButton.scrollIntoViewIfNeeded();
  await undoButton.click();
  await expect(host.getByTestId('redo')).toBeEnabled();
  await expect.poll(async () => (await ink(host)).count).toBe(0);

  // Guesser solves the word cleanly on mobile.
  await sendChat(guest, word);
  await expect(guest.getByTestId('turn-end')).toBeVisible();
});
