import { AgentTool } from '../types';
import { TOOL_JSON_SCHEMAS } from '../tools';
import { ModelAdapter, ModelDelta, AgentMessage } from './adapter';

export class GeminiAdapter implements ModelAdapter {
  private apiKey: string;
  private modelName: string;

  public readonly pricing = {
    inPerMTok: 0.075, // Gemini 1.5 Flash pricing
    outPerMTok: 0.30,
  };

  constructor(apiKey: string, modelName = 'gemini-3.5-flash-lite') {
    this.apiKey = apiKey;
    this.modelName = modelName;
  }

  countTokens(textOrMessages: any): number {
    const str = typeof textOrMessages === 'string' ? textOrMessages : JSON.stringify(textOrMessages);
    return Math.ceil(str.length / 4);
  }

  async *stream(
    messages: AgentMessage[],
    tools: AgentTool[],
    opts?: { signal?: AbortSignal; model?: string }
  ): AsyncIterable<ModelDelta> {
    const primaryModel = opts?.model || this.modelName;
    const fallbackModel = process.env.FALLBACK_MODEL || 'gemini-3.5-flash';
    const modelsToTry = Array.from(
      new Set([primaryModel, fallbackModel, 'gemini-flash-lite-latest', 'gemini-3.5-flash-lite'])
    );

    let lastErr: any;
    for (const model of modelsToTry) {
      try {
        yield* this.streamFromModel(model, messages, tools, opts?.signal);
        return;
      } catch (err: any) {
        lastErr = err;
        console.warn(`Gemini ${model} error: ${err.message}. Failing over...`);
      }
    }
    throw lastErr;
  }

  private async *streamFromModel(
    model: string,
    messages: AgentMessage[],
    tools: AgentTool[],
    signal?: AbortSignal
  ): AsyncIterable<ModelDelta> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?key=${this.apiKey}&alt=sse`;

    // Convert messages to Gemini format
    let systemInstruction: string | undefined;
    const contents: any[] = [];

    for (const msg of messages) {
      if (msg.role === 'system') {
        systemInstruction = msg.content;
      } else if (msg.role === 'tool') {
        let parsedResult: any = msg.content;
        try {
          parsedResult = JSON.parse(msg.content);
        } catch {}
        contents.push({
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: msg.name || 'tool',
                response: typeof parsedResult === 'object' && parsedResult !== null
                  ? parsedResult
                  : { result: msg.content },
              },
            },
          ],
        });
      } else if (msg.role === 'assistant') {
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          const parts: any[] = [];
          if (msg.content) parts.push({ text: msg.content });
          for (const tc of msg.tool_calls) {
            let parsedArgs = tc.function?.arguments;
            if (typeof parsedArgs === 'string') {
              try { parsedArgs = JSON.parse(parsedArgs); } catch {}
            }
            parts.push({
              functionCall: {
                name: tc.function?.name || tc.name,
                args: parsedArgs || {},
              },
            });
          }
          contents.push({ role: 'model', parts });
        } else {
          contents.push({
            role: 'model',
            parts: [{ text: msg.content || '' }],
          });
        }
      } else {
        contents.push({
          role: 'user',
          parts: [{ text: msg.content }],
        });
      }
    }

    // Convert tools to Gemini function declarations
    const functionDeclarations = tools.map((t) => {
      const spec = TOOL_JSON_SCHEMAS[t.name] || { properties: {}, required: [] };
      const properties: Record<string, { type: string; description: string }> = {};
      for (const [k, v] of Object.entries(spec.properties)) {
        properties[k] = { type: v.type.toUpperCase(), description: v.description };
      }
      return {
        name: t.name,
        description: t.description,
        parameters: {
          type: 'OBJECT',
          properties,
          ...(spec.required.length > 0 ? { required: spec.required } : {}),
        },
      };
    });

    const payload: any = {
      contents,
    };

    if (systemInstruction) {
      payload.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    if (functionDeclarations.length > 0) {
      payload.tools = [{ functionDeclarations }];
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API error ${res.status}: ${errText}`);
    }

    const reader = res.body?.getReader();
    if (!reader) throw new Error('Response body is null');

    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const dataStr = line.slice(6).trim();
        if (!dataStr || dataStr === '[DONE]') continue;

        try {
          const parsed = JSON.parse(dataStr);
          const candidate = parsed.candidates?.[0];
          if (candidate?.content?.parts && Array.isArray(candidate.content.parts)) {
            for (const part of candidate.content.parts) {
              if (part.text) {
                yield { type: 'text', text: part.text };
              } else if (part.functionCall) {
                yield {
                  type: 'tool_call',
                  id: `call_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
                  name: part.functionCall.name,
                  args: part.functionCall.args || {},
                };
              }
            }
          }

          if (parsed.usageMetadata) {
            yield {
              type: 'finish',
              usage: {
                tokensIn: parsed.usageMetadata.promptTokenCount || 0,
                tokensOut: parsed.usageMetadata.candidatesTokenCount || 0,
              },
            };
          }
        } catch {
          // ignore stream parse errors
        }
      }
    }
  }
}
