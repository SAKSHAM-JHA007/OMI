import { z } from 'zod';
import { AgentTool, ToolExecutionContext, ToolResult } from '../types';

async function openCameraLens(
  query: string,
  autoCapture: boolean,
  liveNarrate = false
): Promise<ToolResult> {
  return {
    ok: true,
    trust: 'trusted',
    data: {
      action: 'OPEN_CAMERA_LENS',
      query: query.trim(),
      autoCapture,
      liveNarrate,
      instruction:
        'OMI Vision Lens activated on the client HUD. Ask for camera permission if not granted, then identify and describe each object seen in the camera.',
    },
  };
}

export const triggerOmiVisionSearchTool: AgentTool = {
  name: 'trigger_omi_vision_search',
  description:
    "Opens OMI's camera viewfinder or captures the current camera frame to identify a physical object and retrieve its technical specifications.",
  schema: z.object({
    focus_query: z
      .string()
      .max(500)
      .optional()
      .describe("Specific question or attribute the user wants checked on the object (e.g., 'model number', 'dimensions', 'battery specs')."),
    auto_capture: z
      .boolean()
      .optional()
      .describe('Set true to trigger an immediate snapshot once the camera stream is ready'),
    live_narrate: z
      .boolean()
      .optional()
      .describe('Set true to continuously identify and speak the name and details of each object seen in the camera'),
  }),
  risk: 'read',
  returnsTrust: 'trusted',
  timeoutMs: 3000,
  idempotent: true,
  async execute(
    args: { focus_query?: string; auto_capture?: boolean; live_narrate?: boolean },
    _ctx: ToolExecutionContext
  ): Promise<ToolResult> {
    return openCameraLens(args.focus_query || '', Boolean(args.auto_capture), Boolean(args.live_narrate));
  },
};

export const scanObjectWithCameraTool: AgentTool = {
  name: 'scan_object_with_camera',
  description:
    'Open the OMI Vision Search camera viewfinder HUD on the user device to scan and identify a physical object, component, plant, or consumer product with technical specifications.',
  schema: z.object({
    query: z
      .string()
      .max(500)
      .optional()
      .describe('Optional specific question or context about the object being scanned'),
    auto_capture: z
      .boolean()
      .optional()
      .describe('Set true to trigger an immediate snapshot once the camera stream is ready'),
    live_narrate: z
      .boolean()
      .optional()
      .describe('Set true to continuously identify and speak about each object seen in camera'),
  }),
  risk: 'read',
  returnsTrust: 'trusted',
  timeoutMs: 3000,
  idempotent: true,
  async execute(
    args: { query?: string; auto_capture?: boolean; live_narrate?: boolean },
    _ctx: ToolExecutionContext
  ): Promise<ToolResult> {
    return openCameraLens(args.query || '', Boolean(args.auto_capture), Boolean(args.live_narrate));
  },
};
