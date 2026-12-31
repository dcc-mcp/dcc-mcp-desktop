import {
  matchExactSlashCommand as resolveCommand,
  type AgentSlashCommandItem,
} from '@auroraview/agent-ui/composer-slash';

export {
  filterSlashCommands,
  splitSlashHighlightSegments as splitHighlightSegments,
  type AgentHighlightSegment as HighlightSegment,
} from '@auroraview/agent-ui/composer-slash';

// Search keywords are broader than the aliases that may execute on Enter.
const directAliases = {
  status: ['st'],
  fast: ['speed'],
  persistent: ['goal', 'continuous'],
  compact: [],
  new: [],
  tour: [],
  'whats-new': ['whatsnew'],
} as const;
export type ComposerSlashCommandId = keyof typeof directAliases;
export interface ComposerSlashCommandDef extends AgentSlashCommandItem {
  id: ComposerSlashCommandId;
}

const directCommands = (Object.keys(directAliases) as ComposerSlashCommandId[]).map(id => ({
  id, command: id, title: id, description: '', aliases: directAliases[id],
}));

export function matchExactSlashCommand(rawText: string): ComposerSlashCommandId | null {
  return resolveCommand(rawText, directCommands)?.id ?? null;
}
