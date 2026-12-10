import { CircleHelp, Moon, Sun, Volume2, VolumeX } from 'lucide-react';
import { setMuted, setVolume, useSoundStore } from '../audio/index.js';
import { t } from '../i18n/index.js';
import { otherTheme, setTheme, useThemeStore } from '../theme/theme.js';
import { cx } from './cx.js';
import { IconButton, ICON } from './IconButton.js';
import { LanguageSwitch } from './LanguageSwitch.js';
import { MeasurementsControl } from './MeasurementsControl.js';
import { openShortcutsModal } from './ShortcutsModal.js';

/** Switches between the dark and the light theme; its name says where it leads (spec 011). */
export function ThemeToggle() {
  const theme = useThemeStore((state) => state.theme);
  const target = otherTheme(theme);
  return (
    <IconButton
      data-testid="theme-toggle"
      data-theme-target={target}
      label={t(target === 'light' ? 'theme.toLight' : 'theme.toDark')}
      icon={target === 'light' ? <Sun {...ICON} /> : <Moon {...ICON} />}
      onClick={() => setTheme(target)}
    />
  );
}

/** Mute switch paired with an accessible master volume slider (spec 011, spec 013 AC-013-10). */
export function MuteToggle() {
  const muted = useSoundStore((state) => state.muted);
  const volume = useSoundStore((state) => state.volume);
  const effectivePercent = muted ? 0 : Math.round(volume * 100);
  return (
    <div className="flex shrink-0 items-center gap-1">
      <IconButton
        data-testid="mute-toggle"
        label={t('sound.mute')}
        icon={muted || volume <= 0 ? <VolumeX {...ICON} /> : <Volume2 {...ICON} />}
        pressed={muted}
        onClick={() => setMuted(!muted)}
      />
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={effectivePercent}
        aria-label={t('sound.volume')}
        data-testid="volume-slider"
        onChange={(event) => setVolume(Number(event.target.value) / 100)}
        className="hidden h-2 w-16 cursor-pointer accent-accent sm:block"
      />
    </div>
  );
}

/** Discoverable button to open the keyboard shortcuts dialog (spec 013, AC-013-10). */
export function ShortcutsButton() {
  return (
    <IconButton
      data-testid="shortcuts-help-button"
      label={t('shortcuts.open')}
      icon={<CircleHelp {...ICON} />}
      onClick={openShortcutsModal}
    />
  );
}

/**
 * Language, theme, sound and shortcuts help: the controls every screen offers.
 * Where the server offers browser measurements, their control joins them (spec 015).
 */
export function ShellControls({ className }: { className?: string }) {
  return (
    <div className={cx('flex flex-wrap items-center gap-1', className)}>
      <LanguageSwitch className="mr-1" />
      <ThemeToggle />
      <MuteToggle />
      <ShortcutsButton />
      <MeasurementsControl />
    </div>
  );
}
