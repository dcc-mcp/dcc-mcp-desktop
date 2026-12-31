import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChatGlyph, PinGlyph } from '../../../components/ui/choiceIcons';
import { ChevronDown, ChevronRight, Folder, FolderOpen, Pencil, SquarePen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AgentIconButton } from '@auroraview/agent-ui/surface-controls';
import { isRawSessionIdTitle } from '../../../lib/threadLifecycle';
import type { WorkbenchThread } from '../../../types/workbench';
import type { ProjectGroup } from './projectGroups';

export interface ProjectRowAdapters {
  onOpenThread: (threadId: string) => void;
  renderThread?: (thread: WorkbenchThread) => ReactNode;
  onRename?: (directory: string, name: string) => void;
  collapsedGroups?: Record<string, boolean>;
  onToggleGroup?: (key: string) => void;
}

interface RowProps extends ProjectRowAdapters {
  group: ProjectGroup;
  activeThreadId: string | null;
  agentName?: string;
  compact: boolean;
  busy: boolean;
  start: () => void;
  highlighted: boolean;
}

export const projectIconClass = 'dcc-sidebar-square dcc-project-icon whitespace-nowrap shrink-0';

export function ProjectRow({
  group, activeThreadId, agentName, compact, busy, start, highlighted,
  onOpenThread, renderThread, onRename, collapsedGroups, onToggleGroup,
}: RowProps) {
  const { t } = useTranslation();
  const listId = useId();
  const [folded, setFolded] = useState(false);
  const [alias, setAlias] = useState<string | null>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const aliasHandled = useRef(false);
  const returnFocus = useRef(false);
  const { project, threads, label, detail, rawProjectDir, key } = group;
  const name = detail ? label + ' · ' + detail : label;
  const controlled = !!onToggleGroup && !!collapsedGroups;
  const collapsed = controlled ? !!collapsedGroups[key] : folded;
  const disclosure = threads.length > 0 && !compact;
  const select = disclosure
    ? () => controlled ? onToggleGroup(key) : setFolded(!folded)
    : start;
  const chatLabel = agentName
    ? t('sidebarProjects.start', { name, agent: agentName })
    : name + ' · ' + t('sidebarProjects.chooseAgent');
  const renameLabel = t('sidebarProjects.rename', { name });
  const selected = threads.some(thread => thread.id === activeThreadId);
  const FolderIcon = selected || (disclosure && !collapsed) ? FolderOpen : Folder;
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  const canStart = !!project && !!agentName && !busy;

  useLayoutEffect(() => {
    if (alias === null && returnFocus.current) {
      returnFocus.current = false;
      renameButton.current?.focus();
    }
  }, [alias]);

  function finishRename(save: boolean, keyboard = false) {
    if (aliasHandled.current) return;
    aliasHandled.current = true;
    returnFocus.current = keyboard;
    if (save) onRename?.(rawProjectDir, alias.trim());
    setAlias(null);
  }

  return (
    <li className="min-w-0" data-project-id={project?.id} data-revealed={highlighted || undefined}>
      <div className="dcc-project-heading flex min-w-0 items-center" data-selected={selected || undefined}>
        {alias !== null ? (
          <input
            autoFocus
            aria-label={renameLabel}
            data-testid="project-alias-rename-input"
            className="dcc-sidebar-item dcc-sidebar-action dcc-project-input min-w-0 flex-1"
            value={alias}
            onChange={event => setAlias(event.target.value)}
            onBlur={() => finishRename(true)}
            onKeyDown={event => {
              if (event.nativeEvent?.isComposing || event.keyCode === 229 || !['Escape', 'Enter'].includes(event.key)) return;
              event.preventDefault();
              event.stopPropagation?.();
              finishRename(event.key === 'Enter', true);
            }}
          />
        ) : (
          <button
            type="button"
            data-testid={disclosure ? 'project-toggle' : 'project-start'}
            aria-expanded={disclosure ? !collapsed : undefined}
            aria-controls={disclosure ? listId : undefined}
            aria-label={disclosure ? name : chatLabel}
            aria-describedby={listId + '-count'}
            disabled={!disclosure && !canStart}
            title={(disclosure ? name : chatLabel) + ' · ' + rawProjectDir}
            onClick={select}
            className="dcc-sidebar-history dcc-sidebar-item flex min-w-0 flex-1 items-center gap-1 whitespace-nowrap rounded-lg px-1 text-left"
          >
            {disclosure && <Chevron aria-hidden size={12} className="shrink-0" />}
            {disclosure ? <FolderIcon aria-hidden size={15} className="dcc-project-folder shrink-0" /> :
              <SquarePen aria-hidden size={15} className="shrink-0" />}
            <span className="min-w-0 flex-1 truncate" dir="auto">{label}</span>
            {detail && <span className="dcc-sidebar-caption dcc-project-detail min-w-0 truncate" dir="auto">{detail}</span>}
            <span aria-hidden className="dcc-sidebar-caption dcc-project-count shrink-0 font-mono-tabular">
              {threads.length}
            </span>
            <span id={listId + '-count'} className="sr-only">
              {t('sidebarProjects.chatCount', { total: threads.length })}
            </span>
          </button>
        )}
        {onRename && (
          <button
            type="button"
            hidden={alias !== null}
            ref={renameButton}
            data-testid={'project-rename-btn-' + key}
            title={renameLabel}
            aria-label={renameLabel}
            className="dcc-sidebar-square dcc-project-rename shrink-0 whitespace-nowrap rounded-lg"
            onClick={() => {
              aliasHandled.current = false;
              setAlias(label);
            }}
          >
            <Pencil aria-hidden size={13} />
          </button>
        )}
        {alias === null && disclosure && project && (
          <AgentIconButton label={chatLabel} disabled={!canStart} onClick={start} className={projectIconClass}>
            <SquarePen aria-hidden size={14} />
          </AgentIconButton>
        )}
      </div>
      {disclosure && (
        <div id={listId} className="dcc-project-sessions min-w-0" hidden={collapsed}>
          {!collapsed && threads.map(thread => {
            if (renderThread) return <Fragment key={thread.id}>{renderThread(thread)}</Fragment>;
            const title = isRawSessionIdTitle(thread.title) ? t('sidebar.newConversation') : thread.title;
            const Icon = thread.pinned ? PinGlyph : ChatGlyph;
            return (
              <button
                type="button"
                key={thread.id}
                data-testid={'thread-row-' + thread.id}
                className="dcc-sidebar-history dcc-sidebar-item dcc-project-session flex w-full min-w-0 items-center gap-2 whitespace-nowrap rounded-lg px-2 text-left"
                title={title}
                aria-current={activeThreadId === thread.id ? 'page' : undefined}
                onClick={() => onOpenThread(thread.id)}
              >
                <Icon size={13} aria-hidden className="shrink-0" />
                <span dir="auto" className="min-w-0 flex-1 truncate">{title}</span>
              </button>
            );
          })}
        </div>
      )}
    </li>
  );
}
