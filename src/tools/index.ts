import type { ToolDefinition } from './registry.js';
import {
  editFileTool,
  listDirectoryTool,
  readFileTool,
  writeFileTool,
} from './file-tools.js';
import { globTool, grepTool } from './search-tools.js';
import { bashTool } from './shell-tools.js';
import {
  calculatorTool,
  fetchUrlTool,
  startPreviewTool,
  weatherTool,
} from './utility-tools.js';

export { MCPClient, MockMCPClient } from './mcp-client.js';
export { ToolRegistry, truncateResult, type ToolDefinition } from './registry.js';
export * from './file-tools.js';
export * from './search-tools.js';
export * from './shell-tools.js';
export * from './tool-search.js';
export * from './memory-tools.js';
export * from './rag-tools.js';
export * from './utility-tools.js';

export const allTools: ToolDefinition[] = [
  weatherTool,
  calculatorTool,
  readFileTool,
  writeFileTool,
  editFileTool,
  listDirectoryTool,
  globTool,
  grepTool,
  bashTool,
  fetchUrlTool,
  startPreviewTool,
];
