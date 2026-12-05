import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  extractAdfSignals,
  buildBlockerGraph,
  auditSpecDrift,
  evaluateReleaseReadiness,
  generateHandoffChecklist,
  GATE_RULES,
} from '../src/core/index.mjs';
import { createHandlers } from '../src/rovo-actions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', `${name}.json`), 'utf8'));
}

test('GATE_RULES exports 14 distinct deterministic release gate rules', () => {
  assert.equal(GATE_RULES.length, 14);
  const ids = new Set(GATE_RULES.map((r) => r.id));
  assert.equal(ids.size, 14);
});

test('extractAdfSignals parses ADF headings, tasks, PR URLs, Confluence page IDs, and flags', () => {
  const b = loadFixture('v2-14-payments-hotfix');
  const sig = extractAdfSignals(b.issues[0].fields.description);
  assert.equal(sig.hasAcceptanceCriteria, true);
  assert.equal(sig.hasRollbackPlan, false);
  assert.equal(sig.tasksTotal, 2);
  assert.equal(sig.tasksDone, 1);
  assert.equal(sig.tasksRemaining, 1);
  assert.deepEqual(sig.featureFlags, ['FF_SEPA_WEBHOOKS']);
  assert.deepEqual(sig.confluencePageIds, ['482910']);
});

test('buildBlockerGraph detects circular deadlocks and ranks external root unblockers', () => {
  const b = loadFixture('v2-14-payments-hotfix');
  const g = buildBlockerGraph(b.issues);
  assert.equal(g.cycles.length, 1);
  assert.deepEqual(g.cycles[0], ['PAY-101', 'PAY-104', 'PAY-101']);
  const infra = g.openBlockers.find((x) => x.key === 'INFRA-88');
  assert.ok(infra, 'External blocker INFRA-88 detected');
  assert.equal(infra.inReleaseScope, false);
  assert.ok(infra.impactCount >= 2);
  assert.ok(g.rootUnblockers.some((u) => u.key === 'INFRA-88'));
});

test('auditSpecDrift catches newer Confluence PRD edits, missing flags, and open spec tasks', () => {
  const b = loadFixture('v2-14-payments-hotfix');
  const drift = auditSpecDrift(b.issues[0], b.pagesByIssue['PAY-101']);
  assert.equal(drift.comparedPages.length, 1);
  const p = drift.comparedPages[0];
  assert.equal(p.driftDetected, true);
  assert.ok(p.lagHours >= 48);
  assert.deepEqual(p.missingFlags, ['FF_SEPA_INSTANT_V2']);
  assert.equal(p.specTasksDone, 1);
  assert.equal(p.specTasksTotal, 2);
  const rules = new Set(drift.findings.map((f) => f.rule));
  assert.ok(rules.has('RG-005'));
  assert.ok(rules.has('RG-006'));
  assert.ok(rules.has('RG-007'));
});

test('evaluateReleaseReadiness scores NO_GO, CONDITIONAL, and GO fixtures accurately', () => {
  const noGo = evaluateReleaseReadiness(loadFixture('v2-14-payments-hotfix'));
  assert.equal(noGo.verdict, 'NO_GO');
  assert.ok(noGo.score < 30);
  assert.ok(noGo.summary.blockerCycles === 1);
  assert.ok(noGo.summary.driftedIssues === 1);

  const cond = evaluateReleaseReadiness(loadFixture('v3-1-mobile-auth'));
  assert.equal(cond.verdict, 'CONDITIONAL');
  assert.ok(cond.score >= 55 && cond.score < 85);

  const go = evaluateReleaseReadiness(loadFixture('v2-15-search-index'));
  assert.equal(go.verdict, 'GO');
  assert.equal(go.score, 100);
  assert.equal(go.findings.length, 0);
});

test('generateHandoffChecklist builds actionable Markdown sign-off brief', () => {
  const rep = evaluateReleaseReadiness(loadFixture('v2-14-payments-hotfix'));
  const md = generateHandoffChecklist(rep);
  assert.match(md, /Gate verdict: \*\*NO_GO\*\*/);
  assert.match(md, /RG-001/);
  assert.match(md, /INFRA-88/);
});

