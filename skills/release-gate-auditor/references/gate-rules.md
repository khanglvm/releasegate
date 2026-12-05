# ReleaseGate deterministic gate rules (RG-001 to RG-014)

Every release starts at `100` points. Findings subtract deterministic penalties:
- `critical`: `-22`
- `error`: `-12`
- `warning`: `-5`
- `info`: `-1`

Verdict thresholds:
- `NO_GO`: one or more `critical` findings, or score `< 55`
- `CONDITIONAL`: zero `critical` findings, one or more `error` findings, or score `< 85`
- `GO`: zero `critical` and zero `error` findings, and score `>= 85`

| Rule | Severity | What it checks |
|---|---|---|
| `RG-001` | critical | Circular `Blocks` / `is blocked by` cycle among open issues |
| `RG-002` | critical / error | Open upstream blocker stalling one or more release issues (`critical` if outside release scope) |
| `RG-003` | critical | High/Highest/Blocker/P0/P1 release issue not yet Done or QA-verified |
| `RG-004` | error / warning | Open release issue missing an assignee |
| `RG-005` | critical / warning | Linked Confluence spec updated `> 6h` after the Jira issue (`critical` if `>= 48h`) |
| `RG-006` | warning | Feature flags (`FF_*`, `FLAG_*`, `FEATURE_*`) in linked Confluence spec absent from Jira ticket |
| `RG-007` | warning | Unchecked task items still open in linked Confluence spec |
| `RG-008` | error | High-priority issue missing rollback or kill-switch plan in both ticket and linked specs |
| `RG-009` | warning | No Acceptance Criteria section or Given/When/Then criteria in Jira ADF description |
| `RG-010` | error / warning | Unchecked ADF checklist tasks in Jira description (`error` if issue is already marked Done) |
| `RG-011` | warning | Open issue missing QA or verification plan notes |
| `RG-012` | error | Unresolved child subtasks under a release issue |
| `RG-013` | warning | In-progress or in-review ticket stale for more than 72 hours |
| `RG-014` | info | Active issue has neither a linked PR URL nor a linked Confluence spec |
