import { jest } from '@jest/globals';
import type { AddressInfo } from 'node:net';
import { request, type Server } from 'node:http';
import type { Request, Response as ExpressResponse, NextFunction } from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const origin = 'https://mcp.coval.dev';
const realFetch = global.fetch;
let userId = 'user_example';
let clientId = 'example-client';
let user: { id: string; privateMetadata: Record<string, unknown>; locked?: boolean };
const memberships = () => Array.from({ length: 110 }, (_, i) => ({
  id: 'membership_' + i,
  organization: { id: 'org_' + i, slug: 'slug-' + i, name: 'Sample ' + i },
  publicUserData: { userId },
}));
let rows = memberships();
let actor = false;
let browserUser: string | undefined;

const updateUserMetadata = jest.fn(async (id: string, { privateMetadata }: {privateMetadata: Record<string, unknown>}) => {
  expect(id).toBe(userId);
  user.privateMetadata = { ...user.privateMetadata, ...privateMetadata };
});
const clerk = {
  sessions: { getSession: async () => ({ userId, status: 'active' }) },
  users: {
    getUser: async () => user,
    updateUserMetadata,
    getOrganizationMembershipList: async ({ offset, limit }: { offset: number; limit: number }) =>
      ({ data: rows.slice(offset, offset + limit), totalCount: rows.length }),
  },
  organizations: { getOrganizationMembershipList: async () => ({ data: rows.slice(0, 1) }) },
};
jest.unstable_mockModule('@clerk/express', () => ({
  clerkClient: clerk,
  clerkMiddleware: () => (_: Request, __: ExpressResponse, next: NextFunction) => next(),
  getAuth: (_req: Request, { acceptsToken }: { acceptsToken: string }) => acceptsToken === 'session_token'
    ? { isAuthenticated: !!browserUser, userId: browserUser, actor, sessionId: 'sample' }
    : { isAuthenticated: true, tokenType: 'oauth_token', scopes: ['user:org:read'], clientId, userId },
}));

const { createRemoteApp } = await import('../../src/remote.js');
const bearer = 'Bearer header.' + Buffer.from(JSON.stringify({ org_id: 'org_0' })).toString('base64url') + '.fixture';
let base: string;
let server: Server;
let run = 0;
const clients: Client[] = [];
const apiCalls: { url: string; body: unknown; headers: Headers }[] = [];
const env = { ...process.env };

beforeAll(async () => {
  process.env.CLERK_SECRET_KEY = 'example';
  process.env.CLERK_PUBLISHABLE_KEY = 'pk_test_Y2xlcmsudGVzdCQ=';
  process.env.COVAL_INTERNAL_API_KEY = 'example';
  process.env.COVAL_API_BASE_URL = 'https://api.example.com/v1';
  process.env.DD_ENV = 'v1';
  const app = await createRemoteApp();
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});

afterAll(async () => {
  process.env = env;
  await new Promise<void>(resolve => server.close(() => resolve()));
});

beforeEach(() => {
  userId = 'user_example_' + ++run;
  user = { id: userId, privateMetadata: {} };
  clientId = 'example-client';
  browserUser = userId;
  actor = false;
  rows = memberships();
  apiCalls.length = 0;
  updateUserMetadata.mockClear();
  jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.startsWith(base)) return realFetch(input, init);
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    apiCalls.push({ url, body, headers });
    if (url.endsWith('/internal/mcp/api-key')) {
      if (body.purpose === 'generate_notebook') {
        return Response.json({ mode: body.purpose, delegation_token: 'delegation',
          delegation_url: 'https://sofia.example.com/v1/external/delegations' });
      }
      return Response.json({ api_key: 'key-for-' + body.clerk_organization_id });
    }
    if (url.endsWith('/sofia/delegation-token')) {
      return Response.json({ mode: 'read_only', delegation_token: 'consultation',
        delegation_url: 'https://sofia.example.com/v1/external/delegations' });
    }
    if (url.endsWith('/external/delegations') && headers.get('authorization') === 'Bearer consultation') {
      return Response.json({ contract_version: '1', request_id: 'sample', mode: 'read_only',
        summary: 'OK', evidence: [], proposed_actions: [] });
    }
    if (url.endsWith('/external/delegations')) {
      return Response.json({ notebook_id: 'sample', title: 'Example', url: null });
    }
    if (url.endsWith('/workspaces')) {
      const org = headers.get('x-api-key')?.replace('key-for-', '');
      return Response.json({ workspaces: [{
        id: 'team_' + org, display_name: 'Team', status: 'ACTIVE', workspace_type: 'CUSTOM',
      }] });
    }
    return Response.json({ metric: { name: headers.get('x-api-key')?.replace('key-for-', '') } });
  });
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
  jest.restoreAllMocks();
});

