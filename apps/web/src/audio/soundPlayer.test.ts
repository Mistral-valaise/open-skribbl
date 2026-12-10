import { describe, expect, it } from 'vitest';
import {
  MUTED_STORAGE_KEY,
  SOUND_EVENTS,
  SoundPlayer,
  VOLUME_STORAGE_KEY,
  type AudioOutput,
  type SoundStorage,
} from './soundPlayer.js';

/** A stand-in for `AudioContext` that records what would sound. */
function fakeAudio() {
  const started: { frequency: number; from: number; until: number }[] = [];
  const gains: number[] = [];
  let created = 0;
  const param = (onSet?: (value: number) => void) => ({
    setValueAtTime: (value: number) => onSet?.(value),
    linearRampToValueAtTime: (value: number) => onSet?.(value),
  });
  const create = (): AudioOutput => {
    created += 1;
    return {
      currentTime: 2,
      destination: {},
      state: 'running',
      createGain: () => ({ gain: param((value) => gains.push(value)), connect: () => undefined }),
      createOscillator: () => {
        const tone = { frequency: 0, from: 0, until: 0 };
        return {
          type: 'sine',
          frequency: param((value) => (tone.frequency = value)),
          connect: () => undefined,
          start: (time: number) => {
            tone.from = time;
            started.push(tone);
          },
          stop: (time: number) => (tone.until = time),
        };
      },
    };
  };
  return { create, started, gains, contexts: () => created };
}

function memoryStorage(): SoundStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

describe('SoundPlayer', () => {
  it('AC-011-04, AC-013-10: each of the eight sound events (including closeGuess) plays its distinct effect when unmuted', () => {
    expect(SOUND_EVENTS).toHaveLength(8);
    expect(SOUND_EVENTS).toContain('closeGuess');
    const signatures = new Set<string>();
    for (const event of SOUND_EVENTS) {
      const audio = fakeAudio();
      const player = new SoundPlayer(audio.create, memoryStorage());
      player.unlock();
      expect(player.play(event), event).toBe(true);
      expect(audio.started.length, event).toBeGreaterThan(0);
      for (const tone of audio.started) {
        expect(tone.frequency).toBeGreaterThan(100);
        expect(tone.from).toBeGreaterThanOrEqual(2);
        expect(tone.until).toBeGreaterThan(tone.from);
        // Effects are short: nothing sounds for longer than a second.
        expect(tone.until - 2).toBeLessThan(1);
      }
      signatures.add(audio.started.map((tone) => `${tone.frequency}@${tone.from}`).join(','));
    }
    // Eight events, eight different effects.
    expect(signatures.size).toBe(8);
  });

  it('AC-013-10: master volume persists in storage, clamps to 0..1, scales gain, and silences at 0', () => {
    const storage = memoryStorage();
    const audioFull = fakeAudio();
    const full = new SoundPlayer(audioFull.create, storage);
    expect(full.volume).toBe(1);
    full.unlock();
    expect(full.play('closeGuess')).toBe(true);
    const fullPeak = Math.max(...audioFull.gains);

    full.setVolume(0.5);
    expect(full.volume).toBe(0.5);
    expect(storage.values.get(VOLUME_STORAGE_KEY)).toBe('0.5');

    const audioHalf = fakeAudio();
    const reloaded = new SoundPlayer(audioHalf.create, storage);
    expect(reloaded.volume).toBe(0.5);
    reloaded.unlock();
    expect(reloaded.play('closeGuess')).toBe(true);
    const halfPeak = Math.max(...audioHalf.gains);
    expect(halfPeak).toBeCloseTo(fullPeak / 2, 5);

    reloaded.setVolume(0);
    expect(reloaded.play('closeGuess')).toBe(false);

    reloaded.setVolume(2.5);
    expect(reloaded.volume).toBe(1);
    reloaded.setVolume(-0.4);
    expect(reloaded.volume).toBe(0);
  });

  it('AC-011-04: no event plays while muted', () => {
    const audio = fakeAudio();
    const player = new SoundPlayer(audio.create, memoryStorage());
    player.unlock();
    player.setMuted(true);
    for (const event of SOUND_EVENTS) expect(player.play(event), event).toBe(false);
    expect(audio.started).toHaveLength(0);
    expect(audio.contexts()).toBe(0);

    player.setMuted(false);
    expect(player.play('join')).toBe(true);
    expect(audio.started.length).toBeGreaterThan(0);
  });

  it('AC-011-04: sound is on by default and the muted state survives a reload', () => {
    const storage = memoryStorage();
    const first = new SoundPlayer(fakeAudio().create, storage);
    expect(first.muted).toBe(false);
    first.setMuted(true);
    expect(storage.values.get(MUTED_STORAGE_KEY)).toBe('1');

    // A reload: a new player over the same storage.
    const reloaded = new SoundPlayer(fakeAudio().create, storage);
    expect(reloaded.muted).toBe(true);
    reloaded.setMuted(false);
    expect(new SoundPlayer(fakeAudio().create, storage).muted).toBe(false);
  });

  it('AC-011-05: no audio context is created before the first user interaction', () => {
    const audio = fakeAudio();
    const player = new SoundPlayer(audio.create, memoryStorage());
    expect(audio.contexts()).toBe(0);
    for (const event of SOUND_EVENTS) expect(player.play(event)).toBe(false);
    expect(audio.contexts()).toBe(0);
    expect(audio.started).toHaveLength(0);

    // The interaction alone creates nothing either; the first effect after it does, once.
    player.unlock();
    expect(audio.contexts()).toBe(0);
    player.play('tick');
    player.play('join');
    expect(audio.contexts()).toBe(1);
  });

  it('AC-011-05: a suspended context is resumed, and a missing one keeps the game silent', () => {
    let resumed = 0;
    const audio = fakeAudio();
    const suspended = new SoundPlayer(
      () => ({ ...audio.create(), state: 'suspended', resume: async () => void (resumed += 1) }),
      null,
    );
    suspended.unlock();
    expect(suspended.play('join')).toBe(true);
    expect(resumed).toBe(1);

    const broken = new SoundPlayer(() => {
      throw new Error('Web Audio is not available');
    }, null);
    broken.unlock();
    expect(broken.play('join')).toBe(false);
  });

  it('works when storage is blocked', () => {
    const blocked: SoundStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const player = new SoundPlayer(fakeAudio().create, blocked);
    expect(player.muted).toBe(false);
    player.setMuted(true);
    expect(player.muted).toBe(true);
  });
});
