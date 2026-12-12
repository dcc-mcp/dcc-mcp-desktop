import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CopyButton } from './CopyButton.js';

// Keep text unprivileged. Media comes from the host projection, never a model URL.
const components: Components = {
  a: ({ children }) => <span>{children}</span>,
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