async function connect(path = '/multi/mcp') {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + path), {
    requestInit: { headers: { authorization: bearer } },
  }));
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  return JSON.parse((result.content as { text: string }[])[0].text);
}

async function setup(client: Client) {
  const result = await call(client, 'configure_organizations');
  return new URL(result.url).pathname;
}

async function page(path: string, ids?: string[], headers: Record<string, string> = {}) {
  const body = new URLSearchParams({ confirm: 'yes' });
  for (const id of ids ?? []) body.append('membership', id);
  // Send the production Host header as the load balancer would. Node fetch
  // replaces Host with the loopback address, so use the HTTP client here.
  return new Promise<Response>((resolve, reject) => {
    const req = request(base + path, {
      method: ids ? 'POST' : 'GET',
      headers: { host: 'mcp.coval.dev', 'x-forwarded-proto': 'https', origin,
        'content-type': 'application/x-www-form-urlencoded', ...headers },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve(new Response(text, {
        status: res.statusCode, headers: res.headers as Record<string, string>,
      })));
    });
    req.on('error', reject);
    req.end(ids ? body.toString() : undefined);
  });
}

it.each(['/multi/mcp', '/multi/claude/mcp'])('isolates discovery, consent and concurrent calls on %s', async path => {
  const client = await connect(path);
  const tools = (await client.listTools()).tools;
  expect(tools).toHaveLength(44);
  for (const tool of tools.filter(t => !t.name.endsWith('_organizations'))) {
    expect(tool.inputSchema.required).toContain('organization');
  }
  expect(await call(client, 'list_organizations')).toEqual({
    organizations: [{ id: 'org_0', name: 'Sample 0', slug: 'slug-0', primary: true }],
    total: 1, next_offset: null,
  });
  const link = await setup(client);
  expect((await call(client, 'list_organizations')).total).toBe(1);
  const metric = (organization?: string) => call(client, 'get_metric', { organization, metric_id: 'abc' });
  await expect(metric('org_109')).rejects.toThrow('PERMISSION_DENIED');
  await expect(metric()).rejects.toThrow();
  expect(apiCalls).toHaveLength(0);
  expect((await page(link, ['membership_109', 'membership_1'])).status).toBe(200);
  expect((await page(link, ['membership_2'])).status).toBe(403);
  const matches = await call(client, 'list_organizations', { query: 'sLuG-1', limit: 1 });
  expect(matches).toMatchObject({ total: 2, next_offset: 1, organizations: [{ id: 'org_1' }] });
  expect(JSON.stringify(matches)).not.toContain('membership_');
  expect((await call(client, 'list_organizations', { query: 'slug-1', offset: 1 })).organizations[0].id).toBe('org_109');
  expect(await Promise.all([metric('org_109'), metric('org_0')])).toEqual([
    { metric: { name: 'org_109' } }, { metric: { name: 'org_0' } },
  ]);
  expect(apiCalls.every(c => !c.headers.has('authorization') && !c.url.includes('organization'))).toBe(true);
  clientId = 'other-client';
  await expect(metric('org_109')).rejects.toThrow('PERMISSION_DENIED');
  clientId = 'example-client';
  rows[109].id = 'new-membership';
  await expect(metric('org_109')).rejects.toThrow('PERMISSION_DENIED');
  expect((await page('/organizations/revoke', [])).status).toBe(200);
  await expect(metric('org_1')).rejects.toThrow('PERMISSION_DENIED');
  expect(apiCalls).toHaveLength(4);
});

