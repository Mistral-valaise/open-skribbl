import type { RoomView } from '@kritzel/shared';
import { Lock, LockOpen, Pause, Play, RotateCcw, SkipForward } from 'lucide-react';
import { useEffect, useState } from 'react';
import { t } from '../../i18n/index.js';
import { send } from '../../store/session.js';
import { Button } from '../../ui/Button.js';
import { cx } from '../../ui/cx.js';
import { useVisibleViewport } from '../../ui/useVisibleViewport.js';
import { Chat } from './Chat.js';
import { Scoreboard } from './Scoreboard.js';
import { Stage } from './Stage.js';
import { TopBar } from './TopBar.js';
import { useTurnCues } from './useTurnCues.js';

interface GameScreenProps {
  view: RoomView;
  onLeave: () => void;
}

function HostControlsBar({ view }: { view: RoomView }) {
  const inTurn = view.phase === 'choosing' || view.phase === 'drawing';
  return (
    <div
      role="toolbar"
      aria-label={t('host.controls')}
      data-testid="host-controls"
      className="flex shrink-0 flex-wrap items-center justify-center gap-1.5 border-b border-line bg-surface-overlay/60 px-3 py-1.5 typing:hidden"
    >
      <Button
        variant={view.paused ? 'primary' : 'ghost'}
        icon={
          view.paused ? (
            <Play size={15} strokeWidth={1.75} aria-hidden />
          ) : (
            <Pause size={15} strokeWidth={1.75} aria-hidden />
          )
        }
        data-testid={view.paused ? 'host-resume' : 'host-pause'}
        onClick={() => send({ type: view.paused ? 'game.resume' : 'game.pause' })}
      >
        {view.paused ? t('host.resume') : t('host.pause')}
      </Button>
      <Button
        variant="ghost"
        disabled={!inTurn}
        icon={<SkipForward size={15} strokeWidth={1.75} aria-hidden />}
        data-testid="host-skip-turn"
        onClick={() => send({ type: 'turn.skip' })}
      >
        {t('host.skipTurn')}
      </Button>
      <Button
        variant="ghost"
        icon={
          view.locked ? (
            <Lock size={15} strokeWidth={1.75} aria-hidden />
          ) : (
            <LockOpen size={15} strokeWidth={1.75} aria-hidden />
          )
        }
        data-testid="host-lock-toggle"
        onClick={() => send({ type: 'room.lock', locked: !view.locked })}
      >
        {view.locked ? t('host.unlockRoom') : t('host.lockRoom')}
      </Button>
      <Button
        variant="ghost"
        icon={<RotateCcw size={15} strokeWidth={1.75} aria-hidden />}
        data-testid="host-return-lobby"
        onClick={() => send({ type: 'game.returnToLobby' })}
      >
        {t('host.returnToLobby')}
      </Button>
    </div>
  );
}

/**
 * The game screen at its three breakpoints (DESIGN §9). The screen never
 * needs page scrolling to play: canvas and chat are visible together.
 * - Phone: top bar, canvas, toolbar, scoreboard strip, chat filling the rest.
 *   While the on-screen keyboard is open: one bar, the canvas, the latest
 *   chat line and the input, fitted to the visible height (spec 011).
 * - From 640 px: canvas across, scoreboard and chat side by side below.
 * - From 1280 px: scoreboard, canvas and chat in three columns.
 */
export function GameScreen({ view, onLeave }: GameScreenProps) {
  useTurnCues(view);
  const viewport = useVisibleViewport();
  const [focusMode, setFocusMode] = useState(false);

  // Escape exits distraction-free focus canvas mode (spec 013, AC-013-09).
  useEffect(() => {
    if (!focusMode) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setFocusMode(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [focusMode]);

  const me = view.participants.find((entry) => entry.id === view.you.id);
  // What this participant is in the current turn, for styling hooks and tests.
  const presence =
    view.you.role === 'spectator'
      ? 'spectator'
      : me?.waiting
        ? 'waiting'
        : view.drawerId === view.you.id
          ? 'drawer'
          : 'guesser';
  const isHost = view.hostId === view.you.id;
  return (
    <div
      data-testid="game"
      data-phase={view.phase}
      data-paused={view.paused ? 'true' : 'false'}
      data-focus-mode={focusMode ? 'true' : 'false'}
      data-presence={presence}
      data-viewport={viewport.typing ? 'typing' : 'full'}
      style={viewport.style}
      className="play-screen flex flex-col overflow-y-auto xl:overflow-hidden"
    >
      <TopBar view={view} onLeave={onLeave} compact={viewport.typing} />
      {isHost && !focusMode ? <HostControlsBar view={view} /> : null}
      <main
        id="main-content"
        tabIndex={-1}
        className={cx(
          'flex min-h-0 flex-1 flex-col gap-2 pb-2 typing:gap-1 typing:pb-1',
          focusMode
            ? 'items-center justify-center sm:p-4'
            : 'sm:grid sm:grid-cols-2 sm:grid-rows-[auto_minmax(13rem,1fr)] sm:gap-4 sm:p-4 xl:grid-cols-[15rem_minmax(0,1fr)_20rem] xl:grid-rows-[minmax(0,1fr)]',
        )}
      >
        <h1 className="sr-only">{t('app.name')}</h1>
        <Stage
          view={view}
          focusMode={focusMode}
          onToggleFocusMode={() => setFocusMode((current) => !current)}
          className={
            focusMode
              ? 'w-full max-w-5xl'
              : 'sm:col-span-2 xl:col-span-1 xl:col-start-2 xl:row-start-1'
          }
        />
        {focusMode ? null : (
          <>
            <Scoreboard view={view} className="typing:hidden xl:col-start-1 xl:row-start-1" />
            <Chat
              view={view}
              className="mx-2 min-h-44 flex-1 typing:mx-1 typing:min-h-0 typing:flex-none sm:mx-0 sm:min-h-0 xl:col-start-3 xl:row-start-1"
            />
          </>
        )}
      </main>
    </div>
  );
}
