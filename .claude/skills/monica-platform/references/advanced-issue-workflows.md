# Advanced issue workflows

Less frequent issue workflows with their own trigger, evidence, and recovery
rules. Open only the section the current task needs.

- [Gongfeng merge requests](#gongfeng-merge-requests)
- [Charts and files in a comment](#charts-and-files-in-a-comment)
- [Sub-issues: todo starts work now, backlog parks it](#sub-issues-todo-starts-work-now-backlog-parks-it)
- [Issue wakeups](#issue-wakeups)
- [Continuing after a review NACK](#continuing-after-a-review-nack)

## Gongfeng merge requests

For `git.woa.com` repositories, use Monica's Gongfeng proxy instead of asking
the user for a PAT. The CLI sends only the Monica task/user credential; Gongfeng
tokens are resolved server-side from the current user's personal authorization:

```bash
monica gongfeng mr create --repo <group/project> --title "<title>" --source-branch <branch> --target-branch <branch>
monica gongfeng mr update <iid> --repo <group/project> --description-file <file>
monica gongfeng mr comment <iid> --repo <group/project> --body-file <file>
monica gongfeng mr pipeline <iid> --repo <group/project>
```

If the server reports `gongfeng_personal_auth_required`, stop and ask the user
to authorize Gongfeng in Settings > Gongfeng. Never request, echo, or store a
personal Gongfeng token in the task workspace.

## Charts and files in a comment

The comment body and attachments serve different purposes:

- A fenced `html` or `mermaid` block renders in the comment with preview and source controls. Add `title="..."` on the fence line when a label helps. Tall content collapses behind "Show all".
- `--attachment <path>` adds a file card. An uploaded HTML file opens in the viewer; it does not become an inline chart. Use attachments for reports, logs, and other files the reader may need to keep.

For Mermaid, the fence title labels the preview; it is not a line in the diagram
body. Use valid Mermaid syntax and close the fence:

```mermaid title="Example diagram"
graph LR
  A[Start] --> B[Done]
```

Do not begin the body with `title="..."`: Mermaid cannot detect a diagram type
from that assignment. A native title belongs in YAML frontmatter (`---`,
`title: ...`, `---`) before `graph LR` or another diagram declaration. Invalid
source remains available through the preview's error/source controls; correct
the source instead of removing arbitrary lines or weakening the renderer.

This describes the web preview, not a channel's attachment delivery capability.
For channel chats, follow the current per-turn file-delivery contract; do not
infer attachment support or lack of support from the web preview or CLI help.

For theme-aware inline HTML, use the page's color variables such as `var(--background)`, `var(--foreground)`, and `var(--chart-1)`. Set the page background explicitly and size the chart to its content rather than the viewport. Keep scripts and external dependencies appropriate for the comment sandbox. Never put theme-token text on a fixed light fill: dark mode makes it near-white. A pastel `background:#fde2e4` needs a fixed dark `color`.

## Sub-issues: todo starts work now, backlog parks it

On an agent-assigned issue, create status decides whether the assignee fires
immediately. A non-backlog status (e.g. `todo`) enqueues the agent at create
time; `backlog` sets the assignee without triggering.

Parallel children — all start now:

```bash
monica issue create --title "..." --parent <issue-id> --assignee <agent> --status todo
```

Strictly serial children — park later steps, promote one at a time:

```bash
monica issue create --title "Step 2: ..." --parent <issue-id> --assignee <agent> --status backlog
monica issue status <child-id> todo   # promote when the previous step is truly done
```

Creating every serial step as `todo` enqueues the whole chain at once.

### Stages: order sub-issues into barrier groups

`--stage <N>` (N >= 1) groups sub-issues under the same parent into ordered
stages. The server wakes the parent assignee when a stage closes while a later
stage is waiting, and once more when every sub-issue is closed. A stage closes
when every sub-issue through that stage has reached a terminal status
(`done`/`cancelled`). A completion that closes nothing is silent. A sibling set
with **no** stages wakes the parent once when the last child finishes. A parent
in `backlog` catches up when it leaves backlog; a member assignee receives an
inbox notification instead of an agent run.

Advancement is agent-driven: when a whole stage finishes, the server only
detects the closed barrier and wakes the parent assignee. The assignee then
decides whether to promote the next stage's `backlog` sub-issues to `todo`.

```bash
# Stage 1 runs now; later stages parked until promoted
monica issue create --title "Research A" --parent <id> --assignee <agent> --stage 1 --status todo
monica issue create --title "Research B" --parent <id> --assignee <agent> --stage 1 --status todo
monica issue create --title "Build"      --parent <id> --assignee <agent> --stage 2 --status backlog
monica issue create --title "Ship"       --parent <id> --assignee <agent> --stage 3 --status backlog
```

When both Stage 1 sub-issues finish, the parent's assignee is woken by the
sub-issue rule. Its `[WAKEUP]` block lists the stages and names the next one.
Inspect the layout, then promote the next stage:

```bash
monica issue children <parent-id>             # sub-issues grouped by stage
monica issue status <stage-2-child-id> todo   # promote when its deps are met
```

`issue children --output json` reports per-stage `done` counts, including custom
statuses in terminal categories. When reading issue JSON, `status` is the exact
key; `status_category` retains the seven-value API enum for installed clients:
`backlog` / `todo` mean unstarted, `in_progress` / `in_review` / `blocked` mean
started, `done` means successful terminal, and `cancelled` means cancelled
terminal (the internal closed category). These values encode lifecycle, not
built-in automation behavior. Check `status_category` for `done` / `cancelled`
(or use the stage counts), not just the concrete `status` key, to recognize
terminal children.

Read each sub-issue's description before promoting and only promote items whose
stated dependencies are met; if a description conflicts with the parent's
breakdown, leave it `backlog` and comment to confirm first.

## Issue wakeups

Use `monica issue wakeup` to arrange a future ordinary run, then finish the
current run. A wakeup persists on the issue; it is not a sleeping process.

- `wakeup events` lists supported business facts. These work with plugins disabled.
- `wakeup create <issue> --agent-id <target> --kind event --event task.completed,task.failed,task.cancelled --task-id <run> --instruction-file ./instruction.md` wakes once. Omit `--agent-id` only when acting as the authenticated agent. A specific run must belong to this issue; if already terminal, registration captures its matching state immediately.
- For a continuing subscription use `--mode continuous`. For task events, use `--filter-agent-id` to match that agent's future runs; this does not replay historical runs. For comment/issue/reaction/attachment changes, use `--filter-actor-type member|agent --filter-actor-id <user-or-agent-id>` to match the actual author/editor. Mutation-only `--filter-agent-id` remains a legacy alias for actor=agent; do not combine it with actor flags.
- A condition lets the platform check a stored fact itself and wake the target only when it holds. Pass exactly one `--until-*` flag and no `--event`, `--task-id` or actor/agent filter; the rule stays `kind=event`. The platform checks about every 30 seconds, so a condition that already holds fires on the next check, except `--until-pr checks`, which ignores results that finished before registration. A condition wakes once by default. With `--mode continuous` it fires again only after the predicate turns false or the facts behind it change (a new check result or PR head, another linked PR merging, a resolved conflict coming back, the number of sub-issues changing).

```bash
monica issue wakeup create <issue> --until-status in_review --instruction-file ./instruction.md
monica issue wakeup create <issue> --until-pr checks --expires-in 2h --on-timeout wake --instruction-file ./instruction.md
monica issue wakeup create <issue> --until-pr merged --instruction-file ./instruction.md
monica issue wakeup create <issue> --until-pr conflicts --mode continuous --instruction-file ./instruction.md
monica issue wakeup create <issue> --until-children-done --instruction-file ./instruction.md
monica issue wakeup create <issue> --until-children-done --stage 2 --instruction-file ./instruction.md
monica issue wakeup create <issue> --until-issue <other-issue-id> --until-issue-state done --instruction-file ./instruction.md
```

- `--until-status KEY` — this issue's status is that key (built-in or one of the workspace's statuses).
- `--until-pr checks` — a linked pull request's checks finished, passing or failing, on its current head. `--until-pr merged` — a linked pull request merged. `--until-pr conflicts` — an open linked GitHub pull request has merge conflicts on its current head, for example after another PR merged into its base; with `--mode continuous` it fires again each time a resolved conflict comes back or a new head is still conflicting. With several linked pull requests, any one satisfies it. These conditions inspect only PRs linked directly to this issue; they do not inherit a parent issue's PRs. Checks and conflicts also require server-side GitHub snapshots; conflicts are not detected on Forgejo, Gitea or GitLab pull requests. A missing link or snapshot is recorded in the rule's `last_error` and retried automatically rather than rejecting the rule.
- `--until-children-done` — every sub-issue, staged or not, is closed (`done` or `cancelled`). With `--stage N` it waits only for staged sub-issues up to stage N, and stage N must have at least one. A parent with no sub-issues never fires. The parent's assignee already gets the sub-issue wakeup described under Stages; do not add this condition for the same wake.
- `--until-issue ISSUE` — another issue in this workspace (identifier or UUID) reaches `--until-issue-state`: `done` (default), `ended` (done or cancelled), `in_review`, or `blocked`.
- The same form also accepts `--until-assignee member|agent|squad:ID`, `--until-label LABEL_ID`, and `--until-property PROPERTY_ID=VALUE` (VALUE may be JSON). `monica issue wakeup create --help` lists them.
- `wakeup create <issue> --kind at --after 10m --instruction-file ./instruction.md` schedules one run. Alternatively use `--at <RFC3339>`.
- `wakeup create <issue> --kind every --every 1h --instruction-file ./instruction.md` schedules a repeating check. Or use `--kind cron --cron '0 * * * *' --timezone Asia/Shanghai`.
- `--max-fires N` (1–1000) caps how many runs a repeating rule starts: every, cron, or `--mode continuous`. A once rule rejects it. Continuous event rules, conditions included, default to 20. The run that reaches the cap is still created, then the rule pauses with `paused_reason=max_fires`. Turning the rule back on clears the pause and restarts the count.
- `wakeup checkin <issue> <wakeup-id> --note "..."` ends a scheduled check (every or cron) that found nothing worth a reply. Only the running run that rule started may call it, and that run's `[WAKEUP]` block gives the exact command. The note (1–500 characters) is kept on the run and shows in the rule's run history and the issue timeline. The run then ends without a comment. When something changed, needs attention, or the check is done, post a comment instead.
- `wakeup list <issue>` / `wakeup get <issue> <id>` show the saved configuration, next time and latest run. `wakeup runs <issue> <id>` lists the rule's latest ten runs with their triggers, check-in notes and whether each commented. Only promise that a reminder is arranged after creation succeeds.
- `wakeup trigger <issue> <id>` queues one run now, as if the rule fired. It is refused on a closed issue, or while the rule is turned off or paused for a loop or burst. `wakeup delete <issue> <id>` removes the rule and its pending inputs and withdraws its runs that have not started.
- `wakeup update <issue> <id>` uses the same flags as create and replaces the whole configuration, explicitly re-enabling it. Supply all intended fields. Old unclaimed work is withdrawn.
- `wakeup disable <issue> <id>` stops future triggers and withdraws unclaimed work. Users can also turn it off in the issue sidebar. Closing/cancelling/completing the issue disables its wakeups; reopening does not restore them.
- `--parent <comment-id>` keeps result delivery in the original thread.
- Give waits an end: `--expires-in 72h` (restarts if the rule is re-enabled) or `--expires-at <RFC3339>`. With `--on-timeout wake`, an event rule runs the target once with a `wakeup.timeout` fact when the deadline passes first; the default `end` stops quietly. Recurring checks should carry an end date.
- Members create the same rules from the issue sidebar. The parent's stage wake (see Stages above) appears there as a system rule; a member may turn it off for one issue or set its instruction, which your `[WAKEUP]` block then carries.

Read current state with issue get, comment list, and run inspection before
judging business completion. Wait for a linked pull request with `--until-pr`
(`checks`, `merged` or `conflicts`) rather than polling it from a timer. There is no separate
CI event; when the woken run needs check details or logs, use the existing
GitHub tools. A failed run does not imply its business goal is complete.
Automatic retry chains are not followed by event filters; subscribe to a new run
if needed. Once the goal is met, disable any continuous configuration. Every
wakeup runs under ordinary execution and comment delivery rules; the one
exception is a scheduled check that ends with `wakeup checkin`.

Self-trigger protection excludes the registering run and runs started by the
same rule when their source identity is available. Your own comments and issue
changes never wake you, and a condition your own unfinished run satisfies does
not wake you when you or the platform set the rule up. A wakeup that fires
while a run of yours for the same person is waiting to start on the issue
joins that run instead of starting another: its instruction and facts appear
in that run's `[WAKEUP — joined this run]` block, so handle them there.

Event rules, conditions included, also have runaway protection. A rule pauses
with `paused_reason=loop` when its trigger chain passes through it a third time
without a person in between, and with `rate` when it has already started 12 runs
in the past hour. A paused rule stays off until someone turns it back on. Still
avoid mutually triggering continuous comment subscriptions; when waiting for a
person's reply, filter that member explicitly.

## Continuing after a review NACK

An unchanged NACK suppresses another review of the same findings, not the work
needed to fix them. Read the current PR head, review evidence and active runs
first. Preserve an existing implementation run, including one started by a
person. Do not dispatch it again or cancel it to take ownership.

For a controlled implementation, use the existing durable action API rather
than a legacy dispatch or a second mention:

```bash
monica api POST /api/issues/<issue-id>/dispatch-actions --data-file ./action.json
```

The request uses `target_type=agent`, the designated developer's `target_id`,
`action_kind=implement_review_findings`, a stable PR `business_key`, and
`evidence_version` containing a JSON string with `review_head_sha` and
`review_diff_fingerprint`. Both must match the current NACK and current full
head. The issue must already bind `review_fix_agent_id` to that developer.
Do not infer that binding from a display name. A stale or missing binding is
a reconciliation blocker, not permission to choose another developer.

This action may retain `waiting_on=implementation_new_head`; do not clear the
field before dispatch to bypass admission. A provider execution blocker,
human pause, permission or acceptance HOLD still stops dispatch. Fixing those
requires the responsible owner's verified recovery, not a renamed action.
Keep the same action identity for lost-response readback and recovery. The
GET on that URL accepts `business_key`, `action_kind` and `evidence_version`
as query parameters; read it before retrying an unknown POST outcome.

After dispatch, bind the actual task to an event wakeup for the responsible
controller. Read back the saved wakeup before promising continuation; a
`next_owner` or `wake_condition` note does not schedule anything.
Use an existing equivalent wakeup instead of creating another one. A failed
controller has not delivered the business task, and task-event subscriptions
do not automatically follow retry chains. On the next event, reconcile current
head, dependencies, window, capacity and remaining budget before choosing the
next action. Changed findings/head may require a fresh independent review;
unchanged HOLDs need no repeated comment or dispatch.
