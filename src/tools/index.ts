import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Access } from '../organizations.js';
import { registerRunTools } from './runs.js';
import { registerWorkspaceTools } from './workspaces.js';
import { registerAgentTools } from './agents.js';
import { registerTestSetTools } from './test-sets.js';
import { registerTestCaseTools } from './test-cases.js';
import { registerMetricTools } from './metrics.js';
import { registerPersonaTools } from './personas.js';
import { registerNotebookTool } from './notebook.js';
import { registerSofiaTools } from './sofia.js';
import { registerReportTools } from './reports.js';
import { registerReviewTools } from './human-review.js';
import { registerSchedulingTools } from './scheduling.js';
import { registerPythonMetricTools } from './python-metrics.js';
import { registerTranscriptExportTool } from './transcript-exports.js';
import type {
  ToolAnnotationProfile,
  ToolInputProfile,
} from './annotations.js';

export function registerAllTools(
  server: McpServer,
  access: Access,
  options: {
    annotationProfile?: ToolAnnotationProfile;
    inputProfile?: ToolInputProfile;
    includeSofia?: boolean;
  } = {},
) {
  const createToolOptions = {
    annotationProfile: options.annotationProfile,
    inputProfile: options.inputProfile,
  };
  registerTranscriptExportTool(server, access);
  registerWorkspaceTools(server, access);
  registerRunTools(server, access, createToolOptions);
  registerAgentTools(server, access, createToolOptions);
  registerTestSetTools(server, access, createToolOptions);
  registerTestCaseTools(server, access, createToolOptions);
  registerMetricTools(server, access, {
    inputProfile: options.inputProfile,
  });
  registerPythonMetricTools(server, access, {
    annotationProfile: options.annotationProfile,
  });
  registerPersonaTools(server, access, {
    inputProfile: options.inputProfile,
  });
  registerReportTools(server, access, createToolOptions);
  registerReviewTools(server, access);
  registerSchedulingTools(server, access, createToolOptions);
  if (options.includeSofia ?? true) {
    registerNotebookTool(server, access, createToolOptions);
    registerSofiaTools(server, access, {
      inputProfile: options.inputProfile,
    });
  }
}
