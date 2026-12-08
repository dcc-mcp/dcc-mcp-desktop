import { Compass, Layers, MessageSquare, Server, Settings } from 'lucide-react';
import type { RailViewId } from '../../types/workbench';

interface MobileBottomNavProps {
  railView: RailViewId;
  artifactBadgeCount?: number;
  onlineDccCount?: number;
  onSelect: (view: RailViewId) => void;
}

export function MobileBottomNav({
  railView,
  artifactBadgeCount = 0,
  onlineDccCount = 0,
  onSelect,
}: MobileBottomNavProps) {
  const items: Array<{
    id: RailViewId;
    label: string;
    icon: typeof MessageSquare;
    badge?: number;
  }> = [
    { id: 'home', label: '对话', icon: MessageSquare },
    { id: 'feed', label: '时刻', icon: Compass },
    {
      id: 'artifacts',
      label: '产物·视口',
      icon: Layers,
      badge: artifactBadgeCount,
    },
    {
      id: 'files',
      label: '工作站',
      icon: Server,
      badge: onlineDccCount,
    },
    { id: 'settings', label: '设置', icon: Settings },
  ];

  return (
    <nav
      aria-label="移动端主导航"
      className="flex h-[56px] shrink-0 items-center justify-around border-t border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-1 pb-[env(safe-area-inset-bottom)] select-none"
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = railView === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            aria-current={active ? 'page' : undefined}
            className={`relative flex h-[46px] min-w-[58px] flex-col items-center justify-center gap-0.5 rounded-xl px-2 transition-colors ${
              active
                ? 'bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <div className="relative">
              <Icon size={17} />
              {typeof item.badge === 'number' && item.badge > 0 && (
                <span className="absolute -right-2.5 -top-1 inline-flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-[var(--dcc-ink-btn)] px-1 font-mono-tabular text-[9px] font-bold text-[var(--dcc-ink-btn-fg)]">
                  {item.badge > 99 ? '99+' : item.badge}
                </span>
              )}
            </div>
            <span className="text-[10.5px] leading-none">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
