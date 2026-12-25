import { describe, expect, it } from 'vitest';
import type { RunApproval } from './client';
import {
  buildTextualApprovalFallback,
  STRUCTURED_APPROVAL_SCHEMA,
  STRUCTURED_APPROVAL_SOURCE,
  validateStructuredApprovalUi,
} from './structuredApproval';

const EXPIRES_AT = '2026-12-01T00:00:30Z';

function makeApproval(overrides: Partial<RunApproval> = {}): RunApproval {
  return {
    run_id: 'run-a',
    approval_id: 'approval-a',
    title: 'Run Maya command',
    detail: 'Inspect active selection',
    expires_at: EXPIRES_AT,
    options: [
      { id: 'allow', kind: 'allow_once', label: 'Allow once' },
      { id: 'reject', kind: 'reject_once', label: 'Reject once' },
    ],
    ...overrides,
  };
}

function makeRuntimeUi(overrides: Record<string, unknown> = {}, propOverrides: Record<string, unknown> = {}) {
  return {
    schema: STRUCTURED_APPROVAL_SCHEMA,
    source: STRUCTURED_APPROVAL_SOURCE,
    session_id: 'session-a',
    run_id: 'run-a',
    component: 'runtime_approval',
    props: {
      approval_id: 'approval-a',
      expires_at: EXPIRES_AT,
      title: 'Run Maya command',
      detail: 'Inspect active selection',
      options: [
        { id: 'allow', kind: 'allow_once', label: 'Allow once' },
        { id: 'reject', kind: 'reject_once', label: 'Reject once' },
      ],
      ...propOverrides,
    },
    fallback_text: 'This run requested permission.',
    ...overrides,
  };
}

function makeTextUi(overrides: Record<string, unknown> = {}, propOverrides: Record<string, unknown> = {}) {
  return {
    schema: STRUCTURED_APPROVAL_SCHEMA,
    source: STRUCTURED_APPROVAL_SOURCE,
    session_id: 'session-a',
    run_id: 'run-a',
    component: 'text',
    props: {
      text: 'Approval details in plain text.',
      ...propOverrides,
    },
    fallback_text: 'Fallback text.',
    ...overrides,
  };
}

