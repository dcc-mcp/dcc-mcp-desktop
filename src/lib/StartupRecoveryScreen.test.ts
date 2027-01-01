import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { version as CURRENT_APP_VERSION } from '../../package.json';
import type { StartupRecoveryScreenProps } from './StartupRecoveryScreen';

function shiftPatch(version: string, delta: number): string {
  const [major = 0, minor = 0, patch = 0] = version
    .split(/[-+]/, 1)[0]
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  if (delta < 0 && patch + delta < 0) {
    return minor > 0 ? `${major}.${minor - 1}.0` : '0.0.0';
  }
  return `${major}.${minor}.${Math.max(0, patch + delta)}`;
}

const PREVIOUS_VERSION = shiftPatch(CURRENT_APP_VERSION, -1);
const NEXT_VERSION = shiftPatch(CURRENT_APP_VERSION, 1);

const { openExternalUrl, quitApp, checkDesktopAppUpdate, installDesktopAppUpdate, t } = vi.hoisted(() => ({
  openExternalUrl: vi.fn(),
  quitApp: vi.fn(),
  checkDesktopAppUpdate: vi.fn(),
  installDesktopAppUpdate: vi.fn(),
  t: (key: string, vars?: Record<string, string>) => {
    const catalog = require('../locales/zh-CN.json') as Record<string, unknown>;
    const raw = key.split('.').reduce<unknown>(
      (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined),
      catalog,
    );
    let text = typeof raw === 'string' ? raw : key;
    for (const [name, value] of Object.entries(vars ?? {})) {
      text = text.replaceAll(`{{${name}}}`, value);
    }
    return text;
  },
}));

vi.mock('../api/workbenchCommands', () => ({ openExternalUrl }));
vi.mock('../api/tauriCommands', () => ({
  quitApp,
  checkDesktopAppUpdate,
  installDesktopAppUpdate,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t }) }));

afterEach(() => {
  vi.clearAllMocks();
});

async function renderRecovery(props: StartupRecoveryScreenProps) {
  vi.resetModules();
  const { StartupRecoveryScreen } = await import('./StartupRecoveryScreen');
  return renderToStaticMarkup(createElement(StartupRecoveryScreen, props));
}

