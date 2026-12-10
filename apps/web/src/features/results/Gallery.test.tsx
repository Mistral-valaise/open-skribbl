import type { DrawItem, GalleryEntry } from '@kritzel/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Gallery, GalleryLightbox } from './Gallery.js';

const SAMPLE_ENTRY: GalleryEntry = {
  turnIndex: 0,
  round: 1,
  drawerId: 'p1',
  drawerName: 'Mara',
  drawerAvatar: null,
  word: 'lighthouse',
  likesUp: 2,
  likesDown: 0,
  guessedCount: 1,
  guesserCount: 1,
};

const SAMPLE_ITEMS: DrawItem[] = [
  {
    kind: 'stroke',
    id: 's1',
    tool: 'brush',
    color: '#111111',
    size: 8,
    points: [10, 10, 80, 80],
    done: true,
  },
];

describe('Gallery (spec 013)', () => {
  it('AC-013-13: exposes replay, lightbox inspection, and PNG download controls on gallery cards and lightbox', () => {
    const html = renderToStaticMarkup(
      <Gallery entries={[SAMPLE_ENTRY]} favorite={0} ranking={[]} />,
    );
    expect(html).toContain('data-testid="gallery-item"');
    expect(html).toContain('data-testid="gallery-replay"');
    expect(html).toContain('data-testid="gallery-download"');
    expect(html).toContain('lighthouse');

    const lightboxHtml = renderToStaticMarkup(
      <GalleryLightbox
        entry={SAMPLE_ENTRY}
        items={SAMPLE_ITEMS}
        onClose={() => undefined}
        onDownload={() => undefined}
        saving={false}
      />,
    );
    expect(lightboxHtml).toContain('data-testid="gallery-lightbox"');
    expect(lightboxHtml).toContain('data-testid="gallery-replay-canvas"');
    expect(lightboxHtml).toContain('data-testid="replay-toggle"');
    expect(lightboxHtml).toContain('data-testid="replay-restart"');
    expect(lightboxHtml).toContain('data-testid="replay-scrubber"');
    expect(lightboxHtml).toContain('role="dialog"');
    expect(lightboxHtml).toContain('aria-modal="true"');
  });
});
