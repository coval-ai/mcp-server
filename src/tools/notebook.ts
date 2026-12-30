import { registerCovalTool, type Access } from '../organizations.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ResourceIdSchema } from '../schemas/common.js';
import { createSuccessResponse } from '../utils/response.js';
import { handleApiError } from '../utils/errors.js';
import { createTool, type ToolAnnotationProfile } from './annotations.js';

export function registerNotebookTool(
  server: McpServer,
  access: Access,
  options: { annotationProfile?: ToolAnnotationProfile },
) {
  registerCovalTool(server, access,
    'generate_notebook',
    {
      ...createTool('Generate Sofia Notebook', options),
      description:
        'Ask Sofia to research a prompt and save one new private Coval notebook. Only use when the user asks to create a notebook. Returns its title, ID and link. Does not share or schedule it. Check Notebooks before retrying a timeout to avoid duplicates.',
      inputSchema: z.object({
        prompt: z.string().trim().min(1).max(4000).describe(
          'Standalone instructions for the notebook, including relevant resource IDs and time range. Omit secrets and conversation history.',
        ),
        workspace_id: ResourceIdSchema.max(26).describe(
          'The Coval workspace ID in which to research and save the notebook.',
        ),
      }).strict(),
    },
    async (client, { prompt, workspace_id }) => {
      try {
        return createSuccessResponse(await client.generateNotebook(prompt, workspace_id));
      } catch (error) {
        return handleApiError(error);
      }
    },
  );
}
