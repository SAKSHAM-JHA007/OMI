import { z } from 'zod';
import { AgentTool, ToolExecutionContext, ToolResult } from '../types';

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
  }),
  risk: 'read',
  returnsTrust: 'trusted',
  timeoutMs: 3000,
  idempotent: true,
  async execute(
    args: { query?: string; auto_capture?: boolean },
    _ctx: ToolExecutionContext
  ): Promise<ToolResult> {
    return {
      ok: true,
      trust: 'trusted',
      data: {
        action: 'OPEN_CAMERA_LENS',
        query: args.query?.trim() || '',
        autoCapture: Boolean(args.auto_capture),
        instruction:
          'OMI Vision Lens activated on the client HUD. Point the camera at the object or upload an image to identify its specifications.',
      },
    };
  },
};
