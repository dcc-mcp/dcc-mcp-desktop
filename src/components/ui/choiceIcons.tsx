import { forwardRef, type ComponentType } from 'react';
import {
  ApprovalCheckIcon, BrushIcon, ChatIcon, DocumentIcon, DownloadsIcon, LayersIcon,
  LiveStreamIcon, PauseStreamIcon, PinIcon, PlanStepsIcon, ProfileLockIcon, QuestionSparkIcon, RemoteDisplayIcon,
  ThemeMoonIcon, ThemeSunIcon, TimelineBranchIcon, type IconProps,
} from '@auroraview/icons/ui';

/** Icon-only slots beside a visible label must not announce an extra English title. */
function decorative(Icon: ComponentType<IconProps>) {
  return forwardRef<SVGSVGElement, IconProps>(function ChoiceIcon(props, ref) {
    return <Icon {...props} ref={ref} decorative />;
  });
}

export const ApprovalCheckGlyph = /*#__PURE__*/ decorative(ApprovalCheckIcon);
export const BrushGlyph = /*#__PURE__*/ decorative(BrushIcon);
export const ChatGlyph = /*#__PURE__*/ decorative(ChatIcon);
export const DocumentGlyph = /*#__PURE__*/ decorative(DocumentIcon);
export const DownloadsGlyph = /*#__PURE__*/ decorative(DownloadsIcon);
export const LayersGlyph = /*#__PURE__*/ decorative(LayersIcon);
export const LiveStreamGlyph = /*#__PURE__*/ decorative(LiveStreamIcon);
export const PauseStreamGlyph = /*#__PURE__*/ decorative(PauseStreamIcon);
export const PinGlyph = /*#__PURE__*/ decorative(PinIcon);
export const PlanStepsGlyph = /*#__PURE__*/ decorative(PlanStepsIcon);
export const ProfileLockGlyph = /*#__PURE__*/ decorative(ProfileLockIcon);
export const QuestionSparkGlyph = /*#__PURE__*/ decorative(QuestionSparkIcon);
export const RemoteDisplayGlyph = /*#__PURE__*/ decorative(RemoteDisplayIcon);
export const ThemeMoonGlyph = /*#__PURE__*/ decorative(ThemeMoonIcon);
export const ThemeSunGlyph = /*#__PURE__*/ decorative(ThemeSunIcon);
export const TimelineBranchGlyph = /*#__PURE__*/ decorative(TimelineBranchIcon);
