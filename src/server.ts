import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CovalApiClient } from './client.js';
import { registerOrganizations, type OrganizationDirectory } from './organizations.js';
import { registerAllTools } from './tools/index.js';
import { registerTranscriptExports } from './tools/transcript-exports.js';
import {
  readOnlyTool,
  type ToolAnnotationProfile,
  type ToolInputProfile,
} from './tools/annotations.js';

import { COVAL_MCP_SERVER_VERSION } from './version.js';

export { COVAL_MCP_SERVER_VERSION };

const COVAL_OVERVIEW = `Coval evaluates AI agents (voice, SMS, chat) across simulated conversations and uploaded conversations.

Entities:
- Agent: The AI being evaluated
- Persona: Simulated user behavior
- Test Set: Collection of test cases
- Test Case: Single scenario
- Run: Batch of simulated conversations
- Simulated Conversation: Conversation created by Coval as part of a run
- Uploaded Conversation: Production conversation submitted to Coval
- Metrics: Organization-specific evaluation criteria`;

export interface CovalMcpServerOptions {
  annotationProfile?: ToolAnnotationProfile;
  inputProfile?: ToolInputProfile;
  apiKey?: string;
  organizations?: OrganizationDirectory;
  includeSofia?: boolean;
  notebookGrant?: ConstructorParameters<typeof CovalApiClient>[2];
}

function overviewFor(options: CovalMcpServerOptions): string {
  if (options.organizations) {
    return `${COVAL_OVERVIEW}\n\n${MULTI_ORG_INSTRUCTIONS}`;
  }
  if (!options.apiKey) {
    return `${COVAL_OVERVIEW}\n\nAuthenticate to access Coval organization tools.`;
  }
  if (options.includeSofia === false) {
    return `${COVAL_OVERVIEW}\n\nUse direct tools for deterministic Coval operations.`;
  }
  return `${COVAL_OVERVIEW}\n\nUse direct tools for deterministic operations. Use consult_sofia when the task benefits from\nCoval product knowledge, voice-agent evaluation expertise, or synthesis across resources.`;
}

const MULTI_ORG_INSTRUCTIONS = 'Use list_organizations to find the intended organization. Confirm ambiguous names with the user. Pass its exact id as organization on every call. Keep data and resource IDs separate across organizations.';

export function createMcpServer(options: CovalMcpServerOptions = {}): McpServer {
  if (options.organizations && (options.apiKey || options.notebookGrant)) {
    throw new Error('Choose either a single credential or an organization directory');
  }
  const server = new McpServer(
    { name: 'Coval MCP', version: COVAL_MCP_SERVER_VERSION },
    options.organizations ? { instructions: MULTI_ORG_INSTRUCTIONS } : {},
  );

  server.resource('overview', 'coval://overview', async () => ({
    contents: [{ uri: 'coval://overview', mimeType: 'text/plain', text: overviewFor(options) }],
  }));

  const access = options.organizations ?? (options.apiKey
    ? new CovalApiClient(options.apiKey, undefined, options.notebookGrant)
    : undefined);
  if (access) {
    if (options.organizations) registerOrganizations(server, options.organizations, options.annotationProfile);
    registerTranscriptExports(server, access);
    registerAllTools(server, access, {
      annotationProfile: options.annotationProfile,
      inputProfile: options.inputProfile,
      includeSofia: options.includeSofia,
    });
  } else {
    server.registerTool(
      'ping',
      {
        ...readOnlyTool('Check server availability'),
        description: 'Test whether the Coval MCP server is available.',
        inputSchema: {},
      },
      async () => ({
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ status: 'ok', version: COVAL_MCP_SERVER_VERSION }),
          },
        ],
      })
    );
  }

  return server;
}
