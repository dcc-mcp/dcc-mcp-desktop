import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import * as lucide from 'lucide-react';
import ts from 'typescript';

// Keep existing clients working even after Desktop removes its last Lucide import.
export const surfaceAliases = new Map([
  ['dock-left', ['PanelLeft']], ['dock-right', ['PanelRight']], ['document', ['FileText']],
  ['more', ['Ellipsis', 'MoreHorizontal']], ['chat', ['MessageSquare', 'MessageCircle']],
  ['downloads', ['Download']], ['timeline-branch', ['GitBranch']],
  ['diff-code', ['FileDiff']], ['plan-steps', ['ListChecks']],
  ['approval-check', ['ClipboardCheck']], ['profile-lock', ['LockKeyhole']],
  ['question-spark', ['CircleHelp', 'HelpCircle', 'CircleQuestionMark']], ['brush', ['Paintbrush']],
  ['quota-ring', ['Gauge']],
  ['eraser', ['Eraser']],
  ['split-grid', ['SquareSplitHorizontal', 'SplitSquareHorizontal', 'Columns2']],
  ['fit-view', ['Expand', 'Maximize2']], ['remote-display', ['Monitor']],
  ['live-stream', ['Radio']], ['pause-stream', ['Pause']], ['play-stream', ['Play']],
  ['handover-control', ['Hand']], ['orbit-3d', ['Rotate3D']], ['snapshot-camera', ['Camera']],
  ['snip-region', ['Crop']], ['theme-sun', ['Sun']], ['theme-moon', ['Moon']],
  ['pin', ['Pin']], ['layers', ['Layers']], ['save', ['Save']],
  ['zoom-in', ['ZoomIn']], ['zoom-out', ['ZoomOut']],
]);

/** Collect production value imports only. The application itself remains tree-shakable. */
export function workspaceToolIcons(root) {
  // Previous consumers can address the spreadsheet glyph independently of file cards.
  const names = new Map([
    ['FileSpreadsheet', { id: 'FileSpreadsheet', Icon: lucide.FileSpreadsheet, aliases: new Set(['FileSpreadsheet']) }],
  ]);
  const source = path.join(root, 'src');
  for (const file of readdirSync(source, { recursive: true }).sort()) {
    if (!/\.tsx?$/.test(file) || /\.(?:test|spec|d)\.tsx?$/.test(file)) continue;
    const raw = readFileSync(path.join(source, file), 'utf8');
    if (!raw.includes('lucide-react')) continue;
    const tree = ts.createSourceFile(file, raw, ts.ScriptTarget.Latest);
    for (const statement of tree.statements) {
      if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== 'lucide-react') continue;
      const clause = statement.importClause;
      const named = clause?.namedBindings;
      if (!named || clause.isTypeOnly || !ts.isNamedImports(named)) continue;
      for (const item of named.elements) {
        if (item.isTypeOnly) continue;
        const name = (item.propertyName ?? item.name).text;
        // Some older files import a type using regular import syntax.
        const Icon = lucide[name];
        if (!Icon && name.endsWith('Props')) continue;
        assert(Icon?.displayName, 'Expected a named Lucide glyph: ' + name);
        const id = Icon.displayName;
        if (!names.has(id)) names.set(id, { id, Icon, aliases: new Set() });
        names.get(id).aliases.add(name);
      }
    }
  }
  return [...names.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
}
