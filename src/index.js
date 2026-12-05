/**
 * Forge entry point wiring `@forge/api` (`asUser()`) and `@forge/resolver`
 * to ReleaseGate's Rovo MCP actions and Jira Custom UI panels.
 */

import api, { assumeTrustedRoute } from '@forge/api';
import Resolver from '@forge/resolver';
import { createHandlers } from './rovo-actions.js';

function getForgeUserClient() {
  const userApi = api.asUser();
  return {
    requestJira: (path) => userApi.requestJira(assumeTrustedRoute(path)),
    requestConfluence: (path) => userApi.requestConfluence(assumeTrustedRoute(path)),
  };
}

const handlers = createHandlers(getForgeUserClient);

export const evaluateReleaseHandler = handlers.evaluateReleaseHandler;
export const auditIssueDriftHandler = handlers.auditIssueDriftHandler;
export const findBlockerChainsHandler = handlers.findBlockerChainsHandler;
export const generateHandoffHandler = handlers.generateHandoffHandler;

const resolver = new Resolver();

resolver.define('evaluateRelease', async ({ payload, context }) => {
  const projectKey = payload?.projectKey || context?.extension?.project?.key || 'PAY';
  return evaluateReleaseHandler({ projectKey, fixVersion: payload?.fixVersion });
});

resolver.define('auditIssue', async ({ payload, context }) => {
  const issueKey = payload?.issueKey || context?.extension?.issue?.key;
  return auditIssueDriftHandler({ issueKey });
});

resolver.define('findBlockers', async ({ payload, context }) => {
  const projectKey = payload?.projectKey || context?.extension?.project?.key || 'PAY';
  return findBlockerChainsHandler({ projectKey, fixVersion: payload?.fixVersion });
});

resolver.define('generateHandoff', async ({ payload, context }) => {
  const projectKey = payload?.projectKey || context?.extension?.project?.key || 'PAY';
  return generateHandoffHandler({ projectKey, fixVersion: payload?.fixVersion });
});

export const uiResolverHandler = resolver.getDefinitions();
