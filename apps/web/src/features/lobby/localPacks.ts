import { parseCustomWords, type Settings } from '@kritzel/shared';

export const HOST_PRESETS_STORAGE_KEY = 'kritzel.hostPresets';
export const WORD_PACKS_STORAGE_KEY = 'kritzel.wordPacks';
const MAX_LOCAL_ITEMS = 20;
const MAX_NAME_LENGTH = 40;

export type PresetSettings = Pick<
  Settings,
  | 'mode'
  | 'language'
  | 'rounds'
  | 'drawTime'
  | 'wordChoices'
  | 'hints'
  | 'difficulty'
  | 'maxPlayers'
  | 'customWordsOnly'
>;

export interface HostPreset {
  readonly id: string;
  readonly name: string;
  readonly settings: PresetSettings;
}

export interface SavedWordPack {
  readonly id: string;
  readonly name: string;
  readonly words: readonly string[];
}

export interface LocalPackStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): LocalPackStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readJson<T>(key: string, storage: LocalPackStorage | null): T[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeJson(key: string, value: unknown, storage: LocalPackStorage | null): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota / privacy mode errors cleanly.
  }
}

function cleanName(raw: string): string {
  return raw.trim().slice(0, MAX_NAME_LENGTH);
}

function makeId(name: string, existing: readonly { id: string }[]): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'pack';
  let candidate = slug;
  let counter = 2;
  while (existing.some((item) => item.id === candidate)) {
    candidate = `${slug}-${counter++}`;
  }
  return candidate;
}

/** Loads host-saved settings presets from local browser storage (spec 013, AC-013-17). */
export function loadHostPresets(storage: LocalPackStorage | null = defaultStorage()): HostPreset[] {
  return readJson<HostPreset>(HOST_PRESETS_STORAGE_KEY, storage).filter(
    (entry) =>
      typeof entry?.id === 'string' &&
      typeof entry?.name === 'string' &&
      entry.name.trim().length > 0 &&
      typeof entry?.settings === 'object' &&
      entry.settings !== null,
  );
}

/** Saves (or updates by name) a host settings preset locally; zero server/network calls. */
export function saveHostPreset(
  rawName: string,
  settings: PresetSettings,
  storage: LocalPackStorage | null = defaultStorage(),
): HostPreset[] {
  const name = cleanName(rawName);
  const current = loadHostPresets(storage);
  if (!name) return current;
  const existing = current.find((item) => item.name.toLowerCase() === name.toLowerCase());
  const next: HostPreset[] = existing
    ? current.map((item) => (item.id === existing.id ? { ...item, name, settings } : item))
    : [{ id: makeId(name, current), name, settings }, ...current].slice(0, MAX_LOCAL_ITEMS);
  writeJson(HOST_PRESETS_STORAGE_KEY, next, storage);
  return next;
}

export function deleteHostPreset(
  id: string,
  storage: LocalPackStorage | null = defaultStorage(),
): HostPreset[] {
  const next = loadHostPresets(storage).filter((item) => item.id !== id);
  writeJson(HOST_PRESETS_STORAGE_KEY, next, storage);
  return next;
}

/** Loads locally saved custom word packs from `localStorage` (spec 013, AC-013-17). */
export function loadWordPacks(
  storage: LocalPackStorage | null = defaultStorage(),
): SavedWordPack[] {
  return readJson<SavedWordPack>(WORD_PACKS_STORAGE_KEY, storage).filter(
    (entry) =>
      typeof entry?.id === 'string' &&
      typeof entry?.name === 'string' &&
      entry.name.trim().length > 0 &&
      Array.isArray(entry?.words) &&
      entry.words.length > 0 &&
      entry.words.every((word) => typeof word === 'string'),
  );
}

/** Saves (or updates by name) a custom word pack in `localStorage`. */
export function saveWordPack(
  rawName: string,
  words: readonly string[],
  storage: LocalPackStorage | null = defaultStorage(),
): SavedWordPack[] {
  const name = cleanName(rawName);
  const current = loadWordPacks(storage);
  if (!name || words.length === 0) return current;
  const copied = [...words];
  const existing = current.find((item) => item.name.toLowerCase() === name.toLowerCase());
  const next: SavedWordPack[] = existing
    ? current.map((item) => (item.id === existing.id ? { ...item, name, words: copied } : item))
    : [{ id: makeId(name, current), name, words: copied }, ...current].slice(0, MAX_LOCAL_ITEMS);
  writeJson(WORD_PACKS_STORAGE_KEY, next, storage);
  return next;
}

export function deleteWordPack(
  id: string,
  storage: LocalPackStorage | null = defaultStorage(),
): SavedWordPack[] {
  const next = loadWordPacks(storage).filter((item) => item.id !== id);
  writeJson(WORD_PACKS_STORAGE_KEY, next, storage);
  return next;
}

/**
 * Parses a local `.txt` word pack (ignores `#` comment lines, supports newline
 * or comma-separated words) using `@kritzel/shared`'s `parseCustomWords` (AC-013-17).
 */
export function parseWordPackTxt(content: string) {
  const cleaned = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .join('\n');
  return parseCustomWords(cleaned);
}

/** Serializes words into a plain UTF-8 `.txt` word pack (one word per line). */
export function formatWordPackTxt(words: readonly string[]): string {
  return words.length === 0 ? '' : `${words.join('\n')}\n`;
}

/** Triggers a local browser download of a `.txt` word pack (zero network calls). */
export function downloadWordPackTxt(filename: string, words: readonly string[]): void {
  const blob = new Blob([formatWordPackTxt(words)], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.txt') ? filename : `${filename}.txt`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
