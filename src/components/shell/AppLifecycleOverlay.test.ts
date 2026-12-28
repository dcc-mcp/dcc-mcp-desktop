import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AppLifecycleOverlay } from './AppLifecycleOverlay';

const { state, occlude } = vi.hoisted(() => ({
  state: { bootstrapPhase: 'starting', threads: [] as unknown[], exitingState: 'idle' },
  occlude: vi.fn(),
}));

vi.mock('../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: (select) => select(state),
  resolveAgentDisplayName: () => 'DCC Buddy',
}));
vi.mock('../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: occlude }));
vi.mock('../WorkbenchAvatar', () => ({ WorkbenchAvatar: () => null }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const render = () => renderToStaticMarkup(createElement(AppLifecycleOverlay));

it('keeps cold start still, permits cached interaction and clears activity on completion', () => {
  const cold = render();
  const entry = readFileSync('index.html', 'utf8');
  expect(entry).toContain('id="desktop-startup-label"');
  expect(entry).toContain('id="desktop-startup-dots" class="dc-activity-dots" aria-hidden="true"');
  expect(entry).toContain(cold.match(/src="[^"]+"/)![0]);
  expect(cold).toContain('lifecycle.restoringWorkspace');
  expect(cold).toContain('class="av-agent-dots" data-variant="compact"');
  expect(cold).not.toContain('dc-activity-dots');
  expect(cold).not.toMatch(/dcc-(skeleton|mascot|progress)/);
  expect(occlude).toHaveBeenLastCalledWith(true);

  state.threads = [{}];
  const cached = render();
  expect(cached).toContain('lifecycle.syncingBanner');
  expect(cached).toContain('class="av-agent-dots" data-variant="compact"');
  expect(cached).toContain('pointer-events-none');
  expect(occlude).toHaveBeenLastCalledWith(false);

  state.bootstrapPhase = 'syncing';
  expect(render()).toBe(cached);
  state.bootstrapPhase = 'ready';
  expect(render()).toBe('');
  state.exitingState = 'quitting';
  expect(render()).toContain('lifecycle.goodbyeTitle');
  expect(occlude).toHaveBeenLastCalledWith(true);
});

it('uses the shared motion preference guard for the startup dots', () => {
  const css = readFileSync('src/vendor/conversation/activity-dots.css', 'utf8');
  const shared = readFileSync('node_modules/@auroraview/agent-ui/src/streaming-cards.css', 'utf8');
  expect(shared).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.av-agent-dot,/);
  expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) and \(forced-colors: none\)\s*\{\s*\.dc-activity-dots > span \{ animation:/);
  expect(readFileSync('index.html', 'utf8')).not.toContain('animation:');
});
