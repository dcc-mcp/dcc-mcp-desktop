import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { WeComBindingPanel } from '../../windows/main/integrations/WeComBindingPanel';
import { beginWecomScanInstall, listWecomInstallations, probeWecomCredentials, registerWecomByo } from '../../api/ecosystemClient';

vi.mock('../../api/ecosystemClient', () => ({
  beginWecomScanInstall: vi.fn(), listWecomInstallations: vi.fn(),
  pollWecomScanStatus: vi.fn(), probeWecomCredentials: vi.fn(),
  reconnectWecomInstallation: vi.fn(), registerWecomByo: vi.fn(), removeWecomInstallation: vi.fn(),
}));
vi.mock('../../stores/useWorkbenchStore', () => ({ useWorkbenchStore: () => ({ showToast: vi.fn() }) }));
vi.mock('../../components/qr/SvgQrCode', () => ({ SvgQrCode: () => null }));

afterEach(() => vi.unstubAllGlobals());

it('opens the dedicated setup form without scanning, probing or requesting a QR session', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(WeComBindingPanel, {
      agentId: 'voxy-lead', agentName: 'DCC Buddy', initialTab: 'existing', setupAction: 'Save and connect',
    }));
  });
  try {
    expect(listWecomInstallations).not.toHaveBeenCalled();
    expect(beginWecomScanInstall).not.toHaveBeenCalled();
    expect(probeWecomCredentials).not.toHaveBeenCalled();
    expect(registerWecomByo).not.toHaveBeenCalled();
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain('Save and connect');
    expect(text).not.toContain('测试连接');
    expect(tree.root.findAllByProps({ type: 'checkbox' })).toHaveLength(0);
  } finally {
    act(() => tree.unmount());
  }
});
