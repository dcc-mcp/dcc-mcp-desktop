import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Download,
  ExternalLink,
  FolderCog,
  RefreshCw,
  Search,
  Settings2,
  Terminal,
  X,
} from 'lucide-react';
import {
  DCC_ECOSYSTEM_CATALOG,
  DccBrandLogo,
  normalizeDccKey,
  type DccCatalogProduct,
} from '../../components/DccBrandLogo';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

export function InstalledPluginShortcuts() {
  const { t } = useTranslation();
  const { plugins, activePluginDetailId, setCustomizeSection, setActivePluginDetailId } = useWorkbenchStore();
  const installed = plugins.filter((plugin) => plugin.installed);
  if (!installed.length) return null;

  return (
    <nav aria-label={t('pluginsMarket.ecosystemInstalledSection')} className="hidden w-[180px] shrink-0 flex-col overflow-y-auto border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-2.5 py-4 sm:flex md:w-[200px]">
      <h2 className="mb-2 px-2.5 text-[11px] font-medium text-[var(--dcc-muted)]">{t('pluginsMarket.tabInstalled', { count: installed.length })}</h2>
      {installed.map((plugin) => (
        <button
          key={plugin.id}
          type="button"
          aria-current={activePluginDetailId === plugin.id ? 'page' : undefined}
          onClick={() => {
            setCustomizeSection('plugins');
            setActivePluginDetailId(plugin.id);
          }}
          className={`flex items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] ${activePluginDetailId === plugin.id ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]' : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]'}`}
        >
          <span aria-hidden="true" style={{ backgroundColor: plugin.iconBg, color: plugin.iconFg }} className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] font-mono-tabular text-[9px] font-semibold">
            {plugin.monogram}
          </span>
          <span className="truncate">{plugin.name}</span>
        </button>
      ))}
    </nav>
  );
}

