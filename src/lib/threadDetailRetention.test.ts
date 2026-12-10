import { describe, expect, it } from 'vitest';
import {
  selectEvictableThreadIds,
  touchRecentThreadOrder,
} from './threadDetailRetention';

describe('threadDetailRetention', () => {
  it('moves visited threads to the front of recentOrder without duplicates', () => {
    expect(touchRecentThreadOrder(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
    expect(touchRecentThreadOrder(['a', 'b'], 'd')).toEqual(['d', 'a', 'b']);
  });

  it('never evicts active, personal, running, live-call, or draft threads', () => {
    const threads = [
      { id: 'personal_voxy-lead', cuemeshSessionId: 'personal_voxy-lead', turns: [1] },
      { id: 'ses_active', cuemeshSessionId: 'ses_active', turns: [1] },
      { id: 'ses_running', cuemeshSessionId: 'ses_running', running: true, turns: [1] },
      { id: 'ses_live', cuemeshSessionId: 'ses_live', turns: [1] },
      { id: 'draft:voxy:1', cuemeshSessionId: 'draft:voxy:1', isDraft: true, turns: [1] },
      { id: 'ses_recent_1', cuemeshSessionId: 'ses_recent_1', turns: [1] },
      { id: 'ses_recent_2', cuemeshSessionId: 'ses_recent_2', turns: [1] },
      { id: 'ses_old_1', cuemeshSessionId: 'ses_old_1', turns: [1] },
      { id: 'ses_old_2', cuemeshSessionId: 'ses_old_2', turns: [1] },
    ];

    const evict = selectEvictableThreadIds(threads, {
      activeThreadId: 'ses_active',
      liveSessionId: 'ses_live',
      recentOrder: ['ses_active', 'ses_recent_1', 'ses_recent_2', 'ses_old_1', 'ses_old_2'],
      maxRetainedInactive: 2,
    });

    expect([...evict].sort()).toEqual(['ses_old_1', 'ses_old_2']);
  });
});