describe('validateStructuredApprovalUi', () => {
  it('accepts valid runtime_approval and text projections', () => {
    const approval = makeApproval();
    const runtimeResult = validateStructuredApprovalUi(makeRuntimeUi(), { sessionId: 'session-a', approval });
    expect(runtimeResult).toEqual({
      ok: true,
      kind: 'runtime_approval',
      scope: {
        origin: STRUCTURED_APPROVAL_SOURCE,
        session_id: 'session-a',
        run_id: 'run-a',
        approval_id: 'approval-a',
      },
      title: 'Run Maya command',
      detail: 'Inspect active selection',
      expires_at: EXPIRES_AT,
      options: approval.options,
      fallback_text: 'This run requested permission.',
    });

    const nullProtoUi = Object.assign(Object.create(null), makeTextUi());
    const textResult = validateStructuredApprovalUi(nullProtoUi, { sessionId: 'session-a', approval });
    expect(textResult).toEqual({
      ok: true,
      kind: 'text',
      scope: {
        origin: STRUCTURED_APPROVAL_SOURCE,
        session_id: 'session-a',
        run_id: 'run-a',
        approval_id: 'approval-a',
      },
      text: 'Approval details in plain text.',
      fallback_text: 'Fallback text.',
    });
  });

  it('rejects malformed envelopes, schemas, sources, scopes, and components', () => {
    const approval = makeApproval();
    const expected = { sessionId: 'session-a', approval };

    expect(validateStructuredApprovalUi(null, expected)).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi([], expected)).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(new Date(), expected)).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({ schema: 'other/v1' }), expected))
      .toEqual({ ok: false, reason: 'unsupported_schema' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({ extra: true }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    const withSymbol = makeRuntimeUi();
    Object.defineProperty(withSymbol, Symbol('extra'), { value: 1 });
    expect(validateStructuredApprovalUi(withSymbol, expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({ source: 'user_ui' }), expected))
      .toEqual({ ok: false, reason: 'invalid_source' });

    expect(validateStructuredApprovalUi(makeRuntimeUi(), { sessionId: 'session-a', approval: null as unknown as RunApproval }))
      .toEqual({ ok: false, reason: 'invalid_approval' });
    expect(validateStructuredApprovalUi(makeRuntimeUi(), { sessionId: 'bad session', approval }))
      .toEqual({ ok: false, reason: 'invalid_approval' });
    expect(validateStructuredApprovalUi(makeRuntimeUi(), { sessionId: 'session-a', approval: makeApproval({ run_id: 'a'.repeat(300) }) }))
      .toEqual({ ok: false, reason: 'invalid_approval' });
    expect(validateStructuredApprovalUi(makeRuntimeUi(), { sessionId: 'session-a', approval: makeApproval({ approval_id: '' }) }))
      .toEqual({ ok: false, reason: 'invalid_approval' });
    expect(validateStructuredApprovalUi(makeRuntimeUi(), { sessionId: 'session-a', approval: makeApproval({ expires_at: 'not-a-date' }) }))
      .toEqual({ ok: false, reason: 'invalid_approval' });

    expect(validateStructuredApprovalUi(makeRuntimeUi({ session_id: 'session-b' }), expected))
      .toEqual({ ok: false, reason: 'session_mismatch' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({ run_id: 'run-b' }), expected))
      .toEqual({ ok: false, reason: 'run_mismatch' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({ fallback_text: 'bad\u0000text' }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({ fallback_text: 'x'.repeat(800) }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({ component: 'button' }), expected))
      .toEqual({ ok: false, reason: 'unsupported_component' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({ props: 'invalid' }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
  });

  it('rejects invalid text and runtime_approval props and option mismatches', () => {
    const approval = makeApproval();
    const expected = { sessionId: 'session-a', approval };

    expect(validateStructuredApprovalUi(makeTextUi({}, { text: '   ' }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeTextUi({}, { text: '<script>' }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeTextUi({}, { text: 'ok', extra: 1 }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeTextUi({}, { text: 123 }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });

    expect(validateStructuredApprovalUi(makeRuntimeUi({}, { extra: true }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({}, { approval_id: 'other' }), expected))
      .toEqual({ ok: false, reason: 'approval_mismatch' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({}, { expires_at: '2026-12-01T00:01:00Z' }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({}, { title: '' }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({}, { detail: '<b>unsafe</b>' }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({}, { options: [] }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(makeRuntimeUi({}, { options: 'not-array' }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });

    const nineOptions = Array.from({ length: 9 }, (_, i) => ({ id: `opt-${i}`, kind: 'allow_once', label: `Option ${i}` }));
    expect(validateStructuredApprovalUi(makeRuntimeUi({}, { options: nineOptions }), expected))
      .toEqual({ ok: false, reason: 'invalid_payload' });

    expect(validateStructuredApprovalUi(makeRuntimeUi(), { sessionId: 'session-a', approval: makeApproval({ options: [] }) }))
      .toEqual({ ok: false, reason: 'invalid_approval' });
    expect(validateStructuredApprovalUi(
      makeRuntimeUi(),
      { sessionId: 'session-a', approval: makeApproval({ options: [{ id: 'bad id', kind: 'allow_once', label: 'Bad' }] }) },
    )).toEqual({ ok: false, reason: 'invalid_approval' });
    expect(validateStructuredApprovalUi(
      makeRuntimeUi(),
      {
        sessionId: 'session-a',
        approval: makeApproval({
          options: [
            { id: 'dup', kind: 'allow_once', label: 'First' },
            { id: 'dup', kind: 'reject_once', label: 'Second' },
          ],
        }),
      },
    )).toEqual({ ok: false, reason: 'invalid_approval' });

    expect(validateStructuredApprovalUi(
      makeRuntimeUi({}, {
        options: [
          { id: 'allow', kind: 'allow_once', label: 'Allow once' },
          { id: 'reject', kind: 'allow_once', label: 'Spoofed' },
        ],
      }),
      expected,
    )).toEqual({ ok: false, reason: 'option_mismatch' });
    expect(validateStructuredApprovalUi(
      makeRuntimeUi({}, { options: [{ id: 'allow', kind: 'allow_once', label: 'Allow once' }] }),
      expected,
    )).toEqual({ ok: false, reason: 'option_mismatch' });
    expect(validateStructuredApprovalUi(
      makeRuntimeUi({}, {
        options: [
          { id: 'allow', kind: 'allow_once', label: 'Allow once' },
          { id: 'unlisted', kind: 'reject_once', label: 'Unlisted' },
        ],
      }),
      expected,
    )).toEqual({ ok: false, reason: 'unadvertised_option' });
    expect(validateStructuredApprovalUi(
      makeRuntimeUi({}, {
        options: [
          { id: 'allow', kind: 'unknown_kind', label: 'Allow once' },
          { id: 'reject', kind: 'reject_once', label: 'Reject once' },
        ],
      }),
      expected,
    )).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(validateStructuredApprovalUi(
      makeRuntimeUi({}, {
        options: [
          { id: 'allow', kind: 'allow_once', label: 'Allow once' },
          { id: 'allow', kind: 'allow_once', label: 'Duplicate' },
        ],
      }),
      expected,
    )).toEqual({ ok: false, reason: 'invalid_payload' });
  });
});

describe('buildTextualApprovalFallback', () => {
  it('returns scoped textual fallback and normalizes option entries', () => {
    const fallback = buildTextualApprovalFallback(makeApproval({
      options: [
        { id: 'allow', kind: 'allow_once', label: 'Allow once' },
        { id: 'legacy', kind: undefined, label: 'Legacy option' },
        { id: 'legacy', kind: 'allow_once', label: 'Duplicate ignored' },
        { id: 'invalid id', kind: 'allow_once', label: 'Skipped' },
      ],
    }));

    expect(fallback).toEqual({
      title: 'Run Maya command',
      detail: 'Inspect active selection',
      options: [
        { id: 'allow', kind: 'allow_once', label: 'Allow once' },
        { id: 'legacy', kind: 'legacy', label: 'Legacy option' },
      ],
      decisionScope: {
        kind: 'decide_run_approval',
        run_id: 'run-a',
        approval_id: 'approval-a',
      },
    });
  });

  it('caps textual options at MAX_OPTIONS and degrades gracefully on malformed input', () => {
    const tenOptions = Array.from({ length: 10 }, (_, i) => ({
      id: `opt-${i}`,
      kind: 'allow_once',
      label: `Option ${i}`,
    }));
    const capped = buildTextualApprovalFallback(makeApproval({
      title: '   ',
      detail: 42 as unknown as string,
      run_id: 'bad id',
      options: tenOptions,
    }));
    expect(capped.title).toBe('Agent 请求执行操作');
    expect(capped.detail).toBe('');
    expect(capped.options).toHaveLength(8);
    expect(capped.decisionScope).toBeUndefined();

    const empty = buildTextualApprovalFallback(null as unknown as RunApproval);
    expect(empty).toEqual({
      title: 'Agent 请求执行操作',
      detail: '',
      options: [],
      decisionScope: undefined,
    });
  });
});
