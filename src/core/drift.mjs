/**
 * Confluence Spec-to-Jira Ticket Drift Detector.
 * Compares linked Confluence PRD/runbook pages against Jira issue fields and ADF descriptions.
 */

import { extractAdfSignals } from './adf.mjs';

function parseIsoMs(val) {
  if (!val) return null;
  const ms = Date.parse(val);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Audit drift between a single Jira issue and its linked Confluence spec/runbook pages.
 */
export function auditSpecDrift(issue, linkedPages = []) {
  const fields = issue?.fields || {};
  const issueSig = extractAdfSignals(fields.description);
  const issueUpdatedMs = parseIsoMs(fields.updated);
  const findings = [];
  const comparedPages = [];

  for (const page of linkedPages || []) {
    const pageBody = page.body?.atlas_doc_format?.value
      ? (typeof page.body.atlas_doc_format.value === 'string'
          ? JSON.parse(page.body.atlas_doc_format.value)
          : page.body.atlas_doc_format.value)
      : (page.body?.storage?.value || page.bodyText || '');

    const pageSig = extractAdfSignals(pageBody);
    const pageUpdatedIso = page.version?.when || page.updated || null;
    const pageUpdatedMs = parseIsoMs(pageUpdatedIso);

    let lagHours = null;
    if (pageUpdatedMs != null && issueUpdatedMs != null) {
      lagHours = Math.round(((pageUpdatedMs - issueUpdatedMs) / 3600000) * 10) / 10;
    }

    const pageDriftReasons = [];

    // 1. Spec updated materially AFTER Jira issue was last touched (> 6h newer)
    if (lagHours != null && lagHours > 6) {
      pageDriftReasons.push(`Confluence spec updated ${lagHours}h after Jira ticket`);
      findings.push({
        rule: 'RG-005',
        severity: lagHours >= 48 ? 'critical' : 'warning',
        issueKey: issue.key,
        pageId: String(page.id),
        title: `Spec drift on ${issue.key}: "${page.title}" was edited ${lagHours}h after the ticket`,
        detail: `Confluence version ${page.version?.number ?? '?'} (${pageUpdatedIso}) is newer than Jira updated (${fields.updated}). Re-verify acceptance criteria against the latest spec.`,
        fix: `Review changes in Confluence page "${page.title}" and update ${issue.key} acceptance criteria or post a sync confirmation comment.`,
      });
    }

    // 2. Feature flags declared in spec missing from Jira ticket
    const missingFlags = pageSig.featureFlags.filter((f) => !issueSig.featureFlags.includes(f));
    if (missingFlags.length > 0) {
      pageDriftReasons.push(`Undocumented flags in ticket: ${missingFlags.join(', ')}`);
      findings.push({
        rule: 'RG-006',
        severity: 'warning',
        issueKey: issue.key,
        pageId: String(page.id),
        title: `${issue.key} omits ${missingFlags.length} feature flag(s) specified in "${page.title}"`,
        detail: `Spec references ${missingFlags.join(', ')}, which do not appear in the Jira description.`,
        fix: `Document ${missingFlags.join(', ')} rollout and kill-switch states in ${issue.key}.`,
      });
    }

    // 3. Spec contains unchecked requirements/tasks while issue is marked Ready/Done
    if (pageSig.tasksRemaining > 0) {
      pageDriftReasons.push(`${pageSig.tasksRemaining}/${pageSig.tasksTotal} spec tasks still open`);
      findings.push({
        rule: 'RG-007',
        severity: 'warning',
        issueKey: issue.key,
        pageId: String(page.id),
        title: `Linked spec "${page.title}" has ${pageSig.tasksRemaining} open checklist item(s)`,
        detail: `Confluence page shows ${pageSig.tasksDone}/${pageSig.tasksTotal} tasks completed.`,
        fix: `Close or descope remaining checklist items in "${page.title}" before sign-off.`,
      });
    }

    // 4. Spec defines a rollback section or monitoring section missing from high-priority issue
    const isHighPrio = /highest|high|blocker|critical|p0|p1/i.test(fields.priority?.name || '');
    if (isHighPrio && !issueSig.hasRollbackPlan && !pageSig.hasRollbackPlan) {
      pageDriftReasons.push('No rollback/revert plan in ticket or linked spec');
    }

    comparedPages.push({
      id: String(page.id),
      title: page.title || `Page ${page.id}`,
      version: page.version?.number ?? null,
      updated: pageUpdatedIso,
      lagHours,
      specFlags: pageSig.featureFlags,
      missingFlags,
      specTasksDone: pageSig.tasksDone,
      specTasksTotal: pageSig.tasksTotal,
      hasRollbackPlan: pageSig.hasRollbackPlan,
      hasMonitoringPlan: pageSig.hasMonitoringPlan,
      driftDetected: pageDriftReasons.length > 0,
      reasons: pageDriftReasons,
    });
  }

  return {
    issueKey: issue?.key || 'UNKNOWN',
    issueSignals: {
      hasAcceptanceCriteria: issueSig.hasAcceptanceCriteria,
      hasRollbackPlan: issueSig.hasRollbackPlan,
      hasTestPlan: issueSig.hasTestPlan,
      hasMonitoringPlan: issueSig.hasMonitoringPlan,
      tasksDone: issueSig.tasksDone,
      tasksTotal: issueSig.tasksTotal,
      prCount: issueSig.prUrls.length,
      featureFlags: issueSig.featureFlags,
      confluencePageIds: issueSig.confluencePageIds,
    },
    comparedPages,
    findings,
  };
}
