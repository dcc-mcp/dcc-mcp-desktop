import { describe, expect, it } from 'vitest';
import type { ChatTurn, WorkbenchThread } from '../../../types/workbench';
import { emptyLibrary } from './data';
import { filterLibrary, libraryEntries } from './projection';
import { libraryReference } from './references';

const project = 'C:/Demo/Work';
const studio = 'http://127.0.0.1:17711';
const origin = 'http://127.0.0.1:17712';
const picture = 'data:image/png;base64,iVBORw0KGgo=';
const turn: ChatTurn = {
  id: 'turn', agentId: 'lead', timestamp: '2026-01-01T12:00:00Z', streaming: false,
  userText: 'Private prompt /artifacts/input.png', thoughtText: 'Private reasoning /artifacts/thought.png',
  thoughtDurationSec: '', dccRefs: [], skillChips: [], steeredNotes: [], replyMarkdown: '',
  fileRefs: [{ id: 'in', name: 'input.pdf', path: project + '/input.pdf', relativePath: 'input.pdf',
    sizeBytes: 55, language: 'binary', ext: '.pdf' }],
  imageRefs: [], userPictures: [{ src: picture, alt: 'input.png' }], steps: [],
  inputOwner: { sessionId: 'session', agentId: 'lead', connection: 7 },
};
const thread: WorkbenchThread = {
  id: 'thread', cuemeshSessionId: 'session', title: 'Private title', agentId: 'lead',
  projectDir: 'C:/Demo', worktreePath: project, running: false, eventCursor: 0, updatedAt: turn.timestamp, turns: [],
};
function entries(patch: Partial<ChatTurn>, scope: Partial<WorkbenchThread> = {}) {
  return libraryEntries(emptyLibrary, [{ ...thread, ...scope, turns: [{ ...turn, ...patch }] }], 'lead', studio, origin, 7);
}