test('Forge rovo-actions handlers execute cleanly against mocked asUser() Jira & Confluence clients', async () => {
  const b = loadFixture('v2-14-payments-hotfix');
  const calls = [];
  const mockClient = {
    async requestJira(p) {
      calls.push(p);
      if (p.startsWith('/rest/api/3/search/jql')) {
        return { ok: true, status: 200, async json() { return { issues: b.issues }; } };
      }
      if (p.includes('/remotelink')) {
        return { ok: true, status: 200, async json() { return []; } };
      }
      if (p.includes('/issue/PAY-101')) {
        return { ok: true, status: 200, async json() { return b.issues[0]; } };
      }
      return { ok: false, status: 404 };
    },
    async requestConfluence(p) {
      calls.push(p);
      if (p.includes('/pages/482910')) {
        return { ok: true, status: 200, async json() { return b.pagesByIssue['PAY-101'][0]; } };
      }
      return { ok: false, status: 404 };
    },
  };

  const h = createHandlers(() => mockClient);
  const rel = await h.evaluateReleaseHandler({ projectKey: 'PAY', fixVersion: 'v2.14.0' });
  assert.equal(rel.verdict, 'NO_GO');
  assert.ok(calls.some((c) => c.includes('/rest/api/3/search/jql')));
  assert.ok(calls.some((c) => c.includes('/wiki/api/v2/pages/482910')));

  const drift = await h.auditIssueDriftHandler({ issueKey: 'PAY-101' });
  assert.equal(drift.issueKey, 'PAY-101');
  assert.equal(drift.comparedPages.length, 1);

  const chains = await h.findBlockerChainsHandler({ projectKey: 'PAY', fixVersion: 'v2.14.0' });
  assert.equal(chains.cycles.length, 1);

  const handoff = await h.generateHandoffHandler({ projectKey: 'PAY', fixVersion: 'v2.14.0' });
  assert.match(handoff.checklistMarkdown, /Release Handoff Brief/);
});

test('Local CLI and stdio JSON-RPC 2.0 MCP server respond accurately', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'bin/releasegate-mcp.mjs'), 'evaluate', 'v2-15-search-index', '--json'], { encoding: 'utf8' });
  const rep = JSON.parse(out);
  assert.equal(rep.verdict, 'GO');
  assert.equal(rep.score, 100);

  const rpcIn = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'find-blocker-chains', arguments: { bundle: 'v2-14-payments-hotfix' } } }),
  ].join('\n') + '\n';

  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/releasegate-mcp.mjs'), 'mcp'], { input: rpcIn, encoding: 'utf8' });
  assert.equal(res.status, 0);
  const lines = res.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(lines[1].result.tools.length, 5);
  const toolPayload = JSON.parse(lines[2].result.content[0].text);
  assert.equal(toolPayload.cycles.length, 1);
});

test('manifest.yml and SKILL.md satisfy Nov 2026 Atlassian Forge rovo:mcp and rovo:skill constraints', () => {
  const manifest = fs.readFileSync(path.join(ROOT, 'manifest.yml'), 'utf8');
  const tagMatch = manifest.match(/tag:\s*([a-z0-9-]+)/);
  assert.ok(tagMatch && tagMatch[1].length <= 8, 'app.rovo.tag <= 8 chars');

  const descMatch = manifest.match(/rovo:[\s\S]*?description:\s*(.+)/);
  assert.ok(descMatch && descMatch[1].trim().length <= 100, 'app.rovo.description <= 100 chars');

  const mcpNameMatch = manifest.match(/rovo:mcp:[\s\S]*?name:\s*(.+)/);
  assert.ok(mcpNameMatch && mcpNameMatch[1].trim().length <= 30, 'rovo:mcp name <= 30 chars');
  assert.match(manifest, /rovo:mcp:[\s\S]*?tools:/, 'rovo:mcp declares tools list');

  const skillDir = path.join(ROOT, 'skills/release-gate-auditor');
  const skillMd = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  const sName = skillMd.match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const sDesc = skillMd.match(/^description:\s*(.+)$/m)?.[1]?.trim();
  assert.equal(sName, 'release-gate-auditor');
  assert.ok(sName.length <= 55);
  assert.ok(sDesc.length >= 50 && sDesc.length <= 1024);
  assert.ok(fs.existsSync(path.join(skillDir, 'references/gate-rules.md')));
});
