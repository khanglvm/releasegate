/**
 * Transitive Jira issue-link blocker graph and cycle detector.
 * Identifies open upstream blockers, circular wait chains, and critical-path root unblockers.
 */

const DONE_CATEGORIES = new Set(['done', 'closed', 'resolved', 'released', 'cancelled', 'wont do', "won't do"]);

export function isIssueDone(issue) {
  const cat = String(issue?.fields?.status?.statusCategory?.key || '').toLowerCase();
  if (cat === 'done') return true;
  const name = String(issue?.fields?.status?.name || '').toLowerCase();
  return DONE_CATEGORIES.has(name);
}

/**
 * Extract directed "A is blocked by B" edges from Jira issue links.
 * Returns graph with edges { from: blockedKey, to: blockerKey, linkType }.
 */
export function buildBlockerGraph(issues) {
  const byKey = new Map();
  for (const iss of issues || []) {
    if (iss?.key) byKey.set(iss.key, iss);
  }

  const blockedBy = new Map(); // key -> Set(blockerKey)
  const blocks = new Map();    // blockerKey -> Set(blockedKey)
  const edges = [];
  const edgeSeen = new Set();

  function addEdge(blockedKey, blockerKey, linkType) {
    if (!blockedKey || !blockerKey || blockedKey === blockerKey) return;
    const sig = `${blockedKey}->${blockerKey}`;
    if (edgeSeen.has(sig)) return;
    edgeSeen.add(sig);
    if (!blockedBy.has(blockedKey)) blockedBy.set(blockedKey, new Set());
    if (!blocks.has(blockerKey)) blocks.set(blockerKey, new Set());
    blockedBy.get(blockedKey).add(blockerKey);
    blocks.get(blockerKey).add(blockedKey);
    edges.push({ from: blockedKey, to: blockerKey, linkType });
  }

  for (const iss of issues || []) {
    const links = iss?.fields?.issuelinks || [];
    for (const lnk of links) {
      const inward = String(lnk?.type?.inward || '').toLowerCase();
      const outward = String(lnk?.type?.outward || '').toLowerCase();
      const typeName = lnk?.type?.name || 'Blocks';

      if (lnk.inwardIssue?.key && /blocked by|depends on|requires/.test(inward)) {
        addEdge(iss.key, lnk.inwardIssue.key, typeName);
        if (!byKey.has(lnk.inwardIssue.key)) byKey.set(lnk.inwardIssue.key, lnk.inwardIssue);
      }
      if (lnk.outwardIssue?.key && /\bblocks\b|is required by/.test(outward)) {
        addEdge(lnk.outwardIssue.key, iss.key, typeName);
        if (!byKey.has(lnk.outwardIssue.key)) byKey.set(lnk.outwardIssue.key, lnk.outwardIssue);
      }
      if (lnk.outwardIssue?.key && /blocked by|depends on|requires/.test(outward)) {
        addEdge(iss.key, lnk.outwardIssue.key, typeName);
        if (!byKey.has(lnk.outwardIssue.key)) byKey.set(lnk.outwardIssue.key, lnk.outwardIssue);
      }
    }
  }

  // Detect cycles among active (non-done) issues using DFS coloring
  const color = new Map(); // 0=unvisited, 1=visiting, 2=done
  const stack = [];
  const cycles = [];
  const cycleSigs = new Set();

  function dfs(u) {
    color.set(u, 1);
    stack.push(u);
    for (const v of blockedBy.get(u) || []) {
      const vIssue = byKey.get(v);
      if (vIssue && isIssueDone(vIssue)) continue;
      const c = color.get(v) || 0;
      if (c === 1) {
        const idx = stack.indexOf(v);
        const cyc = stack.slice(idx);
        const minKey = [...cyc].sort()[0];
        const rotIdx = cyc.indexOf(minKey);
        const canonical = [...cyc.slice(rotIdx), ...cyc.slice(0, rotIdx)];
        const sig = canonical.join('->');
        if (!cycleSigs.has(sig)) {
          cycleSigs.add(sig);
          cycles.push([...canonical, canonical[0]]);
        }
      } else if (c === 0) {
        dfs(v);
      }
    }
    stack.pop();
    color.set(u, 2);
  }

  for (const key of blockedBy.keys()) {
    const iss = byKey.get(key);
    if (iss && isIssueDone(iss)) continue;
    if ((color.get(key) || 0) === 0) dfs(key);
  }

  // Compute transitive downstream impact of each open blocker
  const openBlockers = [];
  for (const [blockerKey, directBlocked] of blocks.entries()) {
    const bIss = byKey.get(blockerKey);
    if (bIss && isIssueDone(bIss)) continue;

    // BFS downstream along `blocks` to count all non-done issues waiting on this blocker
    const seen = new Set();
    const queue = [...directBlocked];
    while (queue.length) {
      const cur = queue.shift();
      if (seen.has(cur) || cur === blockerKey) continue;
      const cIss = byKey.get(cur);
      if (cIss && isIssueDone(cIss)) continue;
      seen.add(cur);
      for (const nxt of blocks.get(cur) || []) {
        if (!seen.has(nxt)) queue.push(nxt);
      }
    }

    if (seen.size > 0) {
      openBlockers.push({
        key: blockerKey,
        summary: bIss?.fields?.summary || '(external issue)',
        status: bIss?.fields?.status?.name || 'Unknown',
        priority: bIss?.fields?.priority?.name || 'Medium',
        assignee: bIss?.fields?.assignee?.displayName || null,
        inReleaseScope: (issues || []).some((i) => i.key === blockerKey),
        directlyBlocks: [...directBlocked].filter((k) => !isIssueDone(byKey.get(k))),
        transitivelyBlocks: [...seen],
        impactCount: seen.size,
      });
    }
  }

  openBlockers.sort((a, b) => b.impactCount - a.impactCount || a.key.localeCompare(b.key));

  // Build chains per blocked issue
  const blockedIssues = [];
  for (const iss of issues || []) {
    if (isIssueDone(iss)) continue;
    const direct = [...(blockedBy.get(iss.key) || [])].filter((k) => {
      const target = byKey.get(k);
      return !target || !isIssueDone(target);
    });
    if (direct.length) {
      blockedIssues.push({
        key: iss.key,
        summary: iss.fields?.summary || '',
        status: iss.fields?.status?.name || 'Unknown',
        blockedBy: direct,
      });
    }
  }

  return {
    edges,
    cycles,
    openBlockers,
    blockedIssues,
    rootUnblockers: openBlockers.filter((b) => {
      const upstream = [...(blockedBy.get(b.key) || [])].filter((k) => !isIssueDone(byKey.get(k)));
      return upstream.length === 0;
    }),
  };
}
