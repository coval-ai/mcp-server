import { registerCovalTool, type Access } from '../organizations.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  CreateScheduledRunInputSchema,
  GetScheduledRunInputSchema,
  LegacyListRunTemplatesInputSchema,
  LegacyListScheduledRunsInputSchema,
  ListRunTemplatesInputSchema,
  ListScheduledRunsInputSchema,
  UpdateScheduledRunInputSchema,
  type CreateScheduledRunInput,
  type GetScheduledRunInput,
  type LegacyListRunTemplatesInput,
  type LegacyListScheduledRunsInput,
  type ListRunTemplatesInput,
  type ListScheduledRunsInput,
  type UpdateScheduledRunInput,
} from '../schemas/index.js';
import { handleApiError } from '../utils/errors.js';
import { createSuccessResponse } from '../utils/response.js';
import {
  createTool,
  readOnlyTool,
  updateTool,
  type ToolAnnotationProfile,
  type ToolInputProfile,
} from './annotations.js';

export function registerSchedulingTools(
  server: McpServer,
  access: Access,
  {
    annotationProfile = 'standard',
    inputProfile = 'legacy',
  }: {
    annotationProfile?: ToolAnnotationProfile;
    inputProfile?: ToolInputProfile;
  } = {},
) {
  registerCovalTool(server, access,
    'list_run_templates',
    {
      ...readOnlyTool('List run templates'),
      description:
        'List reusable evaluation configurations in the authorized organization. Returns a bounded page and a continuation token when more are available.',
      inputSchema:
        inputProfile === 'openai'
          ? ListRunTemplatesInputSchema
          : LegacyListRunTemplatesInputSchema,
    },
    async (client, params: ListRunTemplatesInput | LegacyListRunTemplatesInput) => {
      try {
        const result = await client.listRunTemplates(params);
        return createSuccessResponse(result);
      } catch (err) {
        return handleApiError(err);
      }
    },
  );

  registerCovalTool(server, access,
    'list_scheduled_runs',
    {
      ...readOnlyTool('List scheduled runs'),
      description:
        'List recurring evaluation schedules. Results can be filtered by enabled state or run template and are returned as a bounded page.',
      inputSchema:
        inputProfile === 'openai'
          ? ListScheduledRunsInputSchema
          : LegacyListScheduledRunsInputSchema,
    },
    async (client, params: ListScheduledRunsInput | LegacyListScheduledRunsInput) => {
      try {
        const result = await client.listScheduledRuns(params);
        return createSuccessResponse(result);
      } catch (err) {
        return handleApiError(err);
      }
    },
  );

  registerCovalTool(server, access,
    'get_scheduled_run',
    {
      ...readOnlyTool('Get scheduled run'),
      description:
        'Retrieve one recurring evaluation schedule plus a bounded page from the API history window. Continue with next_history_page_token; history_scope reports when older upstream history may exist beyond that window.',
      inputSchema: GetScheduledRunInputSchema,
    },
    async (client, params: GetScheduledRunInput) => {
      try {
        const historySize = params.history_size ?? 20;
        const [scheduledRunResult, historyResult] = await Promise.all([
          client.getScheduledRun(params.scheduled_run_id),
          client.listScheduledRunHistory(params.scheduled_run_id, {
            page_size: historySize,
            page_token: params.history_page_token,
          }),
        ]);
        const nextHistoryPageToken = historyResult.next_page_token;
        return createSuccessResponse({
          scheduled_run: scheduledRunResult.scheduled_run,
          runs: historyResult.runs,
          next_history_page_token: nextHistoryPageToken,
          history_scope: {
            returned: historyResult.runs.length,
            available_in_api_window: historyResult.available_in_api_window,
            has_more: nextHistoryPageToken
              ? true
              : historyResult.upstream_capped
                ? null
                : false,
            upstream_capped: historyResult.upstream_capped,
          },
          ...(historyResult.upstream_capped
            ? {
                note:
                  'The API history window is capped at 500 recent runs, so older history may exist after this window is exhausted.',
              }
            : {}),
        });
      } catch (err) {
        return handleApiError(err);
      }
    },
  );

  registerCovalTool(server, access,
    'create_scheduled_run',
    {
      ...createTool('Create scheduled run', {
        annotationProfile,
        irreversible: true,
        openWorldHint: true,
      }),
      description:
        'Create a recurring evaluation schedule from a run template. New schedules remain disabled unless enabled is explicitly true; enabling can trigger future external evaluation activity and costs.',
      inputSchema: CreateScheduledRunInputSchema,
    },
    async (client, params: CreateScheduledRunInput) => {
      try {
        const result = await client.createScheduledRun({
          ...params,
          enabled: params.enabled ?? false,
        });
        return createSuccessResponse(result);
      } catch (err) {
        return handleApiError(err);
      }
    },
  );

  registerCovalTool(server, access,
    'update_scheduled_run',
    {
      ...updateTool('Update scheduled run', { openWorldHint: true }),
      description:
        'Update selected fields on one recurring evaluation schedule. Enabling or changing timing can trigger future external evaluation activity and costs.',
      inputSchema: UpdateScheduledRunInputSchema,
    },
    async (client, params: UpdateScheduledRunInput) => {
      try {
        const { scheduled_run_id: scheduledRunId, ...updates } = params;
        const result = await client.updateScheduledRun(scheduledRunId, updates);
        return createSuccessResponse(result);
      } catch (err) {
        return handleApiError(err);
      }
    },
  );
}
