---
name: release-gate-auditor
description: Audit Jira Fix Versions and issues for deterministic release readiness, transitive blocker deadlocks, and Confluence spec-to-ticket drift before cutover.
allowed-tools: evaluate-release-readiness audit-issue-spec-drift find-blocker-chains generate-handoff-checklist
compatibility: Jira Cloud and Confluence Cloud via Atlassian Forge Rovo MCP
---

# ReleaseGate pre-cutover audit procedure

Follow this sequence whenever an engineer, release manager, or QA lead asks whether a Jira Fix Version, sprint, or ticket is ready to ship.

## 1. Score the release scope

Call `evaluate-release-readiness` with the Jira `projectKey` and optional `fixVersion`.

Read the returned `score` (0 to 100), `verdict` (`GO`, `CONDITIONAL`, or `NO_GO`), and `findings` list. Never invent or round away critical findings.

## 2. Isolate dependency deadlocks and root unblockers

If `summary.blockerCycles > 0` or `summary.openBlockers > 0`, call `find-blocker-chains` for the same scope.

Report any circular blocking cycle first (`RG-001`), then list `rootUnblockers` sorted by `impactCount` so the team knows which single ticket unlocks the largest slice of the release.

## 3. Drill into drifted specs

For any issue flagged with `RG-005`, `RG-006`, or `RG-007` (or when the user names one issue key), call `audit-issue-spec-drift` with that `issueKey`.

Quote the exact Confluence page title, timestamp lag in hours, missing feature flags, and unchecked spec tasks.

## 4. Deliver the handoff brief

When the user asks for a QA handoff, release note gate, or sign-off checklist, call `generate-handoff-checklist` and return its structured checklist intact.

Consult `references/gate-rules.md` for the exact rule codes (`RG-001` through `RG-014`) and penalty weights used by the deterministic engine.
