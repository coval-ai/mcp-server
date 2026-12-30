import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const execFileAsync = promisify(execFile);
const image = process.env.COVAL_MCP_IMAGE;
const sourceSha = process.env.COVAL_MCP_SOURCE_SHA;
const expectedEnvironment = process.env.COVAL_MCP_ENV;
const expectedDockerId = process.env.COVAL_MCP_EXPECTED_DOCKER_ID;
const identityOutput = process.env.COVAL_MCP_IDENTITY_OUTPUT;
const qualifiedContainers = {};
const expectedToolNames = [
  'cancel_python_metric_preview',
  'complete_review_conversation',
  'consult_sofia',
  'create_agent',
  'create_python_metric_draft',
  'create_python_metric_preview',
  'create_report',
  'create_review_annotation',
  'create_run',
  'create_scheduled_run',
  'create_test_case',
  'create_test_set',
  'generate_notebook',
  'get_agent',
  'get_metric',
  'get_persona',
  'get_python_metric_draft',
  'get_python_metric_preview',
  'get_report',
  'get_review_conversation',
  'get_review_project',
  'get_run',
  'get_scheduled_run',
  'get_test_case',
  'get_test_set',
  'list_agents',
  'list_metrics',
  'list_personas',
  'list_reports',
  'list_review_projects',
  'list_run_templates',
  'list_runs',
  'list_scheduled_runs',
  'list_test_cases',
  'list_test_sets',
  'list_workspaces',
  'publish_python_metric_draft',
  'read_transcript_export',
  'update_agent',
  'update_review_annotation',
  'update_scheduled_run',
  'update_test_case',
].sort();
const remoteProfiles = [
  { name: 'standard', path: '/mcp' },
  { name: 'claude', path: '/claude/mcp' },
];

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

async function docker(...args) {
  if (expectedDockerId && args[0] === 'run') args.splice(1, 0, '--platform', 'linux/amd64');
  return execFileAsync('docker', args, { encoding: 'utf8' });
}

async function removeContainer(containerName) {
  try {
    await docker('rm', '--force', containerName);
  } catch {
    // The container may already have stopped and removed itself.
  }
}

async function containerLogs(containerName) {
  try {
    const { stdout, stderr } = await docker('logs', containerName);
    return `${stdout}${stderr}`.trim();
  } catch {
    return 'Container logs were unavailable.';
  }
}

async function waitForHealth(baseUrl, timeoutMilliseconds = 15_000) {
  const deadline = Date.now() + timeoutMilliseconds;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok) return response;
      lastError = new Error(`Health endpoint returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Image did not become healthy: ${String(lastError)}`);
}

function createFakeApi() {
  const requests = [];
  const failures = [];
  const server = createServer((request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://qualification.invalid');
      invariant(request.method === 'GET', `Unexpected API method: ${request.method}`);
      invariant(url.pathname === '/v1/agents', `Unexpected API path: ${url.pathname}`);
      invariant(url.searchParams.get('page_size') === '2', 'API request omitted page_size');
      invariant(
        url.searchParams.get('order_by') === 'display_name',
        'API request omitted order_by',
      );
      invariant(
        request.headers['x-api-key'] === 'qualification-api-key',
        'API request omitted the MCP API key',
      );
      invariant(!request.headers.authorization, 'MCP forwarded an authorization header');
      requests.push({ method: request.method, path: `${url.pathname}${url.search}` });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          agents: [
            {
              id: 'agent-qualification',
              display_name: 'Qualification agent',
              model_type: 'CHAT',
              phone_number: null,
              language: 'en',
              endpoint: 'https://credential-bearing-endpoint.invalid',
              metric_ids: [],
              test_set_ids: [],
              knowledge_base_ids: [],
            },
          ],
          next_page_token: null,
        }),
      );
    } catch (error) {
      failures.push(error);
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'QUALIFICATION_ERROR' } }));
    }
  });
  return { failures, requests, server };
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', resolve);
  });
  const address = server.address();
  invariant(address && typeof address === 'object', 'Fake API did not bind a TCP port');
  return address.port;
}

