import { afterEach, describe, expect, it, vi } from 'vitest';
import { activateNativeBlenderObject } from './workbenchCommands';
import { callDccTool, loadDccSkill } from './tauriCommands';

vi.mock('./tauriCommands', () => ({
  callDccTool: vi.fn(),
  loadDccSkill: vi.fn(),
}));

const link = {
  instanceId: 'blender-instance',
  target: 'Cube',
  ref: 'a'.repeat(64),
  frame: true,
};

afterEach(() => vi.restoreAllMocks());

describe('native Blender chat route', () => {
  it('uses the typed instance-scoped tools and preserves a selection-only receipt', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(loadDccSkill).mockResolvedValue({});
    vi.mocked(callDccTool)
      .mockResolvedValueOnce({
        success: true,
        context: { selected: ['Cube'], active_object: 'Cube' },
      })
      .mockResolvedValueOnce({
        success: true,
        context: { framed: true },
      });

    const result = await activateNativeBlenderObject(link);

    expect(loadDccSkill).toHaveBeenCalledWith({
      dcc_type: 'blender', instance_id: link.instanceId, skill_name: 'blender-objects',
    });
    expect(vi.mocked(callDccTool).mock.calls).toEqual([
      [expect.objectContaining({
        toolSlug: 'blender_objects__set_selection',
        dccType: 'blender', instanceId: link.instanceId,
        arguments: { object_names: ['Cube'], mode: 'replace', expected_selection_ref: link.ref },
      })],
      [expect.objectContaining({
        toolSlug: 'blender_objects__frame_selected',
        dccType: 'blender', instanceId: link.instanceId,
        arguments: { object_name: 'Cube', expected_selection_ref: link.ref },
      })],
    ]);
    expect(result).toMatchObject({ ok: true, instanceId: link.instanceId, selected: ['Cube'], framed: true });
  });

  it('never frames after a guarded selection rejection', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(loadDccSkill).mockResolvedValue({});
    vi.mocked(callDccTool).mockResolvedValue({
      success: false, message: 'Guarded selection rejected',
    });

    const result = await activateNativeBlenderObject(link);

    expect(result).toMatchObject({ ok: false, staleScene: true, selected: [] });
    expect(callDccTool).toHaveBeenCalledTimes(1);
  });

  it('keeps selection unavailable when the published focus tool is absent', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(loadDccSkill).mockRejectedValue(new Error('skill unavailable'));

    const result = await activateNativeBlenderObject(link);

    expect(result).toMatchObject({ ok: false, selected: [] });
    expect(result.detail).toContain('typed Blender object tools');
    expect(callDccTool).not.toHaveBeenCalled();
  });
});
