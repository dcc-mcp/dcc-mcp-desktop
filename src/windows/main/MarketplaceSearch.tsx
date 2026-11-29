import { Search } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { listMarketplaceSources, searchMarketplace } from '../../api/tauriCommands';
import type { MarketplaceSearchPage, MarketplaceSource } from '../../types/marketplace';

export default function MarketplaceSearch() {
  const [sources, setSources] = useState<MarketplaceSource[]>([]);
  const [sourceError, setSourceError] = useState('');
  const [text, setText] = useState('');
  const [source, setSource] = useState('');
  const [search, setSearch] = useState({ query: '', source: '' });
  const [page, setPage] = useState<MarketplaceSearchPage>();
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void listMarketplaceSources()
      .then((value) => { if (active) setSources(value); })
      .catch((cause) => { if (active) setSourceError(String(cause)); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setPage(undefined);
    setError('');
    void searchMarketplace(search.query, search.source || null)
      .then((value) => { if (active) setPage(value); })
      .catch((cause) => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [search]);

  function submit(event: FormEvent) {
    event.preventDefault();
    setSearch({ query: text.trim(), source });
  }

  return <section className="cm-data-page cm-marketplace" aria-label="DCC 商城">
    <form className="cm-data-toolbar" onSubmit={submit}>
      <input className="cm-field" type="search" aria-label="搜索 DCC 商城" placeholder="搜索技能、插件或 DCC"
        maxLength={100} value={text} onChange={(event) => setText(event.target.value)} />
      <select className="cm-field" aria-label="商城来源" value={source} onChange={(event) => {
        setSource(event.target.value);
        setSearch({ query: text.trim(), source: event.target.value });
      }}>
        <option value="">全部来源</option>
        {sources.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <button type="submit" className="cm-secondary"><Search size={14} aria-hidden />搜索</button>
    </form>
    {sourceError && <p className="cm-error" role="alert">无法读取商城来源。{sourceError}</p>}
    {error && <p className="cm-error" role="alert">{error}</p>}
    {!page && !error && <p role="status">正在搜索目录…</p>}
    {page && <p className="cm-data-hint" role="status">{search.query && search.query + ' · '}
      {page.hits.length ? '显示 ' + page.hits.length + ' 项' : '没有匹配的目录条目。'}</p>}
    {!!page?.hits.length && <ul className="cm-data-list">{page.hits.map(({ source, entry }) =>
      <li key={source.name + ':' + entry.name}>
        <div className="cm-data-row"><strong>{entry.name}</strong><small>{entry.version}</small></div>
        {entry.description && <p>{entry.description}</p>}
        <small>{[source.name, entry.category, ...(entry.dcc ?? [])].filter(Boolean).join(' · ')}</small>
      </li>)}</ul>}
  </section>;
}
