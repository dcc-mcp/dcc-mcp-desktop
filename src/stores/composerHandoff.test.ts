import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from './useWorkbenchStore';
import type { AttachedImageRef } from '../types/workbench';

const initial = useWorkbenchStore.getState();

function makeImage(id: string): AttachedImageRef {
  return {
    id,
    name: `${id}.png`,
    mimeType: 'image/png',
    dataUrl: `data:image/png;base64,AAAA${id}`,
    base64Data: `AAAA${id}`,
    kind: 'upload',
  };
}

beforeEach(() => {
  useWorkbenchStore.setState({
    activeThreadId: 'thread_a',
    composerText: '',
    draftsByThreadId: {},
    stagedImageHandoffs: [],
    composerRevision: {},
    pendingImages: [],
    pendingFiles: [],
    threads: [],
  });
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
});

describe('async image handoff isolation', () => {
  it('does not write a resolved image into a different thread after a switch', () => {
    // Staged for thread_a at revision 0, then the user switches to thread_b.
    useWorkbenchStore.getState().stageImageHandoff({
      threadId: 'thread_a',
      revision: 0,
      image: makeImage('concept'),
      prompt: 'work on the concept in Blender',
    });
    useWorkbenchStore.setState({ activeThreadId: 'thread_b' });

    // Flushing on the wrong thread is a no-op; thread_b stays clean.
    useWorkbenchStore.getState().flushStagedImageHandoffs('thread_b');
    const afterWrong = useWorkbenchStore.getState();
    expect(afterWrong.pendingImages).toHaveLength(0);
    expect(afterWrong.composerText).toBe('');
    // The entry is still staged for thread_a.
    expect(afterWrong.stagedImageHandoffs).toHaveLength(1);
  });

  it('applies a staged image to its originating draft when that thread is active', () => {
    useWorkbenchStore.getState().stageImageHandoff({
      threadId: 'thread_a',
      revision: 0,
      image: makeImage('concept'),
      prompt: 'work on the concept in Blender',
    });
    useWorkbenchStore.getState().flushStagedImageHandoffs('thread_a');

    const s = useWorkbenchStore.getState();
    expect(s.pendingImages).toHaveLength(1);
    expect(s.pendingImages[0].id).toBe('concept');
    expect(s.composerText).toBe('work on the concept in Blender');
    expect(s.stagedImageHandoffs).toHaveLength(0);
  });

  it('drops a staged handoff whose draft was edited after staging', () => {
    useWorkbenchStore.getState().stageImageHandoff({
      threadId: 'thread_a',
      revision: 0,
      image: makeImage('stale'),
      prompt: 'stale prompt',
    });
    // The user edited the composer while resolution was in flight.
    useWorkbenchStore.getState().setComposerText('my newer draft');
    useWorkbenchStore.getState().flushStagedImageHandoffs('thread_a');

    const s = useWorkbenchStore.getState();
    expect(s.composerText).toBe('my newer draft');
    expect(s.pendingImages).toHaveLength(0);
    expect(s.stagedImageHandoffs).toHaveLength(0);
  });
});

describe('history dispatch input policy', () => {
  it('passes the preserveDraft flag through so pending inputs are not consumed', async () => {
    const img = makeImage('kept');
    useWorkbenchStore.setState({
      activeThreadId: 'thread_a',
      threads: [
        {
          id: 'thread_a',
          cuemeshSessionId: 'thread_a',
          agentId: 'voxy-lead',
          title: 'A',
          updatedAt: new Date().toISOString(),
          turns: [],
          running: false,
          eventCursor: -1,
          isDraft: true,
        },
      ],
      pendingImages: [img],
    });

    const sendPrompt = vi.spyOn(useWorkbenchStore.getState(), 'sendPrompt').mockResolvedValue();
    await useWorkbenchStore.getState().dispatchCodingTaskFromPersonal({
      prompt: 'implement the discussed plan',
      preserveDraft: true,
    });

    // sendPrompt receives the explicit prompt and the preservePendingInputs flag.
    expect(sendPrompt).toHaveBeenCalledWith(
      'implement the discussed plan',
      undefined,
      { preservePendingInputs: true },
    );
    // The posted message's own prompt never clears the user's pending images.
    expect(useWorkbenchStore.getState().pendingImages.some((i) => i.id === 'kept')).toBe(true);
  });
});
