/**
 * Deterministic 14-rule Release Readiness Scorer & QA Handoff Checklist Generator.
 * Runs identically inside Atlassian Forge (nodejs24.x), local CLI/MCP, and browser Studio.
 */

import { extractAdfSignals } from './adf.mjs';
import { buildBlockerGraph, isIssueDone } from './blockers.mjs';
import { auditSpecDrift } from './drift.mjs';

export const GATE_RULES = [
  { id: 'RG-001', severity: 'critical', title: 'Circular blocker deadlock' },
  { id: 'RG-002', severity: 'critical', title: 'Unresolved external or upstream blocker' },
  { id: 'RG-003', severity: 'critical', title: 'High-priority release issue still open' },
  { id: 'RG-004', severity: 'warning',  title: 'Release issue missing assignee' },
  { id: 'RG-005', severity: 'warning',  title: 'Confluence spec updated after Jira ticket (drift)' },
  { id: 'RG-006', severity: 'warning',  title: 'Spec feature flags missing from Jira issue' },
  { id: 'RG-007', severity: 'warning',  title: 'Open checklist tasks remain in linked Confluence spec' },
  { id: 'RG-008', severity: 'error',    title: 'High-priority issue missing rollback or revert plan' },
  { id: 'RG-009', severity: 'warning',  title: 'Missing acceptance criteria in issue description' },
  { id: 'RG-010', severity: 'warning',  title: 'Incomplete ADF checklist items in Jira description' },
  { id: 'RG-011', severity: 'warning',  title: 'Missing QA or verification notes' },
  { id: 'RG-012', severity: 'error',    title: 'Unresolved child subtasks under release issue' },
  { id: 'RG-013', severity: 'warning',  title: 'Stale in-progress ticket (> 72h without update)' },
  { id: 'RG-014', severity: 'info',     title: 'No PR or linked spec reference found on active issue' },
];

const PENALTY = { critical: 22, error: 12, warning: 5, info: 1 };

function isHighPriority(issue) {
  return /highest|high|blocker|critical|p0|p1/i.test(issue?.fields?.priority?.name || '');
}

function daysBetween(iso, nowMs) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return (nowMs - ms) / 86400000;
}

/**
 * Evaluate full release readiness across a Fix Version / Sprint issue list and linked Confluence pages.
 * @param {object} params
 * @param {string} params.releaseName
 * @param {Array}  params.issues - Jira REST v3 issue objects
 * @param {Record<string, Array>} [params.pagesByIssue] - Map of issueKey -> Confluence page objects
 * @param {string} [params.nowIso] - Fixed reference timestamp for deterministic scoring
 */
