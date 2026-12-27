import { describe, expect, it, vi } from 'vitest';
import type { PermissionAcpOption } from './permissionModes';
import {
  permissionModeIsEffective,
  permissionModeSyncBlocksDispatch,
  syncPermissionMode,
  type AcpOptionsReader,
} from './permissionModeSync';

const connection = { baseUrl: 'http://127.0.0.1:7474', token: 'test' };
const modeOption = (currentValue: string | null, ...values: string[]): PermissionAcpOption => ({
  id: 'mode',
  name: 'Permission Mode',
  category: 'mode',
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});

function makeReader(
  handler: (request: { kind: string; session_id: string; config_id?: string; value?: string }) => unknown,
): AcpOptionsReader {
  return async <T>(_conn: { baseUrl: string; token: string }, request: { kind: string; session_id: string; config_id?: string; value?: string }) =>
    handler(request) as T;
}

describe('permissionModeSync', () => {
  it('negotiates Auto before dispatch and confirms the updated native mode', async () => {
    const calls: string[] = [];
    const readOptions = makeReader((request) => {
      calls.push(request.kind);
      if (request.kind === 'session_acp_options') {
        return { configOptions: [modeOption('default', 'default', 'auto')] };
      }
      return { configOptions: [modeOption('auto', 'default', 'auto')] };
    });

    const result = await syncPermissionMode({
      connection,
      sessionId: 's1',
      desired: 'auto',
      readOptions,
    });
    expect(calls).toEqual(['session_acp_options', 'set_session_acp_option']);
    expect(result.changed).toBe(true);
    expect(result.failed).toBe(false);
    expect(result.negotiation.effectiveMode).toBe('auto');
    expect(result.negotiation.fallback).toBe(false);
    expect(permissionModeIsEffective(result.negotiation, 'auto')).toBe(true);
  });

  it('skips writing when cached options already match desired mode', async () => {
    const spy = vi.fn(() => ({ configOptions: [modeOption('auto', 'default', 'auto')] }));
    const result = await syncPermissionMode({
      connection,
      sessionId: 's2',
      desired: 'auto',
      options: [modeOption('auto', 'default', 'auto')],
      readOptions: makeReader(spy),
    });
    expect(spy).not.toHaveBeenCalled();
    expect(result.changed).toBe(false);
    expect(result.negotiation.effectiveMode).toBe('auto');
    expect(permissionModeSyncBlocksDispatch(result, 'auto')).toBe(false);
  });

  it('reports fallback without widening permissions when no mode option or unrestricted only', async () => {
    const noOption = await syncPermissionMode({
      connection,
      sessionId: 's3',
      desired: 'auto',
      readOptions: makeReader(() => ({ configOptions: [] })),
    });
    expect(noOption.changed).toBe(false);
    expect(noOption.failed).toBe(false);
    expect(noOption.negotiation.effectiveMode).toBeNull();
    expect(noOption.negotiation.fallback).toBe(true);

    const bypass = await syncPermissionMode({
      connection,
      sessionId: 's4',
      desired: 'approval',
      readOptions: makeReader(() => ({
        configOptions: [modeOption('bypassPermissions', 'bypassPermissions', 'auto')],
      })),
    });
    expect(bypass.changed).toBe(false);
    expect(permissionModeSyncBlocksDispatch(bypass, 'approval')).toBe(true);
  });

  it('handles missing reader, GET errors, and failed PUT while preserving last known mode', async () => {
    const missingReader = await syncPermissionMode({ connection, sessionId: 's5', desired: 'approval' });
    expect(missingReader.failed).toBe(true);
    expect(missingReader.negotiation.effectiveMode).toBeNull();
    expect(permissionModeSyncBlocksDispatch(missingReader, 'approval')).toBe(false);

    const failedGet = await syncPermissionMode({
      connection,
      sessionId: 's6',
      desired: 'approval',
      readOptions: makeReader(() => {
        throw new Error('HTTP 404');
      }),
    });
    expect(failedGet.failed).toBe(true);
    expect(permissionModeSyncBlocksDispatch(failedGet, 'approval')).toBe(false);

    const failedPut = await syncPermissionMode({
      connection,
      sessionId: 's7',
      desired: 'approval',
      readOptions: makeReader((request) => {
        if (request.kind === 'set_session_acp_option') throw new Error('PUT failed');
        return { configOptions: [modeOption('auto', 'default', 'auto')] };
      }),
    });
    expect(failedPut.failed).toBe(true);
    expect(failedPut.negotiation.effectiveMode).toBe('auto');
    expect(permissionModeSyncBlocksDispatch(failedPut, 'approval')).toBe(true);
  });
});
