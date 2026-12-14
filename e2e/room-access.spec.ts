import { expect, test } from '@playwright/test';
import { chooseFirstWord, createRoom, newParticipant, sendChat } from './helpers.js';

test('AC-013-03, AC-013-06, AC-014-15, AC-014-16, AC-014-17: private room access survives reload and pause', async ({
  browser,
}) => {
  const host = await newParticipant(browser, { locale: 'en-US' });
  const guest = await newParticipant(browser, { locale: 'en-US' });
  const visitor = await newParticipant(browser, { locale: 'en-US' });
  const password = 'browser-only-room-passphrase';
  const code = await createRoom(host, 'Mara');

  await host.getByTestId('room-password-input').fill(password);
  await host.getByTestId('room-password-set').click();
  await expect(host.getByTestId('room-password-clear')).toBeVisible();

  await guest.goto(`/r/${code}`);
  await guest.getByTestId('nickname-input').fill('Noa');
  await guest.getByTestId('join-password').fill('incorrect');
  await guest.getByTestId('join-room').click();
  await expect(guest.getByRole('alert')).toBeVisible();
  await expect(guest.getByTestId('lobby')).toHaveCount(0);
  await guest.getByTestId('join-password').fill(password);
  await guest.getByTestId('join-room').click();
  await expect(guest.getByTestId('lobby')).toBeVisible();

  await host.getByTestId('room-lock-toggle').click();
  await expect(host.getByTestId('room-lock-toggle')).toBeChecked();
  await expect(guest.getByTestId('room-lock-status')).toBeVisible();
  // The token resumes the same seat without the password, despite the lock.
  await guest.reload();
  await expect(guest.getByTestId('lobby')).toBeVisible();
  await expect(host.getByTestId('player-row')).toHaveCount(2);

  await visitor.goto(`/r/${code}`);
  await expect(visitor.getByTestId('join-locked-notice')).toBeVisible();
  await visitor.getByTestId('nickname-input').fill('Wim');
  await visitor.getByTestId('join-spectator').check();
  await visitor.getByTestId('join-password').fill(password);
  await visitor.getByTestId('join-room').click();
  await expect(visitor.getByRole('alert')).toBeVisible();
  await expect(visitor.getByTestId('lobby')).toHaveCount(0);
  await expect(host.getByTestId('player-row')).toHaveCount(2);

  await host.getByTestId('start-game').click();
  const word = await chooseFirstWord(host);
  await host.getByTestId('host-pause').click();
  await expect(guest.getByTestId('paused-overlay')).toBeVisible();
  await guest.reload();
  await expect(guest.getByTestId('paused-overlay')).toBeVisible();
  await expect(guest.getByTestId('word-display')).toHaveCount(0);
  await host.getByTestId('host-resume').click();
  await expect(guest.getByTestId('paused-overlay')).toHaveCount(0);
  await sendChat(guest, word);
  await expect(guest.getByTestId('turn-end')).toBeVisible();
  await host.getByTestId('host-return-lobby').click();
  await expect(guest.getByTestId('lobby')).toBeVisible();
  await expect(host.getByTestId('room-lock-toggle')).toBeChecked();
  await expect(host.getByTestId('room-password-clear')).toBeVisible();

  for (const page of [host, guest, visitor]) {
    expect(page.url()).not.toContain(password);
    expect(
      await page.evaluate(
        (secret) =>
          [...Object.values(localStorage), ...Object.values(sessionStorage)].some((value) =>
            value.includes(secret),
          ),
        password,
      ),
    ).toBe(false);
  }
});
