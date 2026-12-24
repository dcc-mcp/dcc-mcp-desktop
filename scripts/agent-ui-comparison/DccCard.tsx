import Box from "lucide-react/icons/box";
import ChevronRight from "lucide-react/icons/chevron-right";
import { useState } from "react";

export interface DccPresentation {
  dcc: string;
  instance: string;
  skill: string;
  summary: string;
}

export function DccCard({ presentation }: { presentation: DccPresentation }) {
  const [expanded, setExpanded] = useState(true);
  return <section className="dcc-card" aria-label={`${presentation.dcc} activity`}>
    <button type="button" className="dcc-card__summary" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
      <span className="card-icon"><Box size={14} aria-hidden="true" /></span>
      <span className="dcc-card__title"><strong>{presentation.dcc}</strong><small>{presentation.skill}</small></span>
      <span className="card-status card-status--complete">completed</span>
      <ChevronRight size={14} className={expanded ? "chevron chevron--open" : "chevron"} aria-hidden="true" />
    </button>
    {expanded && <div className="dcc-card__details">
      <dl><div><dt>Instance</dt><dd>{presentation.instance}</dd></div><div><dt>Status</dt><dd>Fixture result</dd></div></dl>
      <p>{presentation.summary}</p>
    </div>}
  </section>;
}
