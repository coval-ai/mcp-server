import { CovalApiClient } from "../../src/client.js";
import { jest } from "@jest/globals";

const originalSofiaDelegationOrigin = process.env.SOFIA_DELEGATION_ORIGIN;

describe("CovalApiClient.consultSofia", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    restoreEnvironmentVariable('SOFIA_DELEGATION_ORIGIN', originalSofiaDelegationOrigin);
  });

  it("exchanges the API key for a delegation token and never forwards that key to Sofia", async () => {
    const fetchMock = jest
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            delegation_token: "v1.signed.token",
            delegation_url: "https://sofia.example.com/v1/external/delegations",
            expires_at: 1234,
            mode: "read_only",
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            contract_version: "1",
            request_id: "request-123",
            mode: "read_only",
            summary: "Inspect run run_123 first.",
            evidence: [{ name: "list_recent_runs", status: "succeeded" }],
            proposed_actions: [],
          }),
          { status: 200 },
        ),
      );

    const client = new CovalApiClient(
      "customer-api-key",
      "https://api.example.com/v1",
    );
    const result = await client.consultSofia({
      prompt: "What should I inspect?",
    });

    expect(result).toEqual({
      contractVersion: "1",
      requestId: "request-123",
      mode: "read_only",
      summary: "Inspect run run_123 first.",
      evidence: [{ name: "list_recent_runs", status: "succeeded" }],
      proposedActions: [],
    });
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.example.com/v1/sofia/delegation-token",
    );
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      headers: expect.objectContaining({ "x-api-key": "customer-api-key" }),
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      client_id: 'coval-mcp',
    });
    expect(fetchMock.mock.calls[0][1]?.signal).toBeDefined();
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://sofia.example.com/v1/external/delegations",
    );
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      headers: expect.objectContaining({
        Authorization: "Bearer v1.signed.token",
      }),
    });
    expect(fetchMock.mock.calls[1][1]?.headers).not.toHaveProperty("X-API-Key");
    expect(fetchMock.mock.calls[1][1]?.headers?.Authorization).not.toContain("customer-api-key");
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      prompt: 'What should I inspect?',
      transcript_exports: 'mcp-resource-v1',
    });
    expect(String(fetchMock.mock.calls[0][1]?.body)).not.toContain('session_id');
    expect(String(fetchMock.mock.calls[1][1]?.body)).not.toContain('conversation');
    expect(fetchMock.mock.calls[1][1]?.signal).toBeDefined();
  });

  it('preserves explicitly provided Sofia history for legacy clients', async () => {
    const fetchMock = mockSuccessfulConsultation(
      'https://sofia.example.com/v1/external/delegations',
    );
    const client = new CovalApiClient(
      'customer-api-key',
      'https://api.example.com/v1',
    );

    await client.consultSofia({
      prompt: 'Continue the prior analysis.',
      conversation: [{ role: 'assistant', content: 'Prior answer.' }],
      sessionId: 'legacy-session',
    });

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      client_id: 'coval-mcp',
      session_id: 'legacy-session',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      prompt: 'Continue the prior analysis.',
      conversation: [{ role: 'assistant', content: 'Prior answer.' }],
      transcript_exports: 'mcp-resource-v1',
    });
  });

  it('propagates a canonical delegation-token 404 instead of retrying a legacy route', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

    await expect(client.consultSofia({ prompt: 'Inspect the latest run.' })).rejects.toMatchObject({
      status: 404,
    });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.example.com/v1/sofia/delegation-token',
    ]);
  });

  it.each([400, 401, 403, 404, 500])(
    'makes exactly one delegation-token request when the canonical route returns %i',
    async (status) => {
      const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 'CANONICAL_ROUTE_ERROR', message: 'Canonical route failed' } }),
          { status },
        ),
      );
      const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

      await expect(client.consultSofia({ prompt: 'Inspect the latest run.' })).rejects.toMatchObject({
        code: 'CANONICAL_ROUTE_ERROR',
        status,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe(
        'https://api.example.com/v1/sofia/delegation-token',
      );
    },
  );

  it("rejects a delegation URL outside the expected Sofia origin before sending the bearer", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          delegation_token: "v1.signed.token",
          delegation_url: "https://attacker.example.com/v1/external/delegations",
          expires_at: 1234,
          mode: "read_only",
        }),
        { status: 200 },
      ),
    );
    const client = new CovalApiClient("customer-api-key", "https://api.example.com/v1");

    await expect(client.consultSofia({ prompt: "What should I inspect?" })).rejects.toMatchObject({
      code: "INVALID_DELEGATION",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('accepts the dedicated staging Sofia origin for a staging API base path', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            delegation_token: 'signed.jwt.token',
            delegation_url: 'https://sofia-staging.coval.dev/v1/external/delegations',
            expires_at: 1234,
            mode: 'read_only',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            contract_version: '1',
            request_id: 'request-staging',
            mode: 'read_only',
            summary: 'Staging consultation.',
            evidence: [],
            proposed_actions: [],
          }),
          { status: 200 },
        ),
      );
    const client = new CovalApiClient('staging-key', 'https://api.coval.dev/v1-staging');

    await client.consultSofia({ prompt: 'Inspect staging.' });

    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://sofia-staging.coval.dev/v1/external/delegations',
    );
  });

  it('bounds the delegation-token exchange', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockRejectedValueOnce(new DOMException('timed out', 'AbortError'));
    const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

    await expect(client.consultSofia({ prompt: 'Inspect the latest run.' })).rejects.toMatchObject({
      code: 'COVI_UNAVAILABLE',
      message: 'Sofia delegation was unavailable',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('honours SOFIA_DELEGATION_ORIGIN when it is set', async () => {
    process.env.SOFIA_DELEGATION_ORIGIN = 'https://sofia-primary.example.com';
    const fetchMock = mockSuccessfulConsultation('https://sofia-primary.example.com/v1/external/delegations');
    const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

    await client.consultSofia({ prompt: 'Inspect the latest run.' });

    expect(fetchMock.mock.calls[1][0]).toBe('https://sofia-primary.example.com/v1/external/delegations');
  });

  it('ignores the retired COVI_DELEGATION_ORIGIN and derives the origin from the API host', async () => {
    delete process.env.SOFIA_DELEGATION_ORIGIN;
    process.env.COVI_DELEGATION_ORIGIN = 'https://sofia-legacy.example.com';
    const fetchMock = mockSuccessfulConsultation('https://sofia.example.com/v1/external/delegations');
    const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

    await client.consultSofia({ prompt: 'Inspect the latest run.' });

    expect(fetchMock.mock.calls[1][0]).toBe('https://sofia.example.com/v1/external/delegations');
  });

  it('uses the typed unavailable error for a null non-OK consultation payload', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(delegationTokenResponse('https://sofia.example.com/v1/external/delegations'))
      .mockResolvedValueOnce(new Response('null', { status: 503 }));
    const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

    await expect(client.consultSofia({ prompt: 'Inspect the latest run.' })).rejects.toMatchObject({
      code: 'COVI_UNAVAILABLE',
      message: 'Sofia consultation failed',
      status: 503,
    });
  });

  it('retains the compatibility unavailable code when the Sofia request fails locally', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(delegationTokenResponse('https://sofia.example.com/v1/external/delegations'))
      .mockRejectedValueOnce(new DOMException('timed out', 'AbortError'));
    const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

    await expect(client.consultSofia({ prompt: 'Inspect the latest run.' })).rejects.toMatchObject({
      code: 'COVI_UNAVAILABLE',
      message: 'Sofia consultation timed out or was unavailable',
    });
  });

  it('preserves a structured legacy Sofia consultation error from the backend', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(delegationTokenResponse('https://sofia.example.com/v1/external/delegations'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 'COVI_UNAVAILABLE', message: 'Legacy backend error' } }),
          { status: 503 },
        ),
      );
    const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

    await expect(client.consultSofia({ prompt: 'Inspect the latest run.' })).rejects.toMatchObject({
      code: 'COVI_UNAVAILABLE',
      message: 'Legacy backend error',
      status: 503,
    });
  });

  it('preserves a structured non-OK consultation error', async () => {
    const details = [{ field: 'prompt', description: 'Prompt is required.' }];
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(delegationTokenResponse('https://sofia.example.com/v1/external/delegations'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 'INVALID_PROMPT', message: 'Invalid prompt', details } }),
          { status: 400 },
        ),
      );
    const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

    await expect(client.consultSofia({ prompt: '' })).rejects.toMatchObject({
      code: 'INVALID_PROMPT',
      message: 'Invalid prompt',
      details,
      status: 400,
    });
  });

  it('rejects null consultation payloads with the typed response error', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            delegation_token: 'signed.jwt.token',
            delegation_url: 'https://sofia.example.com/v1/external/delegations',
            expires_at: 1234,
            mode: 'read_only',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response('null', { status: 200 }));
    const client = new CovalApiClient('customer-api-key', 'https://api.example.com/v1');

    await expect(client.consultSofia({ prompt: 'Inspect the latest run.' })).rejects.toMatchObject({
      code: 'INVALID_COVI_RESPONSE',
    });
  });
});

