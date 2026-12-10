import { describe, expect, it } from 'vitest';
import { isReadOnlyToolName, planPostRunRefresh } from './eventInvalidation';

describe('eventInvalidation', () => {
  it('recognizes read-only tools and skips heavy refreshes for plain chat or read-only turns', () => {
    expect(isReadOnlyToolName('web_search')).toBe(true);
    expect(isReadOnlyToolName('get_desktop_hotspots')).toBe(true);
    expect(isReadOnlyToolName('write_file')).toBe(false);

    expect(
      planPostRunRefresh({
        steps: [],
        isPersonalThread: true,
      }),
    ).toEqual({
      refreshTimeline: true,
      refreshLiveDccsAndFiles: false,
      refreshPersonalMemory: false,
      refreshAutomations: false,
    });

    expect(
      planPostRunRefresh({
        steps: [{ name: 'web_search' }, { name: 'get_desktop_environment' }],
        isPersonalThread: false,
      }),
    ).toEqual({
      refreshTimeline: false,
      refreshLiveDccsAndFiles: false,
      refreshPersonalMemory: false,
      refreshAutomations: false,
    });
  });

  it('invalidates only affected slices when mutating memory, schedule, or DCC/file tools run', () => {
    expect(
      planPostRunRefresh({
        steps: [{ name: 'remember_fact' }],
        isPersonalThread: true,
      }),
    ).toEqual({
      refreshTimeline: true,
      refreshLiveDccsAndFiles: false,
      refreshPersonalMemory: true,
      refreshAutomations: false,
    });

    expect(
      planPostRunRefresh({
        steps: [{ name: 'create_schedule' }],
        isPersonalThread: true,
      }),
    ).toEqual({
      refreshTimeline: true,
      refreshLiveDccsAndFiles: false,
      refreshPersonalMemory: true,
      refreshAutomations: true,
    });

    expect(
      planPostRunRefresh({
        steps: [{ id: 'tool_1', status: 'done', text: 'Remember preference', toolName: 'memory_remember' } as {
          text: string;
          toolName: string;
          status: string;
        }],
        isPersonalThread: true,
      }),
    ).toEqual({
      refreshTimeline: true,
      refreshLiveDccsAndFiles: false,
      refreshPersonalMemory: true,
      refreshAutomations: false,
    });

    expect(
      planPostRunRefresh({
        steps: [{ text: 'maya_export_fbx', status: 'done' }],
        isPersonalThread: false,
      }),
    ).toEqual({
      refreshTimeline: false,
      refreshLiveDccsAndFiles: true,
      refreshPersonalMemory: false,
      refreshAutomations: false,
    });
  });
});
