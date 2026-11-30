import { jest } from '@jest/globals';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CovalApiClient } from '../../src/client.js';
import {
  CreateTestSetInputSchema,
  LegacyCreateTestSetInputSchema,
} from '../../src/schemas/index.js';
import { registerTestSetTools } from '../../src/tools/test-sets.js';

type ToolHandler = (params: Record<string, unknown>) => Promise<CallToolResult>;

function registerCreateTestSetTool() {
  let handler: ToolHandler | undefined;
  const server = {
    registerTool: (name: string, _config: unknown, toolHandler: ToolHandler) => {
      if (name === 'create_test_set') handler = toolHandler;
    },
  } as unknown as McpServer;
  const createTestSet = jest.fn(async () => ({ test_set: {} }));
  const client = { createTestSet } as unknown as CovalApiClient;

  registerTestSetTools(server, client, { inputProfile: 'openai' });
  if (!handler) throw new Error('create_test_set was not registered');
  return { handler, createTestSet };
}

describe('create_test_set prompt', () => {
  it('passes the shared test set prompt through to the API', async () => {
    const { handler, createTestSet } = registerCreateTestSetTool();
    const params = CreateTestSetInputSchema.parse({
      display_name: 'Billing scenarios',
      prompt: '  You are calling about a billing question.  ',
    });

    const result = await handler(params);

    expect(result.isError).toBeUndefined();
    expect(createTestSet).toHaveBeenCalledWith({
      display_name: 'Billing scenarios',
      prompt: 'You are calling about a billing question.',
    });
  });

  it('rejects a blank prompt on the OpenAI profile and accepts it on legacy', () => {
    expect(
      CreateTestSetInputSchema.safeParse({ display_name: 'Set', prompt: '   ' }).success,
    ).toBe(false);
    expect(
      LegacyCreateTestSetInputSchema.parse({ display_name: 'Set', prompt: '' }).prompt,
    ).toBe('');
  });
});
