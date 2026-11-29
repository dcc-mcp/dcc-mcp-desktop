import { AgentAvatar } from '@auroraview/agent-ui';

export { avatarPresets, validAvatar } from '@auroraview/agent-ui';

export default function CueMeshAvatar({ avatar }: { avatar?: string | null }) {
  return <AgentAvatar avatar={avatar} className="cm-agent-avatar" />;
}
