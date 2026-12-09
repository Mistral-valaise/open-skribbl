import type { Team } from '@kritzel/shared';
import { Flame, Shield } from 'lucide-react';
import { t } from '../i18n/index.js';
import { cx } from './cx.js';

interface TeamBadgeProps {
  team: Team;
  className?: string;
}

/**
 * Accessible Team A / Team B badge using design tokens + distinct icons + text
 * label (never color alone; spec 013, AC-013-18).
 */
export function TeamBadge({ team, className }: TeamBadgeProps) {
  const isA = team === 'a';
  const Icon = isA ? Shield : Flame;
  return (
    <span
      data-testid={`team-badge-${team}`}
      className={cx(
        'inline-flex items-center gap-1 rounded-full border bg-surface-overlay px-2 py-0.5 text-caption font-medium',
        isA ? 'border-info/50 text-info' : 'border-warning/50 text-warning',
        className,
      )}
    >
      <Icon size={12} strokeWidth={2} aria-hidden />
      {t(isA ? 'team.a' : 'team.b')}
    </span>
  );
}
