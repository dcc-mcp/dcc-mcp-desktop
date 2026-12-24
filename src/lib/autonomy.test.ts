import { describe, expect, it } from 'vitest';
import { allOpenGoals, isSystemTask, userFacingGoals } from './autonomy';
import type { AutonomousTaskItem } from '../types/workbench';

const task = (over: Partial<AutonomousTaskItem>): AutonomousTaskItem => ({
  id: over.id ?? 't1',
  title: over.title ?? '整理项目笔记',
  goal: over.goal ?? '整理项目笔记',
  trigger_kind: over.trigger_kind ?? 'follow_up',
  status: over.status ?? 'pending',
  priority: over.priority ?? 'normal',
  created_at: over.created_at ?? '2026-12-10T00:00:00Z',
});

describe('system task classification', () => {
  it('treats sensor triggers as system work', () => {
    expect(isSystemTask({ trigger_kind: 'idle', title: 'x' })).toBe(true);
    expect(isSystemTask({ trigger_kind: 'dcc_change', title: 'x' })).toBe(true);
    expect(isSystemTask({ trigger_kind: 'interval', title: 'x' })).toBe(true);
  });

  it('keeps user goals that were started by a follow-up', () => {
    expect(isSystemTask({ trigger_kind: 'follow_up', title: '整理项目笔记' })).toBe(false);
  });

  it('recognises a scene patrol by title even when the trigger looks user-driven', () => {
    expect(isSystemTask({ trigger_kind: 'follow_up', title: '恢复场景巡检' })).toBe(true);
    expect(isSystemTask({ trigger_kind: 'follow_up', title: 'Scene Patrol' })).toBe(true);
  });

  it('does not swallow a normal goal that merely mentions checking', () => {
    expect(isSystemTask({ trigger_kind: 'follow_up', title: '检查这个模型的面数' })).toBe(false);
  });
});

describe('userFacingGoals', () => {
  it('drops system patrols and completed work', () => {
    const goals = userFacingGoals([
      task({ id: 'a', title: '恢复场景巡检', trigger_kind: 'dcc_change' }),
      task({ id: 'b', title: '整理项目笔记' }),
      task({ id: 'c', title: '已完成的', status: 'completed' }),
    ]);
    expect(goals.map((g) => g.id)).toEqual(['b']);
  });

  it('handles a missing list', () => {
    expect(userFacingGoals(undefined)).toEqual([]);
  });

  it('keeps system work available for the goals panel', () => {
    const tasks = [
      task({ id: 'a', title: '恢复场景巡检', trigger_kind: 'dcc_change' }),
      task({ id: 'b', title: '整理项目笔记' }),
    ];
    expect(allOpenGoals(tasks).map((g) => g.id)).toEqual(['a', 'b']);
    expect(userFacingGoals(tasks).map((g) => g.id)).toEqual(['b']);
  });
});
