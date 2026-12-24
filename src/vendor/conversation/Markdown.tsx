import { memo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ImageReference } from './Gallery.js';
import { CopyButton } from './CopyButton.js';

// Embedded Chromium versions without text-wrap:pretty sometimes orphan a single
// character plus punctuation. Keep only the final phrase of a long CJK run
// together, without inserting spaces, joiners or other changes to the text.
function lastPhrase(node: ReactNode) {
  if (typeof node !== 'string' || node.length < 11) return node;
  const tail = /[\p{Script=Han}]{3}[。！？][」』”’）】]?$/u.exec(node);
  return tail ? <>{node.slice(0, tail.index)}<span className="dc-phrase">{tail[0]}</span></> : node;
}

function paragraph(children: ReactNode) {
  if (!Array.isArray(children)) return lastPhrase(children);
  return <>{children.slice(0,-1)}{lastPhrase(children.at(-1))}</>;
}

// Keep text unprivileged. Media comes from the host projection, never a model URL.
const components: Components = {
  p: ({children}) => <p>{paragraph(children)}</p>,
  a: ({ href, children }) => <ImageReference href={href}>{children}</ImageReference>,
  img: ({ alt }) => <span>{alt || '[image]'}</span>,
  table: ({ children }) => <div className="dc-table" role="region" aria-label="表格" tabIndex={0}>
    <table>{children}</table>
  </div>,
  pre: ({ children, node }) => {
    const code = node?.children[0];
    const text = code?.type === 'element' ? code.children[0] : undefined;
    const classes = code?.type === 'element' ? code.properties.className : undefined;
    const language = Array.isArray(classes) && classes.find(c => String(c).startsWith('language-'));
    return <div className="dc-code">
      <div><span>{language ? String(language).slice(9, 49) : '代码'}</span>
        {text?.type === 'text' && <CopyButton label="复制代码" value={text.value.replace(/\n$/, '')} />}</div>
      <pre tabIndex={0}>{children}</pre>
    </div>;
  },
};
const plugins = [remarkGfm];

export default memo(function Markdown({ content }: { content: string }) {
  return <ReactMarkdown remarkPlugins={plugins} skipHtml components={components}>{content}</ReactMarkdown>;
});
