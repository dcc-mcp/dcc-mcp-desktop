import { createElement } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useDesktopUpdaterStore as updater } from '../../services/desktopUpdater';
import { UpdateReleaseModal } from './UpdateReleaseModal';
import { DesktopUpdateIndicator } from './DesktopUpdateIndicator';

// Zustand's server snapshot is the immutable startup state. Bind the SSR
// fixture to the current snapshot, keeping the real store actions and policy.
vi.mock('../../services/desktopUpdater', async (load) => {
  const module = await load<typeof import('../../services/desktopUpdater')>();
  const store = module.useDesktopUpdaterStore;
  return { ...module, useDesktopUpdaterStore: Object.assign(() => store.getState(), store) };
});

const initial = updater.getState();
afterEach(() => updater.setState(initial, true));

describe('desktop update disclosure', () => {
  it.each(['zh-CN', 'en-US', 'ja-JP'])('discloses versions and notes only after opening (%s)', async (locale) => {
    await i18n.changeLanguage(locale);
    updater.setState({ phase: 'available', currentVersion: '2.5.0', availableVersion: '2.5.1',
      notes: '## New\n\n- **Read** [details](file:///private)', directUpgradeSupported: true });
    const pill = render(createElement(DesktopUpdateIndicator));
    expect(pill).toContain(i18n.t('cards.newVersion'));
    expect(pill).not.toContain('2.5.');
    expect(render(createElement(UpdateReleaseModal))).toBe('');
    updater.getState().openUpdateModal();
    const modal = render(createElement(UpdateReleaseModal));
    expect(modal).toContain('2.5.0');
    expect(modal.match(/2\.5\.1/g)).toHaveLength(1);
    expect(modal).toContain('<strong>Read</strong>');
    expect(modal).not.toContain('file:');
    expect(modal).toContain('install-update');
  });

  it('allows only an explicit official bridge link and never offers a direct install for a blocked update', () => {
    updater.setState({ phase: 'available', updateModalOpen: true, currentVersion: '1.0.0',
      availableVersion: '3.0.0', directUpgradeSupported: false });
    expect(render(createElement(UpdateReleaseModal))).toContain(i18n.t('cards.manual'));
    updater.setState({ bridgeRequiredVersion: '2.0.0', bridgeDownloadUrl: 'https://example.org/releases/tag/v2.0.0' });
    const blocked = render(createElement(UpdateReleaseModal));
    expect(blocked).not.toContain('install-update');
    expect(blocked).not.toContain('external-link');
    updater.setState({ bridgeDownloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v2.0.0' });
    expect(render(createElement(UpdateReleaseModal))).toContain('external-link');
    updater.setState({ phase: 'no-release' });
    expect(render(createElement(DesktopUpdateIndicator))).toBe('');
    expect(render(createElement(UpdateReleaseModal))).toBe('');
  });
});
