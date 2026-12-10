import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Toolbar } from './Toolbar.js';

describe('Toolbar (spec 013)', () => {
  it('AC-013-08: uses >=44px coarse-pointer swatches, 2-row mobile layout, and a palette icon for custom color', () => {
    const html = renderToStaticMarkup(<Toolbar />);
    expect(html).toContain('data-testid="toolbar"');
    expect(html).toContain('pointer-coarse:size-11');
    expect(html).toContain('overflow-x-auto');
    expect(html).toContain('data-testid="color-custom"');
    // Custom color picker renders the Palette icon, not Pipette.
    expect(html).toContain('lucide-palette');
    expect(html).not.toContain('lucide-pipette');
  });
});