describe('published assistant outputs', () => {
  it('discovers ordinary documents, media, code and archives in public reply links and cards', () => {
    const replyMarkdown = [
      '[Slides](exports/Deck%20A.pptx) [Budget](<exports/April budget.xlsx>)',
      '[Brief](file:///C:/Demo/Work/brief.docx) [Draft](./draft.md#L10)',
      '[Pack](exports/pack.tar.gz) [Notes][notes] [Audio](/artifacts/a.flac)',
      '![Frame](/artifacts/frame%20one.avif?signature=temp) [Clip](/artifacts/cut.mp4)',
      '[Model](assets/asset.usdz) [Viewer](/artifacts/review.html)',
      '~~~ag-ui\n{"type":"file-card","path":"reports/layout.pdf","name":"Layout","sizeBytes":12}\n~~~',
      '~~~json\n{"type":"changed-files","files":[{"path":"src/tool.py","added":3}]}\n~~~',
      '[notes]: notes.txt',
    ].join('\n\n');
    const rows = filterLibrary(entries({ replyMarkdown }), {});
    expect(rows.map(row => row.record.title).sort()).toEqual([
      'Deck A.pptx', 'April budget.xlsx', 'brief.docx', 'draft.md', 'pack.tar.gz', 'notes.txt',
      'a.flac', 'frame one.avif', 'cut.mp4', 'asset.usdz', 'review.html', 'Layout', 'tool.py',
    ].sort());
    expect(new Set(rows.map(entry => entry.record.kind))).toEqual(new Set([
      'document', 'image', 'video', 'audio', 'archive', 'model3d', 'space', 'code',
    ]));
    expect(filterLibrary(rows, { query: 'LAYOUT.PDF' })[0].record).toMatchObject({ title: 'Layout', size_bytes: 12 });
    expect(filterLibrary(rows, { project, kind: 'document', query: 'deck a' })[0].location)
      .toEqual({ type: 'file', value: project + '/exports/Deck A.pptx' });
    expect(filterLibrary(rows, { project: thread.projectDir })).toEqual([]);
    expect(JSON.stringify(rows.map(entry => entry.record))).not.toMatch(/signature|Private|input\.pdf|thought/);
    for (const query of ['Private', 'Demo', 'signature', 'input', 'thought', 'temp']) {
      expect(filterLibrary(rows, { query })).toEqual([]);
    }
  });

  it('requires an owned public turn, and never mines tool or code payloads, quoted sources or inputs', () => {
    const replyMarkdown = '[Report](reports/test.pdf)';
    expect(entries({ replyMarkdown, streaming: true })).toEqual([]);
    for (const patch of [
      { agentId: 'other' }, { source: 'proactive' }, { kind: 'fresh-start' as const },
      { inputOwner: { ...turn.inputOwner, connection: 8 } }, { inputOwner: { ...turn.inputOwner, sessionId: 'other' } },
      { replySource: { event: { seq: 7, session_id: 'other' } } },
    ]) expect(entries({ replyMarkdown, ...patch })).toEqual([]);
    for (const scope of [{ isDraft: true }, { agentId: 'foreign' }, { importSource: 'external' },
      { title: '[Proactive Check-in]' }, { worktreePath: '', projectDir: '' }]) {
      expect(entries({ replyMarkdown }, scope)).toEqual([]);
    }
    expect(entries({ replyMarkdown: [
      '> [Quoted](/artifacts/quoted.png)',
      '~~~auroraview-tool\n{"url":"/artifacts/log.png"}\n~~~',
      '~~~python\nprint("/artifacts/example.png")\n~~~',
      '~~~ag-ui\n{"type":"file-card","path":"reports/open.pdf"}',
    ].join('\n\n') })).toEqual([]);
  });

  it('accepts completed writes and published raster images, never pending, failed or read-only work', async () => {
    const file = { id: 'file', path: 'out/data.csv', name: 'data.csv', tag: '</>' as const };
    const written = { id: 'write', status: 'done' as const, toolName: 'write_file', file, text: 'private' };
    const generatedImage = { status: 'done' as const, imageUrl: picture, prompt: 'private' };
    const steps: ChatTurn['steps'] = [
      written,
      { ...written, toolName: 'read_file', file: { ...file, path: 'other.md' } },
      { ...written, status: 'failed', file: { ...file, path: 'failed.md' } },
      { ...written, cancelled: true, file: { ...file, path: 'cancelled.md' } },
      { ...written, command: { exitCode: 1 }, file: { ...file, path: 'failure.md' } },
      { id: 'render', status: 'done', text: 'private', generatedImage },
      { id: 'unfinished', status: 'running', text: 'private', generatedImage: { ...generatedImage, imageUrl: '/artifacts/pending.png' } },
    ];
    const rows = entries({ steps, replyPictures: [{ id: 'image', src: picture, alt: 'ready.png' },
      { src: 'data:image/png;base64,bm90LWEtcG5n', alt: 'bad.png' }, { src: 'data:text/html,x', alt: 'bad.html' }] });
    expect(rows.map(row => row.record.title).sort()).toEqual(['data.csv', 'ready.png']);
    expect(rows.find(row => row.record.title === 'data.csv')?.location.value).toBe(project + '/out/data.csv');
    const photo = rows.find(row => row.location.type === 'picture')!;
    expect(photo.record.path).toBe('');
    expect(JSON.stringify(photo.record)).not.toMatch(/private|base64|iVBOR/);
    const id = await libraryReference(photo, 'scope');
    const reordered = entries({ replyPictures: [{ src: picture, alt: 'renamed.png' }] });
    expect(await libraryReference(reordered[0], 'scope')).toBe(id);
    expect(await libraryReference(photo, 'another')).not.toBe(id);
  });

  it('canonicalizes aliases before deduplication without merging files in other folders or projects', async () => {
    const raw = project + '/exports/test.csv';
    const aliases = [raw, 'file:///C:/Demo/Work/exports/TEST.csv', 'exports/test.csv',
      origin + '/api/v1/files/stream?path=' + encodeURIComponent(raw), studio + '/api/media?path=' + encodeURIComponent(raw)];
    const rows = entries({ replyMarkdown: aliases.map(path => '[Open](' + path + ')').join(' ') });
    expect(rows).toHaveLength(5);
    expect(filterLibrary(rows, {})).toHaveLength(1);
    expect(new Set(await Promise.all(rows.map(row => libraryReference(row, 'scope')))).size).toBe(1);
    const other = entries({ replyMarkdown: '[Open](work/test.csv)' });
    expect(filterLibrary([...rows, ...other], {})).toHaveLength(2);
    const left = entries({ replyMarkdown: '/artifacts/test.png' });
    const right = entries({ replyMarkdown: '/artifacts/test.png' }, { worktreePath: 'C:/Another' });
    expect(filterLibrary([...left, ...right], {})).toHaveLength(2);
  });

  it('keeps one reusable image reference across repeated gallery turns and selects the newest origin', async () => {
    const first = entries({ replyPictures: [{ src: picture, alt: 'old.png' }] });
    const latest = entries({ id: 'new', startedAtMs: Date.parse('2026-01-02T10:00:00Z'),
      replyPictures: [{ id: 'publication', src: picture, alt: 'updated.png' }] });
    const rows = filterLibrary([...first, ...latest], {});
    expect(rows).toHaveLength(1);
    expect(rows[0].record.message_id).toBe('new');
    expect(await libraryReference(rows[0], 'scope')).toBe(await libraryReference(first[0], 'scope'));
  });

  it('rejects escaped traversal, devices, credentials, foreign streams and unsafe file destinations', () => {
    const unsafe = [
      '../outside.md', '%2e%2e/out.pdf', 'file:///C:/Demo/Work/%2e%2e/out.pdf', 'C:/Demo/Work2/x.md',
      '/artifacts/%252e%252e/hidden.png', '/artifacts/%2F..%2Fhidden.pdf', '/artifacts/%ZZ',
      '/api/v1/files/stream?path=..%2Foutside.pdf', '//share/docs.pdf', 'file://share/docs.pdf',
      'https://user:pass@example.invalid/img.png', 'https://example.invalid/api/media?path=C:/Demo/Work/x.pdf',
      'result.txt:secret.pdf', '.../cut.mp4', 'C:/Demo/Work/.env', 'C:/Demo/Work/.git/secret.md',
      'NUL.csv', 'start.cmd', 'file:///C:/Demo/Work/run.exe', 'javascript:secret.pdf',
    ];
    for (const path of unsafe) expect(entries({ replyMarkdown: '[Output](' + path + ')' }), path).toEqual([]);
  });
});
