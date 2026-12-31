import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentWorkspace } from '@auroraview/agent-ui';
import { AgentSurfaceActionPill, AgentIconButton } from '@auroraview/agent-ui/surface-controls';
import { FileReferenceChip } from './WorkspacePrimitives';
import { parseFileReference } from '../../lib/fileUri';

describe('released workspace controls', () => {
  it('adapts selection and line numbers without leaking a local URI', () => {
    const fileRef = parseFileReference('src/tasks.ts#L3-L8')!;
    const html = renderToStaticMarkup(h(FileReferenceChip, { fileRef, onOpen() {} }));
    expect(html).toContain('av-reference-chip');
    expect(html).toContain('src/tasks.ts');
    expect(html).toContain('L3-8');
    expect(html).not.toContain('href=');
  });
  it('uses named toolbar actions, active pills and real preview content', () => {
    const pill = renderToStaticMarkup(h(AgentSurfaceActionPill, { label: 'Inspect', active: true, onClick() {} }));
    expect(pill).toContain('av-surface-pill');
    expect(pill).toContain('aria-pressed="true"');
    const icon = renderToStaticMarkup(h(AgentIconButton, { label: 'Run', dotTone: 'info', icon: 'Run', onClick() {} }));
    expect(icon).toContain('aria-label="Run"');
    expect(icon).toContain('data-tone="info"');
    const workspace = renderToStaticMarkup(h(AgentWorkspace, {
      preview: h('section', { id: 'current-studio' }, 'Existing preview'),
      livePreview: { surfaceId: 'dcc-preview', sessionId: 'session-a', labels: { launch: 'Focus Inspector' } },
      children: 'Current chat',
    }));
    expect(workspace).toContain('Focus Inspector');
    expect(workspace.match(/id="current-studio"/g)).toHaveLength(1);
  });
});
