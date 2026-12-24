# ADR 0005: Agent-led DCC setup and specialist conversations

**Status:** Proposed

The desktop inventory knows which software or instance the user selected. CueMesh owns the Agent directory, profiles, conversations and runs. The DCC-MCP gateway owns instance discovery and native tool routing. The interaction draws on OpenMausBot's roster of separately addressable Agents and its lead for shared tasks. [OpenMausBot](https://github.com/milind-soni/OpenMausBot) · [Responder routing](https://github.com/milind-soni/OpenMausBot/blob/main/docs/decision-model.md)

## Decision

```mermaid
flowchart LR
    Inventory["Software and instances"] -->|"Editable setup prompt"| Main["Main Agent conversation"]
    User --> Main
    User --> Specialist["Specialist conversation"]
    Main -->|"Profile proposal"| Review["Review and create"]
    Review --> Directory["CueMesh Agent directory"]
    Main -->|"Task handoff draft"| Specialist
    Main --> Runtime["CueMesh ACP runtime"]
    Specialist --> Runtime
    Runtime --> Gateway["DCC-MCP CLI and gateway"]
    Gateway --> DCC["DCC software and instances"]
```

- Software installation, Bridge provisioning and instance startup each open a draft in the local CueMesh workspace. The user can revise the target or add details and send it through the usual conversation. If local CueMesh needs setup, the draft waits in memory. The Agent checks the resulting installation or gateway state.
- Each CueMesh connection has a preferred main Agent in Desktop. A saved preference is honored when that Agent advertises ACP chat support. Otherwise Desktop selects the first ACP Agent. The user can open any available Agent directly from the conversation picker.
- The main Agent can propose a specialist profile for scene creation, Maya, Nuke or another DCC. Desktop reviews the proposal in the existing profile form. CueMesh creates a distinct identity from the selected runtime template and returns its ID. The template supplies runtime and tool bindings. The role instructions describe responsibilities and target selection.
- The main Agent can recommend a specialist from the current directory and prepare a task brief. Desktop resolves the returned ID against the current ACP roster and opens that specialist's conversation with an editable draft. The conversation picker and team workflows also remain available for explicit routing.
- Execution uses the existing CLI, gateway and Agent runtime capabilities. Use DCC-MCP tool calls for typed scene operations and the DCC-CUA route for exact-window UI work. Report installation progress and blockers in the conversation. A successful run should report the detected software version, verified Bridge or registered instance ID as applicable.

## Consequences

The same provider, Agent settings and history apply to installation and production work. The desktop needs a healthy local CueMesh connection and an Agent runtime with suitable host tooling for setup. Main Agent selection is per desktop and connection. Specialist instructions guide tool choice. Runtime-level restrictions and unattended delegation would require server-side policy and durable execution contracts.

Direct installer buttons offer a shorter fixed path for one known package. Conversational setup handles version, licensing, project and registration decisions within a single workflow. Automatic response routing can reduce manual selection for shared sessions. Explicitly choosing the main Agent or a specialist makes the destination visible before a DCC task is sent.

## Workspace and extensions

The desktop UI shows the Agent roster above recent conversations. Selecting an Agent resumes its latest conversation, and the settings header identifies the selected CueMesh gateway. Agent profiles and preferences use CueMesh's revisioned APIs. The Agent's Skill and MCP lists show what the connected service reports. The plugin switch applies to declared Claude Streamable HTTP bindings supported by CueMesh. DCC preview stays available alongside the conversation. [Grok Bot design](https://x.ai/news/designing-grok-bot) · [OpenAI Dots profile and plugin controls](https://help-lb.openai.com/en/articles/20001530-getting-started-with-your-dot)

The DCC-MCP Skill market queries the bundled CLI for registry entries and local install receipts. Generating an Agent Skill opens a prompt in a CueMesh conversation. The Agent's structured proposal becomes an editable form and exports as a named folder containing `SKILL.md`. To use the exported Skill on a CueMesh gateway, add it through the runtime or team manifest that owns that Agent's Skill bindings. [Agent Skills format](https://agentskills.io/specification)
