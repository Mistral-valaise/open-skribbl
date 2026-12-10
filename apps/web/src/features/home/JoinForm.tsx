import { cleanNickname, ROOM_PASSWORD_MAX_LENGTH, type Role } from '@kritzel/shared';
import { KeyRound, Lock, LogIn } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { t } from '../../i18n/index.js';
import { loadNickname, saveNickname } from '../../store/identity.js';
import { Button } from '../../ui/Button.js';
import { CenteredPage } from '../../ui/CenteredPage.js';
import { TextField } from '../../ui/Field.js';
import { ICON } from '../../ui/IconButton.js';
import { Wordmark } from '../../ui/Wordmark.js';
import { IdentityCard } from './IdentityCard.js';
import { useStoredAvatar } from './useStoredAvatar.js';

interface JoinFormProps {
  code: string;
  /** Why the previous attempt failed, already translated. */
  error?: { title: string; body: string } | null;
  requiresPassword?: boolean;
  locked?: boolean;
  onJoin: (nickname: string, role: Role, password?: string) => void;
}

/** The form a visitor of `/r/<CODE>` fills in to enter the room (spec 001, AC-001-16, spec 014). */
export function JoinForm({
  code,
  error,
  requiresPassword = false,
  locked = false,
  onJoin,
}: JoinFormProps) {
  const [avatar, setAvatar] = useStoredAvatar();
  const [nickname, setNickname] = useState(loadNickname);
  const [showNicknameError, setShowNicknameError] = useState(false);
  const [spectator, setSpectator] = useState(false);
  const [password, setPassword] = useState('');

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = cleanNickname(nickname);
    if (!cleaned) {
      setShowNicknameError(true);
      return;
    }
    saveNickname(cleaned);
    const trimmedPassword = password.trim();
    onJoin(cleaned, spectator ? 'spectator' : 'player', trimmedPassword || undefined);
  };

  return (
    <CenteredPage>
      <header className="flex flex-col items-center gap-6 text-center">
        <Link href="/" className="rounded-sm">
          <Wordmark size="sm" />
          <span className="sr-only">{t('room.backHome')}</span>
        </Link>
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-title text-fg">{t('join.title')}</h1>
          <p className="font-mono text-label tracking-[0.2em] text-fg-secondary">
            {t('join.room', { code })}
          </p>
        </div>
      </header>

      {error ? (
        <div role="alert" className="rounded-md border border-danger/40 bg-danger/10 px-4 py-3">
          <p className="text-label text-fg">{error.title}</p>
          <p className="text-caption text-fg-secondary">{error.body}</p>
        </div>
      ) : locked ? (
        <div
          role="status"
          data-testid="join-locked-notice"
          className="flex items-start gap-2.5 rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-caption text-fg-secondary"
        >
          <Lock size={16} strokeWidth={1.75} aria-hidden className="mt-0.5 shrink-0 text-warning" />
          <span>{t('join.lockedNotice')}</span>
        </div>
      ) : null}

      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
        <IdentityCard
          avatar={avatar}
          onAvatarChange={setAvatar}
          nickname={nickname}
          onNicknameChange={setNickname}
          showError={showNicknameError}
          autoFocus={!requiresPassword}
        />
        {requiresPassword ? (
          <div className="rounded-lg border border-line bg-surface-raised p-4">
            <TextField
              label={t('join.password')}
              type="password"
              name="roomPassword"
              autoComplete="off"
              maxLength={ROOM_PASSWORD_MAX_LENGTH}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={t('join.passwordPlaceholder')}
              data-testid="join-password"
              autoFocus={Boolean(cleanNickname(nickname))}
            />
            <p className="mt-1.5 flex items-center gap-1.5 text-caption text-fg-muted">
              <KeyRound size={14} strokeWidth={1.75} aria-hidden />
              {t('join.passwordHint')}
            </p>
          </div>
        ) : null}
        <label className="flex cursor-pointer items-start gap-3 rounded-md px-1 py-1">
          <input
            type="checkbox"
            data-testid="join-spectator"
            checked={spectator}
            onChange={(event) => setSpectator(event.target.checked)}
            className="mt-0.5 size-5 shrink-0 accent-accent"
          />
          <span className="flex flex-col">
            <span className="text-label text-fg">{t('join.spectator')}</span>
            <span className="text-caption text-fg-secondary">{t('join.spectatorHint')}</span>
          </span>
        </label>
        <Button
          type="submit"
          variant="primary"
          size="lg"
          block
          icon={<LogIn {...ICON} />}
          data-testid="join-room"
        >
          {t('join.submit')}
        </Button>
      </form>
    </CenteredPage>
  );
}