export function InstanceSidebar({ dedicated = false }: { dedicated?: boolean }) {
  const { t } = useTranslation();
  const {
    instances,
    activeBoundDccId,
    sceneOutlinerDcc,
    sceneOutlinerObjects,
    sceneOutlinerLoading,
    activeSelectedSceneUri,
    selectingSceneUri,
    dccSetupTargetId,
    dccSetupStatuses,
    dccSetupLoading,
    dccSetupInstalling,
    dccSetupLastResult,
    runtimeConfig,
    composerText,
    setComposerText,
    setActiveBoundDccId,
    togglePendingDccRef,
    refreshSceneOutliner,
    triggerDccDeepLink,
    openDccSetupDrawer,
    configureDccHostApp,
    runOfficialDccAdapterInstall,
    openBrowserTab,
    setRailView,
    setCustomizeSection,
    toggleSidebar,
    refreshLiveDccsAndFiles,
  } = useWorkbenchStore();

  const [dccFilter, setDccFilter] = useState('');
  const [outlinerQuery, setOutlinerQuery] = useState('');
  const [catalogExpanded, setCatalogExpanded] = useState(false);
  const [exePathDraft, setExePathDraft] = useState('');
  const [customEndpointDraft, setCustomEndpointDraft] = useState('');

  const activeSetupStatus = dccSetupTargetId ? dccSetupStatuses[dccSetupTargetId] : null;

  useEffect(() => {
    if (!activeSetupStatus) return;
    setExePathDraft(
      activeSetupStatus.configuredExecutablePath || activeSetupStatus.detectedHostPaths[0] || '',
    );
    const existingCustom = (runtimeConfig?.customDccEndpoints || []).find(
      (ep) => normalizeDccKey(ep.dcc_app) === activeSetupStatus.dccId,
    );
    setCustomEndpointDraft(existingCustom?.endpoint_url || '');
  }, [activeSetupStatus?.dccId, activeSetupStatus?.configuredExecutablePath, runtimeConfig]);

  const liveAppKeySet = useMemo(
    () => new Set(instances.map((i) => normalizeDccKey(i.dccApp))),
    [instances],
  );

  const filteredCatalogByGroup = useMemo(() => {
    const q = dccFilter.trim().toLowerCase();
    const groups = new Map<string, DccCatalogProduct[]>();
    for (const entry of DCC_ECOSYSTEM_CATALOG) {
      if (q && !entry.name.toLowerCase().includes(q) && !entry.id.toLowerCase().includes(q)) {
        continue;
      }
      const prev = groups.get(entry.categoryLabel) ?? [];
      prev.push(entry);
      groups.set(entry.categoryLabel, prev);
    }
    return groups;
  }, [dccFilter]);

  const filteredOutlinerObjects = useMemo(() => {
    const q = outlinerQuery.trim().toLowerCase();
    if (!q) return sceneOutlinerObjects;
    return sceneOutlinerObjects.filter(
      (o) =>
        o.name.toLowerCase().includes(q) ||
        o.path.toLowerCase().includes(q) ||
        o.type.toLowerCase().includes(q),
    );
  }, [sceneOutlinerObjects, outlinerQuery]);

  const onlineFiltered = instances.filter((inst) => {
    const q = dccFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      inst.name.toLowerCase().includes(q) ||
      inst.dccApp.toLowerCase().includes(q) ||
      inst.scene.toLowerCase().includes(q)
    );
  });

  return (
    <aside id="workbench-workstation" aria-label={t('conversation.station')} className={`flex h-full shrink-0 flex-col bg-[var(--dcc-sidebar)] select-none ${dedicated ? 'w-full' : 'w-[min(264px,calc(100vw-58px))] border-r border-[var(--dcc-divider)]'}`}>
      {/* Header */}
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] px-3.5">
        <div className="min-w-0">
          <div className="truncate text-[12.5px] font-semibold text-[var(--dcc-text)]">
            DCC-MCP 网关环境
          </div>
          <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
            {(runtimeConfig?.dccMcpGatewayUrl || 'http://127.0.0.1:9765').replace(/^https?:\/\//, '')}
          </div>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => {
              void refreshLiveDccsAndFiles();
              void refreshSceneOutliner(sceneOutlinerDcc, true);
            }}
            title="重新扫描网关实例与实时刷新场景大纲"
            className="rounded-md p-1.5 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <RefreshCw size={12.5} className={sceneOutlinerLoading ? 'animate-spin' : ''} />
          </button>
          {!dedicated && (
            <button
              type="button"
              data-panel-close
              onClick={toggleSidebar}
              aria-label="收起网关侧边栏"
              title="收起网关侧边栏"
              className="rounded-md p-1.5 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Instant Search across Online Instances + 43 Supported DCCs */}
      <div className="border-b border-[var(--dcc-divider)] px-3 py-2">
        <div className="flex h-[28px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5">
          <Search size={12} className="shrink-0 text-[var(--dcc-muted)]" />
          <input
            type="text"
            value={dccFilter}
            onChange={(e) => setDccFilter(e.target.value)}
            placeholder="筛选在线实例或 DCC 软件…"
            className="w-full bg-transparent text-[11.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
          />
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        {/* Official `dccmcp` Provisioning & Setup Card when user clicks any catalog software */}
        {dccSetupTargetId && (
          <section className="space-y-2.5 rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-2.5 text-[11.5px]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <DccBrandLogo dccApp={dccSetupTargetId} size={15} />
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-semibold text-[var(--dcc-text)]">
                    {activeSetupStatus?.displayName || dccSetupTargetId}
                  </div>
                  <div className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                    {activeSetupStatus?.liveOnline
                      ? '已在线连接网关'
                      : activeSetupStatus?.officialAdapter.available
                        ? `官方适配器 · ${activeSetupStatus.officialAdapter.name} v${activeSetupStatus.officialAdapter.version || ''}`
                        : '官方 DCC-CUA 窗口控制路由'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void openDccSetupDrawer(null)}
                title="关闭配置卡片"
                className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <X size={12} />
              </button>
            </div>

            {dccSetupLoading && !activeSetupStatus ? (
              <div className="flex items-center gap-2 py-2 text-[var(--dcc-muted)]">
                <RefreshCw size={12} className="animate-spin" />
                <span>正在调用官方 dccmcp 检测适配器与本机安装路径…</span>
              </div>
            ) : (
              activeSetupStatus && (
                <>
                  <div className="rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 py-2 leading-[1.5] text-[var(--dcc-secondary)]">
                    {activeSetupStatus.guidanceSummary}
                  </div>

                  {/* Host software installation & path config */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[10.5px] text-[var(--dcc-muted)]">
                      <span className="inline-flex items-center gap-1">
                        <FolderCog size={11} />
                        <span>
                          {activeSetupStatus.hostInstalled ? '本机软件路径 (已检测)' : '本机软件可执行路径'}
                        </span>
                      </span>
                      {!activeSetupStatus.hostInstalled && activeSetupStatus.officialDownloadUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            openBrowserTab(
                              activeSetupStatus.officialDownloadUrl,
                              `${activeSetupStatus.displayName} 官方下载`,
                            )
                          }
                          className="inline-flex items-center gap-0.5 text-[var(--dcc-link)] hover:underline"
                        >
                          <span>官方下载</span>
                          <ExternalLink size={10} />
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      value={exePathDraft}
                      onChange={(e) => setExePathDraft(e.target.value)}
                      placeholder={`例如 C:/Program Files/.../${activeSetupStatus.canonicalDccType}.exe`}
                      className="h-[27px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 font-mono-tabular text-[10.5px] text-[var(--dcc-text)]"
                    />
                    <input
                      type="text"
                      value={customEndpointDraft}
                      onChange={(e) => setCustomEndpointDraft(e.target.value)}
                      placeholder="可选：自定义直连 MCP 地址 (http://127.0.0.1:PORT/mcp)"
                      className="h-[27px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 font-mono-tabular text-[10.5px] text-[var(--dcc-text)]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void configureDccHostApp({
                          dcc: activeSetupStatus.dccId,
                          executablePath: exePathDraft,
                          customEndpointUrl: customEndpointDraft,
                        })
                      }
                      className="w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] py-1 text-[11px] font-medium text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                    >
                      保存本机路径与端点配置
                    </button>
                  </div>

                  {/* Official dccmcp CLI plan & consent-gated install */}
                  {activeSetupStatus.officialAdapter.available && (
                    <div className="space-y-1.5 border-t border-[var(--dcc-divider)] pt-2">
                      <div className="flex items-center justify-between text-[10.5px] text-[var(--dcc-muted)]">
                        <span className="inline-flex items-center gap-1">
                          <Terminal size={11} />
                          <span>官方 {activeSetupStatus.dccmcpVersion || 'dccmcp'} 接入</span>
                        </span>
                        {activeSetupStatus.officialAdapter.instructionsUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              openBrowserTab(
                                activeSetupStatus.officialAdapter.instructionsUrl!,
                                `${activeSetupStatus.officialAdapter.name} install.md`,
                              )
                            }
                            className="inline-flex items-center gap-0.5 text-[var(--dcc-link)] hover:underline"
                          >
                            <span>install.md</span>
                            <ExternalLink size={10} />
                          </button>
                        )}
                      </div>

                      {activeSetupStatus.planCommand && (
                        <div className="truncate rounded-[6px] bg-[var(--dcc-canvas)] px-2 py-1 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                          {activeSetupStatus.planCommand}
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          disabled={dccSetupInstalling}
                          onClick={() =>
                            void runOfficialDccAdapterInstall({
                              dcc: activeSetupStatus.dccId,
                              dccPath: exePathDraft || undefined,
                              execute: false,
                            })
                          }
                          className="rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-1 text-[11px] font-medium text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                        >
                          生成安装计划
                        </button>

                        {activeSetupStatus.officialAdapter.catalogInstallAvailable && (
                          <button
                            type="button"
                            disabled={dccSetupInstalling}
                            onClick={() =>
                              void runOfficialDccAdapterInstall({
                                dcc: activeSetupStatus.dccId,
                                dccPath: exePathDraft || undefined,
                                execute: true,
                              })
                            }
                            className="inline-flex items-center justify-center gap-1 rounded-[7px] bg-[var(--dcc-send-bg)] px-2 py-1 text-[11px] font-medium text-[var(--dcc-send-fg)]"
                          >
                            {dccSetupInstalling ? (
                              <RefreshCw size={11} className="animate-spin" />
                            ) : (
                              <Download size={11} />
                            )}
                            <span>安装适配器</span>
                          </button>
                        )}
                      </div>

                      {dccSetupLastResult &&
                        dccSetupLastResult.dccId === activeSetupStatus.dccId && (
                          <div className="rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-1.5 text-[10.5px] leading-[1.45] text-[var(--dcc-secondary)]">
                            {dccSetupLastResult.outputSummary}
                          </div>
                        )}
                    </div>
                  )}
                </>
              )
            )}
          </section>
        )}

        {/* Section A: Gateway-Discovered Online DCC Instances */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between px-1 text-[11px] font-medium text-[var(--dcc-muted)]">
            <span>在线实例 ({onlineFiltered.length})</span>
            <button
              type="button"
              onClick={() => {
                setCustomizeSection('mcp');
                setRailView('plugins');
              }}
              className="text-[10.5px] text-[var(--dcc-link)] hover:underline"
            >
              配置网关
            </button>
          </div>

          {onlineFiltered.length === 0 ? (
            <div className="rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-2.5 text-[11.5px] text-[var(--dcc-muted)]">
              未发现匹配的在线 DCC 实例
            </div>
          ) : (
            <div className="space-y-1">
              {onlineFiltered.map((inst) => {
                const selected = inst.id === activeBoundDccId;
                return (
                  <div
                    key={inst.id}
                    className={`flex items-center justify-between gap-2 rounded-[9px] border px-2.5 py-2 transition-colors ${
                      selected
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-card)]'
                        : 'border-transparent hover:bg-[var(--dcc-hover)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveBoundDccId(inst.id);
                        void refreshSceneOutliner(inst.dccApp, true);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <DccBrandLogo dccApp={inst.dccApp} size={15} />
                      <div className="min-w-0">
                        <div className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                          {inst.name}
                        </div>
                        <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                          {inst.scene}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        togglePendingDccRef(inst.id);
                        setRailView('home');
                      }}
                      title="引用该实例至对话框"
                      className="rounded px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-active)] hover:text-[var(--dcc-text)]"
                    >
                      @引用
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Section B: Live `dcc://` Scene Outliner with Real-Time Refresh & Unambiguous Full DAG Paths */}
        {instances.length > 0 && (
          <section className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-medium text-[var(--dcc-muted)]">
                {sceneOutlinerDcc.toUpperCase()} 场景物体 ({sceneOutlinerObjects.length})
              </span>
            </div>

            {sceneOutlinerObjects.length > 6 && (
              <div className="flex h-[25px] items-center gap-1.5 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2">
                <Search size={11} className="shrink-0 text-[var(--dcc-muted)]" />
                <input
                  type="text"
                  value={outlinerQuery}
                  onChange={(e) => setOutlinerQuery(e.target.value)}
                  placeholder="过滤大纲节点…"
                  className="w-full bg-transparent font-mono-tabular text-[11px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
                />
              </div>
            )}

            <div className="max-h-[228px] space-y-0.5 overflow-y-auto rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 py-1.5">
              {filteredOutlinerObjects.length === 0 ? (
                <div className="px-2 py-3 text-center text-[11px] text-[var(--dcc-muted)]">
                  {sceneOutlinerLoading ? '正在同步实时场景节点…' : '当前场景暂无匹配节点'}
                </div>
              ) : (
                filteredOutlinerObjects.slice(0, 80).map((obj) => {
                  const isSelecting = selectingSceneUri === obj.uri;
                  const isSelected = Boolean(obj.selected || activeSelectedSceneUri === obj.uri);
                  return (
                    <div
                      key={obj.uri}
                      className={`group/row flex min-h-[29px] items-center justify-between gap-1.5 rounded-[7px] border px-2 py-1 transition-colors ${
                        isSelected
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                          : 'border-transparent text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={isSelecting}
                        onClick={() => void triggerDccDeepLink(obj.uri)}
                        title={`点击在 ${sceneOutlinerDcc.toUpperCase()} 中定位并框选 ${obj.path}`}
                        className="flex min-w-0 flex-1 items-center justify-between gap-1.5 text-left font-mono-tabular text-[11.5px]"
                      >
                        <span className="truncate">{obj.name}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          <span className="rounded bg-[var(--dcc-canvas)] px-1 py-0.2 text-[9.5px] text-[var(--dcc-muted)]">
                            {obj.type}
                          </span>
                          {isSelecting ? (
                            <RefreshCw size={11} className="animate-spin text-[#3b82f6]" />
                          ) : isSelected ? (
                            <Check size={11.5} className="text-[#22c55e]" />
                          ) : (
                            <Crosshair size={11} className="opacity-60" />
                          )}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const linkToken = `[${sceneOutlinerDcc.toUpperCase()} · ${obj.name}](${obj.uri})`;
                          setComposerText(
                            composerText.trim()
                              ? `${composerText.trim()} ${linkToken} `
                              : `${linkToken} `,
                          );
                          setRailView('home');
                        }}
                        aria-label={`将 ${obj.name} 引用至对话框`}
                        title="将该场景物体引用至对话框"
                        className="rounded px-1 py-0.2 font-mono-tabular text-[10px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-canvas)] hover:text-[var(--dcc-text)]"
                      >
                        @
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        )}

        {/* Section C: Scalable 43+ DCC Ecosystem Directory (Grouped by Creative Domain) */}
        <section className="space-y-1.5 border-t border-[var(--dcc-divider)] pt-3">
          <button
            type="button"
            onClick={() => setCatalogExpanded((v) => !v)}
            disabled={Boolean(dccFilter.trim())}
            aria-expanded={catalogExpanded || Boolean(dccFilter.trim())}
            className="flex w-full items-center justify-between px-1 text-left text-[11px] font-medium text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
          >
            <span>支持 DCC 软件目录 ({DCC_ECOSYSTEM_CATALOG.length})</span>
            {catalogExpanded || dccFilter.trim() ? (
              <ChevronDown size={12.5} />
            ) : (
              <ChevronRight size={12.5} />
            )}
          </button>

          {(catalogExpanded || Boolean(dccFilter.trim())) && (
            <div className="space-y-2.5 pt-1">
              {[...filteredCatalogByGroup.entries()].map(([catLabel, items]) => (
                <div key={catLabel} className="space-y-1">
                  <div className="px-1 text-[10.5px] text-[var(--dcc-subtle)]">
                    {catLabel} ({items.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {items.map((item) => {
                      const isLive = liveAppKeySet.has(item.id);
                      const isSetupActive = dccSetupTargetId === item.id;
                      return (
                        <div
                          key={item.id}
                          className={`inline-flex items-center rounded-[7px] border bg-[var(--dcc-card)] text-[11px] transition-colors ${
                            isSetupActive
                              ? 'border-[var(--dcc-border-strong)] text-[var(--dcc-text)]'
                              : 'border-[var(--dcc-card-border)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              togglePendingDccRef(`dcc-target:${item.id}`);
                              if (!isLive) {
                                void openDccSetupDrawer(item.id);
                              } else {
                                setRailView('home');
                              }
                            }}
                            title={
                              isLive
                                ? `在对话中指定 @${item.name} (已在线)`
                                : `在对话中指定 @${item.name} 并展开官方 dccmcp 接入配置`
                            }
                            className="inline-flex items-center gap-1 px-2 py-1"
                          >
                            <DccBrandLogo dccApp={item.id} size={11.5} />
                            <span>{item.name}</span>
                            {isLive && (
                              <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => void openDccSetupDrawer(item.id)}
                            title={`查看 ${item.name} 官方 dccmcp 适配器安装与本机路径配置`}
                            className="border-l border-[var(--dcc-divider)] px-1.5 py-1 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                          >
                            <Settings2 size={10.5} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
