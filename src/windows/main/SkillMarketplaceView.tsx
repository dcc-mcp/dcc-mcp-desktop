import { useEffect, useState } from 'react';
import { DownloadsIcon } from '@auroraview/icons/ui';
import { Boxes, RefreshCw, WandSparkles } from 'lucide-react';
import { installMarketplaceSkill, listInstalledMarketplaceSkills, searchMarketplaceSkills } from '../../api/tauriCommands';
import type { InstalledMarketplaceSkill, MarketplaceSkillHit } from '../../types/marketplace';
import { errorMessage } from './cuemesh/client';

const packageKey = ({ entry, source }: MarketplaceSkillHit) => JSON.stringify([source.url, entry.name]);

export default function SkillMarketplaceView({ search, onGenerate }: { search: string; onGenerate: () => void }) {
  const [hits, setHits] = useState<MarketplaceSkillHit[]>([]);
  const [installed, setInstalled] = useState<InstalledMarketplaceSkill[]>();
  const [selected, setSelected] = useState('');
  const [revision, setRevision] = useState(0);
  const [installing, setInstalling] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [inventoryError, setInventoryError] = useState('');
  const [installError, setInstallError] = useState('');
  const active = hits.find((entry) => packageKey(entry) === selected) ?? hits[0];
  const existing = installed?.filter(({ name, source_url }) => name === active?.entry.name && source_url === active?.source.url) ?? [];

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(() => {
      void searchMarketplaceSkills(search)
        .then((catalog) => {
          if (!active) return;
          setHits(catalog.hits);
        }).catch((cause: unknown) => {
          if (!active) return;
          setHits([]);
          setError(errorMessage(cause));
        }).finally(() => { if (active) setLoading(false); });
    }, 220);
    return () => { active = false; window.clearTimeout(timer); };
  }, [search, revision]);

  useEffect(() => {
    let active = true;
    setInstalled(undefined);
    setInventoryError('');
    void listInstalledMarketplaceSkills()
      .then((result) => { if (active) setInstalled(result.packages); })
      .catch((cause: unknown) => { if (active) setInventoryError(errorMessage(cause)); });
    return () => { active = false; };
  }, [revision]);

  async function install(hit: MarketplaceSkillHit) {
    if (installing || !installed || hit.entry.policy?.installation !== 'available') return;
    setInstalling(packageKey(hit));
    setInstallError('');
    try {
      await installMarketplaceSkill(hit);
      setInstalled((await listInstalledMarketplaceSkills()).packages);
    } catch (cause) {
      setInstallError(errorMessage(cause));
    } finally {
      setInstalling('');
    }
  }

  return <section className="space-y-4" aria-label="DCC-MCP Skill 市场">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-base font-semibold text-[var(--dcc-text)]">DCC-MCP Skill 市场</h2>
        <p className="mt-1 text-xs text-[var(--dcc-muted)]">从市场为本机 DCC 安装技能，或交给 CueMesh Agent 生成可复用流程。</p>
      </div>
      <div className="flex gap-2">
        <button type="button" aria-label="刷新 Skill 市场" disabled={loading || !!installing}
          className="rounded-md border border-[var(--dcc-divider)] px-2.5 text-[var(--dcc-muted)] disabled:opacity-45"
          onClick={() => { setInstallError(''); setRevision((value) => value + 1); }}><RefreshCw size={15} /></button>
        <button type="button" onClick={onGenerate} className="inline-flex items-center gap-2 rounded-md bg-[#d6eea5] px-3 py-2 text-xs font-semibold text-[#20291c]">
          <WandSparkles size={15} />生成 Skill
        </button>
      </div>
    </header>
    {(error || inventoryError || installError) && <p role="alert" className="rounded-md border border-red-950 bg-[#332424] p-3 text-xs text-red-200">{[error, inventoryError, installError].filter(Boolean).join(' · ')}</p>}
    {loading && <p role="status" className="text-xs text-[var(--dcc-muted)]">正在读取市场目录和本机安装状态…</p>}
    {!loading && !hits.length && !error && <p className="text-xs text-[var(--dcc-muted)]">没有匹配的 Skill。</p>}
    {!!hits.length && <div className="grid overflow-hidden rounded-lg border border-[var(--dcc-divider)] md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <div className="max-h-[26rem] overflow-y-auto border-b border-[var(--dcc-divider)] bg-[#18181b] md:border-b-0 md:border-r">
        {hits.map((hit) => <button key={packageKey(hit)} type="button" aria-current={hit === active || undefined}
          onClick={() => setSelected(packageKey(hit))}
          className="flex w-full items-center gap-3 border-b border-[var(--dcc-divider)] px-3 py-2.5 text-left hover:bg-[#24272a] aria-[current=true]:bg-[#252b2a]">
          <Boxes size={17} className="shrink-0 text-[var(--dcc-muted)]" />
          <span className="min-w-0 flex-1">
            <strong className="block truncate text-xs font-semibold text-[var(--dcc-text)]" title={hit.entry.name}>{hit.entry.name}</strong>
            <small className="block truncate text-[11px] text-[var(--dcc-muted)]">{[hit.source.name, hit.entry.version].filter(Boolean).join(' · ')}</small>
          </span>
        </button>)}
      </div>
      {active && <article className="space-y-4 bg-[#1b1b1e] p-4">
        <div>
          <h3 className="break-words text-sm font-semibold text-[var(--dcc-text)]">{active.entry.name}</h3>
          <p className="mt-1 text-xs text-[var(--dcc-muted)]">{[active.source.name, active.entry.version].filter(Boolean).join(' · ')}</p>
        </div>
        {active.entry.description && <p className="text-xs leading-relaxed text-[#d2d3d4]">{active.entry.description}</p>}
        {!!active.entry.dcc?.length && <div className="flex flex-wrap gap-1.5">{active.entry.dcc.map((dcc) =>
          <span key={dcc} className="rounded border border-[var(--dcc-divider)] px-2 py-1 text-[11px] text-[var(--dcc-muted)]">{dcc}</span>)}</div>}
        {!!active.entry.package?.skills?.length && <ul className="text-xs text-[var(--dcc-muted)]">{active.entry.package.skills.map((skill) => <li key={skill}>{skill}</li>)}</ul>}
        {!!existing.length && <p role="status" className="text-xs text-[#d6eea5]">本机已安装 · {existing.map(({ dcc, version }) => [dcc, version].filter(Boolean).join(' ')).join('，')}</p>}
        {active.entry.policy?.installation === 'available' && !existing.length && <button
          type="button" onClick={() => void install(active)} disabled={!installed || !!installing || loading}
          className="inline-flex items-center gap-2 rounded-md border border-[var(--dcc-divider)] px-3 py-2 text-xs text-[var(--dcc-text)] disabled:opacity-45">
          <DownloadsIcon decorative size={14} />{installing === packageKey(active) ? '正在安装…' : '安装到本机 DCC'}
        </button>}
        {active.entry.policy?.installation !== 'available' && !existing.length && <p className="text-xs text-[var(--dcc-muted)]">该条目需按来源要求配置。</p>}
      </article>}
    </div>}
  </section>;
}
