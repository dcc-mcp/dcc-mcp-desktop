import { LiveStreamIcon } from '@auroraview/icons/ui';
import React, { useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArchiveRestore,
  CheckCircle2,
  Database,
  HardDriveDownload,
  RefreshCw,
  RotateCcw,
  Server,
  X,
} from 'lucide-react';
import { useCueKitStore } from '../store/useCueKitStore';

export function CueRuntimeSettingsPanel({
  gatewayExtension,
}: {
  gatewayExtension?: React.ReactNode;
}) {
  const {
    supportsGatewayInfra,
    endpointStatus,
    operationError,
    clearOperationError,
    providers,
    outboxPolicy,
    agents,
    backups,
    restoredNotice,
    probeProvider,
    createSnapshotBackup,
    restoreSnapshotBackup,
  } = useCueKitStore();

  const hasGatewaySlot = Boolean(supportsGatewayInfra && gatewayExtension);
  const [subTab, setSubTab] = useState<'cuemesh' | 'gateway'>(
    hasGatewaySlot ? 'gateway' : 'cuemesh',
  );
  const [creatingSnap, setCreatingSnap] = useState(false);

  const handleBackup = async () => {
    setCreatingSnap(true);
    await createSnapshotBackup();
    globalThis.setTimeout(() => setCreatingSnap(false), 260);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--dcc-canvas)]">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[#121214] px-4 py-2.5">
        <div className="flex items-center rounded-[7px] border border-[#28282f] bg-[#161619] p-0.5">
          {hasGatewaySlot && (
            <button
              type="button"
              onClick={() => setSubTab('gateway')}
              className={`inline-flex items-center gap-1.5 rounded-[5px] px-3 py-1 text-[11px] ${
                subTab === 'gateway'
                  ? 'bg-[#e4e4e7] font-medium text-[#111112]'
                  : 'text-[#8e8e93] hover:text-[#ececef]'
              }`}
            >
              <Server size={12} /> DCC-MCP 执行网关与市场 (:18730)
            </button>
          )}
          <button
            type="button"
            onClick={() => setSubTab('cuemesh')}
            className={`inline-flex items-center gap-1.5 rounded-[5px] px-3 py-1 text-[11px] ${
              subTab === 'cuemesh' || !hasGatewaySlot
                ? 'bg-[#e4e4e7] font-medium text-[#111112]'
                : 'text-[#8e8e93] hover:text-[#ececef]'
            }`}
          >
            <Database size={12} /> CueMesh 运行时、通道与快照 (:7474)
          </button>
        </div>

        <div className="font-mono text-[10px] text-[#71717a]">
          CueMesh {endpointStatus.address} · mode={endpointStatus.mode}
        </div>
      </header>

      {hasGatewaySlot && subTab === 'gateway' ? (
        <div className="min-h-0 flex-1 overflow-hidden">{gatewayExtension}</div>
      ) : (
        <div className="mx-auto w-full max-w-[980px] space-y-5 overflow-y-auto p-5">
          {/* 1. Provider Discovery & Health Probes */}
          <section className="space-y-2.5">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
              Local & Remote Runtimes (/api/v1/runtimes · /providers/*/checks)
            </div>
            <div className="divide-y divide-[#222228] rounded-[8px] border border-[#25252c] bg-[#17171b]">
              {providers.map((prov) => (
                <div
                  key={prov.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div>
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
                      <Activity
                        size={13}
                        className={
                          prov.last_probe_state === 'succeeded'
                            ? 'text-[#22c55e]'
                            : 'text-[#a1a1aa]'
                        }
                      />
                      <span>{prov.name}</span>
                      <span className="rounded bg-[#222229] px-1.5 py-0.5 font-mono text-[10px] text-[#b4b4bc]">
                        {prov.command_or_endpoint}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-[#8e8e93]">
                      {prov.last_probe_note}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => probeProvider(prov.id)}
                    className="inline-flex items-center gap-1 rounded-[6px] border border-[#32323b] bg-[#1e1e24] px-2.5 py-1 text-[11px] text-[#d4d4d8] hover:text-white"
                  >
                    <RefreshCw
                      size={11}
                      className={prov.last_probe_state === 'probing' ? 'animate-spin' : ''}
                    />
                    <span>探测健康度</span>
                  </button>
                </div>
              ))}
            </div>
          </section>

          {/* 2. External Channels (/api/v1/channels) */}
          <section className="space-y-2.5">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
              External Channels · 飞书 / 企业微信 / 个人微信 iLink (/api/v1/channels)
            </div>
            <div className="divide-y divide-[#222228] rounded-[8px] border border-[#25252c] bg-[#17171b]">
              {outboxPolicy.active_channels.map((ch) => (
                <div
                  key={ch.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div>
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-[#ececef]">
                      <LiveStreamIcon decorative
                        size={13}
                        className={ch.connected ? 'text-[#22c55e]' : 'text-[#71717a]'}
                      />
                      <span>{ch.name}</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-[#8e8e93]">
                      {ch.transport} · route.default_agent={ch.bound_agent_id}
                    </div>
                  </div>
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                      ch.connected
                        ? 'border-[#22c55e]/35 bg-[#22c55e]/10 text-[#86efac]'
                        : 'border-[#2d2d35] bg-[#121215] text-[#71717a]'
                    }`}
                  >
                    {ch.connected ? 'CONNECTED' : 'PAIR IN CLI'}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* 3. Usage & Billing Ledger (/api/v1/usage) */}
          <section className="space-y-2.5">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
              Usage & Cost Micros (/api/v1/usage)
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {agents.map((ag) => (
                <div
                  key={ag.id}
                  className="rounded-[8px] border border-[#24242b] bg-[#17171b] p-3 tabular-nums"
                >
                  <div className="truncate text-[12px] font-medium text-[#d4d4d8]">{ag.name}</div>
                  <div className="mt-1 font-mono text-[18px] font-semibold text-[#ececef]">
                    {(ag.tokens_today / 1000).toFixed(1)}k{' '}
                    <span className="text-[11px] font-normal text-[#71717a]">tok</span>
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-[#8e8e93]">
                    Est. ${ag.cost_usd_today.toFixed(2)} · Idle 0 tok/hr
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 4. Portable Snapshots Backup & Restore (/api/v1/backups) */}
          <section className="space-y-3 rounded-[8px] border border-[#26262e] bg-[#17171b] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-[14px] font-semibold text-[#ececef]">
                  <ArchiveRestore size={15} className="text-[#a1a1aa]" />
                  <span>工作区便携快照与恢复 (/api/v1/backups)</span>
                </div>
                <p className="mt-0.5 text-[12px] text-[#8e8e93]">
                  单文件打包已提交 SQLite WAL 状态与加载的 Cuefiles，支持跨机器迁移恢复。
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleBackup()}
                disabled={creatingSnap}
                className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#ececef] px-3.5 py-2 text-[11px] font-semibold text-[#111112] hover:bg-white disabled:opacity-60"
              >
                <HardDriveDownload size={13} />
                <span>{creatingSnap ? '正在生成快照…' : '创建新快照'}</span>
              </button>
            </div>

            {operationError && (
              <div className="flex items-center justify-between gap-2 rounded border border-[#ef4444]/35 bg-[#1b1415] px-3 py-2 font-mono text-[11px] text-[#fca5a5]">
                <span className="flex items-center gap-2">
                  <AlertCircle size={13} />
                  <span>{operationError}</span>
                </span>
                <button
                  type="button"
                  onClick={clearOperationError}
                  className="text-[#fca5a5] hover:text-white"
                  aria-label="关闭错误提示"
                >
                  <X size={12} />
                </button>
              </div>
            )}

            {restoredNotice && (
              <div className="flex items-center gap-2 rounded border border-[#22c55e]/35 bg-[#131a15] px-3 py-2 font-mono text-[11px] text-[#86efac]">
                <CheckCircle2 size={13} />
                <span>{restoredNotice}</span>
              </div>
            )}

            <div className="divide-y divide-[#222228] rounded-[6px] border border-[#23232a] bg-[#131316]">
              {backups.map((snap) => (
                <div
                  key={snap.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px]"
                >
                  <div>
                    <span className="font-mono text-[#e4e4e7]">{snap.filename}</span>
                    <span className="ml-2 font-mono text-[10px] text-[#71717a]">
                      {snap.created_at} · {snap.size_label}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void restoreSnapshotBackup(snap.id)}
                    className="inline-flex items-center gap-1 rounded border border-[#32323b] bg-[#1c1c22] px-2.5 py-1 text-[10px] text-[#d4d4d8] hover:text-white"
                  >
                    <RotateCcw size={10} /> 验证并恢复至新目录
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
