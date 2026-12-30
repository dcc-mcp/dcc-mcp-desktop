import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../src-tauri/' + path, import.meta.url), 'utf8');
const config = JSON.parse(read('tauri.conf.json'));
const { nsis, wix } = config.bundle.windows;
const hooks = read(nsis.installerHooks).replaceAll('\r\n', '\n');
const fragment = read('installer/protocol.wxs');
const scheme = 'Software\\Classes\\dcc-buddy';
const commandKey = scheme + '\\shell\\open\\command';
const command = '"C:\\Program Files\\DCC Buddy\\dcc-mcp-desktop.exe" --protocol "%1"';
const nsisCommand = '\'"$INSTDIR\\${MAINBINARYNAME}.exe" --protocol "%1"\'';
const nsisCommandKey = 'HKCU "${DCC_BUDDY_PROTOCOL_KEY}\\shell\\open\\command" ""';

test('NSIS claims only a missing scheme and passes the URL as one argument', () => {
  assert.equal(nsis.installMode, 'currentUser');
  const desktop = config.plugins['deep-link']?.desktop ?? [];
  assert.ok(![desktop].flat().some(entry => entry.schemes?.includes('dcc-buddy')));
  assert.ok(hooks.includes('!define DCC_BUDDY_PROTOCOL_KEY "' + scheme + '"'));
  const install = hooks.split('!macro NSIS_HOOK_POSTINSTALL\n')[1].split('!macroend')[0];
  assert.match(install, /RegOpenKeyExW\(p \$\{HKEY_CLASSES_ROOT\}, w "dcc-buddy".*\.r0'/);
  const claim = install.split('${If} $0 = ${ERROR_FILE_NOT_FOUND}')[1].split('${ElseIf}')[0];
  assert.deepEqual(claim.match(/WriteRegStr .+/g), [
    'WriteRegStr ' + nsisCommandKey + ' ' + nsisCommand,
    'WriteRegStr HKCU "${DCC_BUDDY_PROTOCOL_KEY}" "" "URL:DCC Buddy"',
    'WriteRegStr HKCU "${DCC_BUDDY_PROTOCOL_KEY}" "URL Protocol" ""',
  ]);
  assert.equal(hooks.match(/WriteReg\w+/g).length, 3);
});

test('NSIS checks the full command before deleting values and prunes only empty keys', () => {
  const uninstall = hooks.split('!macro NSIS_HOOK_POSTUNINSTALL\n')[1].split('!macroend')[0];
  const guard = '${IfNot} ${Errors}\n  ${AndIf} $0 S== ' + nsisCommand;
  assert.ok(uninstall.includes('ReadRegStr $0 ' + nsisCommandKey + '\n  ' + guard));
  const owned = uninstall.split(guard)[1].split('\n  ${EndIf}')[0];
  assert.ok(owned.includes('DeleteRegValue ' + nsisCommandKey));
  assert.match(owned, /S== "URL:DCC Buddy"\s+DeleteRegValue HKCU/);
  assert.match(owned, /S== ""\s+DeleteRegValue HKCU .* "URL Protocol"/);
  assert.deepEqual(hooks.match(/DeleteReg.+/g), owned.match(/DeleteReg.+/g));
  assert.doesNotMatch(owned, /DeleteRegKey (?!\/ifempty HKCU )/);
});

test('Tauri links the MSI fragment before Windows Installer processes registry removals', () => {
  assert.ok(wix.fragmentPaths.includes('installer/protocol.wxs'));
  assert.ok(wix.componentGroupRefs.includes('DccBuddyProtocol'));
  assert.match(fragment, /<ComponentGroup Id="DccBuddyProtocol">\s*<ComponentRef Id="RegistryEntries"/);
  assert.match(fragment, /<SetProperty Id="DccBuddyProtocolCommand" After="CostFinalize" Sequence="execute"\s+Value="&quot;\[#Path\]&quot; --protocol &quot;%1&quot;"/);
  assert.match(fragment, /<Custom Action="PlanDccBuddyProtocol" Before="RemoveRegistryValues">\s*\$RegistryEntries = 2 OR \(\$RegistryEntries = 3 AND \$Path = 3\)/);
  assert.doesNotMatch(fragment, /<(?:RegistryKey|RegistryValue|RemoveRegistry\w*)\b/);
});

// Run the installer's actual planning script with no access to the Windows registry.
function plan({ removing = false, occupied = false, current, label, marker } = {}) {
  const script = fragment.match(/<CustomAction Id="PlanDccBuddyProtocol"[^>]*><!\[CDATA\[([\s\S]*?)\]\]>/)[1];
  const rows = [];
  const Session = {
    ComponentRequestState: id => (id === 'RegistryEntries' && removing ? 2 : 3),
    Property: id => (id === 'DccBuddyProtocolCommand' ? command : undefined),
    Installer: {
      RegistryValue(root, key, name) {
        if (root === 0 && key === 'dcc-buddy' && name === undefined) return occupied;
        assert.equal(root, 1);
        if (key !== scheme && key !== commandKey) throw new Error('Missing key');
        const value = key === commandKey ? current : name === '' ? label : marker;
        if (value === undefined) throw new Error('Missing value');
        return value;
      },
    },
    Database: {
      OpenView(sql) {
        return {
          Execute() {
            assert.match(sql, /^INSERT INTO `Registry` .*VALUES \('DccBuddy\w+', 1, .*'RegistryEntries'\) TEMPORARY$/);
            const [, key, name, value] = Array.from(sql.matchAll(/'([^']*)'/g), match => match[1]);
            rows.push([key, name, value]);
          },
          Close() {},
        };
      },
    },
  };
  runInNewContext(script, { Session });
  return rows;
}

test('MSI schedules the per-user command and marker only for an unclaimed scheme', () => {
  assert.deepEqual(plan(), [
    [commandKey, '', '[DccBuddyProtocolCommand]'],
    [scheme, '', 'URL:DCC Buddy'],
    [scheme, 'URL Protocol', ''],
  ]);
  assert.deepEqual(plan({ occupied: true }), []);
});

test('MSI leaves a missing, moved or replaced handler intact during uninstall', () => {
  const foreign = [
    undefined, '', command.replace('Program Files', 'Other'),
    command + ' --extra', command.replace('--protocol ', ''),
  ];
  for (const current of foreign) {
    assert.deepEqual(plan({ removing: true, current, label: 'URL:DCC Buddy', marker: '' }), []);
  }
});

test('MSI only removes unchanged values belonging to this executable', () => {
  const ours = { removing: true, current: command };
  assert.deepEqual(plan({ ...ours, label: 'URL:DCC Buddy', marker: '' }), plan());
  assert.deepEqual(plan({ ...ours, label: 'Another app', marker: 'other' }), [
    [commandKey, '', '[DccBuddyProtocolCommand]'],
  ]);
});
