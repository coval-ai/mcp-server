import {
  TranscriptExportError,
  prepareTranscriptExport,
  readTranscriptExport,
  type TranscriptApi,
} from './transcript-exports.js';
const DEFAULT_BASE_URL = 'https://api.coval.dev/v1';
const DEFAULT_API_TIMEOUT_MS = 30_000;
const SOFIA_DELEGATION_TIMEOUT_MS = 240_000;
const SOFIA_TOKEN_EXCHANGE_TIMEOUT_MS = 15_000;

export interface PaginationParams {
  page_size?: number;
  page_token?: string;
  order_by?: string;
  filter?: string;
}

export interface ReportPaginationParams {
  page_size?: number;
  page_token?: string;
}

export interface ScheduledRunPaginationParams extends ReportPaginationParams {
  enabled?: boolean;
  template_id?: string;
}

export interface ScheduledRunHistoryPaginationParams {
  page_size?: number;
  page_token?: string;
}

export interface ApiError {
  code: string;
  message: string;
  details?: Array<{ field?: string; description: string }>;
}

export interface SofiaConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface SofiaConsultation {
  contractVersion: string;
  requestId: string;
  mode: 'read_only';
  summary: string;
  evidence: Array<{ name: string; status: string }>;
  proposedActions: never[];
  exportRequests?: TranscriptExportRequest[];
}

export interface TranscriptExportRequest {
  kind: 'run_transcripts';
  run_id: string;
  scope: 'default_workspace';
  state: 'requested';
}

interface SofiaConsultationResponse {
  contract_version: string;
  request_id: string;
  mode: 'read_only';
  summary: string;
  evidence: Array<{ name: string; status: string }>;
  proposed_actions: never[];
  exports?: TranscriptExportRequest[];
}

export interface SofiaDelegationTokenResponse {
  delegation_token: string;
  delegation_url: string;
  expires_at: number;
  mode: 'read_only' | 'generate_notebook';
}

export class CovalApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: Array<{ field?: string; description: string }>,
    public readonly status?: number
  ) {
    super(message);
    this.name = 'CovalApiError';
  }
}

