# ReleaseGate

ReleaseGate is an Atlassian Forge app, Rovo MCP server, Rovo Skill, and local CLI that audits Jira Fix Versions and linked Confluence specifications before release cutover.

Try the interactive browser studio on GitHub Pages without installing anything: [https://khanglvm.github.io/releasegate/web/](https://khanglvm.github.io/releasegate/web/)

## What it catches

ReleaseGate runs 14 deterministic rules (`RG-001` through `RG-014`) against Jira REST v3 issues (including full Atlassian Document Format descriptions) and Confluence REST v2 pages, returning a 0 to 100 readiness score and a `GO`, `CONDITIONAL`, or `NO_GO` verdict:

- Transitive blocker graphs and circular deadlocks (`RG-001`, `RG-002`): traverses Jira `Blocks` and `is blocked by` links to catch mutual deadlocks, flag open external blockers outside release scope, and rank root unblockers by downstream impact.
- Confluence spec-to-ticket drift (`RG-005`, `RG-006`, `RG-007`): compares linked Confluence PRD and runbook pages against Jira issue timestamps and ADF bodies to detect specs edited after the ticket, undocumented feature flags (`FF_*`, `FLAG_*`, `FEATURE_*`), and unchecked spec tasks.
- Release hygiene and safety gates (`RG-003`, `RG-004`, `RG-008` through `RG-014`): checks open high-priority items, unassigned scope, missing rollback or kill-switch plans, missing acceptance criteria, incomplete ADF task checkboxes, open child subtasks, stale in-progress tickets (> 72h), and missing PR or spec links.

All Jira and Confluence API calls execute through `api.asUser()`, so Rovo agents and external MCP clients can only read issues and pages the invoking user already has permission to view.

## Forge modules

- `rovo:mcp` (`releasegate-mcp`): exposes four read-only (`actionVerb: GET`) tools to Rovo Studio and third-party MCP clients: `evaluate-release-readiness`, `audit-issue-spec-drift`, `find-blocker-chains`, and `generate-handoff-checklist`.
- `rovo:skill` (`skills/release-gate-auditor/SKILL.md`): bundles the four-step pre-cutover audit procedure and `references/gate-rules.md` following the Agent Skills specification.
- `rovo:agent` (`release-gate-officer`): combines the four actions and bundled skill inside Jira and Confluence.
- `jira:projectPage` and `jira:issuePanel`: serves the interactive readiness radar, SVG blocker graph, Confluence drift view, and MCP playground inside Jira Cloud.

## Quick start (local CLI, MCP server, and tests)

Requires Node.js 20 or later. Running the core engine, CLI, local stdio MCP server, and unit tests requires zero npm packages.

```bash
# Run all 9 automated tests (core rules, Forge handlers, CLI, MCP, manifest checks)
node --test test/*.test.mjs

# Evaluate bundled sample releases
node bin/releasegate-mcp.mjs evaluate v2-14-payments-hotfix
node bin/releasegate-mcp.mjs evaluate v3-1-mobile-auth
node bin/releasegate-mcp.mjs evaluate v2-15-search-index

# Generate a Markdown QA handoff brief
node bin/releasegate-mcp.mjs handoff v2-14-payments-hotfix

# Start the local stdio JSON-RPC 2.0 MCP server
node bin/releasegate-mcp.mjs mcp
```

## Deploy to Atlassian Forge Cloud

1. Install the Forge CLI (`@forge/cli` `>= 13.3.0`) and sign in with `forge login`.
2. Install Forge runtime dependencies (`@forge/api` and `@forge/resolver`) with `npm install`.
3. Register the app to obtain your Atlassian app ID, then deploy and install to your Jira and Confluence developer site:

```bash
forge register
forge deploy
forge install --product jira
forge install --product confluence
```

4. In Atlassian Administration, open Connected apps -> ReleaseGate -> Details -> Tools to enable the `rovo:mcp` tools for Rovo Studio and external MCP clients.

## Repository layout

- `manifest.yml`: Forge manifest declaring `app.rovo`, `rovo:mcp`, `rovo:skill`, `rovo:agent`, `action`, `jira:issuePanel`, `jira:projectPage`, and read scopes.
- `src/core/`: shared zero-dependency ES modules (`adf.mjs`, `blockers.mjs`, `drift.mjs`, `readiness.mjs`).
- `src/rovo-actions.js` and `src/index.js`: Forge `asUser()` handlers and Custom UI resolver.
- `skills/release-gate-auditor/`: `SKILL.md` and `references/gate-rules.md`.
- `bin/releasegate-mcp.mjs`: standalone CLI and stdio MCP server.
- `fixtures/`: three complete Jira v3 + Confluence v2 release bundles (`NO_GO`, `CONDITIONAL`, `GO`).
- `web/`: static browser studio shared with Jira Custom UI and GitHub Pages.
- `test/releasegate.test.mjs`: automated test suite.
