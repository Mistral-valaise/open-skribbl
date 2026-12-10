import { useEffect, useState } from 'react';
import { remainingMs } from '../../connection/clock.js';
import { useRoomStore } from '../../store/roomStore.js';

const TICK_MS = 200;

/** Milliseconds left in the current phase on the server's clock, ticking locally (or frozen when paused). */
export function useRemaining(): number {
  const paused = useRoomStore((state) => state.view?.paused ?? false);
  const pauseRemainingMs = useRoomStore((state) => state.view?.pauseRemainingMs ?? null);
  const phaseEndsAt = useRoomStore((state) => state.view?.phaseEndsAt ?? null);
  const clockOffset = useRoomStore((state) => state.clockOffset);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (paused || phaseEndsAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [paused, phaseEndsAt, clockOffset]);

  if (paused) return pauseRemainingMs ?? 0;
  return remainingMs(phaseEndsAt, clockOffset, now);
}