export function evaluateReleaseReadiness({ releaseName = 'Unnamed Release', issues = [], pagesByIssue = {}, nowIso = null }) {
  const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
  const graph = buildBlockerGraph(issues);
  const findings = [];
  const issueAudits = [];

  // RG-001: Circular blocker deadlocks
  for (const cycle of graph.cycles) {
    findings.push({
      rule: 'RG-001',
      severity: 'critical',
      issueKey: cycle[0],
      title: `Circular blocker deadlock: ${cycle.join(' -> ')}`,
      detail: 'Mutual blocking links prevent these release items from completing in topological order.',
      fix: `Break the dependency cycle between ${cycle[0]} and ${cycle[1]} by splitting the shared interface or shipping behind a feature flag.`,
    });
  }

  // RG-002: Open upstream blockers (especially external ones outside release scope)
  for (const blocker of graph.openBlockers) {
    findings.push({
      rule: 'RG-002',
      severity: blocker.inReleaseScope ? 'error' : 'critical',
      issueKey: blocker.key,
      title: `${blocker.inReleaseScope ? 'Open' : 'External'} blocker ${blocker.key} stalls ${blocker.impactCount} release issue(s)`,
      detail: `${blocker.key} ("${blocker.summary}", status: ${blocker.status}) transitively blocks: ${blocker.transitivelyBlocks.join(', ')}.`,
      fix: `Prioritize ${blocker.key}${blocker.assignee ? ` with ${blocker.assignee}` : ' (currently unassigned)'} or descope ${blocker.directlyBlocks.join(', ')} from ${releaseName}.`,
    });
  }

  let doneCount = 0;
  let highPrioOpen = 0;
  let driftedIssues = 0;

  for (const issue of issues) {
    const f = issue.fields || {};
    const done = isIssueDone(issue);
    if (done) doneCount++;

    const linkedPages = pagesByIssue[issue.key] || [];
    const drift = auditSpecDrift(issue, linkedPages);
    const sig = extractAdfSignals(f.description);
    const highPrio = isHighPriority(issue);

    const hasPageRollback = drift.comparedPages.some((p) => p.hasRollbackPlan);
    const hasPageMonitoring = drift.comparedPages.some((p) => p.hasMonitoringPlan);

    const localFindings = [...drift.findings];
    if (drift.comparedPages.some((p) => p.driftDetected)) driftedIssues++;

    // RG-003: High-priority release issue still not Done / Ready for Release
    const statusName = f.status?.name || 'Unknown';
    const readyLike = /done|closed|resolved|ready for release|qa passed|verified/i.test(statusName);
    if (highPrio && !done && !readyLike) {
      highPrioOpen++;
      localFindings.push({
        rule: 'RG-003',
        severity: 'critical',
        issueKey: issue.key,
        title: `High-priority issue ${issue.key} is still "${statusName}"`,
        detail: `${f.priority?.name} issue "${f.summary}" has not reached QA-verified or Done state.`,
        fix: `Complete implementation and QA verification for ${issue.key} or cut it from ${releaseName}.`,
      });
    }

    // RG-004: Missing assignee on open issue
    if (!done && !f.assignee) {
      localFindings.push({
        rule: 'RG-004',
        severity: highPrio ? 'error' : 'warning',
        issueKey: issue.key,
        title: `${issue.key} has no assignee`,
        detail: `Unowned release scope ("${f.summary}") risks silent slippage before cutover.`,
        fix: `Assign an engineer to ${issue.key} immediately.`,
      });
    }

    // RG-008: High-priority issue missing rollback plan (both ticket and linked Confluence spec)
    if (highPrio && !sig.hasRollbackPlan && !hasPageRollback) {
      localFindings.push({
        rule: 'RG-008',
        severity: 'error',
        issueKey: issue.key,
        title: `High-priority issue ${issue.key} lacks a rollback or kill-switch plan`,
        detail: 'Neither the Jira description nor linked Confluence specs document how to revert this change if production regresses.',
        fix: `Add a Rollback section or feature-flag toggle procedure to ${issue.key} or its linked runbook.`,
      });
    }

    // RG-009: Missing acceptance criteria
    if (!sig.hasAcceptanceCriteria) {
      localFindings.push({
        rule: 'RG-009',
        severity: 'warning',
        issueKey: issue.key,
        title: `${issue.key} has no explicit acceptance criteria`,
        detail: 'No Acceptance Criteria heading or Given/When/Then assertions found in the Jira description.',
        fix: `Add concise, testable Acceptance Criteria to ${issue.key} so QA and Rovo agents can verify scope.`,
      });
    }

    // RG-010: Incomplete ADF checklist tasks
    if (sig.tasksRemaining > 0) {
      localFindings.push({
        rule: 'RG-010',
        severity: done ? 'error' : 'warning',
        issueKey: issue.key,
        title: `${issue.key} has ${sig.tasksRemaining}/${sig.tasksTotal} unchecked description tasks`,
        detail: `Unchecked items remain in the Jira ADF task list even though status is "${statusName}".`,
        fix: `Complete or strike out the remaining ${sig.tasksRemaining} task item(s) in ${issue.key}.`,
      });
    }

    // RG-011: Missing QA / test plan on non-trivial issues
    if (!sig.hasTestPlan && !/done|qa passed|verified/i.test(statusName)) {
      localFindings.push({
        rule: 'RG-011',
        severity: 'warning',
        issueKey: issue.key,
        title: `${issue.key} has no test or QA verification notes`,
        detail: 'No test plan, staging check, or verification steps found in the description.',
        fix: `Document test steps or staging environment notes on ${issue.key}.`,
      });
    }

    // RG-012: Unresolved subtasks
    const openSubtasks = (f.subtasks || []).filter((st) => !isIssueDone(st));
    if (openSubtasks.length > 0) {
      localFindings.push({
        rule: 'RG-012',
        severity: 'error',
        issueKey: issue.key,
        title: `${issue.key} has ${openSubtasks.length} unresolved subtask(s)`,
        detail: `Open subtasks: ${openSubtasks.map((s) => `${s.key} (${s.fields?.status?.name || '?'})`).join(', ')}.`,
        fix: `Close or move open subtasks out of ${releaseName} before release sign-off.`,
      });
    }

    // RG-013: Stale in-progress ticket (> 72 hours since update)
    const ageDays = daysBetween(f.updated, nowMs);
    if (!done && /in progress|in review/i.test(statusName) && ageDays != null && ageDays > 3) {
      localFindings.push({
        rule: 'RG-013',
        severity: 'warning',
        issueKey: issue.key,
        title: `${issue.key} is stale in "${statusName}" (${ageDays.toFixed(1)} days without update)`,
        detail: `Last updated at ${f.updated}. Stale tickets often hide unlogged blockers.`,
        fix: `Ping ${f.assignee?.displayName || 'the owner'} for a status update or unblock check.`,
      });
    }

    // RG-014: No PR or linked spec reference on active issue
    if (!done && sig.prUrls.length === 0 && linkedPages.length === 0 && sig.confluencePageIds.length === 0) {
      localFindings.push({
        rule: 'RG-014',
        severity: 'info',
        issueKey: issue.key,
        title: `${issue.key} has no linked PR or Confluence spec`,
        detail: 'No GitHub/GitLab/Bitbucket PR link or Confluence page was found in the issue description.',
        fix: `Link the implementing PR or Confluence spec to ${issue.key}.`,
      });
    }

    findings.push(...localFindings);

    issueAudits.push({
      key: issue.key,
      summary: f.summary || '',
      status: statusName,
      priority: f.priority?.name || 'Medium',
      assignee: f.assignee?.displayName || null,
      done,
      signals: {
        ...drift.issueSignals,
        hasRollbackPlan: sig.hasRollbackPlan || hasPageRollback,
        hasMonitoringPlan: sig.hasMonitoringPlan || hasPageMonitoring,
      },
      comparedPages: drift.comparedPages,
      findingCount: localFindings.length,
      criticalCount: localFindings.filter((x) => x.severity === 'critical').length,
    });
  }

  // Sort findings by severity
  const rank = { critical: 0, error: 1, warning: 2, info: 3 };
  findings.sort((a, b) => rank[a.severity] - rank[b.severity] || a.rule.localeCompare(b.rule));

  let rawPenalty = 0;
  for (const x of findings) rawPenalty += PENALTY[x.severity] || 0;
  const score = Math.max(0, Math.min(100, 100 - rawPenalty));

  const critCount = findings.filter((x) => x.severity === 'critical').length;
  const errCount = findings.filter((x) => x.severity === 'error').length;
  const verdict = (critCount > 0 || score < 55) ? 'NO_GO' : (errCount > 0 || score < 85) ? 'CONDITIONAL' : 'GO';

  return {
    releaseName,
    evaluatedAt: new Date(nowMs).toISOString(),
    score,
    verdict,
    summary: {
      totalIssues: issues.length,
      doneIssues: doneCount,
      completionPct: issues.length ? Math.round((doneCount / issues.length) * 100) : 100,
      highPrioOpen,
      blockerCycles: graph.cycles.length,
      openBlockers: graph.openBlockers.length,
      driftedIssues,
      criticalFindings: critCount,
      errorFindings: errCount,
      warningFindings: findings.filter((x) => x.severity === 'warning').length,
    },
    graph,
    issues: issueAudits,
    findings,
  };
}

