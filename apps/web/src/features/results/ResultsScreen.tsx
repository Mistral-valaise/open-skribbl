import type { MatchAward, RoomView, Team } from '@kritzel/shared';
import { Flame, Heart, RotateCcw, Shield, Target, Trophy, Zap } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { useRoomStore } from '../../store/roomStore.js';
import { send } from '../../store/session.js';
import { Avatar } from '../../ui/Avatar.js';
import { Button } from '../../ui/Button.js';
import { cx } from '../../ui/cx.js';
import { ICON } from '../../ui/IconButton.js';
import { Panel } from '../../ui/Panel.js';
import { RoomHeader } from '../../ui/RoomHeader.js';
import { Spinner } from '../../ui/Spinner.js';
import { TeamBadge } from '../../ui/TeamBadge.js';
import { Confetti } from './Confetti.js';
import { Gallery } from './Gallery.js';
import { Podium } from './Podium.js';

interface ResultsScreenProps {
  view: RoomView;
  onLeave: () => void;
}

function formatSeconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

function AwardCard({ award }: { award: MatchAward }) {
  const Icon =
    award.id === 'fastest_guesser' ? Zap : award.id === 'crowd_favorite' ? Heart : Target;
  const stat =
    award.id === 'fastest_guesser'
      ? t('results.award.fastest_guesser.stat', { seconds: formatSeconds(award.value) })
      : award.id === 'crowd_favorite'
        ? t('results.award.crowd_favorite.stat', { count: award.value })
        : t('results.award.sharpshooter.stat', { count: award.value });

  return (
    <li
      data-testid="award-card"
      data-award-id={award.id}
      className="flex items-center gap-3 rounded-lg border border-line bg-surface-raised p-3 shadow-sm"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent/15 text-accent-fg">
        <Icon size={18} strokeWidth={2} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-caption font-medium text-fg-secondary">
          {t(`results.award.${award.id}`)}
        </p>
        <div className="flex items-center gap-2">
          {award.avatar ? <Avatar avatar={award.avatar} name={award.nickname} size={24} /> : null}
          <span className="truncate text-label font-semibold text-fg">{award.nickname}</span>
          {award.team ? <TeamBadge team={award.team} /> : null}
        </div>
      </div>
      <span className="shrink-0 font-mono text-caption text-fg-secondary tabular-nums">{stat}</span>
    </li>
  );
}

