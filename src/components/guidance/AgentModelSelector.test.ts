import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'react-test-renderer';
import { AgentModelSelector } from './AgentModelSelector';

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => vi.unstubAllGlobals());

describe('AgentModelSelector', () => {
  it('renders a controlled model list with a selected option', () => {
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(createElement(AgentModelSelector, {
        models: [{ value: 'one', label: 'Model One' }, { value: 'two', label: 'Model Two' }],
        value: 'two',
        onChange: () => undefined,
      }));
    });
    const tree = renderer.toJSON();
    expect(JSON.stringify(tree)).toContain('Model Two');
    expect(JSON.stringify(tree)).toContain('agent-model-option-two');
  });

  it('emits the selected model id through the host callback', () => {
    let selected = '';
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(createElement(AgentModelSelector, {
        models: [{ value: 'one', label: 'Model One' }, { value: 'two', label: 'Model Two' }],
        value: 'one',
        onChange: (value) => { selected = value; },
      }));
    });
    const option = renderer.root.findByProps({ 'data-testid': 'agent-model-option-two' });
    act(() => option.props.onClick());
    expect(selected).toBe('two');
  });

  it('filters by model label, value, and provider without changing the host value', () => {
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(createElement(AgentModelSelector, {
        models: [
          { value: 'claude-sonnet', label: 'Sonnet', provider: 'Anthropic' },
          { value: 'gpt-5', label: 'GPT 5', provider: 'OpenAI' },
        ],
        value: 'claude-sonnet',
        onChange: () => undefined,
      }));
    });

    const search = renderer.root.findByProps({ 'aria-label': '搜索模型' });
    act(() => search.props.onChange({ target: { value: 'openai' } }));

    expect(renderer.root.findAllByProps({ 'data-testid': 'agent-model-option-gpt-5' })).toHaveLength(1);
    expect(renderer.root.findAllByProps({ 'data-testid': 'agent-model-option-claude-sonnet' })).toHaveLength(0);
  });

  it('disables option buttons when disabled is true', () => {
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(createElement(AgentModelSelector, {
        models: [{ value: 'one', label: 'Model One' }],
        value: 'one',
        onChange: () => undefined,
        disabled: true,
      }));
    });
    expect(renderer.root.findByProps({ 'data-testid': 'agent-model-option-one' }).props.disabled).toBe(true);
  });
});
