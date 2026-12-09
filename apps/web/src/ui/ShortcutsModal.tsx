import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { isTypingTarget } from '../canvas/drawActions.js';
import { t } from '../i18n/index.js';
import { IconButton, ICON } from './IconButton.js';
import { useFocusTrap } from './useFocusTrap.js';

export const useShortcutsModalStore = create<{ open: boolean }>(() => ({ open: false }));

export function openShortcutsModal(): void {
  useShortcutsModalStore.setState({ open: true });
}

export function closeShortcutsModal(): void {
  useShortcutsModalStore.setState({ open: false });
}

const SHORTCUT_ROWS = [
  { keys: 'B', labelKey: 'shortcuts.brush' },
  { keys: 'E', labelKey: 'shortcuts.eraser' },
  { keys: 'F', labelKey: 'shortcuts.fill' },
  { keys: '1 – 5', labelKey: 'shortcuts.sizes' },
  { keys: 'Shift + Drag', labelKey: 'shortcuts.straightLine' },
  { keys: 'Ctrl / ⌘ + Z', labelKey: 'shortcuts.undo' },
  { keys: 'Ctrl / ⌘ + Shift + Z', labelKey: 'shortcuts.redo' },
  { keys: 'Esc', labelKey: 'shortcuts.exitFocus' },
  { keys: '?', labelKey: 'shortcuts.help' },
] as const;

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true, { onEscape: onClose });

  return (
    <div
      data-testid="shortcuts-modal"
      className="fixed inset-0 z-50 grid animate-fade-in place-items-center bg-scrim p-4 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-modal-title"
        tabIndex={-1}
        className="flex w-full max-w-md animate-overlay flex-col gap-4 rounded-xl border border-line bg-surface-raised p-5 shadow-lg"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="shortcuts-modal-title" className="font-display text-subheading text-fg">
            {t('shortcuts.title')}
          </h2>
          <IconButton
            data-testid="shortcuts-close"
            label={t('shortcuts.close')}
            icon={<X {...ICON} />}
            onClick={onClose}
          />
        </div>
        <dl className="flex flex-col divide-y divide-line">
          {SHORTCUT_ROWS.map((row) => (
            <div key={row.labelKey} className="flex items-center justify-between gap-4 py-2">
              <dt className="text-label font-normal text-fg-secondary">{t(row.labelKey)}</dt>
              <dd className="shrink-0">
                <kbd className="rounded-sm border border-line bg-surface-overlay px-2 py-0.5 font-mono text-caption text-fg">
                  {row.keys}
                </kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/**
 * Discoverable keyboard-shortcut help modal, opened with `?` or the shell help
 * button (spec 013, AC-013-10).
 */
export function ShortcutsModal() {
  const open = useShortcutsModalStore((state) => state.open);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== '?') return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      useShortcutsModalStore.setState((state) => ({ open: !state.open }));
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  if (!open) return null;
  return <ShortcutsDialog onClose={closeShortcutsModal} />;
}