/** Game end: team podium/individual podium, awards, ranking and gallery (spec 008, spec 013). */
export function ResultsScreen({ view, onLeave }: ResultsScreenProps) {
  const ranking = view.results?.ranking ?? [];
  const gallery = view.results?.gallery ?? [];
  const favorite = view.results?.favorite ?? null;
  const teamResults = view.results?.teams ?? null;
  const awards = view.results?.awards ?? [];
  const isHost = view.hostId === view.you.id;
  const connected = useRoomStore((state) => state.status === 'joined');
  const winners = ranking.filter((entry) => entry.rank === 1 && entry.score > 0);

  const subtitle = teamResults
    ? teamResults.winner === 'tie'
      ? t('team.tie')
      : t('team.winner', { team: t(teamResults.winner === 'a' ? 'team.a' : 'team.b') })
    : winners.length === 1
      ? t('results.winner', { name: winners[0]!.nickname })
      : t('results.subtitle');

  return (
    <div
      data-testid="results"
      className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col gap-6 p-4 sm:p-6"
    >
      <Confetti />
      <RoomHeader onLeave={onLeave} />
      <main id="main-content" tabIndex={-1} className="flex flex-col gap-8 pb-8">
        <div className="flex flex-col items-center gap-1 text-center">
          <h1 className="font-display text-title text-fg">{t('results.title')}</h1>
          <p className="text-body text-fg-secondary">{subtitle}</p>
          {teamResults?.tieBreaker === 'avg_guess_time' ? (
            <p data-testid="team-tiebreaker" className="text-caption text-fg-muted">
              {t('team.tieBreaker.avg_guess_time')}
            </p>
          ) : null}
        </div>

        {teamResults ? (
          <section
            data-testid="team-results"
            data-winner={teamResults.winner}
            className="mx-auto grid w-full max-w-2xl gap-4 sm:grid-cols-2"
          >
            {(['a', 'b'] as const satisfies readonly Team[]).map((team) => {
              const isWinner = teamResults.winner === team;
              const isA = team === 'a';
              const Icon = isA ? Shield : Flame;
              const avgMs = teamResults.avgGuessMs[team];
              return (
                <Panel
                  key={team}
                  data-testid={`team-result-${team}`}
                  className={cx(
                    'flex flex-col items-center gap-2 p-5 text-center',
                    isWinner && 'border-warning',
                  )}
                >
                  <div className="flex items-center gap-2">
                    {isWinner ? (
                      <Trophy size={20} strokeWidth={2} className="text-warning" aria-hidden />
                    ) : null}
                    <span
                      className={cx(
                        'flex items-center gap-1.5 font-display text-heading',
                        isA ? 'text-info' : 'text-warning',
                      )}
                    >
                      <Icon size={20} strokeWidth={2} aria-hidden />
                      {t(isA ? 'team.a' : 'team.b')}
                    </span>
                  </div>
                  <span className="font-mono text-title text-fg tabular-nums">
                    {teamResults.scores[team]}
                  </span>
                  {avgMs !== null ? (
                    <span className="text-caption text-fg-muted">
                      {t('team.avgGuess', { seconds: formatSeconds(avgMs) })}
                    </span>
                  ) : null}
                </Panel>
              );
            })}
          </section>
        ) : (
          <Podium ranking={ranking} youId={view.you.id} />
        )}

        {awards.length > 0 ? (
          <section className="mx-auto flex w-full max-w-2xl flex-col gap-3">
            <h2 className="text-center font-display text-subheading text-fg">
              {t('results.awardsTitle')}
            </h2>
            <ul data-testid="match-awards" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {awards.map((award) => (
                <AwardCard key={award.id} award={award} />
              ))}
            </ul>
          </section>
        ) : null}

        <section className="mx-auto flex w-full max-w-xl flex-col gap-4">
          <h2 className="sr-only">{t('results.ranking')}</h2>
          <Panel as="div" className="p-2 sm:p-3">
            {ranking.length === 0 ? (
              <p className="p-4 text-center text-label text-fg-secondary">{t('results.empty')}</p>
            ) : (
              <ol className="flex flex-col gap-1">
                {ranking.map((entry) => (
                  <li
                    key={entry.id}
                    data-testid="ranking-row"
                    data-participant-id={entry.id}
                    data-rank={entry.rank}
                    data-score={entry.score}
                    data-left={entry.left}
                    className={cx(
                      'flex items-center gap-3 rounded-md px-3 py-1.5',
                      entry.id === view.you.id && 'bg-accent/10',
                    )}
                  >
                    <span
                      role="img"
                      aria-label={t('results.place', { rank: entry.rank })}
                      className={cx(
                        'w-6 shrink-0 text-center font-mono text-label tabular-nums',
                        entry.rank === 1 ? 'text-warning' : 'text-fg-muted',
                      )}
                    >
                      {entry.rank}
                    </span>
                    <Avatar
                      avatar={entry.avatar}
                      name={entry.nickname}
                      size={40}
                      className={entry.left ? 'opacity-40' : undefined}
                    />
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="truncate text-body font-medium text-fg">
                        {entry.nickname}
                      </span>
                      {entry.team ? <TeamBadge team={entry.team} /> : null}
                      {entry.id === view.you.id ? (
                        <span className="shrink-0 text-caption text-accent-fg">
                          {t('scoreboard.you')}
                        </span>
                      ) : null}
                      {entry.left ? (
                        <span className="shrink-0 rounded-full bg-surface-hover px-2 py-0.5 text-caption text-fg-secondary">
                          {t('results.left')}
                        </span>
                      ) : null}
                    </span>
                    <span className="font-mono text-subheading text-fg tabular-nums">
                      {entry.score}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Panel>

          <div className="flex flex-col items-center gap-3">
            {isHost ? (
              <Button
                variant="primary"
                size="lg"
                className="w-full sm:w-auto sm:min-w-56"
                icon={<RotateCcw {...ICON} />}
                disabled={!connected}
                onClick={() => send({ type: 'game.playAgain' })}
                data-testid="play-again"
              >
                {t('results.playAgain')}
              </Button>
            ) : (
              <p className="flex items-center gap-3 text-label text-fg-secondary">
                <Spinner className="text-fg-muted" />
                {t('results.waitingForHost')}
              </p>
            )}
          </div>
        </section>

        <section className="flex flex-col gap-4">
          <h2 className="font-display text-heading text-fg">{t('results.gallery')}</h2>
          <Gallery entries={gallery} favorite={favorite} ranking={ranking} />
        </section>
      </main>
    </div>
  );
}
