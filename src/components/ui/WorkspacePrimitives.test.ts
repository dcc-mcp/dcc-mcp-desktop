import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { AgentChangedFilesCard, AgentChoiceCard, AgentParameterForm, AgentWorkspace } from '@auroraview/agent-ui';
import { AgentSurfaceActionPill, AgentIconButton } from '@auroraview/agent-ui/surface-controls';
import { AgUiInteractiveCard } from '../AgUiWidgets';
import { FileReferenceChip } from './WorkspacePrimitives';
import { parseFileReference } from '../../lib/fileUri';
import * as choices from './choiceIcons';
import { DocumentPreviewCard } from '../../vendor/conversation/DocumentPreviewCard';

describe('released workspace controls', () => {
  it('renders every menu glyph with its requested size and no duplicate accessible title', () => {
    for (const Icon of Object.values(choices)) {
      const html = renderToStaticMarkup(h(Icon, { size: 17, className: 'test-glyph' }));
      expect(html).toContain('width="17"');
      expect(html).toContain('height="17"');
      expect(html).toContain('class="test-glyph"');
      expect(html).toContain('aria-hidden="true"');
      expect(html).not.toMatch(/aria-label|<title|role="img"/);
    }
  });

  it('only hands the original document path to the host after an explicit open', () => {
    const calls: string[][] = [];
    const props = { name: 'Review', path: 'private/shot.hiplc', onOpen: (...args: string[]) => calls.push(args) };
    const html = renderToStaticMarkup(h(DocumentPreviewCard, props));
    expect(html).toContain('data-kind="model3d"');
    expect(html).not.toContain('private/');
    expect(calls).toEqual([]);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let view: ReactTestRenderer | undefined;
    try {
      act(() => { view = create(h(DocumentPreviewCard, props)); });
      act(() => view!.root.findByProps({ 'data-testid': 'agent-artifact-open-btn' }).props.onClick());
    } finally {
      act(() => view?.unmount());
      vi.unstubAllGlobals();
    }
    expect(calls).toEqual([[props.path, props.name]]);
    const readOnly = renderToStaticMarkup(h(DocumentPreviewCard, { ...props, onOpen: undefined }));
    expect(readOnly).not.toContain('agent-artifact-open-btn');
  });

  it('keeps choices and parameter submissions as drafts and resolves original file paths by id', () => {
    const onDraftIntent = vi.fn();
    const onOpenFile = vi.fn();
    const props = { onDraftIntent, onOpenFile };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let view: ReactTestRenderer | undefined;
    try {
      act(() => { view = create(h(AgUiInteractiveCard, { ...props, spec: {
        type: 'ag-ui.choices', options: ['Small', { label: 'Large', value: 'large' }],
      } })); });
      const choice = view!.root.findByType(AgentChoiceCard);
      act(() => choice.props.onSelect(choice.props.options[1]));
      expect(onDraftIntent).toHaveBeenCalledExactlyOnceWith({ edit: 'replace', text: 'large' });
      const staleChoice = choice.props.onSelect;
      act(() => view!.update(h(AgUiInteractiveCard, { ...props, key: 'params', spec: {
        type: 'form', fields: [{ key: 'count', label: 'Count', type: 'number', defaultValue: 1 }],
      } })));
      const form = () => view!.root.findByType(AgentParameterForm).props;
      expect(form().values.count).toBe(1);
      act(() => staleChoice({ id: 'large' }));
      expect(onDraftIntent).toHaveBeenCalledTimes(1);
      act(() => form().onChange('count', 3));
      expect(onDraftIntent).toHaveBeenCalledTimes(1);
      act(() => form().onSubmit(form().values));
      expect(onDraftIntent).toHaveBeenLastCalledWith({ edit: 'replace', text: expect.stringContaining('Count=3') });
      const files = [{ path: '/one/scene.ma' }, { path: '/two/scene.ma' }];
      act(() => view!.update(h(AgUiInteractiveCard, { ...props, key: 'review', spec: { type: 'changed-files', files } })));
      const changes = view!.root.findByType(AgentChangedFilesCard).props;
      expect(changes.files.map((file: { path: string }) => file.path)).toEqual(['scene.ma', 'scene.ma']);
      expect(onOpenFile).not.toHaveBeenCalled();
      act(() => changes.onOpenFile(changes.files[1]));
      expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(files[1].path);
    } finally {
      act(() => view?.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('retains explicit send contracts without submitting a selected choice', () => {
    const onDraftIntent = vi.fn();
    const onSend = vi.fn();
    const props = { onDraftIntent, onSend };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let view: ReactTestRenderer | undefined;
    try {
      act(() => { view = create(h(AgUiInteractiveCard, { ...props, spec: {
        type: 'choices', mode: 'send', options: [{ label: 'Large', value: 'large' }],
      } })); });
      const submit = () => view!.root.findAllByType('button').find(node => node.props['data-testid'] === 'ag-ui-choice-submit')!.props;
      expect(submit().disabled).toBe(true);
      const choice = view!.root.findByType(AgentChoiceCard).props;
      act(() => choice.onSelect(choice.options[0]));
      expect(onSend).not.toHaveBeenCalled();
      expect(onDraftIntent).not.toHaveBeenCalled();
      expect(submit().disabled).toBe(false);
      act(() => submit().onClick());
      expect(onSend).toHaveBeenCalledExactlyOnceWith('large');
      act(() => view!.update(h(AgUiInteractiveCard, { ...props, key: 'send-form', spec: {
        type: 'form', mode: 'send', fields: [{ key: 'count', label: 'Count', type: 'number', defaultValue: 1 }],
      } })));
      const form = () => view!.root.findByType(AgentParameterForm).props;
      expect(form().labels?.submit).toBe('composer.send');
      act(() => form().onChange('count', 3));
      expect(onSend).toHaveBeenCalledTimes(1);
      act(() => form().onSubmit(form().values));
      expect(onSend).toHaveBeenLastCalledWith(expect.stringContaining('Count=3'));
      expect(onDraftIntent).not.toHaveBeenCalled();
    } finally { act(() => view?.unmount()); vi.unstubAllGlobals(); }
  });

  it('uses draft wording and draft staging when the host cannot send', () => {
    const onDraftIntent = vi.fn();
    const onSend = vi.fn();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let view: ReactTestRenderer | undefined;
    try {
      act(() => { view = create(h(AgUiInteractiveCard, { onDraftIntent, spec: {
        type: 'choices', mode: 'send', options: [{ label: 'Large', value: 'large' }],
      } })); });
      expect(view!.root.findAllByProps({ 'data-testid': 'ag-ui-choice-submit' })).toHaveLength(0);
      const choice = view!.root.findByType(AgentChoiceCard).props;
      expect(choice.disabled).toBe(false);
      act(() => choice.onSelect(choice.options[0]));
      expect(onDraftIntent).toHaveBeenCalledExactlyOnceWith({ edit: 'replace', text: 'large' });

      act(() => view!.update(h(AgUiInteractiveCard, { onDraftIntent, key: 'draft-only-form', spec: {
        type: 'form', mode: 'send', fields: [{ key: 'count', label: 'Count', type: 'number', defaultValue: 1 }],
      } })));
      const form = () => view!.root.findByType(AgentParameterForm).props;
      expect(form().disabled).toBe(false);
      expect(form().labels?.submit).toBe('确认参数至对话框');
      act(() => form().onSubmit(form().values));
      expect(onDraftIntent).toHaveBeenLastCalledWith({ edit: 'replace', text: expect.stringContaining('Count=1') });

      act(() => view!.update(h(AgUiInteractiveCard, { onSend, key: 'draft-spec-no-draft-handler', spec: {
        type: 'form', mode: 'draft', fields: [{ key: 'count', label: 'Count', type: 'number', defaultValue: 1 }],
      } })));
      expect(form().disabled).toBe(true);
      expect(form().labels?.submit).toBe('确认参数至对话框');
      act(() => form().onSubmit(form().values));
      expect(onSend).not.toHaveBeenCalled();

      act(() => view!.update(h(AgUiInteractiveCard, { key: 'readonly-send-choice', spec: {
        type: 'choices', mode: 'send', options: [{ label: 'Large', value: 'large' }],
      } })));
      expect(view!.root.findAllByProps({ 'data-testid': 'ag-ui-choice-submit' })).toHaveLength(0);
      expect(view!.root.findByType(AgentChoiceCard).props.disabled).toBe(true);
    } finally { act(() => view?.unmount()); vi.unstubAllGlobals(); }
  });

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
