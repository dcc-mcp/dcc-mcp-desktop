import { describe, expect, it } from 'vitest';
import {
  formatFileChipDisplay,
  normalizeWorkspaceFileRequest,
  parseFileReference,
  safeMarkdownUrlTransform,
} from './fileUri';

describe('fileUri canonical protocol & line-anchor parser', () => {
  it('parses ellipsis-truncated paths with :line suffix as files, never folders', () => {
    const parsed = parseFileReference('.../workspace/lightbox-content-loader-analysis.md:1');
    expect(parsed).not.toBeNull();
    expect(parsed!.path).toBe('workspace/lightbox-content-loader-analysis.md');
    expect(parsed!.line).toBe(1);
    expect(parsed!.ext).toBe('.md');
    expect(parsed!.isFileLike).toBe(true);
    expect(parsed!.isFolderLike).toBe(false);
    expect(parsed!.isEllipsisTruncated).toBe(true);

    const display = formatFileChipDisplay(parsed!);
    expect(display.lineBadge).toBe(':1');
  });

  it('decodes file://, vscode://file/, Windows /C:/, percent-encoded spaces, and #L ranges', () => {
    const f1 = parseFileReference('file:///C:/Users/hallong/My%20Docs/report.md#L12-L34');
    expect(f1?.path).toBe('C:/Users/hallong/My Docs/report.md');
    expect(f1?.line).toBe(12);
    expect(f1?.endLine).toBe(34);
    expect(f1?.mediaKind).toBe('document');

    const f2 = parseFileReference('vscode://file/G:/PycharmProjects/app/src/main.tsx:88:4');
    expect(f2?.path).toBe('G:/PycharmProjects/app/src/main.tsx');
    expect(f2?.line).toBe(88);
    expect(f2?.column).toBe(4);
    expect(f2?.isFileLike).toBe(true);

    const f3 = normalizeWorkspaceFileRequest('file://localhost/C:/shots/hero%20render.png:1');
    expect(f3.path).toBe('C:/shots/hero render.png');
    expect(f3.line).toBe(1);
  });

  it('preserves literal hashes in raw filesystem paths while still parsing line anchors', () => {
    const literal = parseFileReference('G:/PycharmProjects/app/renders/hero#2.png');
    expect(literal?.path).toBe('G:/PycharmProjects/app/renders/hero#2.png');
    expect(literal?.mediaKind).toBe('image');
    expect(literal?.line).toBeUndefined();

    const anchor = parseFileReference('G:/PycharmProjects/app/renders/hero.png#L12');
    expect(anchor?.path).toBe('G:/PycharmProjects/app/renders/hero.png');
    expect(anchor?.line).toBe(12);

    expect(normalizeWorkspaceFileRequest('G:/renders/hero#2.png').path).toBe('G:/renders/hero#2.png');
    expect(normalizeWorkspaceFileRequest('G:/renders/report.md#L12').path).toBe('G:/renders/report.md');
    expect(normalizeWorkspaceFileRequest('G:/renders/report.md#L12').line).toBe(12);
    expect(normalizeWorkspaceFileRequest('file:///C:/renders/hero%232.png').path).toBe('C:/renders/hero#2.png');
  });

  it('allows relative :line links, thread://, and vscode:// in safeMarkdownUrlTransform while blocking javascript:', () => {
    expect(safeMarkdownUrlTransform('.../workspace/lightbox-content-loader-analysis.md:1')).toBe(
      '.../workspace/lightbox-content-loader-analysis.md:1',
    );
    expect(safeMarkdownUrlTransform('src/App.tsx:42:5')).toBe('src/App.tsx:42:5');
    expect(safeMarkdownUrlTransform('thread://sess_123')).toBe('thread://sess_123');
    expect(safeMarkdownUrlTransform('vscode://file/C:/foo.md:1')).toBe('vscode://file/C:/foo.md:1');
    expect(safeMarkdownUrlTransform('javascript:alert(1)')).toBe('');
  });
});
