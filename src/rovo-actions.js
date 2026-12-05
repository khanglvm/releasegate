/**
 * Atlassian Forge backend action handlers for rovo:mcp, rovo:agent, and rovo:skill.
 * All product REST calls execute via `asUser()` so every tool strictly respects the
 * invoking user's Jira and Confluence permissions.
 */

import {
  extractAdfSignals,
  buildBlockerGraph,
  auditSpecDrift,
  evaluateReleaseReadiness,
  generateHandoffChecklist,
} from './core/index.mjs';

const JIRA_FIELDS = [
  'summary',
  'description',
  'status',
  'priority',
  'assignee',
  'updated',
  'issuelinks',
  'subtasks',
  'fixVersions',
].join(',');

function sanitizeJqlValue(val) {
  return String(val || '').replace(/["\\]/g, '').trim();
}

async function fetchJson(resp) {
  if (!resp || !resp.ok) {
    const status = resp ? resp.status : 'NO_RESPONSE';
    throw new Error(`Atlassian REST call failed (status ${status})`);
  }
  return resp.json();
}

export async function fetchProjectReleaseIssues(client, projectKey, fixVersion) {
  const safeProj = sanitizeJqlValue(projectKey).toUpperCase();
  if (!safeProj) throw new Error('projectKey is required');

  const safeVer = sanitizeJqlValue(fixVersion);
  const jql = safeVer
    ? `project = "${safeProj}" AND fixVersion = "${safeVer}" ORDER BY priority DESC, updated ASC`
    : `project = "${safeProj}" AND sprint in openSprints() ORDER BY priority DESC, updated ASC`;

  const resp = await client.requestJira(
    `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=50&fields=${encodeURIComponent(JIRA_FIELDS)}`
  );
  const data = await fetchJson(resp);
  return data.issues || [];
}

export async function fetchLinkedConfluencePages(client, issue) {
  const sig = extractAdfSignals(issue?.fields?.description);
  const pageIds = new Set(sig.confluencePageIds);

  // Also check Jira remote links when available
  try {
    const remResp = await client.requestJira(`/rest/api/3/issue/${encodeURIComponent(issue.key)}/remotelink`);
    if (remResp && remResp.ok) {
      const remLinks = await remResp.json();
      for (const rl of remLinks || []) {
        const url = rl?.object?.url || '';
        const m = url.match(/\/wiki\/spaces\/[^/]+\/pages\/(\d+)/i) || url.match(/pageId=(\d+)/i);
        if (m && m[1]) pageIds.add(m[1]);
      }
    }
  } catch {
    // Non-fatal: continue with ADF-embedded Confluence URLs
  }

  const pages = [];
  for (const pid of [...pageIds].slice(0, 5)) {
    try {
      const pResp = await client.requestConfluence(
        `/wiki/api/v2/pages/${encodeURIComponent(pid)}?body-format=atlas_doc_format`
      );
      if (pResp && pResp.ok) {
        pages.push(await pResp.json());
      }
    } catch {
      // User may not have Confluence access to this page; fail safely
    }
  }
  return pages;
}

export function createHandlers(getUserClient) {
  async function evaluateReleaseHandler(payload = {}) {
    const { projectKey, fixVersion } = payload;
    const client = getUserClient();
    const issues = await fetchProjectReleaseIssues(client, projectKey, fixVersion);

    const pagesByIssue = {};
    for (const iss of issues) {
      pagesByIssue[iss.key] = await fetchLinkedConfluencePages(client, iss);
    }

    const releaseName = fixVersion ? `${projectKey.toUpperCase()} ${fixVersion}` : `${projectKey.toUpperCase()} Active Sprint`;
    return evaluateReleaseReadiness({ releaseName, issues, pagesByIssue });
  }

  async function auditIssueDriftHandler(payload = {}) {
    const issueKey = sanitizeJqlValue(payload.issueKey).toUpperCase();
    if (!issueKey) throw new Error('issueKey is required');

    const client = getUserClient();
    const resp = await client.requestJira(
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${encodeURIComponent(JIRA_FIELDS)}`
    );
    const issue = await fetchJson(resp);
    const linkedPages = await fetchLinkedConfluencePages(client, issue);
    return auditSpecDrift(issue, linkedPages);
  }

  async function findBlockerChainsHandler(payload = {}) {
    const { projectKey, fixVersion } = payload;
    const client = getUserClient();
    const issues = await fetchProjectReleaseIssues(client, projectKey, fixVersion);
    return {
      projectKey: sanitizeJqlValue(projectKey).toUpperCase(),
      fixVersion: fixVersion || 'Active Sprint',
      issueCount: issues.length,
      ...buildBlockerGraph(issues),
    };
  }

  async function generateHandoffHandler(payload = {}) {
    const report = await evaluateReleaseHandler(payload);
    return {
      releaseName: report.releaseName,
      score: report.score,
      verdict: report.verdict,
      checklistMarkdown: generateHandoffChecklist(report),
    };
  }

  return {
    evaluateReleaseHandler,
    auditIssueDriftHandler,
    findBlockerChainsHandler,
    generateHandoffHandler,
  };
}
