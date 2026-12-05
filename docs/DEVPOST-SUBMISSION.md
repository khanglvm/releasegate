# ReleaseGate: Codegeist 2026 Devpost submission

## Form fields

- Project title: `ReleaseGate`
- Tagline (<= 100 chars): `Deterministic Jira release gate, blocker graph, and Confluence spec-drift auditor for Forge & Rovo MCP`
- Live demo URL: `https://khanglvm.github.io/releasegate/web/`
- GitHub repository: `https://github.com/khanglvm/releasegate`
- Demo video local file (upload to YouTube under 5 minutes): `/Volumes/Bulk/releasegate-demo/releasegate-demo-1080p.mp4`
- Gallery screenshots:
  - `docs/screenshots/01-overview.png`
  - `docs/screenshots/02-blockers.png`
  - `docs/screenshots/03-drift.png`
  - `docs/screenshots/04-mcp-skill.png`
- Main track: `Apps for Software Teams`
- Bonus categories:
  - `Best Atlassian MCP` (`rovo:mcp` + `rovo:skill` `SKILL.md`)
  - `Best Rovo & Assignable Agents` (`rovo:agent` + `rovo:skill` + `action`)
- Built with: `atlassian-forge`, `rovo`, `mcp`, `jira`, `confluence`, `nodejs`, `javascript`, `svg`

## Inspiration

Before shipping a production release, engineering leads spend hours checking the same questions across Jira and Confluence: whether a high-priority ticket is blocked by another team, whether two issues block each other in a loop, whether someone edited the Confluence PRD after engineering started work, and whether rollback steps exist. AI coding agents connected to Atlassian face the same problem. Without a deterministic gate engine, an agent has to guess readiness from partial ticket summaries.

I built ReleaseGate so Jira teams, Rovo Studio agents, and external MCP clients can run the same 14-rule pre-cutover check in seconds.

## What it does

ReleaseGate combines four Atlassian Forge modules over one shared deterministic engine:

1. `rovo:mcp` (`releasegate-mcp`): exposes four read-only (`actionVerb: GET`) tools to Rovo Studio and third-party MCP clients: `evaluate-release-readiness`, `audit-issue-spec-drift`, `find-blocker-chains`, and `generate-handoff-checklist`.
2. `rovo:skill` (`skills/release-gate-auditor/SKILL.md`): packages the four-step audit workflow and `references/gate-rules.md` using the Agent Skills specification so agents invoke the tools in the right sequence and cite exact rule codes (`RG-001` through `RG-014`).
3. `rovo:agent` (`release-gate-officer`): binds the four actions and bundled skill inside Jira and Confluence so teams can ask for a Go/No-Go brief directly in Rovo.
4. `jira:projectPage` and `jira:issuePanel` (`web/index.html`): renders the 0 to 100 readiness score, `GO`/`CONDITIONAL`/`NO_GO` verdict, SVG dependency blocker graph with circular deadlock highlighting, Confluence spec-drift comparison, and live MCP tool inspector.

Every Jira REST v3 and Confluence REST v2 request runs via `api.asUser()`, respecting the invoking user's exact permissions across both products.

## How I built it

The analysis core (`src/core/`) is written as zero-dependency ES modules so the exact same code runs in the Forge `nodejs24.x` (`arm64`) runtime, in the local CLI and stdio MCP server (`bin/releasegate-mcp.mjs`), and inside the browser studio (`web/index.html`):

- `src/core/adf.mjs` walks Atlassian Document Format trees to extract acceptance criteria headings, `taskItem` completion counts, PR links, embedded Confluence page IDs, rollback sections, and `FF_*` feature flags.
- `src/core/blockers.mjs` builds a directed `Blocks` / `is blocked by` graph across Jira issues, runs DFS coloring to detect circular deadlocks (`RG-001`), and computes transitive downstream impact to identify the highest-leverage root unblockers (`RG-002`).
- `src/core/drift.mjs` compares linked Confluence PRD and runbook pages against Jira issue timestamps and ADF bodies, flagging newer spec edits (`RG-005`), missing feature flags (`RG-006`), and open spec tasks (`RG-007`).
- `src/core/readiness.mjs` scores the full release across 14 deterministic rules (`RG-001` to `RG-014`) and formats a Markdown QA sign-off checklist.

The repository includes three realistic Jira v3 + Confluence v2 release fixtures (`NO_GO`, `CONDITIONAL`, and `GO`) and 9 automated tests (`node --test test/*.test.mjs`, passing in ~82 ms) covering core scoring, mocked `asUser()` Forge handlers, stdio JSON-RPC 2.0 MCP calls, and Forge `manifest.yml` / `SKILL.md` schema constraints.

## Challenges I ran into

Parsing real Jira Cloud v3 descriptions meant handling nested Atlassian Document Format nodes (`inlineCard`, `taskList`, `listItem`, `heading`, and link marks) rather than plain Markdown strings. On the Forge manifest side, aligning with the November 2026 Preview specification for `rovo:mcp`, `rovo:skill`, and `app.rovo` metadata required enforcing strict length limits (`app.rovo.tag` <= 8 chars, `rovo:mcp` name <= 30 chars, `SKILL.md` name matching its folder and <= 55 chars), which I encoded directly into the automated test suite.

## Accomplishments that I am proud of

ReleaseGate pairs deterministic engineering checks with Atlassian's new `rovo:mcp` and `rovo:skill` modules so AI agents never hallucinate release readiness. Judges can test all four tools immediately in the hosted browser studio or local stdio MCP server, and deploy the exact same codebase to Jira and Confluence Cloud with `forge register && forge deploy && forge install`.

## What I learned

Designing for `rovo:mcp` and `rovo:skill` showed how clean the split between deterministic Forge actions and Agent Skills instructions can be: keeping scoring, graph traversal, and timestamp math in pure read-only `asUser()` actions lets Rovo focus on clear prioritization and handoff communication.

## What is next for ReleaseGate

Next steps include adding Teamwork Graph context links for deployment incidents, optional write actions to post signed-off QA handoff checklists back to Jira comments after admin opt-in, and publishing to the Atlassian Marketplace.
