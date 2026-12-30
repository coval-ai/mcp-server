import { registerCovalTool, type Access } from '../organizations.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ListPersonasInputSchema,
  LegacyListPersonasInputSchema,
  GetPersonaInputSchema,
  type ListPersonasInput,
  type LegacyListPersonasInput,
} from '../schemas/index.js';
import { createSuccessResponse } from '../utils/response.js';
import { handleApiError } from '../utils/errors.js';
import { readOnlyTool, type ToolInputProfile } from './annotations.js';

export function registerPersonaTools(
  server: McpServer,
  access: Access,
  {
    inputProfile = 'legacy',
  }: {
    inputProfile?: ToolInputProfile;
  } = {},
) {
  registerCovalTool(server, access,
    'list_personas',
    {
      ...readOnlyTool('List personas'),
      description:
        'List personas (simulated users). Each has voice_name, language_code, background_sound, and a behavior prompt.',
      inputSchema:
        inputProfile === 'openai'
          ? ListPersonasInputSchema
          : LegacyListPersonasInputSchema,
    },
    async (client, params: ListPersonasInput | LegacyListPersonasInput) => {
      try {
        const result = await client.listPersonas(params);
        return createSuccessResponse(result);
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  registerCovalTool(server, access,
    'get_persona',
    {
      ...readOnlyTool('Get persona'),
      description:
        'Get persona details: voice_name, language_code (BCP-47), background_sound, persona_prompt (behavior), wait_seconds, conversation_initiation (speak_first/wait_for_user).',
      inputSchema: GetPersonaInputSchema,
    },
    async (client, params) => {
      try {
        const result = await client.getPersona(params.persona_id);
        return createSuccessResponse(result);
      } catch (err) {
        return handleApiError(err);
      }
    }
  );
}