describe('StartupRecoveryScreen', () => {
  it('renders the current version, unknown floor, refresh, retry, exit, and button-driven releases link on missing manifest', async () => {
    const html = await renderRecovery({
      reason: 'newerProfile',
      probe: { compatibleRelease: null, manifestReady: false, offline: false },
    });
    expect(html).toContain('data-recovery-reason="newerProfile"');
    expect(html).toContain('检查兼容版本');
    expect(html).toContain(`当前版本：v${CURRENT_APP_VERSION}`);
    expect(html).toContain('最低兼容版本：未知（切勿使用旧版本打开）');
    expect(html).toContain('官方尚未发布已验证的兼容安装包');
    expect(html).toContain('data-testid="startup-recovery-releases-link"');
    expect(html).not.toContain('<a ');
    expect(html).toContain('data-testid="startup-recovery-refresh"');
    expect(html).toContain('刷新检查');
    expect(html).toContain('查看发布说明');
    expect(html).toContain('data-testid="startup-recovery-retry"');
    expect(html).toContain('重试');
    expect(html).toContain('data-testid="startup-recovery-exit"');
    expect(html).toContain('退出');
    expect(html).toContain('现有用户数据未被修改');
  });

  it('keeps the known required version even when the probe is below that floor', async () => {
    const html = await renderRecovery({
      reason: 'newerProfile',
      requiredVersion: NEXT_VERSION,
      probe: {
        compatibleRelease: {
          version: PREVIOUS_VERSION,
          downloadUrl: `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v${PREVIOUS_VERSION}`,
          notesUrl: `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v${PREVIOUS_VERSION}`,
        },
        manifestReady: true,
        offline: false,
      },
    });
    expect(html).toContain('data-testid="startup-recovery-primary"');
    expect(html).toContain(`最低兼容版本：v${NEXT_VERSION} 或更高`);
    expect(html).not.toContain('检查并下载兼容版本');
    expect(html).toContain('检查兼容版本');
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it('shows the verified candidate without guessing a minimum compatible floor when unknown', async () => {
    const html = await renderRecovery({
      reason: 'newerProfile',
      probe: {
        compatibleRelease: {
          version: NEXT_VERSION,
          downloadUrl: `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v${NEXT_VERSION}`,
          notesUrl: `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v${NEXT_VERSION}`,
        },
        manifestReady: true,
        offline: false,
      },
    });
    expect(html).toContain('最低兼容版本：未知（切勿使用旧版本打开）');
    expect(html).not.toContain(`最低兼容版本：v${NEXT_VERSION}`);
    expect(html).toContain(`已验证兼容版本：v${NEXT_VERSION}`);
    expect(html).toContain('检查并下载兼容版本');
  });

  it('maps arm64 and x64 user agents across Windows, macOS, and Linux', async () => {
    const { probePlatformKey } = await import('./StartupRecoveryScreen');
    const originalNavigator = globalThis.navigator;
    try {
      for (const [ua, expected] of [
        ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'windows-x86_64'],
        ['Mozilla/5.0 (Windows NT 10.0; ARM64)', 'windows-aarch64'],
        ['Mozilla/5.0 (Macintosh; ARM64 Mac OS X 14_0)', 'darwin-aarch64'],
        ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', 'darwin-x86_64'],
        ['Mozilla/5.0 (X11; Linux x86_64)', 'linux-x86_64'],
        ['Mozilla/5.0 (X11; Linux aarch64)', 'linux-aarch64'],
      ] as const) {
        Object.defineProperty(globalThis, 'navigator', {
          value: { userAgent: ua },
          configurable: true,
        });
        expect(probePlatformKey()).toBe(expected);
      }
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        value: originalNavigator,
        configurable: true,
      });
    }
  });

  it('renders offline guidance without inventing a download target', async () => {
    const html = await renderRecovery({
      reason: 'storageFailure',
      probe: { compatibleRelease: null, manifestReady: false, offline: true },
    });
    expect(html).toContain('data-recovery-reason="storageFailure"');
    expect(html).toContain('无法连接官方更新源');
    expect(html).toContain('检查兼容版本');
  });

  it('uses the required version from the native gate when known', async () => {
    const html = await renderRecovery({
      reason: 'newerProfile',
      requiredVersion: NEXT_VERSION,
      probe: { compatibleRelease: null, manifestReady: false, offline: false },
    });
    expect(html).toContain(`最低兼容版本：v${NEXT_VERSION} 或更高`);
    expect(html).toContain('检查兼容版本');
  });

  it('renders a retry button when onRetry is provided', async () => {
    const html = await renderRecovery({
      reason: 'storageFailure',
      probe: { compatibleRelease: null, manifestReady: false, offline: true },
      onRetry: () => {},
    });
    expect(html).toContain('data-testid="startup-recovery-retry"');
    expect(html).toContain('重试');
  });

  it('avoids claiming data is untouched when a migration may have partially written', async () => {
    const html = await renderRecovery({
      reason: 'storageFailure',
      probe: { compatibleRelease: null, manifestReady: false, offline: false },
      preWriteFailure: false,
    });
    expect(html).not.toContain('现有用户数据未被修改');
    expect(html).toContain('存储迁移可能在失败前已部分写入');
  });

  it('automatically installs a verified Stable update for a newer profile', async () => {
    checkDesktopAppUpdate.mockResolvedValue({
      channel: 'stable',
      endpoint: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/latest.json',
      currentVersion: PREVIOUS_VERSION,
      available: true,
      availableVersion: NEXT_VERSION,
      noReleasePublished: false,
      error: null,
      isMultiVersionJump: false,
      directUpgradeSupported: true,
    });
    installDesktopAppUpdate.mockResolvedValue({ installed: true, version: NEXT_VERSION, restarting: true });
    const { StartupRecoveryScreen } = await import('./StartupRecoveryScreen');
    let view;
    await act(async () => {
      view = create(createElement(StartupRecoveryScreen, {
        reason: 'newerProfile',
        probe: {
          compatibleRelease: {
            version: NEXT_VERSION,
            downloadUrl: `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v${NEXT_VERSION}`,
            notesUrl: `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v${NEXT_VERSION}`,
          },
          manifestReady: true,
          offline: false,
        },
      }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(checkDesktopAppUpdate).toHaveBeenCalledWith('stable');
    expect(installDesktopAppUpdate).toHaveBeenCalledWith(NEXT_VERSION, 'stable');
    view?.unmount();
  });
});
