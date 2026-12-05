#!/usr/bin/env node
/**
 * ReleaseGate Local CLI & Stdio MCP Server (JSON-RPC 2.0).
 * Runs the exact same deterministic engine as the Atlassian Forge app over local
 * JSON release bundles or bundled sample fixtures.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  evaluateReleaseReadiness,
  auditSpecDrift,
  buildBlockerGraph,
  generateHandoffChecklist,
} from '../src/core/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');
const VERSION = '1.0.0';

process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
  throw err;
});

function listFixtures() {
  if (!fs.existsSync(FIXTURES_DIR)) return [];
  return fs.readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}

function loadBundle(nameOrPath) {
  const direct = path.resolve(nameOrPath);
  const target = fs.existsSync(direct) ? direct : path.join(FIXTURES_DIR, `${nameOrPath}.json`);
  if (!fs.existsSync(target)) {
    throw new Error(`Release bundle not found: ${nameOrPath} (available: ${listFixtures().join(', ')})`);
  }
  return JSON.parse(fs.readFileSync(target, 'utf8'));
}

const TOOLS = [
  {
    name: 'evaluate-release-readiness',
    description: 'Score a Jira Fix Version release bundle (0-100) across 14 deterministic gate rules.',
    inputSchema: {
      type: 'object',
      properties: { bundle: { type: 'string', description: 'Fixture name or path to release JSON bundle' } },
      required: ['bundle'],
    },
  },
  {
    name: 'audit-issue-spec-drift',
    description: 'Audit Confluence PRD/runbook drift against a single Jira issue in a bundle.',
    inputSchema: {
      type: 'object',
      properties: {
        bundle: { type: 'string' },
        issueKey: { type: 'string' },
      },
      required: ['bundle', 'issueKey'],
    },
  },
  {
    name: 'find-blocker-chains',
    description: 'Build transitive Jira blocker graph, detect circular deadlocks, and rank root unblockers.',
    inputSchema: {
      type: 'object',
      properties: { bundle: { type: 'string' } },
      required: ['bundle'],
    },
  },
  {
    name: 'generate-handoff-checklist',
    description: 'Generate a structured Markdown QA and release sign-off brief.',
    inputSchema: {
      type: 'object',
      properties: { bundle: { type: 'string' } },
      required: ['bundle'],
    },
  },
  {
    name: 'list-sample-releases',
    description: 'List bundled realistic Jira + Confluence release fixtures.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function invokeTool(name, args = {}) {
  if (name === 'list-sample-releases') return { fixtures: listFixtures() };
  const b = loadBundle(args.bundle);
  if (name === 'evaluate-release-readiness') return evaluateReleaseReadiness(b);
  if (name === 'find-blocker-chains') return buildBlockerGraph(b.issues);
  if (name === 'audit-issue-spec-drift') {
    const iss = (b.issues || []).find((i) => i.key === args.issueKey);
    if (!iss) throw new Error(`Issue ${args.issueKey} not found in bundle ${args.bundle}`);
    return auditSpecDrift(iss, (b.pagesByIssue || {})[iss.key] || []);
  }
  if (name === 'generate-handoff-checklist') {
    const rep = evaluateReleaseReadiness(b);
    return { releaseName: rep.releaseName, score: rep.score, verdict: rep.verdict, checklistMarkdown: generateHandoffChecklist(rep) };
  }
  throw new Error(`Unknown tool: ${name}`);
}

function runMcpStdio() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    const { id, method, params } = req;
    if (method === 'notifications/initialized') return;

    try {
      if (method === 'initialize') {
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'releasegate-mcp', version: VERSION },
          },
        });
      }
      if (method === 'tools/list') {
        return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      }
      if (method === 'tools/call') {
        const res = invokeTool(params?.name, params?.arguments || {});
        return send({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] },
        });
      }
      return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    } catch (err) {
      return send({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } });
    }
  });
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(`ReleaseGate CLI & MCP Server v${VERSION}
Usage:
  releasegate evaluate <bundle> [--json]
  releasegate drift <bundle> <issueKey> [--json]
  releasegate blockers <bundle> [--json]
  releasegate handoff <bundle>
  releasegate list
  releasegate mcp   (stdio JSON-RPC 2.0 server)`);
    return;
  }

  if (cmd === 'mcp') return runMcpStdio();
  if (cmd === 'list') {
    console.log(listFixtures().join('\n'));
    return;
  }

  const asJson = args.includes('--json');
  const pos = args.filter((a) => !a.startsWith('--'));

  if (cmd === 'evaluate') {
    const rep = invokeTool('evaluate-release-readiness', { bundle: pos[1] });
    if (asJson) {
      console.log(JSON.stringify(rep, null, 2));
    } else {
      console.log(`${rep.releaseName} | Verdict: ${rep.verdict} | Score: ${rep.score}/100`);
      console.log(`Issues: ${rep.summary.doneIssues}/${rep.summary.totalIssues} done | Cycles: ${rep.summary.blockerCycles} | Open blockers: ${rep.summary.openBlockers} | Drifted specs: ${rep.summary.driftedIssues}`);
      for (const f of rep.findings) {
        console.log(`  [${f.severity.toUpperCase()} ${f.rule}] ${f.issueKey}: ${f.title}`);
      }
    }
    process.exitCode = rep.verdict === 'GO' ? 0 : rep.verdict === 'CONDITIONAL' ? 1 : 2;
    return;
  }

  if (cmd === 'drift') {
    const res = invokeTool('audit-issue-spec-drift', { bundle: pos[1], issueKey: pos[2] });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'blockers') {
    const res = invokeTool('find-blocker-chains', { bundle: pos[1] });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'handoff') {
    const res = invokeTool('generate-handoff-checklist', { bundle: pos[1] });
    console.log(res.checklistMarkdown);
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  process.exit(2);
}

main();
