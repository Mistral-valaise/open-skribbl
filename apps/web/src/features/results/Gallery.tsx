import type { DrawItem, GalleryEntry, RankingEntry } from '@kritzel/shared';
import { Download, Heart, Pause, Play, RotateCcw, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DrawingThumbnail } from '../../canvas/DrawingThumbnail.js';
import { exportFileName } from '../../canvas/exportName.js';
import { exportPng, saveBlob } from '../../canvas/renderDrawing.js';
import { BUFFER_HEIGHT, BUFFER_WIDTH, DrawingRenderer } from '../../canvas/renderer.js';
import { sliceItemsForProgress } from '../../canvas/replayItems.js';
import { t } from '../../i18n/index.js';
import { useRoomStore } from '../../store/roomStore.js';
import { send } from '../../store/session.js';
import { showToast } from '../../store/toastStore.js';
import { Avatar } from '../../ui/Avatar.js';
import { Button } from '../../ui/Button.js';
import { cx } from '../../ui/cx.js';
import { IconButton, ICON } from '../../ui/IconButton.js';
import { Spinner } from '../../ui/Spinner.js';
import { useFocusTrap } from '../../ui/useFocusTrap.js';

const COUNT = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;
const REPLAY_DURATION_MS = 3500;

interface LightboxProps {
  entry: GalleryEntry;
  items: readonly DrawItem[];
  onClose: () => void;
  onDownload: () => void;
  saving: boolean;
}

/** Lightbox modal with stroke-by-stroke replay via `DrawingRenderer` (spec 013, AC-013-13). */
export function GalleryLightbox({ entry, items, onClose, onDownload, saving }: LightboxProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<DrawingRenderer | null>(null);
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [playing, setPlaying] = useState(!reducedMotion && items.length > 0);
  const [progress, setProgress] = useState(reducedMotion || items.length === 0 ? 1 : 0);

  useFocusTrap(dialogRef, true, { onEscape: onClose });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    rendererRef.current = new DrawingRenderer(canvas);
    rendererRef.current.render(sliceItemsForProgress(items, progress));
  }, [items]);

  useEffect(() => {
    rendererRef.current?.render(sliceItemsForProgress(items, progress));
  }, [items, progress]);

  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.max(0, now - last);
      last = now;
      setProgress((current) => {
        const next = Math.min(1, current + dt / REPLAY_DURATION_MS);
        if (next >= 1) setPlaying(false);
        return next;
      });
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing]);

  const togglePlay = () => {
    if (progress >= 1) {
      setProgress(0);
      setPlaying(true);
    } else {
      setPlaying((current) => !current);
    }
  };

  return (
    <div
      data-testid="gallery-lightbox"
      className="fixed inset-0 z-50 grid animate-fade-in place-items-center bg-scrim p-4 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="lightbox-title"
        tabIndex={-1}
        className="flex w-full max-w-3xl animate-overlay flex-col gap-4 rounded-xl border border-line bg-surface-raised p-4 shadow-lg sm:p-6"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 id="lightbox-title" className="truncate font-display text-heading text-fg">
              {entry.word}
            </h3>
            <p className="text-caption text-fg-secondary">
              {t('results.drawnBy', { name: entry.drawerName })}
            </p>
          </div>
          <IconButton
            data-testid="lightbox-close"
            label={t('results.closeLightbox')}
            icon={<X {...ICON} />}
            onClick={onClose}
          />
        </div>

        <div className="aspect-[4/3] w-full overflow-hidden rounded-lg border border-line bg-paper">
          <canvas
            ref={canvasRef}
            data-testid="gallery-replay-canvas"
            role="img"
            aria-label={t('results.drawingAlt', { word: entry.word, name: entry.drawerName })}
            width={BUFFER_WIDTH}
            height={BUFFER_HEIGHT}
            className="block h-full w-full"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            data-testid="replay-toggle"
            icon={playing ? <Pause {...ICON} /> : <Play {...ICON} />}
            onClick={togglePlay}
          >
            {playing ? t('results.replayPause') : t('results.replayPlay')}
          </Button>
          <IconButton
            data-testid="replay-restart"
            label={t('results.replayRestart')}
            icon={<RotateCcw {...ICON} />}
            onClick={() => {
              setProgress(0);
              setPlaying(true);
            }}
          />
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(progress * 100)}
            aria-label={t('results.replayProgress')}
            data-testid="replay-scrubber"
            onChange={(event) => {
              setPlaying(false);
              setProgress(Number(event.target.value) / 100);
            }}
            className="h-2 min-w-32 flex-1 cursor-pointer accent-accent"
          />
          <Button
            variant="primary"
            icon={<Download {...ICON} />}
            busy={saving}
            onClick={onDownload}
          >
            {t('results.download')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** True once the element has come close to the viewport; it then stays true. */
function useSeen<Element extends HTMLElement>() {
  const ref = useRef<Element>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element || seen) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
      },
      { rootMargin: '300px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);

  return [ref, seen] as const;
}

interface GalleryCardProps {
  entry: GalleryEntry;
  drawer: RankingEntry | undefined;
  favorite: boolean;
}

