import { describe, expect, it } from 'vitest';
import { classifyBuddyToolDispatch, inferDccAppFromTool } from './buddyDispatchBridge';

describe('buddyDispatchBridge', () => {
  it('returns null for ordinary native commands and chat tools', () => {
    expect(classifyBuddyToolDispatch({ tool_name: 'read_file', tool_transport: 'native' })).toBeNull();
    expect(classifyBuddyToolDispatch({ tool_name: 'edit_file', title: 'src/app.tsx' })).toBeNull();
    expect(classifyBuddyToolDispatch({ tool_name: 'WebSearch', kind: 'webSearch' })).toBeNull();
  });

  it('classifies explicit MCP tools per DCC specialist role and mascot', () => {
    const blender = classifyBuddyToolDispatch({
      tool_name: 'blender_build_mesh',
      title: 'Blender · Build White Dumpling & Floor',
      tool_transport: 'mcp',
    });
    expect(blender).toMatchObject({
      toolKind: 'mcp',
      dccApp: 'blender',
      role: 'model',
      skin: 'classic',
    });

    const maya = classifyBuddyToolDispatch({
      tool_name: 'maya_create_rig',
      title: 'Maya · Rig & Keyframe Camera',
      tool_transport: 'mcp',
    });
    expect(maya).toMatchObject({
      toolKind: 'mcp',
      dccApp: 'maya',
      role: 'rig',
      skin: 'fold',
    });

    const houdini = classifyBuddyToolDispatch({
      tool_name: 'houdini_rbd_fracture',
      title: 'Houdini · Voronoi Floor Shatter',
      tool_transport: 'mcp',
    });
    expect(houdini).toMatchObject({
      toolKind: 'mcp',
      dccApp: 'houdini',
      role: 'param',
      skin: 'chick',
    });

    const ue = classifyBuddyToolDispatch({
      tool_name: 'unreal_assemble_level',
      title: 'Unreal · Jump Smash Level Interaction',
      tool_transport: 'mcp',
    });
    expect(ue).toMatchObject({
      toolKind: 'mcp',
      dccApp: 'unreal',
      role: 'lookdev',
      skin: 'fold',
    });
  });

  it('classifies explicit CUA dispatches with lead companion', () => {
    const cua = classifyBuddyToolDispatch({
      tool_name: 'ui_control_press_key',
      title: 'Unreal PIE · Press Space to Jump Smash',
      tool_transport: 'mcp',
      kind: 'cua',
    });
    expect(cua).toMatchObject({
      toolKind: 'cua',
      dccApp: 'unreal',
      role: 'lead',
      skin: 'fold',
      gesture: 'click',
    });
  });

  it('normalizes UE aliases cleanly', () => {
    expect(inferDccAppFromTool('ue5_sequencer_play')).toBe('unreal');
    expect(inferDccAppFromTool('custom_tool', 'test', 'ue')).toBe('unreal');
  });
});
