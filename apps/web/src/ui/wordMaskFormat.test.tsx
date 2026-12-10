import { MASK_BLANK } from '@kritzel/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WordMask } from './WordMask.js';
import { formatWordMask } from './wordMaskFormat.js';

describe('WordMask & formatWordMask (spec 013)', () => {
  it('AC-013-11: formats multi-word masks with per-word counts without leaking hidden letters', () => {
    const mask = `${MASK_BLANK.repeat(5)} ${MASK_BLANK.repeat(4)}`;
    const formatted = formatWordMask(mask);
    expect(formatted.isMultiWord).toBe(true);
    expect(formatted.counts).toEqual([5, 4]);
    expect(formatted.summary).toBe('5, 4');
    expect(formatted.parts.map((part) => part.count)).toEqual([5, 4]);

    const html = renderToStaticMarkup(<WordMask mask={mask} />);
    expect(html).toContain('data-word-counts="5, 4"');
    expect(html).toContain('data-testid="letter-counts"');
    expect(html).toContain('data-testid="word-part-length"');
    expect(html).toContain('>5<');
    expect(html).toContain('>4<');

    // Single-word mask does not show redundant per-part superscripts.
    const single = formatWordMask(MASK_BLANK.repeat(6));
    expect(single.isMultiWord).toBe(false);
    expect(single.summary).toBe('6');
    const singleHtml = renderToStaticMarkup(<WordMask mask={MASK_BLANK.repeat(6)} />);
    expect(singleHtml).not.toContain('data-testid="word-part-length"');
  });
});
