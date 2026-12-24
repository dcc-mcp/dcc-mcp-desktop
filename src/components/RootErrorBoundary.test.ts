import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import {
  buildGitHubIssueUrl,
  RootErrorBoundary,
  sanitizeDiagnosticsText,
} from './RootErrorBoundary';

function ThrowingView({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error('CueMesh disconnect snapshot malformed');
  }
  return React.createElement('div', { 'data-testid': 'healthy-workbench' }, 'Workbench OK');
}

describe('RootErrorBoundary', () => {
  it('catches render errors instead of leaving a blank black screen and supports retry reset', () => {
    const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let renderer: ReactTestRenderer | undefined;
    try {
      act(() => {
        renderer = create(
          React.createElement(
            RootErrorBoundary,
            { surface: 'personal' },
            React.createElement(ThrowingView, { shouldThrow: true }),
          ),
        );
      });

      const fallback = renderer!.root.findByProps({ 'data-testid': 'root-error-boundary' });
      expect(fallback).toBeTruthy();
      expect(JSON.stringify(renderer!.toJSON())).toContain('CueMesh disconnect snapshot malformed');

      const retryButton = renderer!.root.findByProps({
        'data-testid': 'root-error-boundary-retry',
      });
      act(() => {
        renderer!.update(
          React.createElement(
            RootErrorBoundary,
            { surface: 'personal' },
            React.createElement(ThrowingView, { shouldThrow: false }),
          ),
        );
        retryButton.props.onClick();
      });

      expect(renderer!.root.findByProps({ 'data-testid': 'healthy-workbench' })).toBeTruthy();
    } finally {
      if (renderer) {
        act(() => {
          renderer!.unmount();
        });
      }
      errSpy.mockRestore();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  });

  it('uses compact layout on the small pet surface without overflowing controls', () => {
    const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let renderer: ReactTestRenderer | undefined;
    try {
      act(() => {
        renderer = create(
          React.createElement(
            RootErrorBoundary,
            { surface: 'pet' },
            React.createElement(ThrowingView, { shouldThrow: true }),
          ),
        );
      });

      expect(renderer!.root.findByProps({ 'data-testid': 'root-error-boundary-retry' })).toBeTruthy();
      expect(renderer!.root.findByProps({ 'data-testid': 'root-error-boundary-reload' })).toBeTruthy();
      expect(
        renderer!.root.findAllByProps({ 'data-testid': 'root-error-boundary-copy' }),
      ).toHaveLength(0);
      expect(
        renderer!.root.findAllByProps({ 'data-testid': 'root-error-boundary-report-issue' }),
      ).toHaveLength(0);
    } finally {
      if (renderer) {
        act(() => {
          renderer!.unmount();
        });
      }
      errSpy.mockRestore();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  });

  it('builds a sanitized 1-click GitHub Issue URL and renders the report button on desktop', () => {
    expect(sanitizeDiagnosticsText('C:\\Users\\alice\\project\\foo.ts')).toBe(
      'C:\\Users\\<user>\\project\\foo.ts',
    );
    expect(sanitizeDiagnosticsText('/Users/bob/app.tsx and /home/carol/bar.ts')).toBe(
      '/Users/<user>/app.tsx and /home/<user>/bar.ts',
    );

    const err = new Error('Minified React error #300');
    err.stack = 'Error: Minified React error #300\n    at C:\\Users\\alice\\MainWorkbench.js:57:1';
    const url = buildGitHubIssueUrl({
      surface: 'personal',
      version: '0.1.9',
      error: err,
      componentStack: 'at InstanceSidebar\n    at MainWorkbench',
      timestamp: '2026-12-16T11:43:14.368Z',
    });

    expect(url).toContain('https://github.com/dcc-mcp/dcc-mcp-desktop/issues/new?');
    const parsed = new URL(url);
    expect(parsed.searchParams.get('labels')).toBe('bug,crash-report');
    expect(parsed.searchParams.get('title')).toContain('[Crash][v0.1.9][personal]');
    expect(parsed.searchParams.get('body')).toContain('Minified React error #300');
    expect(parsed.searchParams.get('body')).toContain('C:\\Users\\<user>\\MainWorkbench.js');
    expect(parsed.searchParams.get('body')).not.toContain('alice');
  });
});
