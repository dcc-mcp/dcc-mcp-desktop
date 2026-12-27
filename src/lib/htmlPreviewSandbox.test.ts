import { describe, expect, it } from 'vitest';
import {
  HTML_PREVIEW_REFERRER_POLICY,
  HTML_PREVIEW_SANDBOX,
  isSafeHtmlPreviewUrl,
  resolveHtmlPreviewBinding,
} from './htmlPreviewSandbox';

describe('htmlPreviewSandbox', () => {
  it('enforces opaque-origin script-only sandboxing without allow-same-origin', () => {
    expect(HTML_PREVIEW_SANDBOX).toBe('allow-scripts');
    expect(HTML_PREVIEW_SANDBOX).not.toContain('allow-same-origin');
    expect(HTML_PREVIEW_REFERRER_POLICY).toBe('no-referrer');
  });

  it('validates safe preview URLs and rejects active or local-file schemes', () => {
    expect(isSafeHtmlPreviewUrl('http://127.0.0.1:17475/api/workspace/raw?path=report.html')).toBe(true);
    expect(isSafeHtmlPreviewUrl('https://example.com/report.html')).toBe(true);
    expect(isSafeHtmlPreviewUrl('blob:http://127.0.0.1:1420/abc-123')).toBe(true);
    expect(isSafeHtmlPreviewUrl('/reports/voxy-4dcc-delivery-report.html')).toBe(true);

    expect(isSafeHtmlPreviewUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHtmlPreviewUrl('JAVASCRIPT:alert(1)')).toBe(false);
    expect(isSafeHtmlPreviewUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeHtmlPreviewUrl('file:///C:/Windows/win.ini')).toBe(false);
    expect(isSafeHtmlPreviewUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeHtmlPreviewUrl('//evil.example/report.html')).toBe(false);
    expect(isSafeHtmlPreviewUrl('/\\evil.example/report.html')).toBe(false);
    expect(isSafeHtmlPreviewUrl('/\n/evil.example/report.html')).toBe(false);
    expect(isSafeHtmlPreviewUrl('/\r/evil.example/report.html')).toBe(false);
    expect(isSafeHtmlPreviewUrl('/\t/evil.example/report.html')).toBe(false);
    expect(isSafeHtmlPreviewUrl('not a valid url')).toBe(false);
    expect(isSafeHtmlPreviewUrl('   ')).toBe(false);
    expect(isSafeHtmlPreviewUrl(null)).toBe(false);
    expect(isSafeHtmlPreviewUrl(undefined)).toBe(false);
  });

  it.each([
    'https://user@reports.invalid/report.html', 'blob:javascript:alert(1)', 'blob:file:///report.html',
    'blob:null/', 'blob:invalid', 'blob:nodedata:invalid', 'blob:https://user@site.invalid/test',
    'blob:https://example.org/', 'http:invalid', 'https:report.html',
  ])('rejects a malformed or credential-bearing document URL %s', mediaUrl => {
    expect(resolveHtmlPreviewBinding({ mediaUrl })).toMatchObject({ mode: 'blocked', reason: 'unsafe-url' });
    expect(resolveHtmlPreviewBinding({ mediaUrl, content: '<p>Local report</p>' })).toMatchObject({
      mode: 'srcDoc', srcDoc: '<p>Local report</p>', sandbox: 'allow-scripts', referrerPolicy: 'no-referrer',
    });
  });

  it('supports the object URLs used by local imports in the browser, embedded shell and fixture host', () => {
    expect(isSafeHtmlPreviewUrl('blob:null/qa-resource')).toBe(true);
    expect(isSafeHtmlPreviewUrl('blob:tauri://localhost/qa-resource')).toBe(true);
    const mediaUrl = URL.createObjectURL(new Blob(['<p>Review</p>'], { type: 'text/html' }));
    try {
      expect(resolveHtmlPreviewBinding({ content: '<p>Review</p>', mediaUrl })).toMatchObject({
        mode: 'src', src: mediaUrl, sandbox: 'allow-scripts', referrerPolicy: 'no-referrer',
      });
    } finally {
      URL.revokeObjectURL(mediaUrl);
    }
  });

  it('prefers a validated URL even for a complete static report', () => {
    const binding = resolveHtmlPreviewBinding({
      content: '<!doctype html><h1>Delivery Report</h1>',
      mediaUrl: 'http://127.0.0.1:17475/api/workspace/raw?path=report.html',
    });

    expect(binding).toEqual({
      mode: 'src',
      src: 'http://127.0.0.1:17475/api/workspace/raw?path=report.html',
      sandbox: 'allow-scripts',
      referrerPolicy: 'no-referrer',
    });
  });

  it.each([
    '<img src="./frame.png">',
    '<link href="../report.css" rel="stylesheet">',
    '<script>draw()</script>',
    '<button onclick="next()">Next</button>',
    '<style>body { background: url(frame.png) }</style>',
  ])('keeps a validated document URL for resources or interactive content %s', content => {
    const mediaUrl = '/reports/board.html';
    expect(resolveHtmlPreviewBinding({ content, mediaUrl })).toEqual({
      mode: 'src', src: mediaUrl, sandbox: 'allow-scripts', referrerPolicy: 'no-referrer',
    });
    expect(resolveHtmlPreviewBinding({ content, mediaUrl: 'file:///report.html' })).toMatchObject({
      mode: 'srcDoc', srcDoc: content, sandbox: 'allow-scripts', referrerPolicy: 'no-referrer',
    });
  });

  it('falls back to isolated srcDoc when mediaUrl is absent or unsafe', () => {
    expect(
      resolveHtmlPreviewBinding({
        content: '<!doctype html><h1>Inline Report</h1>',
        mediaUrl: '',
      }),
    ).toEqual({
      mode: 'srcDoc',
      srcDoc: '<!doctype html><h1>Inline Report</h1>',
      sandbox: 'allow-scripts',
      referrerPolicy: 'no-referrer',
    });

    expect(
      resolveHtmlPreviewBinding({
        content: '<!doctype html><h1>Inline Report</h1>',
        mediaUrl: 'javascript:alert(1)',
      }),
    ).toEqual({
      mode: 'srcDoc',
      srcDoc: '<!doctype html><h1>Inline Report</h1>',
      sandbox: 'allow-scripts',
      referrerPolicy: 'no-referrer',
    });
  });

  it('falls back to sandboxed src when content is absent and mediaUrl is safe', () => {
    const binding = resolveHtmlPreviewBinding({
      content: '   ',
      mediaUrl: '  https://studio.local/reports/summary.html  ',
    });

    expect(binding).toEqual({
      mode: 'src',
      src: 'https://studio.local/reports/summary.html',
      sandbox: 'allow-scripts',
      referrerPolicy: 'no-referrer',
    });
  });

  it('falls back to sandboxed src when content is a truncated 64k prefix and mediaUrl is safe', () => {
    const binding = resolveHtmlPreviewBinding({
      content: 'a'.repeat(64_000),
      mediaUrl: 'http://127.0.0.1:17475/api/workspace/raw?path=large-report.html',
    });

    expect(binding).toEqual({
      mode: 'src',
      src: 'http://127.0.0.1:17475/api/workspace/raw?path=large-report.html',
      sandbox: 'allow-scripts',
      referrerPolicy: 'no-referrer',
    });
  });

  it('blocks unsafe URLs and empty payloads cleanly', () => {
    expect(
      resolveHtmlPreviewBinding({
        content: '',
        mediaUrl: 'javascript:window.parent.postMessage("pwn", "*")',
      }),
    ).toEqual({
      mode: 'blocked',
      reason: 'unsafe-url',
      sandbox: 'allow-scripts',
      referrerPolicy: 'no-referrer',
    });

    expect(
      resolveHtmlPreviewBinding({
        content: '',
        mediaUrl: '',
      }),
    ).toEqual({
      mode: 'blocked',
      reason: 'empty',
      sandbox: 'allow-scripts',
      referrerPolicy: 'no-referrer',
    });
  });
});
