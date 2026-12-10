import { describe, expect, it } from 'vitest';
import { estimateGameMinutes } from './estimateDuration.js';

describe('estimateGameMinutes', () => {
  it('AC-013-12: estimates whole minutes from rounds, drawTime, and player count', () => {
    const quick = estimateGameMinutes({ rounds: 2, drawTime: 60 }, 3);
    const longer = estimateGameMinutes({ rounds: 5, drawTime: 90 }, 6);
    expect(quick).toBeGreaterThanOrEqual(1);
    expect(longer).toBeGreaterThan(quick);

    // Clamps below minimum players to MIN_PLAYERS_TO_START (2).
    expect(estimateGameMinutes({ rounds: 3, drawTime: 80 }, 0)).toBe(
      estimateGameMinutes({ rounds: 3, drawTime: 80 }, 2),
    );
    expect(estimateGameMinutes({ rounds: 1, drawTime: 15 }, 1)).toBeGreaterThanOrEqual(1);
  });
});
