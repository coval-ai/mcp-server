import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { registerCovalTool, type Access } from '../organizations.js';
import { handleApiError } from '../utils/errors.js';
import { createErrorResponse, createSuccessResponse } from '../utils/response.js';
import { readOnlyTool } from './annotations.js';

const workspace = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,26}$/),
  display_name: z.string().min(1),
  workspace_type: z.enum(['DEFAULT', 'CUSTOM']),
});
const directory = z.object({
  workspaces: z.array(workspace.extend({ status: z.enum(['ACTIVE', 'ARCHIVED', 'DELETED']) })),
});
const resultSchema = z.object({
  organization: z.string().optional(),
  workspaces: z.array(workspace),
  total: z.number().int().nonnegative(),
  next_offset: z.number().int().nonnegative().nullable(),
});

// Links are selectors only. Never fetch a supplied URL or let it choose a credential.
function parseLink(query: string) {
  const match = /^https:\/\/app\.coval\.dev\/([a-zA-Z0-9_-]+)\/workspace\/([a-zA-Z0-9_-]{1,26})(?=[/?#]|$)/.exec(query);
  if (!match || /[\s\\]/.test(query)) return;
  const path = new URL(query).pathname;
  if (path !== query.slice('https://app.coval.dev'.length).split(/[?#]/, 1)[0]) return;
  return { slug: match[1], id: match[2] };
}

function compareWorkspace(a: z.infer<typeof workspace>, b: z.infer<typeof workspace>) {
  // Keep pagination independent of the operating system locale and API response order.
  const left = a.display_name.toLowerCase();
  const right = b.display_name.toLowerCase();
  if (left !== right) return left < right ? -1 : 1;
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

export function registerWorkspaceTools(server: McpServer, access: Access) {
  registerCovalTool(server, access, 'list_workspaces', {
    ...readOnlyTool('List workspaces'),
    description: 'Find active, accessible workspaces in the selected organization. Use the returned id as workspace_id on supported tools. Ask before choosing between matches. Never substitute Default for a missing workspace.',
    inputSchema: z.object({
      query: z.string().trim().min(1).max(2048).optional().describe(
        'Part of a workspace name, an exact ID or a link like https://app.coval.dev/<org>/workspace/<id>.',
      ),
      offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }).strict(),
    outputSchema: resultSchema,
  }, async (client, { query, offset = 0, limit = 50 }, organization) => {
    try {
      const link = query ? parseLink(query) : undefined;
      if (query && !link && /^(?:https?:|\/\/)|:\/\/|app\.coval\.dev\//i.test(query)) {
        return createErrorResponse('INVALID_ARGUMENT', 'Use a Coval workspace link or search by workspace name.');
      }
      if (link && 'resolve' in access) {
        const target = (await access.list()).find(item => item.id === organization);
        if (target?.slug !== link.slug) {
          return createErrorResponse('INVALID_ARGUMENT', 'Check the organization in the workspace link against list_organizations.');
        }
      }
      const response = directory.parse(await client.listWorkspaces());
      const search = query?.toLowerCase();
      const matches = response.workspaces
        .filter(item => item.status === 'ACTIVE')
        .filter(item => link ? item.id === link.id :
          !search || item.id === query || item.display_name.toLowerCase().includes(search))
        .sort(compareWorkspace);
      const result = {
        ...(organization ? { organization } : {}),
        workspaces: matches.slice(offset, offset + limit).map(({ id, display_name, workspace_type }) =>
          ({ id, display_name, workspace_type })),
        total: matches.length,
        next_offset: offset + limit < matches.length ? offset + limit : null,
      };
      return { ...createSuccessResponse(result), structuredContent: result };
    } catch (err) {
      return handleApiError(err);
    }
  });
}
