import { AgentTool } from '../types';
import { webSearchTool } from './web_search';
import { fetchPageTool } from './fetch_page';
import { readMemoryTool, writeMemoryTool } from './memory';
import { scanObjectWithCameraTool, triggerOmiVisionSearchTool } from './vision';

// Static compiled-in tool registry per PRD §16
export const TOOL_REGISTRY: Record<string, AgentTool> = {
  web_search: webSearchTool,
  fetch_page: fetchPageTool,
  read_memory: readMemoryTool,
  write_memory: writeMemoryTool,
  trigger_omi_vision_search: triggerOmiVisionSearchTool,
  scan_object_with_camera: scanObjectWithCameraTool,
};

export interface ToolJsonSchemaSpec {
  properties: Record<string, { type: 'string' | 'boolean' | 'number'; description: string }>;
  required: string[];
}

export const TOOL_JSON_SCHEMAS: Record<string, ToolJsonSchemaSpec> = {
  web_search: {
    properties: { query: { type: 'string', description: 'Search keywords' } },
    required: ['query'],
  },
  fetch_page: {
    properties: { url: { type: 'string', description: 'Web page URL' } },
    required: ['url'],
  },
  write_memory: {
    properties: { fact: { type: 'string', description: 'Fact to remember' } },
    required: ['fact'],
  },
  read_memory: {
    properties: {},
    required: [],
  },
  trigger_omi_vision_search: {
    properties: {
      focus_query: {
        type: 'string',
        description: "Specific question or attribute the user wants checked on the object (e.g., 'model number', 'dimensions', 'battery specs').",
      },
      auto_capture: { type: 'boolean', description: 'Auto-capture once camera stream is ready' },
      live_narrate: { type: 'boolean', description: 'Continuously name and describe each object seen in camera' },
    },
    required: [],
  },
  scan_object_with_camera: {
    properties: {
      query: { type: 'string', description: 'Optional question or context about the object being scanned' },
      auto_capture: { type: 'boolean', description: 'Auto-capture once camera stream is ready' },
      live_narrate: { type: 'boolean', description: 'Continuously name and describe each object seen in camera' },
    },
    required: [],
  },
};

export function getAvailableTools(isTainted: boolean): AgentTool[] {
  return Object.values(TOOL_REGISTRY).filter((tool) => {
    // PRD §7.3: Once tainted, write_memory is removed from the tool schema
    if (isTainted && tool.name === 'write_memory') {
      return false;
    }
    return true;
  });
}