export class CovalApiClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(
    apiKey: string,
    baseUrl?: string,
    private readonly notebookGrant?: (workspaceId: string) => Promise<SofiaDelegationTokenResponse>,
    private readonly organization?: string,
  ) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl || process.env.COVAL_API_BASE_URL || DEFAULT_BASE_URL;
  }

  private transcriptApi(): TranscriptApi {
    return {
      getRun: (runId, signal) => this.request('GET', `/runs/${encodeURIComponent(runId)}`, undefined, undefined, signal),
      list: (runId, pageToken, signal) => this.request('GET', '/conversations/simulated', undefined, {
        filter: `run_id=${JSON.stringify(runId)}`, page_size: 50, page_token: pageToken || undefined,
      }, signal),
      get: (callId, signal) => this.request('GET', `/conversations/simulated/${encodeURIComponent(callId)}`, undefined, undefined, signal),
    };
  }

  async prepareRunTranscriptExport(runId: string) {
    const result = await prepareTranscriptExport(this.transcriptApi(), runId);
    if (!this.organization) return result;
    const uri = result.uri.replace('coval://run-transcripts/', `coval://run-transcripts/${this.organization}/`);
    if (uri.length > 60_000) throw new TranscriptExportError('Transcript export manifest is too large');
    return { ...result, uri };
  }

  async readRunTranscriptExport(uri: string) {
    if (this.organization) {
      const prefix = `coval://run-transcripts/${this.organization}/`;
      if (!uri.startsWith(prefix)) throw new TranscriptExportError('Transcript organization does not match');
      uri = 'coval://run-transcripts/' + uri.slice(prefix.length);
    }
    return readTranscriptExport(this.transcriptApi(), uri);
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    params?: Record<string, string | number | boolean | undefined>,
    signal?: AbortSignal,
    workspaceId?: string,
  ): Promise<T> {
    const url = new URL(this.baseUrl + path);

    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      });
    }

    const requestSignal = signal ?? AbortSignal.timeout(DEFAULT_API_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method,
        headers: {
          'x-api-key': this.apiKey,
          'Content-Type': 'application/json',
          ...(workspaceId === undefined ? {} : { 'x-coval-workspace-id': workspaceId }),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: requestSignal,
      });
    } catch (error) {
      if (signal === undefined && requestSignal.aborted) {
        throw createApiRequestTimeoutError();
      }
      throw error;
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      if (signal === undefined && requestSignal.aborted) {
        throw createApiRequestTimeoutError();
      }
      if (response.ok) throw error;
      data = {};
    }

    if (!response.ok) {
      const error =
        typeof data === 'object' && data !== null
          ? (data as { error?: ApiError }).error
          : undefined;
      throw new CovalApiError(
        error?.code || 'UNKNOWN_ERROR',
        error?.message || 'Request failed',
        error?.details,
        response.status
      );
    }

    return data as T;
  }

  async listWorkspaces() {
    return this.request<unknown>('GET', '/workspaces');
  }

  // Runs
  async listRuns(params?: PaginationParams, workspaceId?: string) {
    return this.request<{ runs: unknown[]; next_page_token?: string }>(
      'GET',
      '/runs',
      undefined,
      params as Record<string, string | number | boolean | undefined>,
      undefined,
      workspaceId,
    );
  }

  async getRun(runId: string, workspaceId?: string) {
    return this.request<{ run: unknown }>(
      'GET', `/runs/${runId}`, undefined, undefined, undefined, workspaceId,
    );
  }

  async createRun(data: {
    agent_id: string;
    persona_id: string;
    test_set_id: string;
    metric_ids?: string[];
    options?: { iteration_count?: number; concurrency?: number };
    metadata?: Record<string, unknown>;
  }) {
    return this.request<{ run: unknown }>('POST', '/runs', data);
  }

  async deleteRun(runId: string) {
    return this.request<Record<string, never>>('DELETE', `/runs/${runId}`);
  }

  // Agents
  async listAgents(params?: PaginationParams) {
    return this.request<{ agents: unknown[]; next_page_token?: string }>(
      'GET',
      '/agents',
      undefined,
      params as Record<string, string | number | boolean | undefined>
    );
  }

  async getAgent(agentId: string) {
    return this.request<{ agent: unknown }>('GET', `/agents/${agentId}`);
  }

  async createAgent(data: {
    display_name: string;
    model_type: string;
    phone_number?: string;
    endpoint?: string;
    prompt?: string;
    metadata?: Record<string, unknown>;
  }) {
    return this.request<{ agent: unknown }>('POST', '/agents', data);
  }

  async updateAgent(
    agentId: string,
    data: {
      display_name?: string;
      phone_number?: string;
      endpoint?: string;
      prompt?: string;
      metadata?: Record<string, unknown>;
    }
  ) {
    return this.request<{ agent: unknown }>('PATCH', `/agents/${agentId}`, data);
  }

  // Test Sets
  async listTestSets(params?: PaginationParams) {
    return this.request<{ test_sets: unknown[]; next_page_token?: string }>(
      'GET',
      '/test-sets',
      undefined,
      params as Record<string, string | number | boolean | undefined>
    );
  }

  async getTestSet(testSetId: string) {
    return this.request<{ test_set: unknown }>('GET', `/test-sets/${testSetId}`);
  }

  async createTestSet(data: {
    display_name: string;
    slug?: string;
    description?: string;
    prompt?: string;
    test_set_type?: string;
    test_set_metadata?: Record<string, unknown>;
    parameters?: Record<string, unknown>;
  }) {
    return this.request<{ test_set: unknown }>('POST', '/test-sets', data);
  }

  // Metrics
  async listMetrics(params?: PaginationParams & { include_builtin?: boolean }) {
    return this.request<{ metrics: unknown[]; next_page_token?: string }>(
      'GET',
      '/metrics',
      undefined,
      params as Record<string, string | number | boolean | undefined>
    );
  }

  async getMetric(metricId: string) {
    return this.request<{ metric: unknown }>('GET', `/metrics/${metricId}`);
  }

  // Python metric drafts
  async createPythonMetricDraft(data: {
    target_metric_id?: string | null;
    target_version_id?: string | null;
    display_name: string;
    description?: string;
    source: string;
    output_type: 'number' | 'boolean';
    unit?: string | null;
    requirements?: {
      audio?: boolean;
      traces?: boolean;
      frame_tables?: string[];
    };
  }) {
    return this.request<{ draft: unknown }>('POST', '/python-metric-drafts', data);
  }

  async getPythonMetricDraft(draftId: string) {
    return this.request<{ draft: unknown }>(
      'GET',
      `/python-metric-drafts/${encodeURIComponent(draftId)}`,
    );
  }

  async createPythonMetricPreview(
    draftId: string,
    data: { simulation_output_ids: string[] },
  ) {
    return this.request<{ previews: unknown[] }>(
      'POST',
      `/python-metric-drafts/${encodeURIComponent(draftId)}/previews`,
      data,
    );
  }

  async getPythonMetricPreview(draftId: string, previewId: string) {
    return this.request<{ previews: unknown[] }>(
      'GET',
      `/python-metric-drafts/${encodeURIComponent(draftId)}/previews/${encodeURIComponent(previewId)}`,
    );
  }

  async cancelPythonMetricPreview(draftId: string, previewId: string) {
    return this.request<{ previews: unknown[] }>(
      'POST',
      `/python-metric-drafts/${encodeURIComponent(draftId)}/previews/${encodeURIComponent(previewId)}/cancel`,
    );
  }

  async publishPythonMetricDraft(
    draftId: string,
    data: { preview_ids: string[]; fingerprint: string },
  ) {
    return this.request<{ metric_id: string; version_id: string }>(
      'POST',
      `/python-metric-drafts/${encodeURIComponent(draftId)}/publish`,
      data,
    );
  }

  // Personas
  async listPersonas(params?: PaginationParams) {
    return this.request<{ personas: unknown[]; next_page_token?: string }>(
      'GET',
      '/personas',
      undefined,
      params as Record<string, string | number | boolean | undefined>
    );
  }

  async getPersona(personaId: string) {
    return this.request<{ persona: unknown }>('GET', `/personas/${personaId}`);
  }

  // Test Cases
  async listTestCases(params?: PaginationParams) {
    return this.request<{ test_cases: unknown[]; next_page_token?: string }>(
      'GET',
      '/test-cases',
      undefined,
      params as Record<string, string | number | boolean | undefined>
    );
  }

  async getTestCase(testCaseId: string) {
    return this.request<{ test_case: unknown }>('GET', `/test-cases/${testCaseId}`);
  }

  async createTestCase(data: {
    test_set_id: string;
    input_str: string;
    expected_behaviors?: string[];
    description?: string;
    input_type?: string;
    simulation_metadata_input?: Record<string, unknown>;
    metric_input?: Record<string, unknown>;
    user_notes?: string;
  }) {
    return this.request<{ test_case: unknown }>('POST', '/test-cases', data);
  }

  async updateTestCase(
    testCaseId: string,
    data: {
      input_str?: string;
      expected_behaviors?: string[];
      description?: string;
      input_type?: string;
      script_turns?: Array<string | Record<string, unknown>>;
      simulation_metadata_input?: Record<string, unknown>;
      metric_input?: Record<string, unknown>;
      user_notes?: string;
    }
  ) {
    return this.request<{ test_case: unknown }>('PATCH', `/test-cases/${testCaseId}`, data);
  }

  // Human Review
  async listReviewProjects(params: ReportPaginationParams, workspaceId?: string) {
    return this.request<unknown>('GET', '/review-projects', undefined, {
      page_size: params.page_size,
      page_token: params.page_token,
    }, undefined, workspaceId);
  }

  async getReviewProject(projectId: string, workspaceId?: string, signal?: AbortSignal) {
    return this.request<unknown>(
      'GET', `/review-projects/${encodeURIComponent(projectId)}`, undefined, undefined, signal, workspaceId,
    );
  }

  async getSimulatedReviewConversation(conversationId: string, workspaceId: string | undefined, signal: AbortSignal) {
    return this.request<unknown>(
      'GET', `/conversations/simulated/${encodeURIComponent(conversationId)}`, undefined, undefined, signal, workspaceId,
    );
  }

  async getUploadedReviewConversation(conversationId: string, workspaceId: string | undefined, signal: AbortSignal) {
    return this.request<unknown>(
      'GET', `/conversations/uploaded/${encodeURIComponent(conversationId)}`, undefined,
      { include_progress: false }, signal, workspaceId,
    );
  }

  async createReviewAnnotation(
    projectId: string,
    data: {
      simulation_output_id: string;
      metric_id: string;
      ground_truth_float_value?: number | null;
      ground_truth_string_value?: string | null;
      ground_truth_set_value?: string[] | null;
      ground_truth_json?: unknown;
      ground_truth_subvalues_by_timestamp?: unknown[] | null;
      reviewer_notes?: string;
    },
    workspaceId?: string,
  ) {
    return this.request<unknown>(
      'POST', '/review-annotations', data, { project_id: projectId }, undefined, workspaceId,
    );
  }

  async updateReviewAnnotation(
    projectId: string,
    annotationId: string,
    data: {
      ground_truth_float_value?: number | null;
      ground_truth_string_value?: string | null;
      ground_truth_set_value?: string[] | null;
      ground_truth_json?: unknown;
      ground_truth_subvalues_by_timestamp?: unknown[] | null;
      reviewer_notes?: string;
    },
    workspaceId?: string,
  ) {
    return this.request<unknown>(
      'PATCH', `/review-annotations/${encodeURIComponent(annotationId)}`, data,
      { project_id: projectId }, undefined, workspaceId,
    );
  }

  async completeReviewConversation(
    projectId: string,
    data: { simulation_output_id: string },
    workspaceId?: string,
  ) {
    return this.request<unknown>(
      'POST', `/review-projects/${encodeURIComponent(projectId)}/complete-conversation`, data,
      undefined, undefined, workspaceId,
    );
  }

  // Reports
  async listReports(params?: ReportPaginationParams) {
    const result = await this.request<{
      reports: unknown[];
      next_cursor?: string | null;
    }>('GET', '/reports', undefined, {
      limit: params?.page_size,
      cursor: params?.page_token,
    });
    return {
      reports: result.reports,
      next_page_token: result.next_cursor ?? undefined,
    };
  }

  async getReport(reportId: string) {
    return this.request<{ report: unknown }>('GET', `/reports/${reportId}`);
  }

  async listReportRows(
    reportId: string,
    params: ReportPaginationParams & { metric_ids?: string[] },
  ) {
    return this.request<{ rows: unknown[]; next_page_token?: string | null }>(
      'GET',
      `/reports/${reportId}/rows`,
      undefined,
      {
        limit: params.page_size,
        cursor: params.page_token,
        metric_ids: params.metric_ids?.join(','),
      },
    );
  }

  async createReport(data: {
    name: string;
    run_ids: string[];
    compare_by?: 'none' | 'run' | 'agent' | 'mutation' | 'persona' | 'test_case' | 'metadata';
    metadata_key?: string;
    view_mode?: 'rows' | 'grouped';
    permissions: 'PRIVATE';
  }) {
    return this.request<{ report: unknown }>('POST', '/reports', data);
  }

  // Run templates and scheduled runs
  async listRunTemplates(params?: ReportPaginationParams) {
    return this.request<{
      run_templates: unknown[];
      next_page_token?: string | null;
      total_count?: number;
    }>('GET', '/run-templates', undefined, {
      page_size: params?.page_size,
      page_token: params?.page_token,
    });
  }

  async listScheduledRuns(params?: ScheduledRunPaginationParams) {
    return this.request<{
      scheduled_runs: unknown[];
      next_page_token?: string | null;
      total_count?: number;
    }>('GET', '/scheduled-runs', undefined, {
      page_size: params?.page_size,
      page_token: params?.page_token,
      enabled: params?.enabled,
      template_id: params?.template_id,
    });
  }

  async getScheduledRun(scheduledRunId: string) {
    return this.request<{ scheduled_run: unknown }>(
      'GET',
      `/scheduled-runs/${scheduledRunId}`,
    );
  }

  async listScheduledRunHistory(
    scheduledRunId: string,
    params: ScheduledRunHistoryPaginationParams = {},
  ) {
    const result = await this.request<{ runs: unknown[] }>(
      'GET',
      `/scheduled-runs/${scheduledRunId}/runs`,
    );
    // The public API returns a compact, most-recent-first window capped at 500
    // entries and currently has no query pagination. Page that bounded window
    // locally and disclose when older upstream history may exist.
    const pageSize = params.page_size ?? 20;
    const parsedCursor = Number(params.page_token ?? '0');
    const cursor =
      Number.isSafeInteger(parsedCursor) && parsedCursor >= 0 ? parsedCursor : 0;
    const runs = result.runs.slice(cursor, cursor + pageSize);
    const nextCursor = cursor + runs.length;
    return {
      runs,
      next_page_token:
        nextCursor < result.runs.length ? String(nextCursor) : undefined,
      available_in_api_window: result.runs.length,
      upstream_capped: result.runs.length === 500,
    };
  }

  async createScheduledRun(data: {
    display_name: string;
    run_template_id: string;
    schedule_expression: string;
    schedule_timezone?: string;
    enabled: boolean;
  }) {
    return this.request<{ scheduled_run: unknown }>('POST', '/scheduled-runs', data);
  }

  async updateScheduledRun(
    scheduledRunId: string,
    data: {
      display_name?: string;
      run_template_id?: string;
      schedule_expression?: string;
      schedule_timezone?: string;
      enabled?: boolean;
    },
  ) {
    return this.request<{ scheduled_run: unknown }>(
      'PATCH',
      `/scheduled-runs/${scheduledRunId}`,
      data,
    );
  }

  /**
   * Ask the server-side Sofia runtime for a read-only, organization-grounded consultation.
   *
   * The customer API key authenticates only the short token exchange. The key is never sent to
   * Sofia; the returned token is audience-, org-, subject-, and time-bound and is used only for
   * this read-only consultation request. The existing `COVI_UNAVAILABLE` and
   * `INVALID_COVI_RESPONSE` machine-readable errors remain stable compatibility identifiers even
   * though every human-facing message names Sofia.
   */
  async consultSofia(input: {
    prompt: string;
    conversation?: SofiaConversationMessage[];
    sessionId?: string;
  }): Promise<SofiaConsultation> {
    let tokenResponse: SofiaDelegationTokenResponse;
    try {
      tokenResponse = await this.requestSofiaDelegationToken(input.sessionId);
    } catch (error) {
      if (error instanceof CovalApiError) throw error;
      throw new CovalApiError('COVI_UNAVAILABLE', 'Sofia delegation was unavailable');
    }
    if (tokenResponse.mode !== 'read_only' || !tokenResponse.delegation_token || !tokenResponse.delegation_url) {
      throw new CovalApiError('INVALID_DELEGATION', 'Sofia delegation response was invalid');
    }

    const delegationUrl = validateSofiaDelegationUrl(tokenResponse.delegation_url, this.baseUrl);
    let response: Response;
    try {
      response = await fetch(delegationUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenResponse.delegation_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          prompt: input.prompt,
          transcript_exports: 'mcp-resource-v1',
          ...(input.conversation ? { conversation: input.conversation } : {}),
        }),
        signal: AbortSignal.timeout(SOFIA_DELEGATION_TIMEOUT_MS)
      });
    } catch {
      throw new CovalApiError('COVI_UNAVAILABLE', 'Sofia consultation timed out or was unavailable');
    }
    const payload: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error =
        typeof payload === 'object' && payload !== null
          ? (payload as { error?: ApiError }).error
          : undefined;
      throw new CovalApiError(
        error?.code || 'COVI_UNAVAILABLE',
        error?.message || 'Sofia consultation failed',
        error?.details,
        response.status
      );
    }
    const consultation = parseSofiaConsultation(payload);
    return {
      contractVersion: consultation.contract_version,
      requestId: consultation.request_id,
      mode: consultation.mode,
      summary: consultation.summary,
      evidence: consultation.evidence,
      proposedActions: consultation.proposed_actions,
      ...(consultation.exports?.length ? { exportRequests: consultation.exports } : {}),
    };
  }

  async generateNotebook(prompt: string, workspaceId: string) {
    const grant = this.notebookGrant
      ? await this.notebookGrant(workspaceId)
      : await this.requestSofiaDelegationToken(undefined, workspaceId);
    if (grant.mode !== 'generate_notebook' || !grant.delegation_token || !grant.delegation_url) {
      throw new CovalApiError('INVALID_DELEGATION', 'Notebook generation is unavailable');
    }
    const endpoint = validateSofiaDelegationUrl(grant.delegation_url, this.baseUrl);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${grant.delegation_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prompt }),
        signal: AbortSignal.timeout(SOFIA_DELEGATION_TIMEOUT_MS),
      });
      if (response.ok) {
        const { notebook_id, title, url } = await response.json() as Record<string, unknown>;
        if (url === null && typeof notebook_id === 'string' && /^[a-zA-Z0-9_-]+$/.test(notebook_id)
          && typeof title === 'string' && title.trim()) {
          return { notebook_id, title, url: null };
        }
        const match = typeof url === 'string' && url.match(
          /^https:\/\/app(?:-staging)?\.coval\.dev\/[a-zA-Z0-9_-]+\/workspace\/([a-zA-Z0-9_-]+)\/home\/notebooks\/([a-zA-Z0-9_-]+)$/,
        );
        if (
          match && (match[1] === workspaceId || workspaceId === 'default') &&
          match[2] === notebook_id && typeof title === 'string' && title.trim()
        ) {
          return { notebook_id, title, url };
        }
      }
    } catch {
      // The server may have saved the notebook even if delivery of its receipt failed.
    }
    throw new CovalApiError('NOTEBOOK_UNCONFIRMED', 'Notebook creation could not be confirmed');
  }

  private async requestSofiaDelegationToken(sessionId?: string, workspaceId?: string): Promise<SofiaDelegationTokenResponse> {
    return this.request<SofiaDelegationTokenResponse>(
      'POST',
      '/sofia/delegation-token',
      {
        client_id: 'coval-mcp',
        ...(workspaceId ? { mode: 'generate_notebook' } : {}),
        ...(sessionId ? { session_id: sessionId } : {}),
      },
      undefined,
      AbortSignal.timeout(SOFIA_TOKEN_EXCHANGE_TIMEOUT_MS),
      workspaceId,
    );
  }
}

