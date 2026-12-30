import { useTranslation } from 'react-i18next';

const copy = {
  general: ['通用', 'General'], concept: ['概念设计', 'Concept'], modeling: ['建模', 'Modeling'],
  rigging: ['绑定', 'Rigging'], animation: ['动画', 'Animation'], lookdev: ['材质灯光', 'Look development'],
  fx: ['特效', 'Effects'], rendering: ['渲染', 'Rendering'], compositing: ['合成', 'Compositing'],
  review: ['审查', 'Review'], publish: ['发布', 'Publishing'],
  phase: ['制作环节', 'Production stage'], host: ['宿主', 'Host'], agent: ['助理', 'Agent'],
  skills: ['技能快捷入口', 'Skill shortcuts'], choose: ['选择技能', 'Choose a skill'],
  search: ['搜索技能名称或说明', 'Search skill names or descriptions'],
  noMatch: ['没有匹配的技能', 'No matching skills'],
  empty: ['未发现已注册的技能', 'No registered skills found'],
  available: ['已可用，可填入草稿', 'Available for drafts'], discovered: ['已发现，待确认', 'Discovered, unverified'],
  disabled: ['已禁用', 'Disabled'], missing: ['未注册', 'Unregistered'],
  shortcuts: ['快捷区', 'Shortcuts'], gallery: ['灵感', 'Ideas'], remove: ['移除', 'Remove'],
  local: ['仅保存在本机。点击入口只填写草稿，输入 $ 可搜索全部技能。',
    'Saved locally. Shortcuts only edit your draft. Type $ to search all skills.'],
  loading: ['正在读取当前账号的设置…', 'Reading account preferences…'],
  saving: ['正在同步快捷入口…', 'Saving skill shortcuts…'],
  ready: ['快捷入口随账号同步。点击只填写草稿，输入 $ 可搜索本机技能。',
    'Shortcuts sync with your account and only edit drafts. Type $ to search local skills.'],
  conflict: ['其他设备已修改设置。已刷新，请重新选择。', 'Updated on another device. Review the latest settings and choose again.'],
  error: ['暂时无法确认账号设置，请重新打开偏好。', 'Could not verify account preferences. Reopen preferences to retry.'],
  offline: ['连接助理后可添加技能。', 'Connect to an agent to add skills.'],
  limit: ['已达到上限，请先移除一个入口。', 'Remove a shortcut before adding another.'],
  all: ['$ 全部技能', '$ All skills'],
  draft: ['请用所选技能帮我规划下一步。', 'Help me plan the next step using the selected skills.'],
} as const;

export function useSkillLabels() {
  const { t, i18n } = useTranslation();
  const zh = (i18n?.resolvedLanguage || i18n?.language || '').startsWith('zh');
  return (key: keyof typeof copy) => t('stageSkills.' + key, { defaultValue: copy[key][zh ? 0 : 1] });
}
