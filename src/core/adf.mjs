/**
 * Atlassian Document Format (ADF) parser and engineering artifact extractor.
 * Handles both structured Jira Cloud v3 ADF JSON trees and plain-text/HTML fallbacks.
 */

const PR_URL_RE = /https?:\/\/(?:github\.com|gitlab\.com|bitbucket\.org)\/[^\s)>"]+\/(?:pull|merge_requests|pull-requests)\/\d+/gi;
const CONFLUENCE_URL_RE = /https?:\/\/[^\s)>"]+\.atlassian\.net\/wiki\/spaces\/[^\s)>"]+\/pages\/(\d+)[^\s)>"]*/gi;
const FLAG_RE = /\b(?:FF|FLAG|FEATURE)_[A-Z0-9_]{2,}\b/g;

function walkAdf(node, ctx) {
  if (!node || typeof node !== 'object') return;
  const type = node.type;

  if (type === 'text' && typeof node.text === 'string') {
    ctx.textParts.push(node.text);
    const marks = Array.isArray(node.marks) ? node.marks : [];
    for (const m of marks) {
      if (m.type === 'link' && m.attrs?.href) ctx.links.push(m.attrs.href);
    }
    return;
  }

  if (type === 'inlineCard' || type === 'blockCard' || type === 'embedCard') {
    const url = node.attrs?.url;
    if (url) {
      ctx.links.push(url);
      ctx.textParts.push(url);
    }
    return;
  }

  if (type === 'heading') {
    const sub = { textParts: [], links: [] };
    for (const c of node.content || []) walkAdf(c, sub);
    const title = sub.textParts.join('').trim();
    if (title) ctx.headings.push({ level: node.attrs?.level || 1, text: title });
    ctx.textParts.push(`\n${title}\n`);
    ctx.links.push(...sub.links);
    return;
  }

  if (type === 'taskItem') {
    const sub = { textParts: [], links: [] };
    for (const c of node.content || []) walkAdf(c, sub);
    const state = String(node.attrs?.state || 'TODO').toUpperCase();
    const label = sub.textParts.join('').trim();
    ctx.tasks.push({ done: state === 'DONE', state, text: label });
    ctx.textParts.push(`\n[${state === 'DONE' ? 'x' : ' '}] ${label}\n`);
    ctx.links.push(...sub.links);
    return;
  }

  if (type === 'listItem') {
    const sub = { textParts: [], links: [], headings: [], tasks: [], listItems: [], codeBlocks: [] };
    for (const c of node.content || []) walkAdf(c, sub);
    const txt = sub.textParts.join(' ').replace(/\s+/g, ' ').trim();
    if (txt) ctx.listItems.push(txt);
    ctx.textParts.push(`\n- ${txt}\n`);
    ctx.links.push(...sub.links);
    ctx.tasks.push(...sub.tasks);
    ctx.codeBlocks.push(...sub.codeBlocks);
    return;
  }

  if (type === 'codeBlock') {
    const sub = { textParts: [], links: [] };
    for (const c of node.content || []) walkAdf(c, sub);
    const code = sub.textParts.join('');
    ctx.codeBlocks.push({ language: node.attrs?.language || '', code });
    ctx.textParts.push(`\n${code}\n`);
    return;
  }

  if (type === 'hardBreak') {
    ctx.textParts.push('\n');
    return;
  }

  for (const child of node.content || []) {
    walkAdf(child, ctx);
  }
  if (type === 'paragraph' || type === 'tableRow') {
    ctx.textParts.push('\n');
  }
}

export function extractAdfSignals(docOrText) {
  const ctx = {
    textParts: [],
    headings: [],
    tasks: [],
    listItems: [],
    links: [],
    codeBlocks: [],
  };

  if (typeof docOrText === 'string') {
    const stripped = docOrText.replace(/<[^>]+>/g, ' ');
    ctx.textParts.push(stripped);
    for (const line of stripped.split(/\r?\n/)) {
      const m = line.match(/^\s*[-*]\s*\[([ xX])\]\s+(.+)$/);
      if (m) ctx.tasks.push({ done: m[1].toLowerCase() === 'x', state: m[1].toLowerCase() === 'x' ? 'DONE' : 'TODO', text: m[2].trim() });
      const hm = line.match(/^\s*(#{1,6})\s+(.+)$/);
      if (hm) ctx.headings.push({ level: hm[1].length, text: hm[2].trim() });
    }
  } else if (docOrText && typeof docOrText === 'object') {
    walkAdf(docOrText, ctx);
  }

  const plainText = ctx.textParts.join('').replace(/\n{3,}/g, '\n\n').trim();
  const urlMatches = plainText.match(/https?:\/\/[^\s)>"]+/gi) || [];
  const allLinks = [...new Set([...ctx.links, ...urlMatches])];

  const prUrls = [...new Set(allLinks.filter((u) => PR_URL_RE.test(u)))];
  PR_URL_RE.lastIndex = 0;

  const confluencePageIds = [];
  for (const u of allLinks) {
    CONFLUENCE_URL_RE.lastIndex = 0;
    const m = CONFLUENCE_URL_RE.exec(u);
    if (m && m[1]) confluencePageIds.push(m[1]);
  }

  const featureFlags = [...new Set(plainText.match(FLAG_RE) || [])];

  const headingTexts = ctx.headings.map((h) => h.text.toLowerCase());
  const lowerText = plainText.toLowerCase();

  const hasAcceptanceCriteria =
    headingTexts.some((h) => /acceptance|criteria|\bac\b|definition of done|dod/.test(h)) ||
    /\b(acceptance criteria|given\b.+\bwhen\b.+\bthen\b)/is.test(plainText);

  const hasRollbackPlan =
    headingTexts.some((h) => /rollback|revert|backout|mitigation|recovery/.test(h)) ||
    /\b(rollback|revert plan|feature flag off|kill[- ]?switch|backout)\b/i.test(plainText);

  const hasTestPlan =
    headingTexts.some((h) => /test|qa|verification|validation/.test(h)) ||
    /\b(test plan|qa verification|regression|smoke test|staging verified)\b/i.test(plainText);

  const hasMonitoringPlan =
    headingTexts.some((h) => /monitor|alert|metric|observability|telemetry|slo/.test(h)) ||
    /\b(dashboard|alert|metric|error rate|latency|sentry|datadog|prometheus)\b/i.test(lowerText);

  const tasksTotal = ctx.tasks.length;
  const tasksDone = ctx.tasks.filter((t) => t.done).length;

  return {
    plainText,
    headings: ctx.headings,
    tasks: ctx.tasks,
    tasksTotal,
    tasksDone,
    tasksRemaining: tasksTotal - tasksDone,
    listItems: ctx.listItems,
    links: allLinks,
    prUrls,
    confluencePageIds: [...new Set(confluencePageIds)],
    featureFlags,
    hasAcceptanceCriteria,
    hasRollbackPlan,
    hasTestPlan,
    hasMonitoringPlan,
  };
}
