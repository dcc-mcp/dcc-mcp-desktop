import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import {
  CommandReceiptBlock,
  CommandReceiptList,
} from './CommandReceiptBlock';
import ObservabilityView from '../windows/main/ObservabilityView';
import {
  RECEIPT_SCHEMA,
  unsupportedReceiptCapability,
  type CommandReceipt,
} from '../lib/commandReceipts';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeReceipt(overrides: Partial<CommandReceipt> = {}): CommandReceipt {
  return {
    schema: RECEIPT_SCHEMA,
    command_id: 'cargo-test-core',
    run_id: 'run-123',
    attempt: 2,
    execution_node: { kind: 'sandbox', id: 'wsb-01' },
    runtime: 'acp',
    state: 'exited',
    elapsed_ms: 1520,
    exit_code: 1,
    termination_reason: 'exit',
    output_summary: 'test failed: expected 200, got 500',
    output_bounded: true,
    log_artifact: {
      id: 'log-1',
      version: 1,
      file: 'cargo-test-core.log',
      sha256: 'deadbeef',
      bytes: 4096,
      chars: 4096,
      session_id: 'sess-1',
      run_id: 'run-123',
      read_token: 'tok-scoped-read',
    },
    scope: 'command',
    ...overrides,
  };
}

function findButtonByText(root: ReactTestInstance, label: string): ReactTestInstance {
  const buttons = root.findAllByType('button');
  const match = buttons.find((btn) => btn.children.join('').trim() === label);
  if (!match) throw new Error(`Button "${label}" not found`);
  return match;
}

describe('CommandReceiptBlock', () => {
  it('never executes callbacks on mount and only triggers expand/diagnose/retry on explicit clicks', () => {
    const onExpandLog = vi.fn();
    const onDiagnose = vi.fn();
    const onRetry = vi.fn();
    const receipt = makeReceipt();

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        createElement(CommandReceiptBlock, {
          receipt,
          onExpandLog,
          onDiagnose,
          onRetry,
        }),
      );
    });

    expect(onExpandLog).not.toHaveBeenCalled();
    expect(onDiagnose).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();

    const expandBtn = findButtonByText(renderer.root, 'Expand log');
    expect(expandBtn.props.className).toContain('whitespace-nowrap');
    expect(expandBtn.props.className).toContain('shrink-0');

    act(() => {
      expandBtn.props.onClick();
    });
    expect(onExpandLog).toHaveBeenCalledTimes(1);
    expect(onExpandLog).toHaveBeenCalledWith(receipt.log_artifact, receipt);
    expect(onDiagnose).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();

    const logPanel = renderer.root.findByProps({ 'data-testid': 'command-receipt-log-panel' });
    expect(logPanel).toBeDefined();
    const serialized = JSON.stringify(renderer.toJSON());
    expect(serialized).toContain('Summary is bounded to');
    expect(serialized).toContain('1024');
    expect(serialized).not.toContain('secret-redacted');

    // Collapsing must not re-fetch or auto-execute.
    const hideBtn = findButtonByText(renderer.root, 'Hide log');
    act(() => {
      hideBtn.props.onClick();
    });
    expect(onExpandLog).toHaveBeenCalledTimes(1);

    const diagnoseBtn = findButtonByText(renderer.root, 'Ask Agent to Diagnose');
    expect(diagnoseBtn.props.className).toContain('whitespace-nowrap');
    expect(diagnoseBtn.props.className).toContain('shrink-0');
    act(() => {
      diagnoseBtn.props.onClick();
    });
    expect(onDiagnose).toHaveBeenCalledTimes(1);
    expect(onDiagnose.mock.calls[0][0]).toEqual(receipt);
    expect(onDiagnose.mock.calls[0][1]).toContain('cargo-test-core');

    const retryBtn = findButtonByText(renderer.root, 'Retry');
    expect(retryBtn.props.className).toContain('whitespace-nowrap');
    expect(retryBtn.props.className).toContain('shrink-0');
    act(() => {
      retryBtn.props.onClick();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith(receipt);

    act(() => {
      renderer.unmount();
    });
  });

  it('distinguishes stderr warnings, unknown disconnect, local_fallback, and unavailable log artifacts', () => {
    const warnHtml = renderToStaticMarkup(
      createElement(CommandReceiptBlock, {
        receipt: makeReceipt({
          exit_code: 0,
          has_stderr_warning: true,
          log_artifact: undefined,
          log_artifact_unavailable: true,
          local_fallback: true,
        }),
        defaultExpanded: true,
        onRetry: vi.fn(),
        onDiagnose: vi.fn(),
      }),
    );
    expect(warnHtml).toContain('Exit 0 (stderr warning)');
    expect(warnHtml).toContain('local_fallback');
    expect(warnHtml).toContain('Full log artifact unavailable');
    expect(warnHtml).toContain('Ask Agent to Diagnose');
    expect(warnHtml).not.toContain('>Retry<');

    const unknownHtml = renderToStaticMarkup(
      createElement(CommandReceiptBlock, {
        receipt: makeReceipt({
          state: 'unknown',
          exit_code: undefined,
          termination_reason: 'transport_disconnect',
          signal: 'SIGTERM',
        }),
        onRetry: vi.fn(),
        onDiagnose: vi.fn(),
      }),
    );
    expect(unknownHtml).toContain('Unknown (disconnected)');
    expect(unknownHtml).toContain('signal:SIGTERM');
    expect(unknownHtml).not.toContain('>Retry<');
  });

  it('renders CommandReceiptList with deduplication and explicit unsupported capability banner', () => {
    const dup1 = makeReceipt({ state: 'running', exit_code: undefined, output_summary: undefined });
    const dup2 = makeReceipt({ state: 'exited', exit_code: 0, output_summary: 'done' });
    const listHtml = renderToStaticMarkup(
      createElement(CommandReceiptList, {
        receipts: [dup1, dup2],
        capability: {
          status: 'supported',
          runtime: 'codex-app-server',
          source: 'native-command-events',
          supports_exit_code: true,
          supports_output_artifact: true,
          supports_elapsed_ms: true,
        },
      }),
    );
    expect(listHtml).toContain('1 command · supported');
    expect(listHtml).toContain('Exit 0');

    const unsupportedHtml = renderToStaticMarkup(
      createElement(CommandReceiptList, {
        receipts: [],
        capability: unsupportedReceiptCapability('HTTP 404 from older server'),
      }),
    );
    expect(unsupportedHtml).toContain('data-testid="command-receipts-unsupported"');
    expect(unsupportedHtml).toContain('HTTP 404 from older server');
    expect(unsupportedHtml).toContain('0 commands · unsupported');
  });

  it('mounts inside ObservabilityView only when commandReceipts or commandCapability are provided', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(ObservabilityView, {
        events: [],
        buddyEvents: [],
        buddySessions: [],
      }),
    );
    expect(emptyHtml).not.toContain('data-testid="command-receipt-list"');

    const withReceiptsHtml = renderToStaticMarkup(
      createElement(ObservabilityView, {
        events: [],
        buddyEvents: [],
        buddySessions: [],
        commandReceipts: [makeReceipt({ exit_code: 0 })],
        commandCapability: unsupportedReceiptCapability('legacy server'),
      }),
    );
    expect(withReceiptsHtml).toContain('data-testid="command-receipt-list"');
    expect(withReceiptsHtml).toContain('data-testid="command-receipts-unsupported"');
    expect(withReceiptsHtml).toContain('cargo-test-core');
  });
});
