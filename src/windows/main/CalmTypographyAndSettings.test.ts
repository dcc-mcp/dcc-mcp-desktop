import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORKSPACE_MODE,
  resolveEffectiveLayoutConfig,
} from '../../config/workspaceModes';
import { CHAT_FONT_PRESETS } from './HybridComposer';
import {
  consumePendingSettingsTab,
  requestOpenSettingsTab,
} from './CodeReviewPrView';

const repoRoot = path.resolve(import.meta.dirname, '../../..');

describe('unified calm typography & Settings cross-app sessions hub', () => {
  it('hides the cross-app session feed from the main sidebar by default across modes', () => {
    expect(DEFAULT_WORKSPACE_MODE).toBe('muse');
    expect(resolveEffectiveLayoutConfig('muse').showExternalSessions).toBe(false);
    expect(resolveEffectiveLayoutConfig('studio').showExternalSessions).toBe(false);
    expect(resolveEffectiveLayoutConfig('grok-bots').showExternalSessions).toBe(false);
    // Users can still opt in via explicit layout overrides.
    expect(
      resolveEffectiveLayoutConfig('muse', { showExternalSessions: true }).showExternalSessions,
    ).toBe(true);
  });

  it('standardizes chat typography on integer weights and a 14px Codex/Antigravity body scale', () => {
    const tokensCss = fs.readFileSync(path.join(repoRoot, 'src/styles/tokens.css'), 'utf8');
    const typographyCss = fs.readFileSync(
      path.join(repoRoot, 'src/vendor/conversation/typography.css'),
      'utf8',
    );

    expect(tokensCss).toContain('--dcc-type-body: 14px;');
    expect(tokensCss).toContain('--dcc-chat-weight: 400;');
    expect(tokensCss).toContain('font-synthesis: none;');
    expect(tokensCss).not.toContain('font-synthesis: weight;');
    expect(typographyCss).toContain("'Microsoft YaHei UI'");
    expect(typographyCss).toContain('--dcc-chat-weight: 400;');
    expect(CHAT_FONT_PRESETS.map((p) => p.weightTag)).toEqual(['400', '400', '500']);
  });

  it('routes cross-app sessions into Settings with persistent activeExternalSession support', () => {
    const settingsSrc = fs.readFileSync(
      path.join(repoRoot, 'src/windows/main/settings/CodexSettingsWorkspace.tsx'),
      'utf8',
    );
    const mainWorkbenchSrc = fs.readFileSync(
      path.join(repoRoot, 'src/windows/main/MainWorkbench.tsx'),
      'utf8',
    );
    const extSettingsSrc = fs.readFileSync(
      path.join(repoRoot, 'src/windows/main/settings/ExternalSessionsSettingsPage.tsx'),
      'utf8',
    );

    expect(settingsSrc).toContain("id: 'external-sessions'");
    expect(settingsSrc).toContain('<ExternalSessionsSettingsPage />');
    expect(extSettingsSrc).toContain('<ExternalSessionLiveView embeddedInSettings />');
    expect(mainWorkbenchSrc).toContain("railView !== 'home' && railView !== 'settings'");

    const storage = new Map<string, string>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        sessionStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => storage.set(k, v),
          removeItem: (k: string) => storage.delete(k),
        },
      },
    });
    try {
      requestOpenSettingsTab('external-sessions');
      expect(consumePendingSettingsTab()).toBe('external-sessions');
      expect(consumePendingSettingsTab()).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: prevWindow,
      });
    }
  });
});
