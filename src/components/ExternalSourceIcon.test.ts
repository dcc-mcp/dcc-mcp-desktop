import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExternalSourceIcon, externalSourceLabel, normalizeExternalSourceId } from './ExternalSourceIcon';
import IntegrationIcon from './IntegrationIcon';

const render = (id: string, size: number) => [
  renderToStaticMarkup(createElement(IntegrationIcon, { kind: 'agent', integrationId: id, size })),
  renderToStaticMarkup(createElement(ExternalSourceIcon, { source: id, size, showTooltip: true })),
];

describe('first-run assistant marks', () => {
  it.each([
    ['codex', 'Codex', 'Codex'],
    ['claude-code', 'Claude Code', 'Claude Code'],
    ['github-copilot', 'GitHub Copilot CLI', 'GithubCopilot'],
    ['gemini-cli', 'Gemini CLI', 'Gemini CLI'],
    ['openclaw', 'OpenClaw', 'OpenClaw'],
    ['opencode', 'OpenCode', 'opencode'],
    ['codebuddy', 'CodeBuddy', 'CodeBuddy'],
    ['workbuddy', 'WorkBuddy', 'WorkBuddy'],
    ['cursor', 'Cursor', 'Cursor'],
    ['qwen-code', 'Qwen Code', 'Qwen'],
    ['pi', 'Pi', 'Pi'],
    ['antigravity', 'Google Antigravity', 'Antigravity'],
    ['agy', 'Google Antigravity', 'Antigravity'],
    ['AGY.EXE', 'Google Antigravity', 'Antigravity'],
    ['antigravity.cmd', 'Google Antigravity', 'Antigravity'],
    ['gemini', 'Gemini CLI', 'Gemini CLI'],
  ])('fits the correct bundled %s mark in an accessible transparent square', (id, name, title) => {
    for (const size of [16, 20, 32]) {
      for (const html of render(id, size)) {
        expect(html).toContain('role="img"');
        expect(html).toContain('aria-label="' + name + '"');
        expect(html).toContain('<title>' + title + '</title>');
        expect(html).toContain('width:' + size + 'px');
        expect(html).toContain('height:' + size + 'px');
        expect(html).toMatch(new RegExp('<svg[^>]+width="' + size + '"'));
        expect(html).toMatch(new RegExp('<svg[^>]+height="' + size + '"'));
        expect(html).toMatch(/<svg[^>]+viewBox="0 0 24 24"/);
        expect(html).not.toMatch(/overflow-hidden|rounded-|background:|clip-path:|object-cover|lucide-(?:bot|sparkles)/);
      }
    }
  });

  it('uses the Gemini CLI color terminal, distinct from Gemini chat and Antigravity', () => {
    for (const html of render('gemini-cli', 20)) {
      expect(html).toContain('<linearGradient');
      expect(html).toContain('lobe-icons-gemini-cli');
      expect(html).not.toContain('<title>Gemini</title>');
      expect(html).not.toContain('Antigravity');
    }
  });

  it('labels prerequisites separately without depicting npm as the Node.js brand', () => {
    for (const [id, name] of [['node', 'Node.js'], ['nodejs', 'Node.js'], ['npm', 'npm']]) {
      for (const html of render(id, 20)) {
        expect(html).toContain('aria-label="' + name + '"');
        expect(html).toContain('/branding/tools/' + (id === 'npm' ? 'npm' : 'nodejs') + '.svg');
        expect(html).not.toContain('/branding/tools/' + (id === 'npm' ? 'nodejs' : 'npm') + '.svg');
        expect(html).toContain('<img');
        expect(html).toContain('width="20" height="20"');
        expect(html).not.toMatch(/lucide-(?:bot|sparkles|package)|<title>Pi/);
      }
    }
  });

  it('does not change session routing or resolve executable paths as product IDs', () => {
    expect(normalizeExternalSourceId('workbuddy-code')).toBe('workbuddy');
    expect(normalizeExternalSourceId('openclaw')).toBe('openmausbot');
    expect(normalizeExternalSourceId('agy')).toBe('antigravity');
    expect(externalSourceLabel('agy')).toBe('Google Antigravity');
    expect(externalSourceLabel('openclaw')).toBe('OpenClaw');
    expect(render('C:\\fixture\\agy.exe', 20)[0]).toContain('lucide-bot');
    expect(render('gemini-preview', 20)[0]).toContain('lucide-bot');
  });
});
