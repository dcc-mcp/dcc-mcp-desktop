# Monica Status Flow Policy

This policy turns Monica issue statuses and squad activity records into actionable workflow signals.

## Source Of Truth

Monica issue statuses are intentionally flexible. A status change is a signal, not a trigger by itself. Work starts when an issue is assigned, an agent is mentioned, an issue is rerun, a chat task is sent, or an autopilot fires.

Use status plus metadata plus recent comments/runs to decide the next action.

## Status Mapping

- UI `审核中` = API/CLI `in_review`
- UI `进行中` = API/CLI `in_progress`
- UI `阻塞中` = API/CLI `blocked`

## Activity Records

Squad leader activity such as `action`, `no_action`, and `failed` is useful timeline evidence.

- `action`: the leader delegated or took action. Verify that a real trigger happened: assignment, mention, rerun, child issue, or status/metadata update.
- `no_action`: preserve the decision, but patrol may reopen/reroute if new evidence arrives.
- `failed`: treat as recovery input. Inspect failure reason and rerun/reassign if still actionable.

Do not treat an activity note as enough by itself. If no task was queued and no next owner was woken, the loop is not complete.

## Review Flow

`in_review` must name the current gate:

- `metadata.pipeline_phase=intake_review`
- `metadata.review_status=awaiting_loonghao`
- `metadata.review_status=changes_requested`
- `metadata.review_status=approved`
- `metadata.review_status=qa_review`
- `metadata.review_status=product_acceptance`

Rules:

- If implementation is ready and PR gates are green, trigger the reviewer exactly once for the current head SHA.
- If review passes and merge gates pass, loonghao must merge or enable auto-merge, then mark done with evidence.
- If review fails, the reviewer must route feedback back to exactly one implementer in the same turn using a live mention, reassignment, or rerun. Set `review_status=changes_requested` and move status to `todo` or `in_progress`.
- A plain Monica comment that says `不足`, `不能合并`, `not ready`, `request changes`, or lists blocking feedback does not start work unless it also wakes the next owner.
- Code review ACK/NACK lives in Monica only. Review-gate agents must not publish verdicts on GitHub PR comments/reviews for internal PRs. Merge eligibility uses Monica `approved_head_sha == current_head_sha`, and separately satisfies actual repository protection requirements; formal GitHub approval is not a universal extra gate.
- If Monica already has `review_status=approved` for the current head SHA, use `no_action_already_reviewed` instead of re-reviewing or posting to GitHub.

## In Progress Flow

`in_progress` means the current assignee owns execution or is waiting for CI/external validation they started.

- Active task exists: do not disturb.
- No active task and no valid wait reason: rerun current assignee or reassign to the correct owner.
- Waiting for CI: do not ping reviewer while pending. If CI fails, route back to fixer or CI/DevOps. If CI passes, move to review gate.

## Blocked Flow

`blocked` must be classified:

- Agent-actionable blocker: CI/test failure, code defect, review feedback, missing repo binding, stale CodeGraph/Headroom setup, log/resource lookup, or creating/reading a GitHub issue. Move to `todo` or `in_progress`, add an unblock plan, and assign/rerun the owner.
需要真实人工决策时，先从当前workspace成员解析并验证任务发起人的member ID；仅一次具体问题。decision_owner_member_id写实际解析值，不写历史UUID或占位符；已有明确授权的步骤继续原owner。
- External wait blocker: keep `blocked`, set `blocked_reason`, `waiting_on`, and `next_check_at`. Patrol re-checks after `next_check_at`.

## Safe Mutation Order

1. Add a compact comment with evidence and at most one live mention.
2. Update metadata.
3. Update status.
4. Assign/reassign or rerun as the final mutation.

## Dedicated Recovery Automation

Use the existing `交付状态巡检与交接` controller (`be0139b8-1476-4251-8c01-344fc2872ae4`). Read its current enabled triggers; historical timer examples do not authorize recreating another recovery controller.

- Recheck actual tasks, queued owners, claims and tool progress. Lease expiry or missing heartbeat requests investigation; it never proves termination or permits taking an active owner's work.
- Share one recovery budget for the original business intent and substantive evidence across platform retry, manual/patrol retry and no-verdict recovery. Read the original task lineage first; changing task, canonical alias, automation or error wording does not replenish it.
- An unknown dispatch result requires looking up the original action/task. Do not blindly retry. A metadata write/readback is advisory, not an atomic dispatch reservation; do not claim otherwise. If ownership or remaining recovery budget cannot be proved, keep HOLD.
- Recheck external facts before removing an obsolete wait. Clear only that completed stage; preserve remaining human approval, license, formal review, publication and native-host acceptance. Never infer overall completion from one merged PR.
- Ordinary receipts, metadata timestamps and unchanged HOLD do not create new evidence or comments/mentions. Wake only on a substantive source event, completed prerequisite or explicit user decision.