async function close(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function assertToolCatalog(tools, profileName) {
  const actualNames = tools.map((tool) => tool.name).sort();
  invariant(
    JSON.stringify(actualNames) === JSON.stringify(expectedToolNames),
    `${profileName} exposed an unexpected tool catalog: ${actualNames.join(', ')}`,
  );
  for (const tool of tools) {
    invariant(tool.title, `${profileName}/${tool.name} omitted its title`);
    invariant(
      typeof tool.annotations?.readOnlyHint === 'boolean',
      `${profileName}/${tool.name} omitted readOnlyHint`,
    );
    invariant(
      typeof tool.annotations?.destructiveHint === 'boolean',
      `${profileName}/${tool.name} omitted destructiveHint`,
    );
    invariant(
      typeof tool.annotations?.openWorldHint === 'boolean',
      `${profileName}/${tool.name} omitted openWorldHint`,
    );
  }

  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  invariant(
    byName.get('list_agents')?.annotations?.readOnlyHint === true,
    `${profileName} did not preserve list_agents as read-only`,
  );
  for (const toolName of ['create_run', 'create_scheduled_run', 'update_scheduled_run']) {
    invariant(
      byName.get(toolName)?.annotations?.destructiveHint === true,
      `${profileName} did not preserve ${toolName} as destructive`,
    );
    invariant(
      byName.get(toolName)?.annotations?.openWorldHint === true,
      `${profileName} did not preserve ${toolName} as open-world`,
    );
  }
  for (const toolName of ['create_review_annotation', 'update_review_annotation', 'complete_review_conversation']) {
    const annotations = byName.get(toolName)?.annotations;
    invariant(
      annotations?.readOnlyHint === false && annotations.destructiveHint === true &&
        annotations.openWorldHint === false,
      `${profileName} exposed an incorrect risk profile for ${toolName}`,
    );
  }
  for (const toolName of [
    'create_agent',
    'create_report',
    'generate_notebook',
    'create_test_case',
    'create_test_set',
  ]) {
    const expectedDestructive = profileName === 'claude';
    const actualDestructive = byName.get(toolName)?.annotations?.destructiveHint;
    invariant(
      actualDestructive === expectedDestructive,
      `${profileName} did not preserve its ${toolName} risk profile: ` +
        `destructiveHint was ${actualDestructive}, expected ${expectedDestructive}`,
    );
  }
}

function assertListAgentsResult(result, profileName) {
  invariant(result.isError !== true, `${profileName}/list_agents returned an MCP error`);
  const text = result.content?.find((item) => item.type === 'text')?.text;
  invariant(typeof text === 'string', `${profileName}/list_agents omitted text content`);
  const parsed = JSON.parse(text);
  invariant(parsed.agents?.length === 1, `${profileName}/list_agents omitted the fake agent`);
  const agent = parsed.agents[0];
  invariant(agent.id === 'agent-qualification', `${profileName}/list_agents changed the agent id`);
  invariant(agent.endpoint_configured === true, `${profileName}/list_agents lost endpoint presence`);
  invariant(!('endpoint' in agent), `${profileName}/list_agents exposed the private endpoint`);
}

async function qualifyProfile({ imageId, packageVersion, profile, upstreamPort }) {
  const containerName = `coval-mcp-qualification-${profile.name}-${process.pid}`;
  let client;
  try {
    await docker(
      'run',
      '--detach',
      '--rm',
      '--name',
      containerName,
      '--add-host',
      'host.docker.internal:host-gateway',
      '--publish',
      '127.0.0.1::8080',
      '--env',
      'CLERK_PUBLISHABLE_KEY=pk_test_Y2xlcmsudGVzdCQ=',
      '--env',
      'CLERK_SECRET_KEY=sk_test_not-a-real-key',
      '--env',
      'CLERK_TELEMETRY_DISABLED=true',
      '--env',
      `COVAL_API_BASE_URL=http://host.docker.internal:${upstreamPort}/v1`,
      imageId,
    );
    if (expectedDockerId) {
      const { stdout } = await docker('inspect', '--format', '{{json .}}', containerName);
      const actual = JSON.parse(stdout);
      invariant(actual.Image === expectedDockerId, 'Qualified container ran a different Docker image');
      const descriptor = actual.ImageManifestDescriptor;
      if (descriptor) {
        invariant(descriptor.platform?.os === 'linux' && descriptor.platform?.architecture === 'amd64',
          'Qualified container selected a different platform');
      }
      qualifiedContainers[profile.name] = { image: actual.Image, manifest: descriptor ?? null };
    }
    const { stdout: portOutput } = await docker('port', containerName, '8080/tcp');
    const portMatch = portOutput
      .split('\n')
      .map((line) => line.trim())
      .map((line) => line.match(/^127\.0\.0\.1:(\d+)$/))
      .find(Boolean);
    invariant(portMatch, `Docker returned an invalid port mapping: ${portOutput.trim()}`);
    const baseUrl = `http://127.0.0.1:${portMatch[1]}`;
    const healthResponse = await waitForHealth(baseUrl);
    const health = await healthResponse.json();
    invariant(health.status === 'healthy', `${profile.name} image reported unhealthy`);
    invariant(health.version === packageVersion, `${profile.name} image reported the wrong version`);

    const transport = new StreamableHTTPClientTransport(
      new URL(`${baseUrl}${profile.path}`),
      { requestInit: { headers: { 'X-API-Key': 'qualification-api-key' } } },
    );
    client = new Client({
      name: `${profile.name}-image-qualification`,
      version: '1.0.0',
    });
    await client.connect(transport);
    const { tools } = await client.listTools();
    assertToolCatalog(tools, profile.name);
    const result = await client.callTool({
      name: 'list_agents',
      arguments: { page_size: 2, order_by: 'display_name' },
    });
    assertListAgentsResult(result, profile.name);
  } catch (error) {
    const logs = await containerLogs(containerName);
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${logs}`);
  } finally {
    try {
      if (client) await client.close();
    } finally {
      await removeContainer(containerName);
    }
  }
}

invariant(image, 'COVAL_MCP_IMAGE must identify the image to qualify');
invariant(
  sourceSha && /^[0-9a-f]{40}$/.test(sourceSha),
  'COVAL_MCP_SOURCE_SHA must be a lowercase 40-character commit SHA',
);
invariant(expectedEnvironment, 'COVAL_MCP_ENV must identify the expected image environment');

const packageJson = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
);
const { stdout: imageIdOutput } = await docker('image', 'inspect', '--format', '{{.Id}}', image);
const imageId = imageIdOutput.trim();
if (expectedDockerId) {
  invariant(imageId === expectedDockerId, 'Image changed before protocol qualification');
  invariant(identityOutput, 'Publication qualification requires an identity output');
}
invariant(/^sha256:[0-9a-f]{64}$/.test(imageId), `Docker returned an invalid image id: ${imageId}`);
const { stdout: revisionOutput } = await docker(
  'image',
  'inspect',
  '--format',
  '{{index .Config.Labels "org.opencontainers.image.revision"}}',
  imageId,
);
invariant(
  revisionOutput.trim() === sourceSha,
  `Image revision ${revisionOutput.trim()} did not match ${sourceSha}`,
);
const { stdout: environmentOutput } = await docker(
  'image',
  'inspect',
  '--format',
  '{{json .Config.Env}}',
  imageId,
);
const imageEnvironment = JSON.parse(environmentOutput);
invariant(
  imageEnvironment.includes(`COVAL_MCP_SOURCE_SHA=${sourceSha}`),
  'Production image omitted COVAL_MCP_SOURCE_SHA',
);
invariant(imageEnvironment.includes(`DD_VERSION=${sourceSha}`), 'Production image omitted DD_VERSION');
invariant(imageEnvironment.includes('DD_SERVICE=coval-mcp-server'), 'Production image omitted DD_SERVICE');
invariant(
  imageEnvironment.includes(`DD_ENV=${expectedEnvironment}`),
  `Production image omitted DD_ENV=${expectedEnvironment}`,
);
const { stdout: userOutput } = await docker(
  'image',
  'inspect',
  '--format',
  '{{.Config.User}}',
  imageId,
);
invariant(userOutput.trim() === 'node', 'Production image does not run as the node user');
const { stdout: commandOutput } = await docker(
  'image',
  'inspect',
  '--format',
  '{{json .Config.Cmd}}',
  imageId,
);
invariant(
  commandOutput.trim() === '["node","dist/remote.js"]',
  `Production image has an unexpected command: ${commandOutput.trim()}`,
);
const { stdout: entrypointOutput } = await docker(
  'image',
  'inspect',
  '--format',
  '{{json .Config.Entrypoint}}',
  imageId,
);
// node:22-alpine inherits ENTRYPOINT ["docker-entrypoint.sh"], a shim that
// execs its arguments. Pin it so Cmd stays the effective command: any other
// entrypoint would run something else while leaving the Cmd check above green.
invariant(
  entrypointOutput.trim() === '["docker-entrypoint.sh"]',
  `Production image has an unexpected entrypoint: ${entrypointOutput.trim()}`,
);
await docker(
  'run',
  '--rm',
  '--entrypoint',
  'sh',
  imageId,
  '-c',
  'test ! -e /app/src && test ! -e /app/tsconfig.json && test -f /app/dist/remote.js',
);
// npm is stripped from the production image because it vendors its own dependency tree into
// the ECR scan surface, so resolve the declared production tree with node instead of `npm ls`.
await docker(
  'run',
  '--rm',
  '--entrypoint',
  'node',
  imageId,
  '-e',
  // Every non-dev lockfile entry, not just the seven direct dependencies: a missing transitive
  // package would otherwise pass qualification and fail at runtime.
  'const fs = require("fs");' +
    'const lock = require("/app/package-lock.json");' +
    'const missing = Object.entries(lock.packages)' +
    '.filter(([path, meta]) => path && !meta.dev && !meta.devOptional)' +
    '.filter(([path]) => !fs.existsSync(`/app/${path}/package.json`))' +
    '.map(([path]) => path);' +
    'if (missing.length) {' +
    'throw new Error(`Missing production packages: ${missing.join(", ")}`); }',
);
// Mirrors every path the Dockerfile removes -- a partial cleanup must not pass qualification.
await docker(
  'run',
  '--rm',
  '--entrypoint',
  'sh',
  imageId,
  '-c',
  'for path in /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg ' +
    '/usr/local/bin/corepack /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack; do ' +
    'test ! -e "$path" || exit 1; done; ' +
    'set -- /opt/yarn-v*; test ! -e "$1"',
);

const fakeApi = createFakeApi();
const upstreamPort = await listen(fakeApi.server);
try {
  for (const profile of remoteProfiles) {
    try {
      await qualifyProfile({ imageId, packageVersion: packageJson.version, profile, upstreamPort });
    } finally {
      // A rejected upstream request surfaces to the client as an opaque MCP
      // error, so report the recorded contract failure before it propagates.
      invariant(fakeApi.failures.length === 0, `Fake API rejected a request: ${fakeApi.failures[0]}`);
    }
  }
} finally {
  await close(fakeApi.server);
}
invariant(fakeApi.failures.length === 0, `Fake API rejected a request: ${fakeApi.failures[0]}`);
invariant(
  fakeApi.requests.length === remoteProfiles.length,
  `Expected ${remoteProfiles.length} API calls, received ${fakeApi.requests.length}`,
);

if (expectedDockerId) {
  await writeFile(identityOutput, JSON.stringify({ schema: 'coval-mcp-image-qualification-v1',
    dockerId: imageId, platform: 'linux/amd64', source: sourceSha, environment: expectedEnvironment,
    profiles: qualifiedContainers }));
}

console.log(
  `Qualified ${imageId} from ${sourceSha}: ${remoteProfiles.length} fresh starts, ` +
    `${expectedToolNames.length} tools per profile, and ${fakeApi.requests.length} API calls.`,
);
