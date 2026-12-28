import { publishedCatalog } from './modelCatalog.fixture';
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

  it('keeps a viewport capture staged until its originating thread is active again', () => {
    // A delayed viewport capture is staged for thread_a while thread_b is active.
    useWorkbenchStore.setState({ activeThreadId: 'thread_b', composerText: 'thread b draft' });
    useWorkbenchStore.getState().stageImageHandoff({
      threadId: 'thread_a',
      revision: 0,
      image: { ...makeImage('viewport_capture'), kind: 'viewport' },
      prompt: 'refine the viewport crop',
    });
    const stagedOutcome = useWorkbenchStore.getState().flushStagedImageHandoffs('thread_a');
    expect(stagedOutcome).toBe('staged');
    // Thread B's draft is untouched and the image is still pending for thread A.
    expect(useWorkbenchStore.getState().composerText).toBe('thread b draft');
    expect(useWorkbenchStore.getState().pendingImages).toHaveLength(0);

    // Switching back to thread A applies the staged handoff to its draft.
    useWorkbenchStore.setState({ activeThreadId: 'thread_a', composerText: '' });
    const appliedOutcome = useWorkbenchStore.getState().flushStagedImageHandoffs('thread_a');
    expect(appliedOutcome).toBe('applied');
    const s = useWorkbenchStore.getState();
    expect(s.pendingImages.map((i) => i.id)).toEqual(['viewport_capture']);
    expect(s.composerText).toBe('refine the viewport crop');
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
    const outcome = useWorkbenchStore.getState().flushStagedImageHandoffs('thread_a');

    const s = useWorkbenchStore.getState();
    expect(outcome).toBe('discarded');
    expect(s.composerText).toBe('my newer draft');
    expect(s.pendingImages).toHaveLength(0);
    expect(s.stagedImageHandoffs).toHaveLength(0);
  });

  it('applies two successive handoffs staged against the same user-edit revision', () => {
    // Both images resolve while the user has not edited the draft. Applying the
    // first handoff must NOT advance the user-edit watermark, otherwise the
    // second handoff (staged at the same revision) is wrongly treated as stale.
    useWorkbenchStore.getState().stageImageHandoff({
      threadId: 'thread_a',
      revision: 0,
      image: makeImage('concept_first'),
      prompt: 'first concept',
    });
    useWorkbenchStore.getState().stageImageHandoff({
      threadId: 'thread_a',
      revision: 0,
      image: makeImage('concept_second'),
      prompt: 'second concept',
    });

    const firstOutcome = useWorkbenchStore.getState().flushStagedImageHandoffs('thread_a');
    expect(firstOutcome).toBe('applied');
    expect(useWorkbenchStore.getState().composerRevision['thread_a']).toBeUndefined();
    // Both applied handoffs must contribute their instruction, not just the last.
    expect(useWorkbenchStore.getState().composerText).toContain('first concept');
    expect(useWorkbenchStore.getState().composerText).toContain('second concept');

    // A second handoff resolving later at the same revision still applies.
    useWorkbenchStore.getState().stageImageHandoff({
      threadId: 'thread_a',
      revision: 0,
      image: makeImage('concept_late'),
      prompt: 'late concept',
    });
    const secondOutcome = useWorkbenchStore.getState().flushStagedImageHandoffs('thread_a');
    const s = useWorkbenchStore.getState();
    expect(secondOutcome).toBe('applied');
    expect(s.pendingImages.map((i) => i.id)).toEqual([
      'concept_first', 'concept_second', 'concept_late',
    ]);
    expect(s.composerText).toContain('late concept');
  });

  it('reports staged when the originating thread is not active', () => {
    useWorkbenchStore.getState().stageImageHandoff({
      threadId: 'thread_a',
      revision: 0,
      image: makeImage('background'),
      prompt: 'background concept',
    });
    useWorkbenchStore.setState({ activeThreadId: 'thread_b' });
    const outcome = useWorkbenchStore.getState().flushStagedImageHandoffs('thread_a');
    expect(outcome).toBe('staged');
    expect(useWorkbenchStore.getState().stagedImageHandoffs).toHaveLength(1);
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
      pendingImages: [img], modelCatalog: publishedCatalog(),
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
    // The source draft keeps its images without exposing them to the new thread.
    expect(useWorkbenchStore.getState().pendingImages).toEqual([]);
    expect(useWorkbenchStore.getState().attachmentDrafts.thread_a.images).toEqual([img]);
  });
});
