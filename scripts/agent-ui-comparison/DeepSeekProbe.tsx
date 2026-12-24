import audit from "./source-audit.json";
import { summarizeState } from "./model.mjs";

export default function DeepSeekProbe({ state }: any) {
  const summary = summarizeState(state);
  const project = audit.projects.deepseekHarness;
  return <div className="mode-surface deepseek-probe">
    <div className="mode-caption"><strong>C · DeepSeek Harness contract probe</strong><span>The upstream Web UI is not mounted or represented as integrated. This panel verifies that the same normalized events can be consumed while documenting the exact host boundary.</span></div>
    <section className="probe-grid">
      <div className="probe-card probe-card--status">
        <span className="eyebrow">Availability</span>
        <h2>Source present · standalone slice unavailable</h2>
        <p>{project.reason}</p>
        <dl>
          <div><dt>Installed package</dt><dd>@deepseek-ai/dsh</dd></div>
          <div><dt>Observed version</dt><dd>{project.version}</dd></div>
          <div><dt>License</dt><dd>{project.license}</dd></div>
          <div><dt>Native mount</dt><dd>Not performed</dd></div>
        </dl>
      </div>
      <div className="probe-card">
        <span className="eyebrow">Same-event contract probe</span>
        <div className="metric-grid">
          <div><strong>{summary.events}</strong><span>events</span></div>
          <div><strong>{summary.commands}</strong><span>command</span></div>
          <div><strong>{summary.diffs}</strong><span>diff</span></div>
          <div><strong>{summary.tools}</strong><span>DCC/tool</span></div>
          <div><strong>{summary.approval}</strong><span>approval</span></div>
          <div><strong>{summary.phase}</strong><span>phase</span></div>
        </div>
        <p>The probe proves the fixture is shared by all three tabs. It does not claim that DeepSeek&apos;s Cordis/RPC host or brand UI was extracted.</p>
      </div>
      <div className="probe-card probe-card--commands">
        <span className="eyebrow">Independent reproduction</span>
        <p>Run upstream in an isolated checkout; do not point it at CueMesh or a user session for this comparison.</p>
        <pre>{`git clone https://github.com/deepseek-ai/deepseek-harness.git
cd deepseek-harness
pnpm install
pnpm run build
pnpm dsh web --no-open --port 4181`}</pre>
      </div>
      <div className="probe-card">
        <span className="eyebrow">What would be required</span>
        <ul>
          <li>Keep the Cordis client host and websocket/RPC transport.</li>
          <li>Provide the server-injected module graph and stream base URL.</li>
          <li>Bind the session, approval, and tool state through DeepSeek contracts.</li>
        </ul>
        <p>Those requirements cross the allowed single-repository harness boundary, so the honest result is a blocked native comparison.</p>
      </div>
    </section>
  </div>;
}