function createApiRequestTimeoutError(): CovalApiError {
  return new CovalApiError(
    'REQUEST_TIMEOUT',
    'The Coval API request timed out.',
    undefined,
    504,
  );
}

function validateSofiaDelegationUrl(delegationUrl: string, apiBaseUrl: string): string {
  let endpoint: URL;
  let apiUrl: URL;
  try {
    endpoint = new URL(delegationUrl);
    apiUrl = new URL(apiBaseUrl);
  } catch {
    throw new CovalApiError('INVALID_DELEGATION', 'Sofia delegation response was invalid');
  }
  const environmentSuffix = apiUrl.pathname.includes('staging') ? '-staging' : '';
  const expectedHost = apiUrl.hostname.replace(/^api(?=[.-])/, `sofia${environmentSuffix}`);
  const configuredOrigin = process.env.SOFIA_DELEGATION_ORIGIN?.replace(/\/$/, '');
  const expectedOrigin = configuredOrigin || `https://${expectedHost}`;
  let expectedOriginUrl: URL;
  try {
    expectedOriginUrl = new URL(expectedOrigin);
  } catch {
    throw new CovalApiError('INVALID_DELEGATION', 'Sofia delegation origin is misconfigured');
  }
  if (
    apiUrl.protocol !== 'https:' ||
    expectedOriginUrl.protocol !== 'https:' ||
    expectedOriginUrl.origin !== expectedOrigin ||
    expectedOriginUrl.hostname === apiUrl.hostname ||
    endpoint.origin !== expectedOrigin ||
    endpoint.pathname !== '/v1/external/delegations' ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new CovalApiError('INVALID_DELEGATION', 'Sofia delegation response was invalid');
  }
  return endpoint.toString();
}

