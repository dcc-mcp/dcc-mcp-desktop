import { describe, expect, it } from 'vitest';
import { buildPersonalConnectorCatalog } from './personalAgentConnectors';

describe('buildPersonalConnectorCatalog', () => {
  it('keeps provider evidence separate from future MCP or CLI targets', () => {
    const rows = buildPersonalConnectorCatalog({
      plugins: [
        {
          id: 'github', name: 'GitHub', publisher: 'CueMesh', category: 'dev', version: '1',
          iconBg: '', iconFg: '', monogram: 'GH', isBuiltInDefault: true, installed: true,
          enabled: true, transport: 'streamable-http', endpoint: '', authType: 'bearer',
          repoUrl: '', summaryZh: '', summaryEn: '', summaryJa: '', mcpServers: [],
          bundledSkills: [], configKeyLabel: '', configuredSecretMasked: '', boundAgentIds: [],
          runtimeStatus: 'ready', runtimeDetail: 'verified github route',
        },
      ],
    });

    expect(rows.find((row) => row.id === 'github')).toMatchObject({
      status: 'connected', source: 'plugin',
    });
    expect(rows.find((row) => row.id === 'outlook')).toMatchObject({
      status: 'available', source: 'catalog', transport: 'oauth',
    });
    expect(rows.find((row) => row.id === 'gmail')).toMatchObject({
      status: 'available', source: 'catalog',
    });
  });

  it('uses enabled message channels and MCP servers as connection evidence', () => {
    const rows = buildPersonalConnectorCatalog({
      channels: [
        {
          id: 'wecom-1', agentId: 'voxy-lead', platform: 'wecom', botName: '制作群',
          enabled: true, autoReply: true, callbackUrl: '',
        },
        {
          id: 'wechat-disabled', agentId: 'voxy-lead', platform: 'wechat', botName: '旧群',
          enabled: false, autoReply: true, callbackUrl: '',
        },
      ],
      mcpServers: [{
        id: 'gmail-mcp', name: 'Gmail MCP', transport: 'streamable-http',
        endpoint: 'http://127.0.0.1:9000/mcp', enabled: true,
      }],
    });

    expect(rows.find((row) => row.id === 'wecom')).toMatchObject({
      status: 'connected', configuredRef: 'wecom-1',
    });
    expect(rows.find((row) => row.id === 'wechat')?.status).toBe('not_configured');
    expect(rows.find((row) => row.id === 'gmail')).toMatchObject({
      status: 'connected', source: 'mcp', configuredRef: 'gmail-mcp',
    });
    expect(rows.find((row) => row.id === 'custom')).toMatchObject({
      status: 'connected', configuredRef: 'gmail-mcp',
    });
  });
});