function delegationTokenResponse(delegationUrl: string): Response {
  return new Response(
    JSON.stringify({
      delegation_token: 'signed.jwt.token',
      delegation_url: delegationUrl,
      expires_at: 1234,
      mode: 'read_only',
    }),
    { status: 200 },
  );
}

function mockSuccessfulConsultation(delegationUrl: string) {
  return jest
    .spyOn(global, 'fetch')
    .mockResolvedValueOnce(delegationTokenResponse(delegationUrl))
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          contract_version: '1',
          request_id: 'request-123',
          mode: 'read_only',
          summary: 'Inspect run run_123 first.',
          evidence: [],
          proposed_actions: [],
        }),
        { status: 200 },
      ),
    );
}

function restoreEnvironmentVariable(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

describe('generateNotebook', () => {
  const grant = {
    mode: 'generate_notebook',
    delegation_token: 'one-operation',
    delegation_url: 'https://sofia.coval.dev/v1/external/delegations',
  };
  const saved = {
    title: 'Failures',
    notebook_id: 'n1',
    url: 'https://app.coval.dev/example/workspace/ws/home/notebooks/new?notebook=n1',
  };
  const client = new CovalApiClient('example-key', 'https://api.coval.dev/v1');

  afterEach(() => { jest.restoreAllMocks(); });

  it('exchanges workspace authority, sends only the prompt and returns only the receipt', async () => {
    const send = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(Response.json({ ...saved, chat: ['private'] }));
    await expect(client.generateNotebook('Review failures', 'ws')).resolves.toEqual(saved);
    expect(send.mock.calls[0]).toEqual(['https://api.coval.dev/v1/sofia/delegation-token', expect.objectContaining({
      headers: expect.objectContaining({ 'x-api-key': 'example-key', 'x-coval-workspace-id': 'ws' }),
      body: JSON.stringify({ client_id: 'coval-mcp', mode: 'generate_notebook' }),
    })]);
    expect(send.mock.calls[1]).toEqual([grant.delegation_url, expect.objectContaining({
      headers: { Authorization: 'Bearer one-operation', 'Content-Type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({ prompt: 'Review failures' }),
    })]);
  });

  it.each([{ mode: 'read_only' }, { delegation_url: 'https://other.example/v1/external/delegations' }])(
    'rejects an incompatible grant before sending the prompt', async (change) => {
      const send = jest.spyOn(global, 'fetch').mockResolvedValueOnce(Response.json({ ...grant, ...change }));
      await expect(client.generateNotebook('Review failures', 'ws')).rejects.toMatchObject({ code: 'INVALID_DELEGATION' });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects mismatched receipts without retrying creation', async () => {
    const send = jest.spyOn(global, 'fetch').mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(Response.json({ ...saved, notebook_id: 'other' }));
    await expect(client.generateNotebook('Review failures', 'ws')).rejects.toMatchObject({ code: 'NOTEBOOK_UNCONFIRMED' });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
