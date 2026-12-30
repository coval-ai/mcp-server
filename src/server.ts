import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CovalApiClient } from './client.js';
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
  includeSofia?: boolean;
  notebookGrant?: ConstructorParameters<typeof CovalApiClient>[2];
}

function overviewFor(options: CovalMcpServerOptions): string {
  if (!options.apiKey) {
    return `${COVAL_OVERVIEW}\n\nAuthenticate to access Coval organization tools.`;
  }
  if (options.includeSofia === false) {
    return `${COVAL_OVERVIEW}\n\nUse direct tools for deterministic Coval operations.`;
  }
  return `${COVAL_OVERVIEW}\n\nUse direct tools for deterministic operations. Use consult_sofia when the task benefits from\nCoval product knowledge, voice-agent evaluation expertise, or synthesis across resources.`;
}

export function createMcpServer(options: CovalMcpServerOptions = {}): McpServer {
  const server = new McpServer({ name: 'Coval MCP', version: COVAL_MCP_SERVER_VERSION });

  server.resource('overview', 'coval://overview', async () => ({
    contents: [{ uri: 'coval://overview', mimeType: 'text/plain', text: overviewFor(options) }],
  }));

  if (options.apiKey) {
    const client = new CovalApiClient(options.apiKey, undefined, options.notebookGrant);
    registerTranscriptExports(server, client);
    registerAllTools(server, client, {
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
