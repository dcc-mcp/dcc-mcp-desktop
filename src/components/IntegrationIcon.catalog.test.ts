import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import IntegrationIcon from './IntegrationIcon';

function icon(props: ComponentProps<typeof IntegrationIcon>) {
  return renderToStaticMarkup(createElement(IntegrationIcon, props));
}

describe('installed agent icons', () => {
  it.each([
    ['local-CLAUDE_Code-01', 'Claude Code'],
    ['claude desktop', 'Claude'],
    ['local-codex-17', 'Codex'],
    ['GEMINI_CLI', 'Gemini CLI'],
    ['local-GitHub_Copilot-05', 'GithubCopilot'],
    ['OpenCode-01', 'opencode'],
    ['local-Qwen Code-7', 'Qwen'],
    ['local-OpenClaw-02', 'OpenClaw'],
  ])('keeps the original identity of %s while resolving its bundled mark', (integrationId, brand) => {
    const markup = icon({ kind: 'agent', integrationId, size: 20 });
    expect(markup).toContain('title="' + integrationId + '"');
    expect(markup).toContain('<title>' + brand + '</title>');
    expect(markup).toMatch(/<svg\b[^>]*width="20"/);
    expect(markup).toMatch(/<svg\b[^>]*height="20"/);
    expect(markup).not.toContain('grayscale');
    expect(markup).not.toContain('<img');
  });

  it('mutes an installed agent without replacing the default-size glyph', () => {
    const markup = icon({ kind: 'agent', integrationId: '  LOCAL-Cursor-04  ', muted: true });
    expect(markup).toContain('grayscale');
    expect(markup).toContain('<title>Cursor</title>');
    expect(markup).toMatch(/<svg\b[^>]*width="32"/);
  });

  it.each([[16, 15], [32, 24]])('keeps a %dpx unknown agent distinct from a same-name DCC logo', (size, glyph) => {
    const markup = icon({ kind: 'agent', integrationId: 'local-blender-01', size });
    expect(markup).toContain('lucide-bot');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('width="' + glyph + '"');
    expect(markup).not.toContain('<img');
  });
});

describe('DCC catalog icons', () => {
  it.each([
    ['local-HoudiniFX-02', 'SideFX Houdini', '/dcc-logos/houdini.svg'],
    ['@dcc-target:ue5', 'Unreal Engine', '/dcc-logos/unreal.svg'],
    ['LOCAL-NUKEX_03', 'Foundry Nuke', '/dcc-logos/nuke.png'],
    ['ZBrush_CUA-01', 'Maxon ZBrush', '/dcc-logos/zbrush.jpg'],
    ['local-substance3d_designer-01', 'Substance 3D Designer', '/dcc-logos/substance-designer.svg'],
  ])('resolves %s to its catalog name and a decorative bundled asset', (integrationId, label, src) => {
    const markup = icon({ kind: 'dcc', integrationId, size: 24 });
    expect(markup).toContain('title="' + label + '"');
    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="' + label + ' icon"');
    const images = markup.match(/<img\b[^>]*>/g) ?? [];
    expect(images).toHaveLength(1);
    const [image] = images;
    expect(image).toContain('src="' + src + '"');
    expect(image).toContain('alt=""');
    expect(image).toContain('width="24"');
    expect(image).toContain('height="24"');
    expect(image).toContain('draggable="false"');
    expect(markup).not.toContain('grayscale');
  });

  it('retains an asset for a hidden catalog entry without inventing a visible product label', () => {
    const markup = icon({ kind: 'dcc', integrationId: 'local-tiled-07', muted: true });
    expect(markup).toContain('aria-label="local-tiled-07 icon"');
    expect(markup).toMatch(/<img\b[^>]*src="\/dcc-logos\/tiled.png"/);
    expect(markup).toContain('grayscale');
  });

  it('uses the canonical product name even when the catalog has no image', () => {
    const markup = icon({ kind: 'dcc', integrationId: 'local-modo-22', size: 16 });
    expect(markup).toContain('aria-label="Foundry Modo icon"');
    expect(markup).toContain('lucide-box');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('width="14"');
    expect(markup).not.toContain('<img');
  });

  it('treats an unknown asset-like ID as an escaped label, never as an image source', () => {
    const markup = icon({ kind: 'dcc', integrationId: 'qa/paint & ink.svg', muted: true });
    expect(markup).toContain('aria-label="qa/paint &amp; ink.svg icon"');
    expect(markup).toContain('lucide-box');
    expect(markup).toContain('width="24"');
    expect(markup).not.toContain('<img');
    expect(markup).not.toContain('src=');
  });

  it('does not treat inherited names as a local logo', () => {
    const markup = icon({ kind: 'dcc', integrationId: 'constructor' });
    expect(markup).not.toContain('<img');
    expect(markup).toContain('lucide-box');
  });
});
