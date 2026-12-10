import { defaultSettings, type ParticipantView, type RoomView } from '@kritzel/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Router } from 'wouter';
import { App } from '../../app/App.js';
import { Scoreboard } from '../game/Scoreboard.js';
import { ResultsScreen } from '../results/ResultsScreen.js';
import { CustomWordsField } from './CustomWordsField.js';
import {
  deleteHostPreset,
  deleteWordPack,
  formatWordPackTxt,
  loadHostPresets,
  loadWordPacks,
  parseWordPackTxt,
  saveHostPreset,
  saveWordPack,
  type LocalPackStorage,
} from './localPacks.js';
import { PlayerGrid } from './PlayerGrid.js';
import { SettingsPanel } from './SettingsPanel.js';

function memoryStorage(): LocalPackStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

const TEAM_PLAYERS: ParticipantView[] = [
  {
    id: 'p1',
    nickname: 'Mara',
    avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
    role: 'player',
    team: 'a',
    connected: true,
    waiting: false,
    score: 520,
    rank: 1,
    hasGuessed: false,
  },
  {
    id: 'p2',
    nickname: 'Noa',
    avatar: { body: 1, eyes: 1, mouth: 1, accessory: 0 },
    role: 'player',
    team: 'b',
    connected: true,
    waiting: false,
    score: 340,
    rank: 2,
    hasGuessed: false,
  },
];

function teamView(patch: Partial<RoomView> = {}): RoomView {
  return {
    code: 'ABC234',
    phase: 'lobby',
    hostId: 'p1',
    locked: false,
    hasPassword: false,
    paused: false,
    pauseRemainingMs: null,
    you: { id: 'p1', role: 'player', like: null },
    settings: { ...defaultSettings(), mode: 'team' },
    customWordCount: 0,
    participants: TEAM_PLAYERS,
    teamScores: { a: 520, b: 340 },
    round: 1,
    totalRounds: 3,
    drawerId: 'p1',
    mask: null,
    word: null,
    phaseEndsAt: null,
    serverNow: 0,
    turnEnd: null,
    results: null,
    ...patch,
  };
}

describe('local host presets, word packs, Team Battle UI & Solo reachability (spec 013)', () => {
  it('AC-013-17: saves, loads, deletes local host presets & word packs and imports/exports .txt locally', () => {
    const storage = memoryStorage();
    expect(loadHostPresets(storage)).toEqual([]);

    const presetSettings = {
      mode: 'team' as const,
      language: 'en' as const,
      rounds: 2,
      drawTime: 60,
      wordChoices: 3,
      hints: 2,
      difficulty: 'mixed' as const,
      maxPlayers: 8,
      customWordsOnly: false,
    };
    const savedPresets = saveHostPreset('Friday Sprint', presetSettings, storage);
    expect(savedPresets).toHaveLength(1);
    expect(loadHostPresets(storage)[0]?.name).toBe('Friday Sprint');
    expect(deleteHostPreset(savedPresets[0]!.id, storage)).toEqual([]);

    const imported = parseWordPackTxt('# Office words\nkeyboard\nstandup, coffee\n');
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.words).toEqual(['keyboard', 'standup', 'coffee']);
    expect(formatWordPackTxt(imported.words)).toBe('keyboard\nstandup\ncoffee\n');

    const packs = saveWordPack('Office Pack', imported.words, storage);
    expect(packs).toHaveLength(1);
    expect(loadWordPacks(storage)[0]?.words).toEqual(['keyboard', 'standup', 'coffee']);
    expect(deleteWordPack(packs[0]!.id, storage)).toEqual([]);

    // CustomWordsField exposes import/export and save pack controls.
    const fieldHtml = renderToStaticMarkup(<CustomWordsField view={teamView()} />);
    expect(fieldHtml).toContain('data-testid="wordpack-import"');
    expect(fieldHtml).toContain('data-testid="wordpack-export"');
    expect(fieldHtml).toContain('data-testid="wordpack-save"');
  });

  it('AC-013-16, AC-013-18, AC-013-21: renders mode presets, team roster/badges, team scoreboard, and results awards', () => {
    const lobby = teamView();
    const settingsHtml = renderToStaticMarkup(<SettingsPanel view={lobby} editable />);
    expect(settingsHtml).toContain('data-testid="preset-classic"');
    expect(settingsHtml).toContain('data-testid="preset-quick"');
    expect(settingsHtml).toContain('data-testid="preset-custom"');
    expect(settingsHtml).toContain('data-testid="preset-team"');

    const gridHtml = renderToStaticMarkup(<PlayerGrid view={lobby} />);
    expect(gridHtml).toContain('data-testid="team-badge-a"');
    expect(gridHtml).toContain('data-testid="team-badge-b"');
    expect(gridHtml).toContain('data-testid="teams-shuffle"');
    expect(gridHtml).toContain('lucide-shield');
    expect(gridHtml).toContain('lucide-flame');

    const boardHtml = renderToStaticMarkup(<Scoreboard view={teamView({ phase: 'drawing' })} />);
    expect(boardHtml).toContain('data-testid="team-scoreboard"');
    expect(boardHtml).toContain('data-testid="team-score-a"');
    expect(boardHtml).toContain('data-testid="team-score-b"');

    const resultsView = teamView({
      phase: 'gameEnd',
      results: {
        ranking: [
          {
            id: 'p1',
            nickname: 'Mara',
            avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
            team: 'a',
            score: 520,
            rank: 1,
            left: false,
          },
          {
            id: 'p2',
            nickname: 'Noa',
            avatar: { body: 1, eyes: 1, mouth: 1, accessory: 0 },
            team: 'b',
            score: 340,
            rank: 2,
            left: false,
          },
        ],
        gallery: [],
        favorite: null,
        teams: {
          scores: { a: 520, b: 340 },
          avgGuessMs: { a: 3200, b: 4800 },
          winner: 'a',
          tieBreaker: 'score',
        },
        awards: [
          {
            id: 'fastest_guesser',
            playerId: 'p1',
            nickname: 'Mara',
            avatar: { body: 0, eyes: 0, mouth: 0, accessory: 0 },
            team: 'a',
            value: 3200,
          },
        ],
      },
    });
    const resultsHtml = renderToStaticMarkup(
      <ResultsScreen view={resultsView} onLeave={() => undefined} />,
    );
    expect(resultsHtml).toContain('data-testid="team-results"');
    expect(resultsHtml).toContain('data-winner="a"');
    expect(resultsHtml).toContain('data-testid="match-awards"');
    expect(resultsHtml).toContain('data-award-id="fastest_guesser"');
  });

  it('AC-013-22: Solo mode remains directly reachable from Home and renders on /solo', () => {
    vi.stubGlobal('__APP_VERSION__', '1.0.0');
    try {
      const homeHtml = renderToStaticMarkup(
        <Router ssrPath="/">
          <App />
        </Router>,
      );
      expect(homeHtml).toContain('href="/solo"');

      const soloHtml = renderToStaticMarkup(
        <Router ssrPath="/solo">
          <App />
        </Router>,
      );
      expect(soloHtml).toContain('data-testid="solo"');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
