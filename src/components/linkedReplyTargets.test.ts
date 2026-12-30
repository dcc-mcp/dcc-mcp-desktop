import { describe, expect, it } from 'vitest';
import { fileDestination, mayaDestination, mayaObject, mayaScene, validFile } from './linkedReplyTargets';

describe('literal link destinations', () => {
  it('checks UTF-8 bytes before handling a drive-absolute file or saved Maya scene', () => {
    const path = 'D:/a' + '场'.repeat(339) + '.MB';
    expect(new TextEncoder().encode(path)).toHaveLength(1024);
    expect(mayaScene(path)).toBe(true);
    expect(validFile(path + 'x')).toBe(false);
    expect(mayaScene('D:\\项目\\shot 02\\crate.ma')).toBe(true);
    for (const plain of ['C:/temp/notes.txt', 'E:/example.ma.exe', 'C:/.mb', 'Z:/a.mb/notes']) {
      expect(validFile(plain)).toBe(true);
      expect(mayaScene(plain)).toBe(false);
    }
  });

  it('rejects ambiguous paths instead of cleaning up their spelling', () => {
    for (const path of [
      '', 'C:/', 'relative.ma', 'C:relative.ma', '//server/share/file.mb', '/var/tmp/scene.ma',
      '\\\\?\\C:\\file.ma', '\\\\.\\C:\\file.ma', 'C:/folder\\file.ma', 'D:/a//b.ma',
      'D:/./a.ma', 'D:/a/../b.ma', 'D:/a.ma:stream', 'D:/a.ma:12', 'C:/a ./test.', 'C:/A/ foo.ma',
      'D:/a\u0001.ma', 'D:/a\n.ma', 'D:/a\u202Eb.ma', 'D:/a\ud800.ma', 'D:/a\u00a0b.ma',
      'C:/a"b.ma', "C:/a'b.ma", 'C:/a?.ma', 'C:/x*.ma', 'C:/x|y.ma', 'C:/…/trial.ma',
      'C:/%2e%2e/file.ma', 'C:/con.ma', 'C:/coM0.mb', 'C:/lpt²/x', 'C:/aux .ma', 'C:/Clock$.txt',
      'C:/conin$/x.ma', 'C:/CONOUT$.txt', 'C:/prn.ma', 'C:/nul.txt', 'C:/a.ma ',
    ]) expect(validFile(path), path).toBe(false);
  });

  it('decodes once without accepting a URL authority, path traversal, line suffix or query', () => {
    expect(fileDestination('file:///D:/%E5%9C%BA%E6%99%AF%201.ma')).toBe('D:/场景 1.ma');
    expect(fileDestination('D:/shot%201.ma', true)).toBe('D:/shot 1.ma');
    for (const url of [
      'file://D:/x.ma', 'file://server/D:/x.ma', 'file:///D:/%2e%2e/file.ma',
      'file:///D:/a%3Astream', 'file:///D:/%252e%252e/file.ma', 'file:///D:/x.ma#L3',
      'D:/x.ma?pid=10', 'D:/x.ma#L3', 'file:///D:/%ZZ.ma', 'file:///D:/%22x.ma',
      'file:///D:/%00a.ma', 'file:///D:/a%5Cb.ma', 'vscode://file/D:/test.ma',
    ]) expect(fileDestination(url, true), url).toBeUndefined();
  });

  it('accepts only an exact ASCII node or absolute, namespaced DAG', () => {
    for (const value of ['A', 'Assistant_Crate', 'a_1:b:c', '|root|asset:rig:arm_01', '_'.repeat(256)]) {
      expect(mayaObject(value)).toBe(true);
    }
    for (const value of ['', 'a'.repeat(257), 'foo*', 'a?', 'a.b', 'a[0:4]', 'a b', 'a|b',
      '|a||b', '|a|', '||a', ':a', 'a:', 'a::b', 'a:1', '1a', 'a;', 'a()', 'a\n', '节点']) {
      expect(mayaObject(value), value).toBe(false);
    }
  });

  it('does not interpret arbitrary DCC protocols, commands, selectors or extra fields', () => {
    expect(mayaDestination('dcc://maya/select/%7Croot%7Ctest%3ACrate?scene=D%3A%2Fshot%201.mb'))
      .toEqual({ object: '|root|test:Crate', scene: 'D:/shot 1.mb' });
    for (const url of [
      'dcc://maya/run/Cube', 'dcc://maya/script/Cube', 'dcc://maya/open/Cube',
      'dcc://blender/select/Cube', 'dcc://maya/select/Cube?instanceId=x', 'dcc://maya/select/Cube?pid=10',
      'dcc://maya/select/Cube?scene=D:/test.mb&cmd=x', 'dcc://maya/select/Cube?scene=D:/a.mb&scene=D:/a.mb',
      'dcc://maya/select/Cube?scene=D:/a.exe', 'dcc://maya/select/Cube#x', 'dcc://maya/select/Cube/More',
      'dcc://maya/select/Cube%2Escale', 'dcc://maya/select/%252A', 'dcc://maya/select/%00',
      'dcc://maya/select/foo%3Bquit', 'dcc://maya/select/Cube%5B0%3A1%5D', 'dcc://maya/select/%FF',
    ]) expect(mayaDestination(url), url).toBeUndefined();
  });
});
