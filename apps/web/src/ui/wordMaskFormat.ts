import { letterCounts } from '@kritzel/shared';

export interface MaskWordPart {
  readonly chars: readonly string[];
  readonly count: number;
}

/**
 * Splits a server-supplied word mask into per-word parts and a formatted
 * length summary (e.g. `"5, 4"`). Operates strictly on the mask so unrevealed
 * letters can never leak (spec 013, AC-013-11).
 */
export function formatWordMask(mask: string): {
  readonly parts: readonly MaskWordPart[];
  readonly counts: readonly number[];
  readonly summary: string;
  readonly isMultiWord: boolean;
} {
  const counts = letterCounts(mask);
  const parts = mask
    .split(' ')
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      const chars = Array.from(segment);
      return { chars, count: chars.length };
    });
  return {
    parts,
    counts,
    summary: counts.join(', '),
    isMultiWord: parts.length > 1,
  };
}
