import { AgentFileArtifactCard, detectFileArtifactKind } from '@auroraview/agent-ui/message-rich';

interface DocumentPreviewCardProps {
  name: string;
  path?: string;
  previewText?: string;
  sizeBytes?: number;
  compact?: boolean;
  onOpen?: (path: string, title: string) => void;
}

/** Only the host can open a file. Keep the routing path out of the public thumbnail. */
export function DocumentPreviewCard({name, path, previewText, sizeBytes, compact, onOpen}: DocumentPreviewCardProps) {
  // Houdini's limited-commercial scenes use the same presentation as .hip.
  const detected = detectFileArtifactKind((path || name).replace(/\.hiplc$/i, '.hip'));
  const excerpt = !compact && previewText?.trim()
    ? previewText.split(/\r?\n/).map(line => line.replace(/^[#>*`|\s-]+/, '').trim()).filter(Boolean).slice(0, 4)
    : [];
  const open = path && onOpen ? () => onOpen(path, name) : undefined;
  const sizeLabel = sizeBytes !== undefined && Number.isFinite(sizeBytes) && sizeBytes >= 0
    ? `${(sizeBytes / 1024).toFixed(1)} KB` : undefined;
  return <div className="dc-document" data-testid="document-preview-card" data-readonly={!open}>
    {excerpt.length > 0 && <div className="dc-document-excerpt">
      {excerpt.map((line, index) => <div key={index}>{line}</div>)}
    </div>}
    <AgentFileArtifactCard name={name} path={name} kind={detected.kind} subtitle={detected.subtitle}
      sizeLabel={sizeLabel} openLabel="打开" onOpen={open} />
  </div>;
}
