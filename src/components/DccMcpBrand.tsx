interface DccMcpBrandProps {
  size?: number;
  className?: string;
  showLabel?: boolean;
}

export default function DccMcpBrand({ size = 20, className = '', showLabel = true }: DccMcpBrandProps) {
  return (
    <span className={`flex items-center gap-2 ${className}`}>
      <img
        src="/branding/dcc-buddy-app-icon.svg"
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        className="shrink-0 object-contain"
      />
      {showLabel && <span className="font-semibold tracking-wide">DCC Buddy</span>}
    </span>
  );
}
