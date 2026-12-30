import type { SofiaDelegationTokenResponse } from './client.js';
import { CovalApiError } from './client.js';

const DEFAULT_API_BASE_URL = 'https://api.coval.dev/v1';

interface ManagedKeyResponse {
  api_key: string;
  organization_id: string;
}

export class ManagedApiKeyError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ManagedApiKeyError';
  }
}

export class ManagedApiKeyProvider {
  constructor(
    private readonly internalApiKey: string,
    private readonly apiBaseUrl = process.env.COVAL_API_BASE_URL || DEFAULT_API_BASE_URL,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.internalApiKey.trim());
  }

  async getApiKey(clerkOrganizationId: string, clerkUserId: string): Promise<string> {
    return this.fetchApiKey(clerkOrganizationId, clerkUserId);
  }

  async notebookGrant(
    clerkOrganizationId: string,
    clerkUserId: string,
    workspaceId: string,
  ): Promise<SofiaDelegationTokenResponse> {
    const response = await fetch(`${this.apiBaseUrl.replace(/\/$/, '')}/internal/mcp/api-key`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Coval-Internal-Api-Key': this.internalApiKey,
      },
      body: JSON.stringify({
        clerk_organization_id: clerkOrganizationId,
        user_id: clerkUserId,
        purpose: 'generate_notebook',
        workspace_id: workspaceId,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new CovalApiError(response.status === 403 ? 'PERMISSION_DENIED' : 'COVI_UNAVAILABLE',
        'Notebook authorization failed', undefined, response.status);
    }
    return await response.json() as SofiaDelegationTokenResponse;
  }

  private async fetchApiKey(
    clerkOrganizationId: string,
    clerkUserId: string,
  ): Promise<string> {
    const response = await fetch(`${this.apiBaseUrl.replace(/\/$/, '')}/internal/mcp/api-key`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Coval-Internal-Api-Key': this.internalApiKey,
      },
      body: JSON.stringify({
        clerk_organization_id: clerkOrganizationId,
        user_id: clerkUserId,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => ({}))) as Partial<ManagedKeyResponse> & {
      error?: string;
    };
    if (!response.ok || typeof payload.api_key !== 'string' || !payload.api_key) {
      throw new ManagedApiKeyError(
        response.status === 404
          ? 'The selected Coval organization or user is not available'
          : 'Unable to establish a Coval MCP session',
        response.status === 404 ? 404 : 502,
      );
    }

    return payload.api_key;
  }
}
