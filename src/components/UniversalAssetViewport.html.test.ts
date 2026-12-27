import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { LoadedWorkspaceFile } from '../types/workbench';
import { UniversalAssetViewport } from './UniversalAssetViewport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeHtmlFile(overrides: Partial<LoadedWorkspaceFile> = {}): LoadedWorkspaceFile {
  return {
    name: 'voxy-4dcc-delivery-report.html',
    path: 'reports/voxy-4dcc-delivery-report.html',
    ext: '.html',
    language: 'html',
    updatedAt: '2026-12-27T00:00:00Z',
    mediaKind: 'html',
    exists: true,
    sizeBytes: 256,
    content: '<!doctype html><html><body><h1>Voxy Report</h1><script>window.__ok = true;</script></body></html>',
    mediaUrl: 'http://127.0.0.1:17475/api/workspace/raw?path=reports/voxy-4dcc-delivery-report.html',
    ...overrides,
  };
}

describe('UniversalAssetViewport HTML sandbox isolation', () => {
  it('switches a static report from a validated URL to isolated text when the source changes', () => {
    const content = '<h1>Approved shot</h1>';
    let view!: ReactTestRenderer;
    const report = (mediaUrl: string) => React.createElement(UniversalAssetViewport, {
      file: makeHtmlFile({ content, mediaUrl }), studioOrigin: 'http://127.0.0.1:17475',
      onOpenFile: vi.fn(), onAskAgentToGenerate: vi.fn(),
    });
    act(() => { view = create(report('/reports/review.html')); });
    expect(view.root.findByType('iframe').props.src).toBe('/reports/review.html');
    expect(view.root.findByType('iframe').props.srcDoc).toBeUndefined();
    act(() => { view.update(report('//rejected.invalid/untrusted.html')); });
    const { props } = view.root.findByType('iframe');
    expect(props.srcDoc).toBe(content);
    expect(props.src).toBeUndefined();
    expect(props.sandbox).toBe('allow-scripts');
    expect(props.referrerPolicy).toBe('no-referrer');
    act(() => view.unmount());
  });

  it('renders HTML previews in an opaque allow-scripts sandbox with no-referrer and prefers safe src', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        React.createElement(UniversalAssetViewport, {
          file: makeHtmlFile(),
          studioOrigin: 'http://127.0.0.1:17475',
          onOpenFile: vi.fn(),
          onAskAgentToGenerate: vi.fn(),
        }),
      );
    });

    const iframe = renderer.root.findByType('iframe');
    expect(iframe.props.sandbox).toBe('allow-scripts');
    expect(String(iframe.props.sandbox)).not.toContain('allow-same-origin');
    expect(iframe.props.referrerPolicy).toBe('no-referrer');
    expect(iframe.props.src).toBe(
      'http://127.0.0.1:17475/api/workspace/raw?path=reports/voxy-4dcc-delivery-report.html',
    );
    expect(iframe.props.srcDoc).toBeUndefined();

    const badge = renderer.root.findByProps({ 'data-testid': 'html-sandbox-badge' });
    expect(badge).toBeTruthy();

    // Toggling source mode switches cleanly from iframe to <pre> and back
    const toggleBtn = renderer.root.findByType('button');
    act(() => {
      toggleBtn.props.onClick();
    });
    expect(renderer.root.findAllByType('iframe')).toHaveLength(0);
    const pre = renderer.root.findByType('pre');
    expect(pre.props.children).toContain('<h1>Voxy Report</h1>');

    act(() => {
      renderer.unmount();
    });
  });

  it('blocks unsafe javascript: mediaUrl when HTML content is empty', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        React.createElement(UniversalAssetViewport, {
          file: makeHtmlFile({
            content: '',
            mediaUrl: 'javascript:alert(document.domain)',
          }),
          studioOrigin: 'http://127.0.0.1:17475',
          onOpenFile: vi.fn(),
          onAskAgentToGenerate: vi.fn(),
        }),
      );
    });

    expect(renderer.root.findAllByType('iframe')).toHaveLength(0);
    const blocked = renderer.root.findByProps({ 'data-testid': 'html-preview-blocked' });
    expect(blocked).toBeTruthy();

    act(() => {
      renderer.unmount();
    });
  });
});