function GalleryCard({ entry, drawer, favorite }: GalleryCardProps) {
  const avatar = entry.drawerAvatar ?? drawer?.avatar;
  const items = useRoomStore((state) => state.gallery[entry.turnIndex]);
  const connected = useRoomStore((state) => state.status === 'joined');
  const [ref, seen] = useSeen<HTMLLIElement>();
  const [saving, setSaving] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // Drawings are fetched when their card comes into view, and again after a reconnect.
  useEffect(() => {
    if (seen && connected && !items) send({ type: 'gallery.get', turnIndex: entry.turnIndex });
  }, [seen, connected, items, entry.turnIndex]);

  const download = async () => {
    if (!items) return;
    setSaving(true);
    try {
      saveBlob(await exportPng(items), exportFileName(entry.word, entry.drawerName));
    } catch {
      showToast('results.downloadFailed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <li
      ref={ref}
      data-testid="gallery-item"
      data-turn-index={entry.turnIndex}
      data-favorite={favorite}
      data-loaded={items !== undefined}
      className={cx(
        'flex flex-col overflow-hidden rounded-lg border bg-surface-raised shadow-sm',
        favorite ? 'border-warning' : 'border-line',
      )}
    >
      <div className="relative aspect-[4/3] bg-paper">
        {items ? (
          <button
            type="button"
            data-testid="gallery-inspect"
            aria-label={t('results.inspectLabel', { word: entry.word })}
            onClick={() => setLightboxOpen(true)}
            className="block size-full cursor-pointer text-left"
          >
            <DrawingThumbnail
              items={items}
              testId="gallery-drawing"
              className="w-full"
              label={t('results.drawingAlt', { word: entry.word, name: entry.drawerName })}
            />
          </button>
        ) : (
          <div
            role="status"
            aria-label={t('results.drawingLoading')}
            className="absolute inset-0 grid place-items-center text-ink/60"
          >
            <Spinner />
          </div>
        )}
        {favorite ? (
          <span
            data-testid="gallery-favorite"
            className="absolute top-2 left-2 flex items-center gap-1.5 rounded-full border border-warning bg-surface-raised px-2.5 py-1 text-caption text-warning shadow-sm"
          >
            <Heart size={14} strokeWidth={2} aria-hidden />
            {t('results.favorite')}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 border-t border-line p-3 sm:p-4">
        <div className="flex items-start justify-between gap-3">
          <span data-testid="gallery-word" className="min-w-0 text-subheading break-words text-fg">
            {entry.word}
          </span>
          <span
            data-testid="gallery-likes"
            data-up={entry.likesUp}
            data-down={entry.likesDown}
            className="flex shrink-0 items-center gap-3 pt-1 font-mono text-label text-fg-secondary tabular-nums"
          >
            <span
              className="flex items-center gap-1"
              title={t('like.upCount', { count: entry.likesUp })}
            >
              <ThumbsUp {...COUNT} />
              <span aria-hidden>{entry.likesUp}</span>
              <span className="sr-only">{t('like.upCount', { count: entry.likesUp })}</span>
            </span>
            <span
              className="flex items-center gap-1"
              title={t('like.downCount', { count: entry.likesDown })}
            >
              <ThumbsDown {...COUNT} />
              <span aria-hidden>{entry.likesDown}</span>
              <span className="sr-only">{t('like.downCount', { count: entry.likesDown })}</span>
            </span>
          </span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2 text-label font-normal text-fg-secondary">
            {avatar ? <Avatar avatar={avatar} name={entry.drawerName} size={28} /> : null}
            <span data-testid="gallery-drawer" className="truncate">
              {t('results.drawnBy', { name: entry.drawerName })}
            </span>
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              data-testid="gallery-replay"
              aria-label={t('results.replayLabel', { word: entry.word })}
              icon={<Play {...ICON} />}
              disabled={!items}
              onClick={() => setLightboxOpen(true)}
            >
              {t('results.replay')}
            </Button>
            <Button
              data-testid="gallery-download"
              aria-label={t('results.downloadLabel', { word: entry.word })}
              icon={<Download {...ICON} />}
              disabled={!items}
              busy={saving}
              onClick={download}
            >
              {t('results.download')}
            </Button>
          </div>
        </div>
        <p className="text-caption text-fg-muted">
          {t('results.round', { round: entry.round })}
          {' · '}
          {t('results.guessedBy', { guessed: entry.guessedCount, guessers: entry.guesserCount })}
        </p>
      </div>
      {lightboxOpen && items ? (
        <GalleryLightbox
          entry={entry}
          items={items}
          onClose={() => setLightboxOpen(false)}
          onDownload={download}
          saving={saving}
        />
      ) : null}
    </li>
  );
}

interface GalleryProps {
  entries: readonly GalleryEntry[];
  favorite: number | null;
  ranking: readonly RankingEntry[];
}

/** Every drawing of the game with its word, drawer and likes (spec 008). */
export function Gallery({ entries, favorite, ranking }: GalleryProps) {
  if (entries.length === 0) {
    return <p className="text-center text-label text-fg-secondary">{t('results.galleryEmpty')}</p>;
  }
  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {entries.map((entry) => (
        <GalleryCard
          key={entry.turnIndex}
          entry={entry}
          drawer={ranking.find((player) => player.id === entry.drawerId)}
          favorite={entry.turnIndex === favorite}
        />
      ))}
    </ul>
  );
}