it('only accepts explicit, same-origin browser consent for current memberships', async () => {
  rows[1].organization.name = '<img src=x>';
  const client = await connect();
  const old = await setup(client);
  const link = await setup(client);
  expect((await page(old)).status).toBe(403);
  const review = await page(link);
  expect(review.headers.get('referrer-policy')).toBe('same-origin');
  expect(review.headers.get('cache-control')).toContain('no-store');
  expect(await review.text()).toContain('&lt;img src=x&gt;');
  expect((await page(link, [], { origin: 'https://other.example' })).status).toBe(403);
  expect((await page(link, [], { authorization: bearer })).status).toBe(403);
  expect((await page(link, ['unrelated'])).status).toBe(400);
  actor = true;
  expect((await page(link, [])).status).toBe(401);
  actor = false;
  browserUser = undefined;
  expect((await page(link, [])).status).toBe(401);
  browserUser = userId;
  (user.privateMetadata.covalMcpPending as { expires: number }).expires = 0;
  expect((await page(link, [])).status).toBe(403);
  expect(updateUserMetadata).toHaveBeenCalledTimes(2);
  expect(apiCalls).toHaveLength(0);
});

it('keeps identical workspace names separate and rechecks membership on every request', async () => {
  const client = await connect();
  await page(await setup(client), ['membership_1']);
  const lookup = (organization: string, query = 'Team') =>
    call(client, 'list_workspaces', { organization, query });
  const link = 'https://app.coval.dev/slug-1/workspace/team_org_1/home/notebooks';
  const results = await Promise.all([lookup('org_0'), lookup('org_1'), lookup('org_1', link)]);
  expect(results[0]).toMatchObject({ organization: 'org_0', workspaces: [{ id: 'team_org_0' }] });
  expect(results[1]).toMatchObject({ organization: 'org_1', workspaces: [{ id: 'team_org_1' }] });
  expect(results[2]).toEqual(results[1]);
  await expect(lookup('org_0', link)).rejects.toThrow('INVALID_ARGUMENT');
  rows[1].id = 'rejoined';
  await expect(lookup('org_1')).rejects.toThrow('PERMISSION_DENIED');
  expect(apiCalls.filter(c => c.url.endsWith('/workspaces'))).toHaveLength(3);
});

it('uses a discovered workspace for the requested notebook in the chosen organization', async () => {
  const client = await connect();
  await page(await setup(client), ['membership_2']);
  const { workspaces, organization } = await call(client, 'list_workspaces', { organization: 'org_2', query: 'Team' });
  expect(apiCalls).toHaveLength(2);
  await call(client, 'generate_notebook', { organization, workspace_id: workspaces[0].id, prompt: 'Example' });
  expect(apiCalls.at(-2)?.body).toEqual({
    clerk_organization_id: 'org_2', user_id: userId, purpose: 'generate_notebook', workspace_id: 'team_org_2',
  });
  expect(apiCalls.at(-1)?.body).toEqual({ prompt: 'Example' });
});

it('uses the connected organization for single-organization OAuth workspace reads', async () => {
  const client = await connect('/mcp');
  const result = await call(client, 'list_workspaces', { query: 'Team' });
  expect(result.workspaces[0].id).toBe('team_org_0');
  expect(result).not.toHaveProperty('organization');
  await call(client, 'list_runs', { workspace_id: result.workspaces[0].id });
  expect(apiCalls.at(-1)?.headers.get('x-coval-workspace-id')).toBe('team_org_0');
});

