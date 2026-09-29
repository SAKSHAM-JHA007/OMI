import { AgentTool } from '../types';

export type ModelDelta =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; args: any }
  | { type: 'finish'; usage?: { tokensIn: number; tokensOut: number } };

export interface AgentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: any[];
}

export interface ModelAdapter {
  stream(
    messages: AgentMessage[],
    tools: AgentTool[],
    opts?: { signal?: AbortSignal; model?: string }
  ): AsyncIterable<ModelDelta>;
  countTokens(textOrMessages: any): number;
  readonly pricing: { inPerMTok: number; outPerMTok: number };
}
