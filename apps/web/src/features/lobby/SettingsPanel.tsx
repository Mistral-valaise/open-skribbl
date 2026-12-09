import {
  CUSTOM_WORDS_ONLY_MIN,
  GAME_PRESETS,
  LANGUAGES,
  ROOM_PASSWORD_MAX_LENGTH,
  type GamePresetId,
  type RoomView,
  type Settings,
} from '@kritzel/shared';
import {
  BookmarkPlus,
  KeyRound,
  ListPlus,
  Lock,
  LockOpen,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { t } from '../../i18n/index.js';
import { send } from '../../store/session.js';
import { Button } from '../../ui/Button.js';
import { cx } from '../../ui/cx.js';
import { SelectField, TextField } from '../../ui/Field.js';
import { IconButton } from '../../ui/IconButton.js';
import { Panel } from '../../ui/Panel.js';
import { CustomWordsField } from './CustomWordsField.js';
import {
  deleteHostPreset,
  loadHostPresets,
  saveHostPreset,
  type HostPreset,
} from './localPacks.js';
import { SETTING_VALUES } from './settingValues.js';

type NumericSetting = 'rounds' | 'drawTime' | 'wordChoices' | 'hints' | 'maxPlayers';

/** How long a changed control keeps its new value while the server has not confirmed it. */
const PENDING_MS = 1500;

/** The settings with a single value each; custom words have their own field. */
type ScalarSettings = Omit<Settings, 'customWords'>;

/**
 * Settings as the host's controls show them: a change is visible at once and
 * sent to the server, whose next snapshot confirms it. A change the server
 * does not confirm in time (it was rejected) falls back to the server's value.
 */
function usePendingSettings(settings: Settings) {
  const [pending, setPending] = useState<Partial<ScalarSettings>>({});

  // A confirmed value is no longer pending.
  useEffect(() => {
    setPending((current) => {
      const open = Object.entries(current).filter(
        ([name, value]) => settings[name as keyof ScalarSettings] !== value,
      );
      return open.length === Object.keys(current).length
        ? current
        : (Object.fromEntries(open) as Partial<ScalarSettings>);
    });
  }, [settings]);

  useEffect(() => {
    if (Object.keys(pending).length === 0) return;
    const timer = window.setTimeout(() => setPending({}), PENDING_MS);
    return () => window.clearTimeout(timer);
  }, [pending]);

  const update = (patch: Partial<ScalarSettings>) => {
    setPending((current) => ({ ...current, ...patch }));
    send({ type: 'settings.update', settings: patch });
  };
  return { shown: { ...settings, ...pending }, update };
}

interface SettingsPanelProps {
  view: RoomView;
  editable: boolean;
}

function activePresetOf(settings: Settings, customOpen: boolean): GamePresetId {
  if (settings.mode === 'team') return 'team';
  if (customOpen) return 'custom';
  const q = GAME_PRESETS.quick;
  if (
    settings.rounds === q.rounds &&
    settings.drawTime === q.drawTime &&
    settings.wordChoices === q.wordChoices
  ) {
    return 'quick';
  }
  const c = GAME_PRESETS.classic;
  if (
    settings.rounds === c.rounds &&
    settings.drawTime === c.drawTime &&
    settings.wordChoices === c.wordChoices &&
    settings.hints === c.hints &&
    settings.difficulty === c.difficulty &&
    !settings.customWordsOnly
  ) {
    return 'classic';
  }
  return 'custom';
}

const MODE_BUTTONS: readonly { id: GamePresetId; icon: typeof Sparkles }[] = [
  { id: 'classic', icon: Sparkles },
  { id: 'quick', icon: Zap },
  { id: 'custom', icon: SlidersHorizontal },
  { id: 'team', icon: Users },
];

/** The rules of the next game: editable for the host, read-only for everyone else (spec 001, 013). */
export function SettingsPanel({ view, editable }: SettingsPanelProps) {
  const { shown: settings, update } = usePendingSettings(view.settings);
  const [passwordDraft, setPasswordDraft] = useState('');
  const [customOpen, setCustomOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [savedPresets, setSavedPresets] = useState<HostPreset[]>(() => loadHostPresets());
  const playerCount = view.participants.filter((entry) => entry.role === 'player').length;
  // "Use only custom words" needs enough custom words (spec 006, AC-006-09).
  const onlyAllowed = editable && view.customWordCount >= CUSTOM_WORDS_ONLY_MIN;
  const activePreset = activePresetOf(settings, customOpen);

  const selectPreset = (id: GamePresetId) => {
    if (!editable) return;
    if (id === 'custom') {
      setCustomOpen(true);
      if (settings.mode !== 'classic') update({ mode: 'classic' });
      return;
    }
    setCustomOpen(false);
    update({ ...GAME_PRESETS[id] });
  };

  const handleSavePreset = (event: FormEvent) => {
    event.preventDefault();
    if (!presetName.trim()) return;
    setSavedPresets(
      saveHostPreset(presetName, {
        mode: settings.mode,
        language: settings.language,
        rounds: settings.rounds,
        drawTime: settings.drawTime,
        wordChoices: settings.wordChoices,
        hints: settings.hints,
        difficulty: settings.difficulty,
        maxPlayers: settings.maxPlayers,
        customWordsOnly: settings.customWordsOnly,
      }),
    );
    setPresetName('');
  };

  const handlePasswordSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = passwordDraft.trim();
    if (!trimmed) return;
    send({ type: 'room.password.set', password: trimmed });
    setPasswordDraft('');
  };

  const numeric = (
    name: NumericSetting,
    label: string,
    format: (value: number) => string = String,
    isAllowed: (value: number) => boolean = () => true,
  ) => (
    <SelectField
      label={label}
      data-testid={`setting-${name}`}
      name={name}
      value={settings[name]}
      disabled={!editable}
      onChange={(event: ChangeEvent<HTMLSelectElement>) =>
        update({ [name]: Number(event.target.value) })
      }
    >
      {SETTING_VALUES[name].map((value) => (
        <option key={value} value={value} disabled={!isAllowed(value)}>
          {format(value)}
        </option>
      ))}
    </SelectField>
  );

  return (
    <Panel className="flex flex-col gap-4 p-4 sm:p-6">
      <h2 className="text-subheading text-fg">{t('settings.title')}</h2>

      {/* Game mode & one-click presets (spec 013, AC-013-16, AC-013-17). */}
      <div className="flex flex-col gap-2">
        <span className="text-label text-fg-secondary">{t('mode.label')}</span>
        <div role="group" aria-label={t('mode.label')} className="grid grid-cols-2 gap-1.5">
          {MODE_BUTTONS.map(({ id, icon: Icon }) => {
            const selected = activePreset === id;
            return (
              <button
                key={id}
                type="button"
                data-testid={`preset-${id}`}
                aria-pressed={selected}
                disabled={!editable}
                onClick={() => selectPreset(id)}
                className={cx(
                  'flex min-h-10 items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-caption font-medium transition-colors motion-fast disabled:cursor-default',
                  selected
                    ? 'border-accent bg-accent/15 text-accent-fg'
                    : 'border-line bg-surface-overlay text-fg-secondary hover:bg-surface-hover hover:text-fg disabled:hover:bg-surface-overlay disabled:hover:text-fg-secondary',
                )}
              >
                <Icon size={14} strokeWidth={1.75} aria-hidden />
                <span>{t(`mode.${id}`)}</span>
              </button>
            );
          })}
        </div>
        {activePreset === 'quick' ? (
          <p className="text-caption text-fg-muted">{t('mode.quickHint')}</p>
        ) : null}
      </div>

      {editable && (customOpen || activePreset === 'custom' || savedPresets.length > 0) ? (
        <div
          data-testid="host-presets-section"
          className="flex flex-col gap-2 rounded-md border border-line bg-surface-overlay/50 p-3"
        >
          <span className="text-caption font-medium text-fg-secondary">{t('presets.title')}</span>
          <form onSubmit={handleSavePreset} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={presetName}
              maxLength={40}
              onChange={(event) => setPresetName(event.target.value)}
              placeholder={t('presets.namePlaceholder')}
              aria-label={t('presets.namePlaceholder')}
              data-testid="preset-name-input"
              className="min-h-9 min-w-0 flex-1 rounded-sm border border-line bg-surface-overlay px-2.5 text-caption text-fg"
            />
            <Button
              type="submit"
              variant="secondary"
              disabled={presetName.trim().length === 0}
              icon={<BookmarkPlus size={14} strokeWidth={1.75} aria-hidden />}
              data-testid="preset-save"
            >
              {t('presets.save')}
            </Button>
          </form>
          {savedPresets.length === 0 ? (
            <p className="text-caption text-fg-muted">{t('presets.empty')}</p>
          ) : (
            <ul className="flex flex-wrap gap-1.5" data-testid="saved-presets-list">
              {savedPresets.map((preset) => (
                <li
                  key={preset.id}
                  className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-raised py-0.5 pr-1 pl-2.5 text-caption text-fg"
                >
                  <button
                    type="button"
                    data-testid="preset-apply"
                    onClick={() => {
                      const nextMax = Math.max(playerCount, preset.settings.maxPlayers);
                      const nextCustomOnly =
                        preset.settings.customWordsOnly &&
                        view.customWordCount >= CUSTOM_WORDS_ONLY_MIN;
                      update({
                        ...preset.settings,
                        maxPlayers: nextMax,
                        customWordsOnly: nextCustomOnly,
                      });
                    }}
                    className="cursor-pointer hover:text-accent-fg"
                  >
                    {preset.name}
                  </button>
                  <IconButton
                    data-testid="preset-delete"
                    label={t('presets.delete', { name: preset.name })}
                    icon={<Trash2 size={13} strokeWidth={1.75} aria-hidden />}
                    tone="danger"
                    className="size-6"
                    onClick={() => setSavedPresets(deleteHostPreset(preset.id))}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="flex flex-col gap-3">
        <SelectField
          label={t('settings.language')}
          data-testid="setting-language"
          name="language"
          value={settings.language}
          disabled={!editable}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            const language = LANGUAGES.find((value) => value === event.target.value);
            if (language) update({ language });
          }}
        >
          {LANGUAGES.map((value) => (
            <option key={value} value={value} lang={value}>
              {t(`language.${value}`)}
            </option>
          ))}
        </SelectField>
        {numeric('rounds', t('settings.rounds'))}
        {numeric('drawTime', t('settings.drawTime'), (seconds) =>
          t('settings.drawTimeValue', { seconds }),
        )}
        {numeric('wordChoices', t('settings.wordChoices'))}
        {numeric('hints', t('settings.hints'))}
        <SelectField
          label={t('settings.difficulty')}
          data-testid="setting-difficulty"
          name="difficulty"
          value={settings.difficulty}
          disabled={!editable}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            const difficulty = SETTING_VALUES.difficulty.find(
              (value) => value === event.target.value,
            );
            if (difficulty) update({ difficulty });
          }}
        >
          {SETTING_VALUES.difficulty.map((value) => (
            <option key={value} value={value}>
              {t(`difficulty.${value}`)}
            </option>
          ))}
        </SelectField>
        {/* `maxPlayers` cannot go below the number of seated players. */}
        {numeric('maxPlayers', t('settings.maxPlayers'), String, (value) => value >= playerCount)}
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-4">
        {/* The words themselves reach the host only; everyone else sees how many there are. */}
        {editable ? (
          <CustomWordsField view={view} />
        ) : (
          <p className="flex items-center gap-2 text-label text-fg-secondary">
            <ListPlus size={16} strokeWidth={1.75} aria-hidden />
            <span data-testid="custom-word-count" data-count={view.customWordCount}>
              {t('settings.customWordCount', { count: view.customWordCount })}
            </span>
          </p>
        )}
        <label
          className={
            onlyAllowed ? 'flex cursor-pointer items-start gap-3' : 'flex items-start gap-3'
          }
        >
          <input
            type="checkbox"
            data-testid="setting-customWordsOnly"
            name="customWordsOnly"
            checked={settings.customWordsOnly}
            disabled={!onlyAllowed}
            onChange={(event) => update({ customWordsOnly: event.target.checked })}
            className="mt-0.5 size-5 shrink-0 accent-accent disabled:cursor-not-allowed"
          />
          <span className="flex flex-col">
            <span className={onlyAllowed ? 'text-label text-fg' : 'text-label text-fg-muted'}>
              {t('settings.customWordsOnly')}
            </span>
            {editable && view.customWordCount < CUSTOM_WORDS_ONLY_MIN ? (
              <span className="text-caption text-fg-muted">
                {t('settings.customWordsOnlyHint', { min: CUSTOM_WORDS_ONLY_MIN })}
              </span>
            ) : null}
          </span>
        </label>
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <h3 className="text-label font-semibold text-fg">{t('roomAccess.title')}</h3>
        {editable ? (
          <>
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                data-testid="room-lock-toggle"
                checked={view.locked}
                onChange={(event) => send({ type: 'room.lock', locked: event.target.checked })}
                className="mt-0.5 size-5 shrink-0 accent-accent"
              />
              <span className="flex flex-col">
                <span className="flex items-center gap-1.5 text-label text-fg">
                  {view.locked ? (
                    <Lock size={14} strokeWidth={1.75} aria-hidden />
                  ) : (
                    <LockOpen size={14} strokeWidth={1.75} aria-hidden />
                  )}
                  {t('roomAccess.lock')}
                </span>
                <span className="text-caption text-fg-secondary">{t('roomAccess.lockHint')}</span>
              </span>
            </label>

            <form onSubmit={handlePasswordSubmit} className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-caption text-fg-secondary">
                  <KeyRound size={14} strokeWidth={1.75} aria-hidden />
                  {view.hasPassword ? t('roomAccess.passwordSet') : t('roomAccess.noPassword')}
                </span>
                {view.hasPassword ? (
                  <Button
                    type="button"
                    variant="ghost"
                    data-testid="room-password-clear"
                    onClick={() => send({ type: 'room.password.set', password: null })}
                  >
                    {t('roomAccess.clearPassword')}
                  </Button>
                ) : null}
              </div>
              <div className="flex items-end gap-2">
                <TextField
                  label={t('roomAccess.passwordLabel')}
                  hideLabel
                  type="password"
                  name="hostRoomPassword"
                  autoComplete="new-password"
                  maxLength={ROOM_PASSWORD_MAX_LENGTH}
                  value={passwordDraft}
                  onChange={(event) => setPasswordDraft(event.target.value)}
                  placeholder={t('roomAccess.passwordPlaceholder')}
                  data-testid="room-password-input"
                  className="min-w-0 flex-1"
                />
                <Button
                  type="submit"
                  disabled={passwordDraft.trim().length === 0}
                  data-testid="room-password-set"
                >
                  {t('roomAccess.setPassword')}
                </Button>
              </div>
            </form>
          </>
        ) : (
          <div className="flex flex-wrap gap-2 text-caption text-fg-secondary">
            <span
              data-testid="room-lock-status"
              className="inline-flex items-center gap-1.5 rounded-full bg-surface-overlay px-2.5 py-1"
            >
              {view.locked ? (
                <Lock size={13} strokeWidth={1.75} aria-hidden />
              ) : (
                <LockOpen size={13} strokeWidth={1.75} aria-hidden />
              )}
              {view.locked ? t('roomAccess.lockedStatus') : t('roomAccess.unlockedStatus')}
            </span>
            {view.hasPassword ? (
              <span
                data-testid="room-password-status"
                className="inline-flex items-center gap-1.5 rounded-full bg-surface-overlay px-2.5 py-1"
              >
                <KeyRound size={13} strokeWidth={1.75} aria-hidden />
                {t('roomAccess.passwordSet')}
              </span>
            ) : null}
          </div>
        )}
      </div>

      {editable ? null : (
        <p className="flex items-center gap-2 text-caption text-fg-muted">
          <Lock size={14} strokeWidth={1.75} aria-hidden />
          {t('settings.readOnly')}
        </p>
      )}
    </Panel>
  );
}
