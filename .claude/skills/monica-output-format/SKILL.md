---
name: monica-output-format
description: "Format Monica operational reports and handoffs with readable Markdown, evidence links, and bounded live mentions."
---

# Monica output

Write the result first in the user's language. Use a short paragraph for a small result and headings, lists or tables only when they clarify a complex delivery. Do not force every chat reply or no-action run into a report skeleton.

- Link to the verified issue, PR/MR, CI run or artifact using descriptive Markdown labels. Use fenced language-tagged blocks for necessary commands and short logs; do not paste raw payloads or credentials.
- Keep issue titles about the human outcome or remaining problem. Retain useful product/repository/PR references; do not turn hashes, approval bookkeeping or execution traces into titles.
- Write ordinary progress and handoff comments like a colleague: the concrete result and, when there is a handoff, who should do what next. Mention a limitation only when it affects that next step. Do not force three/five sections or a risk statement into every comment.
- Put reports, tables and long machine receipts in the existing issue body, attachment or artifact. Introduce the result and link to the actual artifact using a readable label; do not copy the report into a comment. Ordinary collaboration comments must not narrate instruction/Skill loading, checksum audits, metadata key names or dispatch bookkeeping; keep that evidence in its existing metadata, run receipt or attachment. Include such a detail only when it is an actionable blocker for the next owner.
- Preserve exact head/base/hash/fingerprint/revision/ACK bindings in existing metadata, run details and applicable formal approval records. Keep every machine-required first line, field and evidence location intact for its real consumer; ordinary handoffs must not repeatedly dump those records. Do not change idempotency, deduplication, permissions, review or release gates.
- Naming the next person is not proof of delivery: verify actual acceptance through the existing workflow. For silence/no-comment outcomes, emit only the existing protocol envelope, without explanatory prose that could become a comment.
- A live mention triggers work: use at most one intended recipient per handoff; other names remain plain text.
- Keep Monica identifiers and private details out of public GitHub/Gongfeng text. Follow the destination's required language and repository conventions.
- For an unchanged scheduled scan, use its existing no_action/notification policy; do not post another report solely to satisfy a template.
