已按本轮复审意见完成全部 7 项最小修复并推送至 [PR #240](https://github.com/dcc-mcp/dcc-mcp-desktop/pull/240)（新 head：`880f45f`），本单已推进至 `in_review` 并交由**代码审核**复审，无需人工操作。

### 本次修复摘要

- **并发撤销状态保护**：`src-tauri/src/handoff_ledger.rs` 禁止 `Expired`/`Revoked` 状态被推进为 `Running`，并仅在 `prev_status == DeliveredToInbox` 时允许 `recipient_referenced_snapshot` 流转到 `Running`。
- **纯文本 Maya inspection 校验**：`src-tauri/src/embedded_assistant/runtime.rs` 在 `is_inspection(host, named) && picked.is_none()` 时显式返回 `Failure::SkillUnavailable`。
- **混合大小写技能名匹配**：`src/windows/main/cuemesh/dccTurnSkills.ts` 的 `namedDccSkill` 保留捕获技能 ID 的原始大小写，仅归一化宿主前缀为小写，并同步更新 `dccTurnSkills.test.ts`。
- **草稿/会话/恢复状态一致性**：`src/windows/main/CueMeshView.tsx` 中 `openDraft` 显式传 `dccSkill: undefined`；`openSession` 仅在切换会话时清空 `instanceId`；不确定发送恢复时同步清空空技能或按实时 `liveSkillTargets(instances)` 校验并恢复 `instanceId`。
- **恢复测试补齐**：`tests/cuemesh-composer-lifecycle.test.mjs` 在点击“恢复到输入框”前先切回“自动选择”并断言，确保实际覆盖恢复路径。

### 验证与下一步

- **已执行检查**：diff 自检通过，无本地路径/内部 ID/凭据泄露；已推送新 head 至远端 `task/buddy-desk-skills-1223`（`880f45fe5ab76a3dd73ad6e3c24c6faf43a5f82b`）。
- **未完成本地验证**：本工作区未预装 `node_modules`，`npm ci` 在依赖安装阶段超时/取消，因此未在本地重跑 `dccTurnSkills.test.ts` 与 `cuemesh-composer-lifecycle.test.mjs`；请以远端 CI 针对 `880f45f` 的结果为准。
- **下一步**：由**代码审核**在 `880f45f` CI 转绿后进行 exact-head 独立复审。
