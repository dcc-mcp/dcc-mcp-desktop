import { memo, useEffect, useRef } from 'react';
import type { Parent, Root } from 'mdast';
import type { AgUiBlockPayload } from '../AgUiWidgets';
import { canPreviewChatPath } from '../../lib/chatAttachments';

/** Mark unclosed fences in the parsed source, not by inspecting their JSON. */
export function markOpenBlocks() {
  return (tree: Root, file: { value: string | Uint8Array }) => {
    const source = file.value;
    if (typeof source !== 'string') return;
    const visit = (container: Parent) => {
      for (let index = 0; index < container.children.length; index += 1) {
        const node = container.children[index];
        if ('children' in node) {
          visit(node as Parent);
          continue;
        }
        if (!node.position || (node.type !== 'code' && node.type !== 'math')) continue;
        const text = source.slice(node.position.start.offset, node.position.end.offset);
        const opening = /^ *(\x60{3,}|~{3,}|[$]{2,})/.exec(text)?.[1];
        if (!opening) continue;
        const end = text.slice(text.lastIndexOf('\n') + 1).replace(/^(?:[ \t]*>)+/, '').trim();
        if (text.includes('\n') && end.startsWith(opening) && [...end].every(ch => ch === opening[0])) continue;
        if (node.type === 'math') {
          // remark-math emits its own pre/code subtree. Keep a partial expression
          // as inert source until its closing delimiter is in the received text.
          container.children[index] = { type: 'code', value: text };
          continue;
        }
        const data = node.data ??= {};
        data.hProperties = { ...data.hProperties, 'data-incomplete': 'true' };
      }
    };
    visit(tree);
  };
}

/** Render native MathML with KaTeX's untrusted commands disabled. */
export const MathExpression = memo(function MathExpression({ value, display }: { value: string; display?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const target = ref.current;
    if (!target || value.length > 8192) return;
    let current = true;
    void import('katex').then(({ default: katex }) => {
      if (!current) return;
      katex.render(value, target, {
        output: 'mathml', displayMode: display, trust: false, strict: 'error',
        maxExpand: 256, maxSize: 10, throwOnError: true,
      });
    }).catch(() => {
      if (current) target.textContent = value;
    });
    return () => { current = false; };
  }, [value, display]);
  return <span key={value} ref={ref} className={display ? 'block max-w-full overflow-x-auto' : undefined}>
    {value}
  </span>;
});

const optionalText = (value: unknown) => value == null || typeof value === 'string';
const optionalNumber = (value: unknown) => value == null || Number.isFinite(value);

/** Invalid and unsupported widgets fall through to the ordinary, inert code block. */
export function safeWidget(spec: AgUiBlockPayload, kind: string) {
  if (![spec.title, spec.subtitle, spec.prompt, spec.submitLabel, spec.badge].every(optionalText) ||
      (spec.mode != null && spec.mode !== 'send' && spec.mode !== 'draft')) return false;
  if (kind === 'form') {
    return Array.isArray(spec.fields) && spec.fields.length > 0 && spec.fields.length <= 32 &&
      spec.fields.every(field => typeof field?.key === 'string' && typeof field.label === 'string' &&
        !['__proto__', 'constructor', 'prototype'].includes(field.key) &&
        (optionalText(field.defaultValue) || Number.isFinite(field.defaultValue)) &&
        optionalNumber(field.min) && optionalNumber(field.max) &&
        (field.step == null || Number.isFinite(field.step) && field.step > 0) &&
        (field.choices == null || Array.isArray(field.choices) && field.choices.every(value => typeof value === 'string')));
  }
  if (spec.fields != null) return false;
  if (kind === 'choices') {
    const options = spec.options ?? (spec as { choices?: AgUiBlockPayload['options'] }).choices;
    return Array.isArray(options) && options.length > 0 && options.length <= 64 &&
      options.every(item => typeof item === 'string' || (typeof item?.label === 'string' &&
        optionalText(item.value) && optionalText(item.description)));
  }
  if (kind === 'changed-files') {
    return Array.isArray(spec.files) && spec.files.length > 0 && spec.files.length <= 64 &&
      spec.files.every(file => typeof file?.path === 'string' && canPreviewChatPath(file.path) &&
        optionalNumber(file.added) && optionalNumber(file.removed));
  }
  if (kind === 'link-card' && typeof spec.url === 'string') {
    try {
      const url = new URL(spec.url);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  }
  return false;
}
