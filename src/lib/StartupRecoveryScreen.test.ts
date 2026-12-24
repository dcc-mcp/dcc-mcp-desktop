import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StartupRecoveryScreenProps } from './StartupRecoveryScreen';

const { openExternalUrl, quitApp, t } = vi.hoisted(() => ({
  openExternalUrl: vi.fn(),
  quitApp: vi.fn(),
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
vi.mock('../api/tauriCommands', () => ({ quitApp }));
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
  it('renders the current version, unknown floor, and official releases link on missing manifest', async () => {
    const html = await renderRecovery({
      reason: 'newerProfile',
      probe: { compatibleRelease: null, manifestReady: false, offline: false },
    });
    expect(html).toContain('data-recovery-reason="newerProfile"');
    expect(html).toContain('检查兼容版本');
    expect(html).toContain('当前版本：v0.1.17');
    expect(html).toContain('官方尚未发布已验证的兼容安装包');
    expect(html).toContain('https://github.com/dcc-mcp/dcc-mcp-desktop/releases');
    expect(html).toContain('查看发布说明');
    expect(html).toContain('现有用户数据未被修改');
  });

  it('keeps the known required version even when the probe is below that floor', async () => {
    const html = await renderRecovery({
      reason: 'newerProfile',
      requiredVersion: '0.1.18',
      probe: {
        compatibleRelease: {
          version: '0.1.16',
          downloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.16',
          notesUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.16',
        },
        manifestReady: true,
        offline: false,
      },
    });
    expect(html).toContain('data-testid="startup-recovery-primary"');
    expect(html).toContain('最低兼容版本：v0.1.18 或更高');
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it('shows the verified candidate when no higher floor is known', async () => {
    const html = await renderRecovery({
      reason: 'newerProfile',
      probe: {
        compatibleRelease: {
          version: '0.1.18',
          downloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18',
          notesUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18',
        },
        manifestReady: true,
        offline: false,
      },
    });
    expect(html).toContain('最低兼容版本：v0.1.18 或更高');
    expect(html).toContain('检查并下载兼容版本');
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
      requiredVersion: '0.1.18',
      probe: { compatibleRelease: null, manifestReady: false, offline: false },
    });
    expect(html).toContain('最低兼容版本：v0.1.18 或更高');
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
});
