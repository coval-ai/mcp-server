import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { CovalApiClient } from './client.js';
import { createTool, readOnlyTool, type ToolAnnotationProfile } from './tools/annotations.js';
import { createErrorResponse, createSuccessResponse } from './utils/response.js';

export interface Organization {
  id: string;
  name: string;
  slug?: string;
  primary?: boolean;
}

export interface OrganizationDirectory {
  list(): Promise<Organization[]>;
  configure(): Promise<{ url: string; client_id: string; primary: string }>;
  resolve(id: string): Promise<CovalApiClient | undefined>;
}

export type Access = CovalApiClient | OrganizationDirectory;

export const organizationId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
  .describe('Exact organization ID returned by list_organizations. Ask the user if the target is ambiguous.');

export function registerOrganizations(server: McpServer, directory: OrganizationDirectory, annotationProfile?: ToolAnnotationProfile) {
  server.registerTool('configure_organizations', {
    ...createTool('Request organization selection', { annotationProfile }),
    description: 'Only when asked to change connected organizations, create a ten-minute link for the signed-in user. Show the link, client ID and primary organization to the user. They must review and save their selection in the browser. Never open or submit the form for them. Replaces any pending link.',
    inputSchema: z.object({}).strict(),
  }, async () => {
    try {
      return createSuccessResponse(await directory.configure());
    } catch {
      return createErrorResponse('UNAVAILABLE', 'Could not start organization selection.');
    }
  });
  server.registerTool('list_organizations', {
    ...readOnlyTool('List connected organizations'),
    description: 'Find organizations authorized for this connection by name, slug or ID. Use the returned id as organization on each tool call. Never guess between matches.',
    inputSchema: z.object({
      query: z.string().trim().min(1).max(128).optional(),
      offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }).strict(),
  }, async ({ query, offset = 0, limit = 50 }) => {
    try {
      const search = query?.toLowerCase();
      const matches = (await directory.list()).filter(({ id, name, slug }) =>
        !search || [id, name, slug].some(value => value?.toLowerCase().includes(search)),
      );
      const organizations = matches.slice(offset, offset + limit)
        .map(({ id, name, slug, primary }) => ({ id, name, slug, primary }));
      return createSuccessResponse({
        organizations, total: matches.length,
        next_offset: offset + limit < matches.length ? offset + limit : null,
      });
    } catch {
      return createErrorResponse('UNAVAILABLE', 'Could not list connected organizations. Try again.');
    }
  });
}

// Resolve once per invocation, including for handlers that make multiple API requests.
// The selector belongs to MCP and must never be included in API payloads.
export function registerCovalTool<T extends z.ZodObject>(
  server: McpServer,
  access: Access,
  name: string,
  config: { inputSchema: T; outputSchema?: z.ZodObject; title: string; description: string; annotations: ToolAnnotations },
  handler: (client: CovalApiClient, input: z.output<T>, organization?: string) => Promise<CallToolResult>,
) {
  const schema: z.ZodObject = config.inputSchema;
  if (!('resolve' in access)) {
    server.registerTool(name, { ...config, inputSchema: schema }, input => handler(access, input as z.output<T>));
    return;
  }
  const inputSchema = schema.safeExtend({ organization: organizationId });
  server.registerTool(name, { ...config, inputSchema }, async ({ organization, ...input }) => {
    const id = organizationId.parse(organization);
    let client;
    try {
      client = await access.resolve(id);
    } catch {
      return createErrorResponse('UNAVAILABLE', 'Could not verify organization access. Try again.');
    }
    if (!client) {
      return createErrorResponse('PERMISSION_DENIED', 'Organization unavailable. Check list_organizations.');
    }
    return handler(client, input as z.output<T>, id);
  });
}
