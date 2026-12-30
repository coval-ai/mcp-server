import { jest } from '@jest/globals';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../../src/server.js';

const workspace = { id: 'team', display_name: 'Team', workspace_type: 'CUSTOM' };
const active = { ...workspace, status: 'ACTIVE', internal: 'omit' };
const defaultWorkspace = { id: 'main', display_name: 'Default', workspace_type: 'DEFAULT', status: 'ACTIVE' };
const link = 'https://app.coval.dev/sample/workspace/team';
const denied = { error: { code: 'PERMISSION_DENIED', message: 'private failure details' } };

async function connect() {
  const server = createMcpServer({ apiKey: 'test-key' });
  const client = new Client({ name: 'workspaces-test', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(right);
  await client.connect(left);
  const tools = (await client.listTools()).tools;
  const request = jest.spyOn(global, 'fetch').mockImplementation(async () => {
    throw new Error('Unexpected API request');
  });
  return {
    tools, request,
    list: (args = {}) => client.callTool({ name: 'list_workspaces', arguments: args }),
    call: (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }),
    close: async () => { await client.close(); await server.close(); },
  };
}

let session: Awaited<ReturnType<typeof connect>>;
beforeEach(async () => { session = await connect(); });
afterEach(async () => {
  jest.restoreAllMocks();
  await session.close();
});

it('returns matching active workspaces as identical structured and text results with stable pagination', async () => {
  const items = [
    { ...active, id: 'team2' }, defaultWorkspace, active,
    { ...active, id: 'old', status: 'ARCHIVED' }, { ...active, id: 'gone', status: 'DELETED' },
  ];
  session.request.mockImplementation(async () => Response.json({ workspaces: items }));
  expect(session.tools.find(t => t.name === 'list_workspaces')?.outputSchema).toBeDefined();
  const first = await session.list({ query: ' tEa ', limit: 1 });
  const expected = { workspaces: [workspace], total: 2, next_offset: 1 };
  expect(first.structuredContent).toEqual(expected);
  expect(first.content).toEqual([{ type: 'text', text: JSON.stringify(expected, null, 2) }]);
  const second = await session.list({ query: 'tea', offset: 1 });
  expect(second.structuredContent).toEqual({
    workspaces: [{ ...workspace, id: 'team2' }], total: 2, next_offset: null,
  });
  const all = await session.list();
  expect(all.structuredContent).toMatchObject({
    total: 3, workspaces: [{ workspace_type: 'DEFAULT' }, workspace, { id: 'team2' }],
  });
  for (const [url, init] of session.request.mock.calls) {
    expect(String(url)).toMatch(/\/v1\/workspaces$/);
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('x-api-key')).toBe('test-key');
  }
});

it('accepts exact IDs and workspace names containing punctuation', async () => {
  session.request.mockImplementation(async () => Response.json({
    workspaces: [defaultWorkspace, { ...active, display_name: 'Support: West' }],
  }));
  for (const query of ['team', 'SuPPort: West']) {
    expect((await session.list({ query })).structuredContent).toMatchObject({
      workspaces: [{ id: 'team' }], total: 1,
    });
  }
});

it('matches a link only by accessible ID, even after access changes, without falling back to Default', async () => {
  session.request.mockResolvedValueOnce(Response.json({ workspaces: [defaultWorkspace, active] }))
    .mockResolvedValueOnce(Response.json({ workspaces: [defaultWorkspace, { ...active, id: 'other' }] }));
  const query = link + '/home/notebooks?view=all#top';
  expect((await session.list({ query })).structuredContent).toEqual({
    workspaces: [workspace], total: 1, next_offset: null,
  });
  expect((await session.list({ query })).structuredContent).toEqual({
    workspaces: [], total: 0, next_offset: null,
  });
  expect(session.request).toHaveBeenCalledTimes(2);
});

it('refuses malformed links, untrusted origins, roles and invalid selectors before requesting data', async () => {
  for (const args of [
    { query: 'https://example.com/sample/workspace/team' }, { query: 'http://app.coval.dev/sample/workspace/team' },
    { query: link + '/../other' }, { query: link + '%2fother' }, { query: 'https://app.coval.dev/sample' },
    { query: ' ' }, { offset: -1 }, { limit: 101 }, { organization: 'org' }, { role: 'admin' },
  ]) {
    expect((await session.list(args)).isError).toBe(true);
  }
  expect((await session.call('list_runs', { workspace_id: '  ' })).isError).toBe(true);
  expect((await session.call('get_run', { run_id: 'r', workspace_id: '../team' })).isError).toBe(true);
  expect(session.request).not.toHaveBeenCalled();
});

it('keeps the API permission boundary and redacts denied and malformed responses', async () => {
  session.request.mockResolvedValueOnce(Response.json(denied, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ workspaces: [active, { id: 'private' }] }));
  const failure = await session.list();
  expect(failure.isError).toBe(true);
  expect(JSON.stringify(failure)).toContain('PERMISSION_DENIED');
  expect(JSON.stringify(failure)).not.toContain('private');
  const malformed = await session.list();
  expect(malformed.isError).toBe(true);
  expect(malformed.structuredContent).toBeUndefined();
  expect(JSON.stringify(malformed)).not.toContain('Team');
});

it('scopes run reads per call, keeps pagination and never retries denied requests unscoped', async () => {
  session.request.mockResolvedValueOnce(Response.json({ runs: [] }))
    .mockResolvedValueOnce(Response.json(denied, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ run: {} }));
  await session.call('list_runs', { workspace_id: 'team', page_size: 2 });
  const deniedRead = await session.call('get_run', { run_id: 'r', workspace_id: 'other' });
  expect(deniedRead.isError).toBe(true);
  expect(session.request).toHaveBeenCalledTimes(2);
  await session.call('get_run', { run_id: 'r' });
  const calls = session.request.mock.calls.map(([input, init]) => {
    const url = new URL(String(input));
    return [url.pathname + url.search, new Headers(init?.headers).get('x-coval-workspace-id')];
  });
  expect(calls).toEqual([['/v1/runs?page_size=2', 'team'], ['/v1/runs/r', 'other'], ['/v1/runs/r', null]]);
});
