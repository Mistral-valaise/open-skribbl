import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Router } from 'wouter';
import { App } from '../app/App.js';
import { ShellControls } from './ShellControls.js';
import {
  closeShortcutsModal,
  openShortcutsModal,
  ShortcutsDialog,
  ShortcutsModal,
  useShortcutsModalStore,
} from './ShortcutsModal.js';

describe('ShortcutsModal, ShellControls & skip link (spec 013)', () => {
  it('AC-013-10: renders skip-to-main link, shortcuts help trigger, master volume slider, and accessible shortcuts dialog', () => {
    vi.stubGlobal('__APP_VERSION__', '1.0.0');
    try {
      closeShortcutsModal();
      expect(useShortcutsModalStore.getState().open).toBe(false);
      expect(renderToStaticMarkup(<ShortcutsModal />)).toBe('');

      openShortcutsModal();
      expect(useShortcutsModalStore.getState().open).toBe(true);
      closeShortcutsModal();

      const modalHtml = renderToStaticMarkup(<ShortcutsDialog onClose={() => undefined} />);
      expect(modalHtml).toContain('data-testid="shortcuts-modal"');
      expect(modalHtml).toContain('role="dialog"');
      expect(modalHtml).toContain('aria-modal="true"');
      expect(modalHtml).toContain('Shift + Drag');

      const controlsHtml = renderToStaticMarkup(<ShellControls />);
      expect(controlsHtml).toContain('data-testid="shortcuts-help-button"');
      expect(controlsHtml).toContain('data-testid="volume-slider"');

      const appHtml = renderToStaticMarkup(
        <Router ssrPath="/">
          <App />
        </Router>,
      );
      expect(appHtml).toContain('data-testid="skip-to-main"');
      expect(appHtml).toContain('href="#main-content"');
      expect(appHtml).toContain('id="main-content"');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
