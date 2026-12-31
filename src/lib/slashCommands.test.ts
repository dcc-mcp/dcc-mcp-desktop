import { describe, expect, it } from 'vitest';
import {
  filterSlashCommands,
  matchExactSlashCommand,
  splitHighlightSegments,
  type ComposerSlashCommandDef,
} from './slashCommands';

const SAMPLE_COMMANDS: ComposerSlashCommandDef[] = [
  {
    id: 'status',
    command: 'status',
    title: '状态',
    description: '显示聊天 ID、上下文用量和速率限制',
    aliases: ['st', 'usage', 'quota'],
  },
  {
    id: 'fast',
    command: 'fast',
    title: '快速',
    description: '关闭 快速 并返回标准速度',
    aliases: ['st', 'speed'],
  },
  {
    id: 'persistent',
    command: 'persistent',
    title: 'Persistent 模式',
    description: '持续处理长时间运行的任务',
    aliases: ['st', 'goal', 'continuous'],
  },
  {
    id: 'compact',
    command: 'compact',
    title: '压缩上下文',
    description: '精简历史消息以释放上下文窗口',
    aliases: ['compress'],
  },
  {
    id: 'new',
    command: 'new',
    title: '新建对话',
    description: '开启一条干净的新智能体对话线程',
    aliases: ['chat'],
  },
];

describe('slashCommands', () => {
  it('splits substring highlights cleanly and case-insensitively', () => {
    expect(splitHighlightSegments('Persistent 模式', 'st')).toEqual([
      { text: 'Persi', matched: false },
      { text: 'st', matched: true },
      { text: 'ent 模式', matched: false },
    ]);
    expect(splitHighlightSegments('Persistent Mode', 'ST')).toEqual([
      { text: 'Persi', matched: false },
      { text: 'st', matched: true },
      { text: 'ent Mode', matched: false },
    ]);
    expect(splitHighlightSegments('Status', '')).toEqual([{ text: 'Status', matched: false }]);
    expect(splitHighlightSegments('Status', 'xyz')).toEqual([{ text: 'Status', matched: false }]);
  });

  it('matches /st to status, fast, and persistent in canonical priority order', () => {
    const matches = filterSlashCommands('st', SAMPLE_COMMANDS);
    expect(matches.map((m) => m.item.id)).toEqual(['status', 'fast', 'persistent']);
    const persistent = matches.find((m) => m.item.id === 'persistent');
    expect(persistent?.titleSegments).toEqual([
      { text: 'Persi', matched: false },
      { text: 'st', matched: true },
      { text: 'ent 模式', matched: false },
    ]);
  });

  it('returns all commands in canonical order when query is empty', () => {
    const matches = filterSlashCommands('', SAMPLE_COMMANDS);
    expect(matches.map((m) => m.item.id)).toEqual([
      'status',
      'fast',
      'persistent',
      'compact',
      'new',
    ]);
    expect(matches.every((m) => m.titleSegments.every((seg) => !seg.matched))).toBe(true);
  });

  it('resolves exact bare slash commands while ignoring normal prose', () => {
    expect(matchExactSlashCommand('/status')).toBe('status');
    expect(matchExactSlashCommand('  /ST  ')).toBe('status');
    expect(matchExactSlashCommand('/fast')).toBe('fast');
    expect(matchExactSlashCommand('/persistent')).toBe('persistent');
    expect(matchExactSlashCommand('/goal')).toBe('persistent');
    expect(matchExactSlashCommand('/compact')).toBe('compact');
    expect(matchExactSlashCommand('/new')).toBe('new');
    expect(matchExactSlashCommand('/tour')).toBe('tour');
    expect(matchExactSlashCommand('/whats-new')).toBe('whats-new');
    expect(matchExactSlashCommand('  /WHATSNEW ')).toBe('whats-new');
    expect(matchExactSlashCommand('/speed')).toBe('fast');
    expect(matchExactSlashCommand('/continuous')).toBe('persistent');
    expect(matchExactSlashCommand('/quota')).toBeNull();
    expect(matchExactSlashCommand('/compress')).toBeNull();
    expect(matchExactSlashCommand('constructor')).toBeNull();
    expect(matchExactSlashCommand('/status extra words')).toBeNull();
    expect(matchExactSlashCommand('check /status please')).toBeNull();
    expect(matchExactSlashCommand('/unknown')).toBeNull();
    expect(matchExactSlashCommand('')).toBeNull();
  });
});