function parseSofiaConsultation(payload: unknown): SofiaConsultationResponse {
  if (typeof payload !== 'object' || payload === null) {
    throw new CovalApiError('INVALID_COVI_RESPONSE', 'Sofia returned an invalid response');
  }
  const candidate = payload as Partial<SofiaConsultationResponse>;
  if (
    candidate.contract_version !== '1' ||
    typeof candidate.request_id !== 'string' ||
    !candidate.request_id ||
    candidate.mode !== 'read_only' ||
    typeof candidate.summary !== 'string' ||
    !candidate.summary.trim() ||
    !Array.isArray(candidate.evidence) ||
    !Array.isArray(candidate.proposed_actions) ||
    candidate.proposed_actions.length !== 0
  ) {
    throw new CovalApiError('INVALID_COVI_RESPONSE', 'Sofia returned an invalid response');
  }
  const evidence = candidate.evidence.filter(
    (item): item is { name: string; status: string } =>
      typeof item === 'object' &&
      item !== null &&
      typeof item.name === 'string' &&
      typeof item.status === 'string'
  );
  if (candidate.exports !== undefined && (
    !Array.isArray(candidate.exports) || candidate.exports.length > 1 || candidate.exports.some((item) =>
      typeof item !== 'object' || item === null || item.kind !== 'run_transcripts' ||
      item.state !== 'requested' || item.scope !== 'default_workspace' ||
      typeof item.run_id !== 'string' || !item.run_id || item.run_id.length > 128 ||
      Object.keys(item).some((key) => !['kind', 'run_id', 'scope', 'state'].includes(key)))
  )) {
    throw new CovalApiError('INVALID_COVI_RESPONSE', 'Sofia returned an invalid transcript export request');
  }
  if (evidence.length !== candidate.evidence.length) {
    throw new CovalApiError('INVALID_COVI_RESPONSE', 'Sofia returned invalid evidence');
  }
  return { ...candidate, evidence } as SofiaConsultationResponse;
}