it.each(['/multi/mcp', '/multi/claude/mcp'])('advertises OAuth and rejects API keys on %s', async path => {
  const response = await realFetch(base + path, { method: 'POST' });
  expect(response.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource' + path);
  const metadata = await realFetch(base + '/.well-known/oauth-protected-resource' + path);
  expect((await metadata.json()).resource).toBe(base + path);
  const denied = await realFetch(base + path, { method: 'POST', headers: { 'X-API-Key': 'test' } });
  expect(denied.status).toBe(401);
  expect(apiCalls).toHaveLength(0);
});

it('does not use a selection after losing the primary membership or account access', async () => {
  const client = await connect();
  await page(await setup(client), ['membership_1']);
  rows[0].id = 'rejoined';
  expect((await call(client, 'list_organizations')).total).toBe(1);
  rows.shift();
  await expect(call(client, 'list_organizations')).rejects.toThrow();
  rows = memberships();
  user.locked = true;
  await expect(call(client, 'list_organizations')).rejects.toThrow();
  expect(apiCalls).toHaveLength(0);
});

it('keeps the organization through the cached Sofia alias but strips conversation context', async () => {
  const client = await connect();
  await page(await setup(client), ['membership_2']);
  const response = await call(client, 'consult_covi', {
    prompt: 'Question', organization: 'org_2', session_id: 'ignore', conversation: [],
  });
  expect(response.summary).toEqual('OK');
  expect(apiCalls[2].body).toEqual({ prompt: 'Question', transcript_exports: 'mcp-resource-v1' });
  expect(apiCalls[1].headers.get('x-api-key')).toBe('key-for-org_2');
  expect(JSON.stringify(apiCalls[1].body)).not.toContain('ignore');
});

it('denies a transcript for another organization before reading any run data', async () => {
  const client = await connect();
  await expect(call(client, 'read_transcript_export', {
    organization: 'org_0', uri: 'coval://run-transcripts/org_1/abc/example',
  })).rejects.toThrow('Transcript organization does not match');
  await expect(client.readResource({ uri: 'coval://run-transcripts/org_1/abc/example' })).rejects.toThrow();
  expect(apiCalls.every(c => c.url.endsWith('/internal/mcp/api-key'))).toBe(true);
});

it('leaves existing single-organization connections unchanged and refuses misplaced selectors', async () => {
  const client = await connect('/claude/mcp');
  const tools = (await client.listTools()).tools;
  expect(tools).toHaveLength(42);
  expect(tools.every(tool => !tool.inputSchema.properties?.organization)).toBe(true);
  await expect(call(client, 'get_metric', { organization: 'org_1', metric_id: 'abc' })).rejects.toThrow();
  expect(apiCalls.every(c => c.url.endsWith('/internal/mcp/api-key'))).toBe(true);
});

it('checks organization and membership uniqueness and the selection limit', async () => {
  const client = await connect();
  const link = await setup(client);
  expect((await page(link, rows.slice(1, 102).map(row => row.id))).status).toBe(400);
  expect((await page(link, ['membership_3', 'membership_3'])).status).toBe(400);
  expect((await page(link, rows.slice(1, 101).map(row => row.id))).status).toBe(200);
  expect((await call(client, 'list_organizations')).total).toBe(101);
  expect((await page(await setup(client), [])).status).toBe(200);
  expect((await call(client, 'list_organizations')).total).toBe(1);
  rows[100].organization.id = rows[0].organization.id;
  await expect(call(client, 'list_organizations')).rejects.toThrow();
});

it('limits repeated link creation per user without blocking discovery', async () => {
  const client = await connect();
  for (let i = 0; i < 5; i++) await setup(client);
  await expect(setup(client)).rejects.toThrow(/429|Too many requests/);
  expect(updateUserMetadata).toHaveBeenCalledTimes(5);
  expect((await call(client, 'list_organizations')).total).toBe(1);
});
