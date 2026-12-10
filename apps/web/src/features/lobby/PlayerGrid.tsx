import { MAX_SPECTATORS, type ParticipantView, type RoomView, type Team } from '@kritzel/shared';
import { ArrowRightLeft, Crown, Eye, Shuffle, Unplug, UserMinus } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { useRoomStore } from '../../store/roomStore.js';
import { send } from '../../store/session.js';
import { Avatar } from '../../ui/Avatar.js';
import { Button } from '../../ui/Button.js';
import { cx } from '../../ui/cx.js';
import { IconButton, ICON } from '../../ui/IconButton.js';
import { Panel } from '../../ui/Panel.js';
import { TeamBadge } from '../../ui/TeamBadge.js';

const TAG = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption';

interface TileProps {
  participant: ParticipantView;
  isHost: boolean;
  isYou: boolean;
  teamMode: boolean;
  canKick: boolean;
  canTransferHost: boolean;
  canSwitchTeam: boolean;
}

function ParticipantTile({
  participant,
  isHost,
  isYou,
  teamMode,
  canKick,
  canTransferHost,
  canSwitchTeam,
}: TileProps) {
  const { id, nickname, avatar, connected, role, team } = participant;
  const otherTeam: Team = team === 'a' ? 'b' : 'a';
  return (
    <li
      data-testid="player-row"
      data-participant-id={id}
      data-connected={connected}
      data-team={team ?? undefined}
      className={cx(
        'relative flex animate-enter flex-col items-center gap-2 rounded-lg border bg-surface-overlay px-3 pt-5 pb-4',
        isYou ? 'border-accent' : 'border-line',
      )}
    >
      <div className={cx('relative', !connected && 'opacity-40')}>
        <Avatar avatar={avatar} name={nickname} size={64} />
        {isHost ? (
          <span
            title={t('lobby.host')}
            className="absolute -top-2 -right-2 grid size-7 place-items-center rounded-full border border-line bg-surface-raised text-warning"
          >
            <Crown size={16} strokeWidth={1.75} aria-hidden />
          </span>
        ) : null}
      </div>
      <span className="max-w-full truncate text-label text-fg">{nickname}</span>
      <div className="flex min-h-5 flex-wrap justify-center gap-1">
        {teamMode && role === 'player' && team ? <TeamBadge team={team} /> : null}
        {isHost ? (
          <span className={cx(TAG, 'bg-warning/15 text-warning')}>{t('lobby.host')}</span>
        ) : null}
        {isYou ? (
          <span className={cx(TAG, 'bg-accent/15 text-accent-fg')}>{t('lobby.you')}</span>
        ) : null}
        {role === 'spectator' ? (
          <span className={cx(TAG, 'bg-surface-hover text-fg-secondary')}>
            <Eye size={12} strokeWidth={1.75} aria-hidden />
            {t('lobby.spectator')}
          </span>
        ) : null}
        {connected ? null : (
          <span className={cx(TAG, 'bg-surface-hover text-fg-secondary')}>
            <Unplug size={12} strokeWidth={1.75} aria-hidden />
            {t('lobby.disconnected')}
          </span>
        )}
      </div>
      {canSwitchTeam ? (
        <Button
          type="button"
          variant="ghost"
          data-testid={isYou ? 'team-switch' : 'team-move'}
          onClick={() =>
            send({
              type: 'player.team.set',
              team: otherTeam,
              ...(isYou ? {} : { playerId: id }),
            })
          }
          className="min-h-8 px-2 text-caption"
        >
          {isYou
            ? t('team.switchTo', { team: t(otherTeam === 'a' ? 'team.a' : 'team.b') })
            : t('team.movePlayer', {
                name: nickname,
                team: t(otherTeam === 'a' ? 'team.a' : 'team.b'),
              })}
        </Button>
      ) : null}
      {canKick ? (
        <IconButton
          data-testid="kick-button"
          label={t('lobby.kick', { name: nickname })}
          icon={<UserMinus {...ICON} />}
          tone="danger"
          className="absolute top-1 left-1"
          onClick={() => send({ type: 'player.kick', playerId: id })}
        />
      ) : null}
      {canTransferHost ? (
        <IconButton
          data-testid="transfer-host-button"
          label={t('lobby.transferHost', { name: nickname })}
          icon={<Crown {...ICON} />}
          className="absolute top-1 right-1"
          onClick={() => send({ type: 'host.transfer', playerId: id })}
        />
      ) : null}
    </li>
  );
}

/** Everyone in the room as avatar tiles; free seats are dashed outlines (DESIGN §9, "Lobby"). */
export function PlayerGrid({ view }: { view: RoomView }) {
  const connected = useRoomStore((state) => state.status === 'joined');
  const youAreHost = view.hostId === view.you.id;
  const teamMode = view.settings.mode === 'team';
  const players = view.participants.filter((entry) => entry.role === 'player');
  const spectators = view.participants.filter((entry) => entry.role === 'spectator');
  const teamACount = players.filter((entry) => entry.team === 'a').length;
  const teamBCount = players.filter((entry) => entry.team === 'b').length;
  const freeSeats = Math.max(0, view.settings.maxPlayers - players.length);
  const nextRole = view.you.role === 'player' ? 'spectator' : 'player';
  const roleFull =
    nextRole === 'player'
      ? players.length >= view.settings.maxPlayers
      : spectators.length >= MAX_SPECTATORS;

  return (
    <Panel className="flex flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="text-subheading text-fg">{t('lobby.players')}</h2>
          <span className="font-mono text-label text-fg-secondary">
            {t('lobby.playerCount', { count: players.length, max: view.settings.maxPlayers })}
          </span>
          {teamMode ? (
            <span data-testid="team-roster-counts" className="text-caption text-fg-muted">
              {t('team.countSummary', { a: teamACount, b: teamBCount })}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {teamMode && youAreHost ? (
            <Button
              variant="secondary"
              icon={<Shuffle size={16} strokeWidth={1.75} aria-hidden />}
              disabled={!connected || players.length < 2}
              data-testid="teams-shuffle"
              onClick={() => send({ type: 'teams.shuffle' })}
            >
              {t('team.shuffle')}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            icon={<ArrowRightLeft size={16} strokeWidth={1.75} aria-hidden />}
            disabled={!connected || roleFull}
            data-testid="role-toggle"
            onClick={() => send({ type: 'player.role.set', role: nextRole })}
          >
            {nextRole === 'spectator' ? t('lobby.switchToSpectator') : t('lobby.switchToPlayer')}
          </Button>
        </div>
      </div>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {[...players, ...spectators].map((participant) => (
          <ParticipantTile
            key={participant.id}
            participant={participant}
            isHost={participant.id === view.hostId}
            isYou={participant.id === view.you.id}
            teamMode={teamMode}
            canKick={youAreHost && participant.id !== view.you.id}
            canTransferHost={
              youAreHost &&
              participant.id !== view.you.id &&
              participant.role === 'player' &&
              participant.connected
            }
            canSwitchTeam={
              teamMode &&
              connected &&
              participant.role === 'player' &&
              (participant.id === view.you.id || youAreHost)
            }
          />
        ))}
        {Array.from({ length: freeSeats }, (_, index) => (
          <li
            key={`free-${index}`}
            aria-hidden
            // Phones show two free seats at most, so the settings stay within reach.
            className={cx(
              'min-h-36 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line text-caption text-fg-muted',
              index < 2 ? 'flex' : 'hidden sm:flex',
            )}
          >
            <span className="size-10 rounded-full border border-dashed border-line" />
            {t('lobby.emptySeat')}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
