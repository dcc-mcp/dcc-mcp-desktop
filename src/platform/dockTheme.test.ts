import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { resolveWorkbenchHost } from '../stores/useWorkbenchStore';
import { hostTheme } from '../vendor/conversation/HostTheme';
import { resolveDockTheme, submitAction, submitShortcut } from './dockTheme';

function resolve(query: string) {
  return resolveDockTheme(resolveWorkbenchHost(query).hostId);
}

describe('DCC Buddy dock ownership and presentation', () => {
  it.each(['', '?surface=web&dcc=maya', '?surface=mobile&dcc=nuke', '?dcc=maya',
    '?surface=dcc-dock', '?surface=auroraview', '?dccHost=unknown', '?dccHost=not-maya-tools'])(
    'keeps the standalone palette for unrecognized or unbound hosts (%s)', (query) => {
      expect(resolve(query)).toBeUndefined();
    },
  );

  it.each([
    ['?surface=auroraview&dcc=Autodesk%20Maya%202025', 'maya', 'channels', 'viewport', 'enter'],
    ['?surface=dcc-dock&dcc=Blender-4.2', 'blender', 'properties', 'viewport', 'enter'],
    ['?dccHost=SideFX%20Houdini&dcc=maya', 'houdini', 'parameters', 'node', 'ctrlEnter'],
    ['?dccHost=NUKEX', 'nuke', 'graph', 'node', 'ctrlEnter'],
    ['?dccHost=Adobe%20Photoshop', 'photoshop', 'layers', 'pen', 'enter'],
    ['?surface=dcc-dock&dcc=AfterFX', 'aftereffects', 'timeline', 'transport', 'ctrlEnter'],
    ['?dccHost=AutoCAD', 'autocad', 'command', 'command', 'ctrlEnter'],
    ['?dccHost=Cinema4D', 'c4d', 'attributes', 'viewport', 'enter'],
  ])('projects the shared profile for %s', (query, id, surface, input, mode) => {
    const theme = resolve(query)!;
    const attrs = theme.attributes;
    expect(attrs['data-dcc-host']).toBe(id);
    expect(attrs['data-dcc-surface']).toBe(surface);
    expect(attrs['data-dcc-input']).toBe(input);
    expect(attrs['data-dcc-density']).toBe(hostTheme(id)?.density);
    expect(attrs['data-dcc-dock']).toBe(theme.policy.dock);
    expect(theme.submitMode).toBe(mode);
    const markup = renderToStaticMarkup(createElement('div', attrs));
    expect(markup).toContain('data-dcc-host="' + id + '"');
    expect(markup).toContain('--dcc-host-target:' + (input === 'pen' ? '48px' : '44px'));
    expect(markup).toContain('--dcc-host-dark-canvas:');
    expect(markup).toContain('--dcc-host-light-canvas:');
  });

  it('honors only matching, validated native overrides and different default palettes', () => {
    expect(resolveDockTheme('maya')!.attributes.style).not.toEqual(resolveDockTheme('blender')!.attributes.style);
    expect(resolveDockTheme('excel')!.attributes['data-dcc-theme']).toBe('light');
    expect(resolveDockTheme('Maya', { id: 'Nuke', theme: 'light' })).toEqual(resolveDockTheme('maya'));
    const dock = resolveDockTheme('Maya', {
      id: 'Autodesk Maya', theme: 'light', colors: { panel: '#223344', canvas: 'url(invalid)' },
      font: 'Segoe UI', fontSize: 15, submitMode: 'ctrlEnter',
      fields: [{ label: ' Layer ', value: ' Foreground ' }, { label: '', value: 'bad' },
        { label: 'note', value: 'multiline\nvalue' }],
    })!;
    expect(dock.attributes['data-dcc-theme']).toBe('light');
    expect(dock.attributes.style).toMatchObject({ '--dcc-native-panel': '#223344', '--dcc-native-type': '15px' });
    expect(dock.attributes.style).not.toHaveProperty('--dcc-native-canvas');
    expect(dock.submitMode).toBe('ctrlEnter');
    expect(dock.fields).toEqual([{ label: 'Layer', value: 'Foreground' }]);
    expect(resolveDockTheme('maya', { id: 'nuke', fields: dock.fields })!.fields).toEqual([]);
  });

  it('respects host-reserved chords, per-host profile hints and explicit physical font sizes', () => {
    const dock = resolveDockTheme('excel', {
      id: 'Excel', submitMode: 'enter', fontSize: 24, fontSizeUnit: 'device-px', dpi: 144,
    })!;
    expect(dock.submitMode).toBe('ctrlEnter');
    expect(dock.attributes.style).toMatchObject({ '--dcc-native-type': '16px' });
    expect(dock.attributes['data-dcc-specialty']).toBe(dock.policy.specialty);
    expect(resolveDockTheme('Photoshop')!.policy.defaultProfile).toBe('fold');
    expect(resolveDockTheme('ZBrush')!.policy.defaultProfile).toBe('chick');
    expect(resolveDockTheme('Excel', { id: 'Excel', fontSize: 22, fontSizeUnit: 'device-px' })!.attributes.style)
      .not.toHaveProperty('--dcc-native-type');
  });

  it('leaves newlines, host shortcuts and IME confirmation alone', () => {
    const enter = { key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
      isComposing: false, keyCode: 13, repeat: false };
    expect(submitAction(enter)).toBe('send');
    expect(submitAction({ key: 'Escape' }, 'enter')).toBeUndefined();
    expect(submitAction(enter, 'enter')).toBe('send');
    expect(submitAction(enter, 'ctrlEnter')).toBeUndefined();
    expect(submitShortcut('ctrlEnter')).toMatch(/Ctrl.*Enter/);
    expect(submitAction({ ...enter, ctrlKey: true }, 'ctrlEnter')).toBe('send');
    expect(submitAction({ ...enter, metaKey: true }, 'ctrlEnter')).toBe('send');
    expect(submitAction({ ...enter, ctrlKey: true }, 'enter')).toBeUndefined();
    expect(submitAction({ ...enter, repeat: true }, 'enter')).toBe('ignore');
    for (const change of [{ shiftKey: true }, { altKey: true }, { key: 'Tab' }, { keyCode: 229 }, { isComposing: true }]) {
      expect(submitAction({ ...enter, ...change }, 'enter')).toBeUndefined();
    }
  });
});
