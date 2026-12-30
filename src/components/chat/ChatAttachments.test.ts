import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileAttachment, ImageAttachment, ImageDownload } from './ChatAttachments';
import { readReference } from '../../windows/main/cuemesh/ReferenceImage';
import { SessionImageGallery } from '../SessionImageGallery';
import { cuemeshClient } from '../../api/cuemeshClient';
import {
  attachmentCaption, attachmentCategory, attachmentName, canOpenChatPathExternally, canOpenWorkspaceFile, canPreviewChatFileRef,
  canPreviewChatHref, canPreviewChatPath, fileCard, fileMetadata,
  imageCard, isPreviewText, localPlayer, publicFileLabel, localSelection, readSelection, restoredFiles,
} from '../../lib/chatAttachments';
import type { AttachedFileRef, AttachedImageRef } from '../../types/workbench';

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, data?: { name: string }) => data?.name ? key + ':' + data.name : key,
  }),
}));

function selected(type: string, name: string, value = 'clip'): AttachedFileRef {
  return { ...localSelection(new File([value], name, { type }), 'local'), readState: undefined };
}
let view: ReturnType<typeof create>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => {
  if (view) act(() => view.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DCC Buddy attachment projection', () => {
  it.each([
    ['audio/wav', 'wrong.jpg', 'audio'], ['video/webm', 'wrong.txt', 'video'],
    ['application/pdf', 'wrong.mp4', 'document'], ['text/plain', 'note.txt', 'text'],
    ['text/x-diff', 'change.diff', 'code'], ['application/json', 'data', 'code'],
    ['model/gltf-binary', 'demo.glb', 'model3d'], ['application/zip', 'archive.zip', 'archive'],
    ['application/unknown', 'fake.png', 'file'], ['image/svg+xml', 'unsafe.svg', 'image'],
    ['application/octet-stream', 'test.fbx', 'model3d'], ['', 'notes.md', 'text'],
    ['', 'sound.mp3', 'audio'], ['', 'a.patch', 'code'], ['text/csv', 'data.csv', 'spreadsheet'],
    ['', 'demo', 'file'],
  ])('uses MIME first for %s %s with explicit fallback %s', async (mime, name, category) => {
    const selection = selected(mime, name);
    expect(attachmentCategory(name, mime)).toBe(category);
    const file = await readSelection(selection) as AttachedFileRef;
    expect(fileCard(file)).toMatchObject({ id: 'local', name, sizeBytes: 4 });
    const text = ['text', 'code', 'spreadsheet'].includes(category);
    expect(isPreviewText(file)).toBe(text);
    expect(file.previewContent).toBe(text ? 'clip' : undefined);
    expect(canOpenWorkspaceFile(file)).toBe(false);
    const html = renderToStaticMarkup(h(FileAttachment, { file }));
    expect(html).toContain('av-agent-attachment');
    expect(html).toContain(text ? 'chat.attachments.excerpt' : 'chat.attachments.metadata');
    expect(html).not.toMatch(/<(?:iframe|script|object|embed|audio|video)\b/);
  });

  it.each(['run.exe', 'task.cmd', 'script.bat', 'tool.ps1', 'link.url', 'page.html', 'page.svg', 'unknown.xyz',
    '../other/notes.txt', '//share/team/notes.txt', 'https://host/file.txt', 'folder%2frun.cmd'])(
    'never lets display metadata authorize opening %s', path => {
      const file = { ...selected('text/plain', 'notes.txt'), localFile: undefined, path };
      expect(canOpenWorkspaceFile(file)).toBe(false);
      expect(renderToStaticMarkup(h(FileAttachment, { file, onOpenFile: vi.fn() }))).not.toContain('<button');
    },
  );

  it('uses the same byte checks for the CueMesh picker before uploading', async () => {
    const template = new File(['<html>'], 'fake.png', { type: 'image/png' });
    await expect(readReference(template)).rejects.toThrow();
    const bytes = Uint8Array.from(atob('iVBORw0KGgo='), value => value.charCodeAt(0));
    await expect(readReference(new File([bytes], 'ok.png', { type: 'image/png' }))).resolves.toMatchObject({
      name: 'ok.png', mimeType: 'image/png', base64Data: 'iVBORw0KGgo=',
    });
    await expect(readReference(new File([bytes], 'mismatch.jpg', { type: 'image/jpeg' }))).rejects.toThrow();
  });

  it('requires validated raster bytes and a matching safe extension for an image download', () => {
    const render = (src: string, name: string) => renderToStaticMarkup(h(ImageDownload, { src, name }));
    expect(render('data:image/png;base64,PGh0bWw+', 'fake.png')).toBe('');
    expect(render('data:image/png;base64,iVBORw0KGgo=', 'private/fake.cmd')).toContain('download="fake.cmd.png"');
  });

  it('preserves literal hashes in filenames and local paths while keeping URI checks strict', () => {
    expect(attachmentName('hero#2.png')).toBe('hero#2.png');
    expect(attachmentName('renders/hero#2.png')).toBe('hero#2.png');
    expect(attachmentName('file:///C:/renders/hero.png#L10')).toBe('hero.png');
    expect(canPreviewChatPath('renders/hero#2.png')).toBe(true);
    expect(canPreviewChatPath('C:/renders/hero#2.png')).toBe(true);
    expect(canPreviewChatHref('renders/hero#2.png')).toBe(false);
    expect(canPreviewChatHref('renders/video.mp4#t=10,20')).toBe(true);
    expect(canPreviewChatFileRef('file:///C:/project/report.pdf', 'C:/project/report.pdf')).toBe(true);
    expect(canPreviewChatFileRef('file://server/share/x.pdf', 'share/x.pdf')).toBe(false);
    expect(canPreviewChatFileRef('file:///C:/renders/hero%232.png', 'C:/renders/hero#2.png')).toBe(true);
    expect(canPreviewChatFileRef('file:///C:/project/report.pdf#L1', 'C:/project/report.pdf')).toBe(false);
    expect(isPreviewText({ name: 'module.mjs', mimeType: '' })).toBe(true);
    expect(isPreviewText({ name: 'scene.xml', mimeType: '' })).toBe(true);
    expect(canOpenWorkspaceFile({
      ...selected('', 'module.mjs'), localFile: undefined, path: 'src/module.mjs',
    })).toBe(true);
  });

  it('never copies machine paths from an encoded label or a rejected clipboard entry', () => {
    expect(attachmentName('C%3A%5Cprivate%5Cnotes.txt')).toBe('notes.txt');
    expect(attachmentCaption('Caption\nC:/private/refused.exe', [{ name: 'notes.txt' }])).toBe('Caption');
  });

  it('keeps literal hashes through selection, cards, metadata and raster downloads', () => {
    const name = 'hero#2.png';
    const file = selected('image/png', name);
    expect(file.name).toBe(name);
    expect(fileCard(file).name).toBe(name);
    expect(attachmentName('P:\\private\\' + name)).toBe(name);
    expect(attachmentName('renders/hero%232.png')).toBe('hero%232.png');
    expect(attachmentName('file:///C:/private/hero%232.png#L12')).toBe(name);
    expect(attachmentName('https://example.org/hero%232.png?key=hidden#section')).toBe(name);
    expect(attachmentCaption('Caption\n/private/hero%232.png', [file])).toBe('Caption');
    expect(attachmentCaption('/private/hero%232.png', [{ name: 'hero%232.png' }])).toBe('');
    const [restored] = restoredFiles({ desktop_file_refs: fileMetadata([file]) });
    expect(restored).toMatchObject({ name, path: '', metadataOnly: true });
    expect(canOpenWorkspaceFile(restored)).toBe(false);
    const src = 'data:image/png;base64,iVBORw0KGgo=';
    expect(renderToStaticMarkup(h(ImageDownload, { src, name }))).toContain('download="hero#2.png"');
  });

  it('distinguishes native filenames from raw link fragments and encoded paths', () => {
    expect(canPreviewChatPath('renders/hero#2.png')).toBe(true);
    expect(canPreviewChatPath('P:\\shots\\demo.mp4#2.mp4')).toBe(true);
    expect(canOpenChatPathExternally('renders/hero#2.png')).toBe(false);
    expect(canPreviewChatHref('renders/review%20clip.mp4#t=5.25,9')).toBe(true);
    for (const href of ['clip.mp4#t=5.mp4', 'bad.exe#safe.png', 'clip.mp4#t=2#x.png', '#only.png',
      'C%3A/clip.mp4#t=3', '%20/clip.mp4#t=3', '%2e%2e/clip.mp4#t=3', 'dir%5Cclip.mp4#t=3']) {
      expect(canPreviewChatHref(href)).toBe(false);
    }
    for (const path of ['file:///P:/shot.png', 'C:/private/shot%232.png', '%2e%2e/notes.txt',
      'renders/%252e%252e/clip.mp4', 'renders/hero#2.exe', 'clip.mp4?x=1.png', 'bad.svg/', 'bad.cmd\\']) {
      expect(canPreviewChatPath(path)).toBe(false);
    }
  });

  it.each(['module.mjs', 'module.cjs', 'scene.xml', 'settings.ini', 'build.cfg', 'data.jsonl',
    'style.scss', 'mesh.hpp', 'lighting.glsl', 'shader.wgsl'])(
    'keeps supported source and configuration files in the host preview for %s', name => {
      const path = 'P:/workspace/' + name;
      const file = { ...selected('', name), localFile: undefined, path };
      expect(canPreviewChatPath(path)).toBe(true);
      expect(isPreviewText(file)).toBe(true);
      expect(canOpenWorkspaceFile(file)).toBe(true);
      expect(canOpenChatPathExternally(path)).toBe(false);
      expect(canOpenWorkspaceFile({ ...file, metadataOnly: true })).toBe(false);
      expect(canOpenWorkspaceFile({ ...file, readState: 'failed' })).toBe(false);
    },
  );

  it('opens a workspace source with its exact basename only after a click', () => {
    const name = 'module#2.mjs';
    const file = { ...selected('', name), localFile: undefined, path: 'P:/private/' + name };
    const onOpenFile = vi.fn();
    act(() => { view = create(h(FileAttachment, { file, onOpenFile })); });
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(JSON.stringify(view.toJSON())).not.toContain('private');
    act(() => view.root.findByType('button').props.onClick());
    expect(onOpenFile).toHaveBeenCalledWith(file.path, name);
  });

  it('keeps source previews bounded and never promotes binary or restored files by name', async () => {
    const xml = selected('application/xml', 'scene.xml', '<node/>');
    expect(await readSelection(xml)).toMatchObject({ previewContent: '<node/>' });
    const binary = selected('application/octet-stream', 'scene.xml', 'x\0binary');
    expect((await readSelection(binary) as AttachedFileRef).previewContent).toBeUndefined();
    const file = { ...selected('', 'module.mjs'), localFile: undefined, path: 'src/module.mjs' };
    expect(isPreviewText({ ...file, metadataOnly: true })).toBe(false);
    expect(isPreviewText({ ...file, path: 'assets/scene.glb' })).toBe(false);
    expect(isPreviewText({ ...file, mimeType: 'application/zip' })).toBe(false);
    expect(canOpenWorkspaceFile({ ...file, mimeType: 'application/unknown' })).toBe(false);
    expect(canOpenWorkspaceFile({ ...file, path: 'bin/tool.cmd' })).toBe(false);
  });

  it('retains successful thumbnails when only one authorized request needs retry', async () => {
    const ids = ['a'.repeat(32), 'b'.repeat(32)];
    const data = (id: string) => ({ id, name: 'C:/private/' + id[0] + '.png', mime_type: 'image/png' as const, data: 'iVBORw0KGgo=' });
    const read = vi.spyOn(cuemeshClient, 'getSessionImage')
      .mockResolvedValueOnce(data(ids[0])).mockRejectedValueOnce(new Error('Denied'))
      .mockResolvedValueOnce(data(ids[1]));
    await act(async () => {
      view = create(h(SessionImageGallery, { ids, sessionId: 's', compare: vi.fn() }));
    });
    expect(view.root.findAllByType('img')).toHaveLength(1);
    expect(JSON.stringify(view.toJSON())).not.toContain('private/');
    const retry = view.root.findAllByType('button').find(button => button.children.includes('chat.retryImages'));
    await act(async () => retry.props.onClick());
    expect(read.mock.calls.map(([owner, id]) => [owner, id])).toEqual([['s', ids[0]], ['s', ids[1]], ['s', ids[1]]]);
    expect(view.root.findAllByType('img')).toHaveLength(2);
  });

  it.each([
    ['image/x-png', 'image/png', 'screen.png', [137, 80, 78, 71, 13, 10, 26, 10]],
    ['image/jpg', 'image/jpeg', 'photo.jpg', [255, 216, 255, 217]],
    ['image/pjpeg', 'image/jpeg', 'photo.jpeg', [255, 216, 255, 217]],
  ] as const)('validates %s as an image instead of sending file metadata', async (type, mimeType, name, header) => {
    const file = new File([new Uint8Array(header)], name, { type });
    expect(await readSelection(localSelection(file, 'ref'))).toMatchObject({ kind: 'upload', mimeType });
    await expect(readSelection(selected(type, name, '<html>'))).rejects.toThrow('image-type');
  });

  it('leaves images at the upload limit byte-for-byte unchanged', async () => {
    const data = 'RIFF1234WEBP' + 'a'.repeat(1024 * 1024 - 12);
    const file = selected('image/webp', 'ref.webp', data);
    const image = await readSelection(file) as AttachedImageRef;
    expect(image.name).toBe('ref.webp');
    expect(atob(image.base64Data)).toBe(data);
  });

  it.each(['png', 'webp', 'resize', 'failure'])('prepares a 10 MiB reference with %s', async mode => {
    const source = { width: 2048, height: 1024, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(source));
    const drawImage = vi.fn();
    const png = Uint8Array.from(atob('iVBORw0KGgo='), c => c.charCodeAt(0));
    const mib = 1024 * 1024;
    const file = new File([png, new Uint8Array(10 * mib - png.length)], 'ref.png', { type: 'image/x-png' });
    const read = vi.spyOn(file, 'arrayBuffer');
    const canvas = {
      width: 0, height: 0, getContext: () => ({ drawImage }),
      toBlob(done: (blob: Blob | null) => void, type: string, quality?: number) {
        if (mode === 'failure') return done(null);
        const fits = mode === 'png' || (mode === 'webp' && quality === 0.86) || canvas.width < source.width;
        done(new Blob([fits ? type === 'image/png' ? png : 'RIFF1234WEBP' : new Uint8Array(mib + 1)], { type }));
      },
    };
    vi.stubGlobal('document', { createElement: () => canvas });
    if (mode === 'failure') {
      await expect(readSelection(localSelection(file, 'ref'))).rejects.toThrow('image-encode');
    } else {
      const ext = mode === 'png' ? 'png' : 'webp';
      const image = await readReference(file);
      expect(image).toMatchObject({ mimeType: 'image/' + ext, name: 'ref-compressed.' + ext });
      expect(atob(image.base64Data).length).toBeLessThanOrEqual(mib);
      expect(canvas.width).toBe(mode === 'resize' ? Math.round(source.width * 0.9) : source.width);
      expect(drawImage).toHaveBeenLastCalledWith(source, 0, 0, canvas.width, canvas.height);
    }
    expect(source.close).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(file.name).toBe('ref.png');
    expect(file.size).toBe(10 * mib);
  });

  it('offers removal instead of retrying the same oversized image', async () => {
    const file = selected('image/x-png', 'screen.png', 'x'.repeat(10 * 1024 * 1024 + 1));
    const read = vi.spyOn(file.localFile!, 'arrayBuffer');
    await expect(readSelection(file)).rejects.toThrow('image-size');
    expect(read).not.toHaveBeenCalled();
    const remove = vi.fn();
    act(() => { view = create(h(FileAttachment, {
      file: { ...file, readState: 'failed' }, onRemove: remove, onRetry: vi.fn(),
    })); });
    expect(view.root.findByProps({ role: 'alert' }).children).toContain('chat.attachments.imageTooLarge');
    act(() => view.root.findByType('button').props.onClick());
    expect(remove).toHaveBeenCalledWith(file.id);
  });

  it('uses bounded snippets and rejects binary, oversized or mislabeled image bytes', async () => {
    const text = selected('text/plain', 'large.txt', 'x'.repeat(50000));
    const read = vi.spyOn(text.localFile, 'text');
    expect((await readSelection(text) as AttachedFileRef).previewContent).toHaveLength(3000);
    expect(read).not.toHaveBeenCalled();
    expect((await readSelection(selected('text/plain', 'b', 'x\0binary')) as AttachedFileRef).previewContent).toBeUndefined();
    await expect(readSelection(selected('image/png', 'x.png', '<html>'))).rejects.toThrow('image-type');
    await expect(readSelection(selected('image/png', 'x.png', 'x'.repeat(1024 * 1024 + 1)))).rejects.toThrow('image-type');
    const jpeg = new File([new Uint8Array([255, 216, 255, 217])], 'screen.jpg');
    const image = await readSelection(localSelection(jpeg, 'id')) as AttachedImageRef;
    expect(imageCard(image)).toEqual({ id: 'id', kind: 'image', name: 'screen.jpg', typeLabel: 'image/jpeg', sizeBytes: 4 });
    const webp = await readSelection(selected('image/webp', 'x.webp', 'RIFF1234WEBP')) as AttachedImageRef;
    expect(webp.dataUrl).toMatch(/^data:image\/webp;base64,/);
  });

  it('keeps only display attributes and refuses to restore path or blob capabilities', () => {
    const local = selected('application/pdf', 'C:\\private\\brief.pdf');
    const dangerous = { ...local, path: 'file:///etc/passwd', previewContent: '<script>private</script>' };
    const meta = fileMetadata([dangerous]);
    expect(meta).toEqual([{ id: 'local', name: 'brief.pdf', size: 4, mime: 'application/pdf' }]);
    expect(attachmentName('')).toBe('file');
    expect(attachmentCaption('Caption\n"C:/private/brief.pdf"\nfile:///local/brief.pdf', [local])).toBe('Caption');
    expect(attachmentCaption('/other/reference', [local])).toBe('/other/reference');
    expect(attachmentCaption('C:/private/100%.png', [{ name: '100%.png' }])).toBe('');
    expect(publicFileLabel('src/scene.py')).toBe('src/scene.py');
    expect(publicFileLabel('C:/private/scene.py')).toBe('scene.py');
    expect(publicFileLabel('../../private/scene.py')).toBe('scene.py');
    const [file] = restoredFiles({ desktop_file_refs: [
      null, { ...meta[0], id: '../invalid' }, { ...meta[0], size: -1 }, { ...meta[0], path: 'C:/private', localFile: local.localFile },
    ] });
    expect(file).toMatchObject({ name: 'brief.pdf', path: '', metadataOnly: true });
    expect(localPlayer(file)).toBeUndefined();
    expect(canOpenWorkspaceFile(file)).toBe(false);
    const html = renderToStaticMarkup(h(FileAttachment, { file, onOpenFile: vi.fn() }));
    expect(html).toContain('chat.attachments.restored');
    expect(html).not.toMatch(/private|script|<button|href=/);
    expect(restoredFiles()).toEqual([]);
    expect(canOpenWorkspaceFile({ ...file, metadataOnly: false, path: 'https://wrong' })).toBe(false);
    expect(localPlayer(selected('application/octet-stream', 'fake.mp4'))).toBeUndefined();
  });

  it.each([
    ['video/quicktime', 'take.MOV'], ['video/quicktime', 'take'],
    ['video/mp4; codecs="avc1.42E01E"', 'take.mp4'], ['video/webm', 'take.webm'],
    ['video/ogg', 'take.ogv'], ['video/x-m4v', 'take.m4v'], ['video/m4v', 'take.m4v'],
  ])('offers a local preview for %s without reading the whole file', async (type, name) => {
    const local = new File(['sample'], name, { type });
    const slice = vi.spyOn(local, 'slice');
    const ref = localSelection(local, 'take');
    expect(localPlayer(ref)).toBeUndefined();
    const ready = await readSelection(ref) as AttachedFileRef;
    expect(localPlayer(ready)).toBe('video');
    expect(ready.localFile).toBe(local);
    expect(slice).not.toHaveBeenCalled();
    expect(localPlayer({ ...ready, metadataOnly: true })).toBeUndefined();
    expect(localPlayer({ ...ready, readState: 'failed' })).toBeUndefined();
    expect(localPlayer({ ...ready, localFile: undefined })).toBeUndefined();
  });

  // Synthetic container headers exercise recognition only. The player owns decoding.
  const mov = '\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00qt  ';
  const mp4 = '\x00\x00\x00\x14ftypisom\x00\x00\x00\x00mp42';
  const webm = '\x1a\x45\xdf\xa3\x87\x42\x82\x84webm';
  const bytes = (header: string) => Uint8Array.from(header, char => char.charCodeAt(0));

  it.each([
    ['', '镜头#2.MOV', mov, 'video/quicktime'],
    ['application/octet-stream', 'take.mov', mov, 'video/quicktime'],
    ['binary/octet-stream', 'legacy.mov', '\x00\x00\x00\x10mdat12345678', 'video/quicktime'],
    ['', 'padded.mov', '\x00\x00\x00\x08wide\x00\x00\x00\x10mdat12345678', 'video/quicktime'],
    ['', 'take.mp4', mp4, 'video/mp4'],
    ['application/octet-stream', 'take.MP4', mp4, 'video/mp4'],
    ['application/octet-stream', 'take.m4v', mp4, 'video/mp4'],
    ['', 'take.webm', webm, 'video/webm'],
    ['application/octet-stream', 'take.WEBM', webm, 'video/webm'],
  ])('recognizes a matching %s %s container using a bounded prefix', async (type, name, header, expected) => {
    const original = new File([bytes(header), new Uint8Array(4096)], name, { type, lastModified: 123 });
    const slice = vi.spyOn(original, 'slice');
    const read = vi.spyOn(original, 'arrayBuffer');
    const ref = localSelection(original, 'local');
    expect(localPlayer(ref)).toBeUndefined();
    const ready = await readSelection(ref) as AttachedFileRef;
    expect(slice).toHaveBeenCalledOnce();
    expect(slice.mock.calls[0][0]).toBe(0);
    expect(slice.mock.calls[0][1]).toBeLessThanOrEqual(256);
    expect(read).not.toHaveBeenCalled();
    expect(localPlayer(ready)).toBe('video');
    expect(ready.localFile).toMatchObject({ type: expected, name, size: original.size, lastModified: 123 });
    expect(original.type).toBe(type);
    expect(await ready.localFile!.slice(0, header.length).arrayBuffer()).toEqual(bytes(header).buffer);
    expect(localPlayer(restoredFiles({ desktop_file_refs: fileMetadata([ready]) })[0])).toBeUndefined();
  });

  it.each([
    ['text/plain', 'take.mov', mov], ['application/pdf', 'take.mp4', mp4],
    ['application/unknown', 'take.webm', webm], ['not a mime', 'take.mov', mov],
    ['video/quicktime', 'take.mov.exe', mov], ['video/webm', 'take.mov', webm],
    ['video/quicktime', 'empty.mov', ''], ['video/unsupported', 'take.mp4', mp4],
    ['', 'take.mov.exe', mov], ['', 'take.mov?ignored', mov], ['', 'take', mp4],
    ['', 'take.mp4', webm], ['', 'take.webm', mov], ['', 'take.mov', '<html>not a movie'],
    ['application/octet-stream', 'take.mp4', 'clip'], ['', 'truncated.mov', mov.slice(0, 12)],
    ['', 'image.mp4', mp4.replace('isom', 'avif')], ['', 'other.webm', webm.replace('webm', 'junk')],
    ['', 'wrong.mov', mp4], ['', 'wrong.mp4', mov], ['', 'wrong.webm', mp4],
    ['', 'bad.mov', '\x00\x00\x00\x08wideNOT-A-MOV'],
    ['', 'bad.mp4', '\x00\x00\x00\x08ftypisomxxxx'],
  ])('does not promote conflicting or damaged %s %s to video', async (type, name, header) => {
    const file = new File([bytes(header)], name, { type });
    const ready = await readSelection(localSelection(file, 'bad')) as AttachedFileRef;
    expect(localPlayer(ready)).toBeUndefined();
    expect(ready.localFile).toBe(file);
  });

  it('does not read a placeholder or use conflicting attachment metadata to enable a movie', async () => {
    const local = new File([bytes(mov)], 'take.mov');
    const slice = vi.spyOn(local, 'slice');
    const selected = localSelection(local, 'ref');
    for (const override of [{ metadataOnly: true }, { mimeType: 'application/pdf' }, { name: 'different.mov' }]) {
      const result = await readSelection({ ...selected, ...override }) as AttachedFileRef;
      expect(localPlayer(result)).toBeUndefined();
    }
    expect(slice).not.toHaveBeenCalled();
    const typed = localSelection(new File([bytes(mov)], 'take.mov', { type: 'video/quicktime' }), 'ref');
    expect(localPlayer({ ...typed, readState: undefined, mimeType: 'text/plain' })).toBeUndefined();
  });

  it('keeps a failed read unavailable until an explicit retry can inspect the header', async () => {
    const local = new File([bytes(mov)], 'take.mov');
    vi.spyOn(local, 'slice').mockImplementationOnce(() => { throw new Error('unavailable'); });
    const ref = localSelection(local, 'ref');
    await expect(readSelection(ref)).rejects.toThrow('unavailable');
    const failed = { ...ref, readState: 'failed' as const };
    expect(localPlayer(failed)).toBeUndefined();
    const retry = await readSelection(failed) as AttachedFileRef;
    expect(localPlayer(retry)).toBe('video');
  });

  it.each([['video/mp4', 'video'], ['video/quicktime', 'video'], ['audio/mpeg', 'audio']])('opens %s from a local object URL only after a click', (mime, tag) => {
    const grant = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const file = selected(mime, 'test');
    const remove = vi.fn();
    act(() => { view = create(h(FileAttachment, { file, onRemove: remove })); });
    expect(grant).toHaveBeenCalledWith(file.localFile);
    expect(view.root.findAllByType(tag)).toHaveLength(0);
    expect(view.root.findByType('a').props).toMatchObject({ download: file.name, href: 'blob:fixture' });
    act(() => view.root.findByProps({ 'aria-label': 'chat.attachments.open: test' }).props.onClick());
    expect(view.root.findByType(tag).props).toMatchObject({ controls: true, src: 'blob:fixture' });
    const tray = { scrollTop: 30, getBoundingClientRect: () => ({ top: 12, bottom: 140, height: 128 }) };
    const reveal = view.root.findByType(tag).props.onLoadedMetadata;
    reveal({ currentTarget: { closest: () => null } });
    for (const rect of [{ top: 12, bottom: 130, height: 118 }, { top: 2, bottom: 140, height: 138 }]) {
      reveal({ currentTarget: { closest: () => tray, getBoundingClientRect: () => rect } });
    }
    expect(tray.scrollTop).toBe(20);
    act(() => view.root.findByType(tag).props.onError());
    expect(view.root.findAllByType(tag)).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).toContain('chat.attachments.unavailable');
    act(() => view.root.findByProps({ 'aria-label': 'chat.attachments.remove:test' }).props.onClick());
    expect(remove).toHaveBeenCalledWith('local');
    act(() => view.update(h(FileAttachment, { file: { ...file, localFile: undefined, metadataOnly: true } })));
    expect(revoke).toHaveBeenCalledWith('blob:fixture');
    expect(view.root.findAllByType('a')).toHaveLength(0);
  });

  it.each([
    ['video/mp4', 'take.mp4', mp4], ['', 'take.mov', mov], ['application/octet-stream', 'take.webm', webm],
  ])('hands %s %s to the review dialog only on request', async (type, name, header) => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:qa-movie');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const local = new File([bytes(header)], name, { type });
    const file = await readSelection(localSelection(local, 'local')) as AttachedFileRef;
    const Review = vi.fn(() => null);
    act(() => { view = create(h(FileAttachment, { file, reviewDialog: Review })); });
    act(() => view.root.findByProps({ 'aria-label': 'chat.attachments.open: ' + name }).props.onClick());
    expect(Review).not.toHaveBeenCalled();
    act(() => view.root.findByProps({ 'aria-haspopup': 'dialog' }).props.onClick());
    const props = view.root.findByType(Review).props;
    expect(props.url).toBe('blob:qa-movie');
    expect(props.title).toBe(name);
    act(() => props.onClose());
    expect(view.root.findAllByType(Review)).toHaveLength(0);
    expect(revoke).not.toHaveBeenCalled();
    act(() => view.update(h(FileAttachment, { file: { ...file, metadataOnly: true } })));
    expect(revoke).toHaveBeenCalledWith('blob:qa-movie');
  });

  it('reveals the expanded excerpt in the composer tray without moving the conversation', () => {
    const tray = { scrollTop: 2, getBoundingClientRect: () => ({ top: 10, bottom: 170, height: 160 }) };
    const preview = { closest: vi.fn(() => tray), getBoundingClientRect: () => ({ top: 168, bottom: 210, height: 42 }) };
    const file = { ...selected('text/plain', 'scene.py'), previewContent: 'print(42)' };
    act(() => { view = create(h(FileAttachment, { file }), {
      createNodeMock: node => node.type === 'pre' ? preview : null,
    }); });
    expect(tray.scrollTop).toBe(2);
    act(() => view.root.findByType('button').props.onClick());
    expect(preview.closest).toHaveBeenCalledWith('[data-attachment-tray]');
    expect(tray.scrollTop).toBe(42);
    act(() => view.root.findByType('button').props.onClick());
    expect(tray.scrollTop).toBe(42);
  });

  it('keeps recognized extensionless sources in the host without broadening shell access', () => {
    for (const path of ['build/Makefile', 'Dockerfile', 'ci/justfile', 'tools\\Containerfile']) {
      expect(canPreviewChatPath(path)).toBe(true);
      expect(isPreviewText({ name: path, path })).toBe(true);
      expect(canOpenChatPathExternally(path)).toBe(false);
    }
    for (const path of ['file:///Makefile', 'foo/../Makefile', '.env', 'bin/unknown', 'id_rsa', 'Dockerfile.exe']) {
      expect(canPreviewChatPath(path)).toBe(false);
    }
  });

  it('retries one failed read and keeps local paths out of DOM and download labels', () => {
    const file = { ...selected('text/plain', 'scene.py'), localFile: undefined, path: 'C:/private/scene.py' };
    const retry = vi.fn(), open = vi.fn();
    act(() => { view = create(h(FileAttachment, { file: { ...file, readState: 'failed' }, onRetry: retry })); });
    act(() => view.root.findByType('button').props.onClick());
    expect(retry).toHaveBeenCalledWith(file.id);
    act(() => view.update(h(FileAttachment, { file, onOpenFile: open })));
    expect(JSON.stringify(view.toJSON())).not.toContain('C:/private');
    act(() => view.root.findByType('button').props.onClick());
    expect(open).toHaveBeenCalledWith(file.path, file.name);
    act(() => view.update(h(FileAttachment, { file: { ...file, previewContent: '<script>text</script>' } })));
    act(() => view.root.findByType('button').props.onClick());
    expect(view.root.findByType('pre').children).toEqual(['<script>text</script>']);
    expect(view.root.findAllByType('script')).toHaveLength(0);
  });

  it('uses the shared thumbnail preview and exposes explicitly scoped image actions', () => {
    const image = { id: 'i', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', base64Data: 'iVBORw0KGgo=',
      name: 'image.png', mimeType: 'image/png', kind: 'upload' as const, uploadState: 'failed' as const };
    const html = renderToStaticMarkup(h(ImageAttachment, { image, onRemove: vi.fn(), onRetry: vi.fn() }));
    expect(html).toContain('image.png');
    expect(html).toContain('chat.attachments.uploadFailed');
    expect(html).toContain('av-agent-attachment');
    expect(renderToStaticMarkup(h(ImageDownload, { src: image.dataUrl, name: image.name }))).toContain('download="image.png"');
    expect(renderToStaticMarkup(h(ImageDownload, { src: 'file:///x.png', name: image.name }))).toBe('');
  });
});
