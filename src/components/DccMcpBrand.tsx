import { DccBuddyAppIcon } from '@auroraview/icons/brand/dcc-buddy-app-icon';

interface DccMcpBrandProps {
  size?: number;
  className?: string;
  showLabel?: boolean;
}

export default function DccMcpBrand({ size = 20, className = '', showLabel = true }: DccMcpBrandProps) {
  return (
    <span className={`flex items-center gap-2 ${className}`}>
      <DccBuddyAppIcon decorative size={size} className="shrink-0" />
      {showLabel && <span className="font-semibold tracking-wide">DCC Buddy</span>}
    </span>
  );
}
