import type { Settings } from '@kritzel/shared';
import { Check, Clock, Copy, Share2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { QrCode } from '../../components/QrCode.js';
import { t } from '../../i18n/index.js';
import { showToast } from '../../store/toastStore.js';
import { Button } from '../../ui/Button.js';
import { ICON } from '../../ui/IconButton.js';
import { Panel } from '../../ui/Panel.js';
import { estimateGameMinutes } from './estimateDuration.js';
import { inviteLink } from './inviteLink.js';

const COPIED_MS = 2000;

interface InviteCardProps {
  code: string;
  settings?: Pick<Settings, 'rounds' | 'drawTime'>;
  playerCount?: number;
}

/** Room code, invite link, local SVG QR code, share button and estimated duration (AC-001-15, AC-013-12). */
export function InviteCard({ code, settings, playerCount = 2 }: InviteCardProps) {
  const link = inviteLink(window.location.origin, code);
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const estimatedMinutes = settings ? estimateGameMinutes(settings, playerCount) : null;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      showToast('lobby.copyFailed');
    }
  };

  const share = async () => {
    if (!canShare) return;
    try {
      await navigator.share({
        title: t('app.name'),
        text: t('lobby.shareText', { code }),
        url: link,
      });
    } catch {
      // User cancelled share sheet or browser declined.
    }
  };

  return (
    <Panel className="flex flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-col gap-1">
            <span className="text-caption text-fg-muted uppercase">{t('lobby.roomCode')}</span>
            <span
              data-testid="room-code"
              className="font-mono text-title tracking-[0.18em] text-fg select-all"
            >
              {code}
            </span>
          </div>
          <p className="text-label font-normal text-fg-secondary">{t('lobby.inviteHint')}</p>
          {estimatedMinutes !== null ? (
            <p
              data-testid="estimated-duration"
              className="flex items-center gap-1.5 text-caption text-fg-muted"
            >
              <Clock size={14} strokeWidth={1.75} aria-hidden />
              {t('lobby.estimatedDuration', { minutes: estimatedMinutes })}
            </p>
          ) : null}
        </div>
        <QrCode value={link} label={t('lobby.qrLabel', { code })} size={108} />
      </div>
      <div className="flex flex-col gap-3 sm:flex-row">
        <input
          data-testid="invite-link"
          aria-label={t('lobby.inviteLink')}
          readOnly
          value={link}
          onFocus={(event) => event.target.select()}
          className="min-h-11 min-w-0 flex-1 rounded-sm border border-line bg-surface-overlay px-3 font-mono text-label font-normal text-fg-secondary"
        />
        <div className="flex gap-2">
          <Button
            variant="primary"
            className="min-h-11 flex-1 sm:min-w-36 sm:flex-none"
            icon={copied ? <Check {...ICON} /> : <Copy {...ICON} />}
            onClick={copy}
            data-testid="copy-link"
          >
            {copied ? t('lobby.copied') : t('lobby.copyLink')}
          </Button>
          {canShare ? (
            <Button
              variant="secondary"
              className="min-h-11"
              icon={<Share2 {...ICON} />}
              onClick={share}
              data-testid="share-link"
            >
              {t('lobby.shareLink')}
            </Button>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}
