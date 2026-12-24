import { describe, expect, it } from 'vitest';
import { safeMarkdownUrlTransform } from './fileUri';
import {
  DEFAULT_AGENT_LINK_REGISTRY,
  buildAppRouteUri,
  buildCommandLinkUri,
} from '@auroraview/agent-ui/link-protocol';

describe('extensible action-link protocol integration', () => {
  it('permits built-in action schemes and blocks executable script schemes', () => {
    const cmdUri = buildCommandLinkUri({
      command: 'dccmcp status --json',
      cwd: 'C:/workspace',
    });
    expect(safeMarkdownUrlTransform(cmdUri)).toBe(cmdUri);
    expect(safeMarkdownUrlTransform(buildAppRouteUri('tasks', { tab: 'issues' }))).toBe(
      'app://tasks?tab=issues',
    );
    expect(safeMarkdownUrlTransform('teach://blender-extrude-demo?step=1')).toBe(
      'teach://blender-extrude-demo?step=1',
    );
    expect(safeMarkdownUrlTransform('issue://DCC-108')).toBe('issue://DCC-108');
    expect(safeMarkdownUrlTransform('pr://dcc-mcp/dcc-mcp-desktop/12')).toBe(
      'pr://dcc-mcp/dcc-mcp-desktop/12',
    );
    expect(safeMarkdownUrlTransform('javascript:alert(1)')).toBe('');
    expect(safeMarkdownUrlTransform('vbscript:msgbox(1)')).toBe('');
    expect(safeMarkdownUrlTransform('data:text/html,<b>x</b>')).toBe('');
  });

  it('recognizes dynamically registered custom schemes in URL transform', () => {
    DEFAULT_AGENT_LINK_REGISTRY.register({
      scheme: 'pipeline',
      defaultSafetyTier: 'safe',
      iconKind: 'custom',
    });
    try {
      expect(safeMarkdownUrlTransform('pipeline://shot/SH020')).toBe('pipeline://shot/SH020');
      const parsed = DEFAULT_AGENT_LINK_REGISTRY.parse('pipeline://shot/SH020');
      expect(parsed?.scheme).toBe('pipeline');
      expect(parsed?.target).toBe('shot/SH020');
    } finally {
      DEFAULT_AGENT_LINK_REGISTRY.unregister('pipeline');
    }
  });
});