/**
 * Produce a structured Markdown release / QA handoff brief from an evaluation report.
 */
export function generateHandoffChecklist(report) {
  const s = report.summary;
  const lines = [
    `# Release Handoff Brief: ${report.releaseName}`,
    '',
    `- Gate verdict: **${report.verdict}** (Score: ${report.score}/100)`,
    `- Scope completion: ${s.doneIssues}/${s.totalIssues} issues done (${s.completionPct}%)`,
    `- Critical blockers: ${s.criticalFindings} | Errors: ${s.errorFindings} | Warnings: ${s.warningFindings}`,
    `- Blocker cycles: ${s.blockerCycles} | Open blockers: ${s.openBlockers} | Drifted specs: ${s.driftedIssues}`,
    '',
  ];

  const mustFix = report.findings.filter((f) => f.severity === 'critical' || f.severity === 'error');
  if (mustFix.length) {
    lines.push('## Required actions before cutover', '');
    for (const f of mustFix) {
      lines.push(`- [ ] [${f.rule} / ${f.severity.toUpperCase()}] ${f.issueKey}: ${f.title} — ${f.fix}`);
    }
    lines.push('');
  } else {
    lines.push('## Required actions before cutover', '', '- [x] Zero critical or error release gate blockers detected.', '');
  }

  if (report.graph.rootUnblockers.length) {
    lines.push('## Root unblockers (highest downstream leverage)', '');
    for (const u of report.graph.rootUnblockers) {
      lines.push(`- ${u.key} (${u.status}, ${u.assignee || 'Unassigned'}): unblocks ${u.impactCount} issue(s) -> ${u.transitivelyBlocks.join(', ')}`);
    }
    lines.push('');
  }

  lines.push('## Release scope sign-off', '');
  for (const iss of report.issues) {
    const mark = iss.done ? 'x' : ' ';
    const flags = [
      iss.signals.hasAcceptanceCriteria ? 'AC' : 'no-AC',
      iss.signals.hasRollbackPlan ? 'Rollback' : 'no-Rollback',
      iss.signals.prCount ? `${iss.signals.prCount} PR` : 'no-PR',
    ].join(', ');
    lines.push(`- [${mark}] ${iss.key} (${iss.status}, ${iss.priority}, ${iss.assignee || 'Unassigned'}) — ${iss.summary} [${flags}]`);
  }

  return lines.join('\n');
}
