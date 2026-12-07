import { z } from 'zod';

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4MB per PRD
export const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png'] as const;
export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export interface SpecificationItem {
  label: string;
  value: string;
}

export interface DetectedObjectItem {
  name: string;
  category: string;
  description: string;
  confidence: number;
}

export interface VisionIdentifyResult {
  object_name: string;
  manufacturer_or_origin: string;
  brand_or_origin: string;
  category: string;
  confidence: number;
  summary: string;
  detected_objects: DetectedObjectItem[];
  specifications: SpecificationItem[];
  recommended_actions: string[];
  grounded?: boolean;
  model?: string;
}

export const DEFAULT_RECOMMENDED_ACTIONS = [
  'Search datasheet',
  'Draft supplier inquiry email',
];

export const VisionSpecificationSchema = z.object({
  label: z.string().min(1),
  value: z.string().min(1),
});

export const DetectedObjectSchema = z.object({
  name: z.string().min(1),
  category: z.string().min(1).optional().default('Object'),
  description: z.string().min(1),
  confidence: z.number().min(0).max(1).optional().default(0.85),
});

export const VisionIdentifyResultSchema = z.object({
  object_name: z.string().min(1),
  manufacturer_or_origin: z.string().optional(),
  brand_or_origin: z.string().optional(),
  category: z.string().min(1),
  confidence: z.number().min(0).max(1).optional().default(0.85),
  summary: z.string().min(1),
  detected_objects: z.array(DetectedObjectSchema).optional(),
  specifications: z.array(VisionSpecificationSchema).min(1),
  recommended_actions: z.array(z.string().min(1)).optional(),
});

export const VISION_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    object_name: { type: 'STRING' },
    manufacturer_or_origin: { type: 'STRING' },
    category: { type: 'STRING' },
    confidence: { type: 'NUMBER' },
    summary: { type: 'STRING' },
    detected_objects: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          category: { type: 'STRING' },
          description: { type: 'STRING' },
          confidence: { type: 'NUMBER' },
        },
        required: ['name', 'category', 'description', 'confidence'],
      },
    },
    specifications: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          label: { type: 'STRING' },
          value: { type: 'STRING' },
        },
        required: ['label', 'value'],
      },
    },
    recommended_actions: {
      type: 'ARRAY',
      items: { type: 'STRING' },
    },
  },
  required: ['object_name', 'manufacturer_or_origin', 'category', 'confidence', 'summary', 'detected_objects', 'specifications'],
} as const;

export interface ParsedImagePayload {
  mimeType: AllowedImageMimeType;
  base64Data: string;
  byteLength: number;
}

/**
 * Validates a base64 JPEG/PNG payload (either data URL or raw base64) and enforces the 4MB limit.
 * Image bytes are handled strictly in memory and never persisted.
 */
export function parseAndValidateImagePayload(
  imageInput: string,
  declaredMimeType?: string
): { ok: true; image: ParsedImagePayload } | { ok: false; status: number; error: string } {
  if (!imageInput || typeof imageInput !== 'string') {
    return { ok: false, status: 400, error: 'Image payload is required.' };
  }

  let mimeType: string | undefined = declaredMimeType?.toLowerCase().trim();
  let rawBase64 = imageInput.trim();

  const dataUrlMatch = rawBase64.match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1].toLowerCase().trim();
    rawBase64 = dataUrlMatch[2].replace(/\s+/g, '');
  } else {
    rawBase64 = rawBase64.replace(/\s+/g, '');
  }

  if (mimeType === 'image/jpg') {
    mimeType = 'image/jpeg';
  }

  if (!rawBase64 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
    return { ok: false, status: 400, error: 'Invalid base64 image encoding.' };
  }

  const estimatedBytes = Math.floor((rawBase64.length * 3) / 4);
  if (estimatedBytes > MAX_IMAGE_BYTES + 1024) {
    return { ok: false, status: 413, error: 'Image exceeds maximum allowed size of 4MB.' };
  }

  const buffer = Buffer.from(rawBase64, 'base64');
  if (buffer.byteLength === 0) {
    return { ok: false, status: 400, error: 'Empty image payload.' };
  }
  if (buffer.byteLength > MAX_IMAGE_BYTES) {
    return { ok: false, status: 413, error: 'Image exceeds maximum allowed size of 4MB.' };
  }

  const detectedMime = detectImageMimeFromMagicBytes(buffer);
  const resolvedMime = detectedMime || (mimeType as AllowedImageMimeType | undefined);

  if (!resolvedMime || !ALLOWED_IMAGE_MIME_TYPES.includes(resolvedMime)) {
    return {
      ok: false,
      status: 400,
      error: 'Unsupported image format. Only JPEG and PNG payloads are accepted.',
    };
  }

  if (mimeType && detectedMime && mimeType !== detectedMime) {
    return {
      ok: false,
      status: 400,
      error: 'Image MIME type does not match actual JPEG/PNG file header.',
    };
  }

  return {
    ok: true,
    image: {
      mimeType: resolvedMime,
      base64Data: rawBase64,
      byteLength: buffer.byteLength,
    },
  };
}

function detectImageMimeFromMagicBytes(buf: Buffer): AllowedImageMimeType | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  return null;
}

function buildVisionPrompt(query?: string): string {
  const parts = [
    'You are OMI Vision Search. Analyze the provided camera frame and identify EVERY distinct visible physical object, component, person/item, plant, or consumer product.',
    'Return strict JSON conforming to the response schema.',
    'Requirements:',
    '- detected_objects: list each distinct visible object in the frame with its exact name, category, concise 1-sentence description of what it is or looks like, and confidence (0.0 to 1.0).',
    '- object_name: exact name and model of the primary/foreground object.',
    '- manufacturer_or_origin: manufacturer, brand, or botanical/geographical origin of the primary object.',
    '- category: concise category for the primary object.',
    '- confidence: numeric confidence from 0.0 to 1.0.',
    '- summary: concise 1 to 2 sentence natural spoken summary naming what you see in the camera and key details about each main object.',
    '- specifications: at least 3 to 6 structured key-value technical specifications for the primary object (label and value, e.g., Processor, Dimensions, Operating Voltage, Interface, Material). Use Google Search grounding when a specific product model or part number is detected.',
    '- recommended_actions: 2 concise actionable next steps (e.g., "Search datasheet", "Draft supplier inquiry email").',
  ];

  if (query && query.trim()) {
    parts.push(`User context/question: "${query.trim().slice(0, 500)}"`);
  }

  return parts.join('\n');
}

async function callGeminiVision(
  model: string,
  apiKey: string,
  image: ParsedImagePayload,
  promptText: string,
  enableGrounding: boolean
): Promise<{ result: VisionIdentifyResult; grounded: boolean }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${apiKey}`;

  const payload: any = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: image.mimeType,
              data: image.base64Data,
            },
          },
          { text: promptText },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: VISION_RESPONSE_SCHEMA,
      temperature: 0.2,
    },
  };

  if (enableGrounding) {
    payload.tools = [{ google_search: {} }];
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Gemini Vision API ${res.status}: ${errBody}`);
    }

    const data = await res.json();
    const candidate = data.candidates?.[0];
    const textPart = candidate?.content?.parts?.find((p: any) => typeof p.text === 'string')?.text;
    if (!textPart) {
      throw new Error('Gemini returned empty vision payload.');
    }

    const parsedJson = JSON.parse(textPart);
    const validated = VisionIdentifyResultSchema.parse(parsedJson);
    const origin = validated.manufacturer_or_origin || validated.brand_or_origin || 'Unknown';
    const actions =
      validated.recommended_actions && validated.recommended_actions.length > 0
        ? validated.recommended_actions
        : DEFAULT_RECOMMENDED_ACTIONS;
    const detectedObjects =
      validated.detected_objects && validated.detected_objects.length > 0
        ? validated.detected_objects
        : [
            {
              name: validated.object_name,
              category: validated.category,
              description: validated.summary,
              confidence: validated.confidence,
            },
          ];
    const hasGroundingMetadata = Boolean(
      candidate?.groundingMetadata?.webSearchQueries?.length ||
        candidate?.groundingMetadata?.groundingChunks?.length
    );

    return {
      result: {
        object_name: validated.object_name,
        manufacturer_or_origin: origin,
        brand_or_origin: origin,
        category: validated.category,
        confidence: validated.confidence,
        summary: validated.summary,
        detected_objects: detectedObjects,
        specifications: validated.specifications,
        recommended_actions: actions,
        grounded: enableGrounding && hasGroundingMetadata,
        model,
      },
      grounded: enableGrounding && hasGroundingMetadata,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function buildMockVisionResult(image: ParsedImagePayload, query?: string): VisionIdentifyResult {
  const queryLower = (query || '').toLowerCase();

  if (queryLower.includes('plant') || queryLower.includes('leaf')) {
    return {
      object_name: 'Monstera Deliciosa (Swiss Cheese Plant)',
      manufacturer_or_origin: 'Araceae · Tropical Americas',
      brand_or_origin: 'Araceae · Tropical Americas',
      category: 'Botanical Specimen',
      confidence: 0.92,
      summary:
        'I see a Monstera deliciosa houseplant with split green leaves in a planter pot.',
      detected_objects: [
        {
          name: 'Monstera Deliciosa',
          category: 'Botanical Specimen',
          description: 'Tropical broadleaf houseplant with fenestrated leaves thriving in indirect light.',
          confidence: 0.92,
        },
        {
          name: 'Ceramic Planter Pot',
          category: 'Homeware',
          description: 'Container holding the soil and root system.',
          confidence: 0.84,
        },
      ],
      specifications: [
        { label: 'Botanical Name', value: 'Monstera deliciosa' },
        { label: 'Light Requirement', value: 'Bright, indirect sunlight' },
        { label: 'Watering Cadence', value: 'Every 7–10 days (top 2 in. dry)' },
        { label: 'Optimal Humidity', value: '50% – 70% RH' },
      ],
      recommended_actions: ['Search care guide', 'Set watering reminder'],
      grounded: false,
      model: 'mock-vision-v1',
    };
  }

  return {
    object_name: 'ESP32-S3 DevKitC-1 Microcontroller',
    manufacturer_or_origin: 'Espressif Systems',
    brand_or_origin: 'Espressif Systems',
    category: 'Microcontroller / IoT Module',
    confidence: 0.94,
    summary:
      'Offline mock mode is active — configure GEMINI_API_KEY and set PRIMARY_MODEL away from mock for live camera identification.',
    detected_objects: [
      {
        name: 'ESP32-S3 DevKitC-1 Microcontroller',
        category: 'Microcontroller / IoT Module',
        description: 'Dual-core Xtensa LX7 Wi-Fi/BLE development board with 45 GPIO pins.',
        confidence: 0.94,
      },
      {
        name: 'USB-C Data/Power Cable',
        category: 'Accessory',
        description: 'Provides 5V power and serial flashing connection to the board.',
        confidence: 0.88,
      },
    ],
    specifications: [
      { label: 'MCU Architecture', value: 'Dual-Core Xtensa LX7 @ 240 MHz' },
      { label: 'Wireless Connectivity', value: '2.4 GHz Wi-Fi (802.11 b/g/n) + BLE 5.0' },
      { label: 'Operating Voltage', value: '3.3V Logic / 5V USB-C Input' },
      { label: 'GPIO & Interfaces', value: '45 Programmable GPIOs, SPI, I2C, I2S, UART' },
      { label: 'Frame Analyzed', value: `${image.mimeType} (${Math.round(image.byteLength / 1024)} KB)` },
    ],
    recommended_actions: DEFAULT_RECOMMENDED_ACTIONS,
    grounded: false,
    model: 'mock-vision-v1',
  };
}

let groundingQuotaExhausted = false;

/**
 * Executes Vision Search identification against Gemini (or offline mock when unconfigured).
 */
export async function identifyVisionObject(params: {
  image: ParsedImagePayload;
  query?: string;
}): Promise<VisionIdentifyResult> {
  const { image, query } = params;
  const apiKey = process.env.GEMINI_API_KEY;
  const primaryMode = process.env.PRIMARY_MODEL?.toLowerCase() || '';

  if (!apiKey || primaryMode === 'mock') {
    const reason = !apiKey ? 'GEMINI_API_KEY is not set' : 'PRIMARY_MODEL is set to mock';
    console.warn(`[OMI Vision] Returning mock result because ${reason}.`);
    const mockResult = buildMockVisionResult(image, query);
    return {
      ...mockResult,
      summary: `${mockResult.summary} (${reason})`,
    };
  }

  const preferredPrimary = process.env.PRIMARY_MODEL?.trim();
  const preferredFallback = process.env.FALLBACK_MODEL?.trim();
  const candidateModels = [
    process.env.VISION_MODEL?.trim(),
    'gemini-3.5-flash-lite',
    'gemini-flash-lite-latest',
    preferredPrimary && preferredPrimary.toLowerCase().startsWith('gemini-') ? preferredPrimary : undefined,
    process.env.VISION_FALLBACK_MODEL?.trim(),
    preferredFallback && preferredFallback.toLowerCase().startsWith('gemini-') ? preferredFallback : undefined,
    'gemini-3.5-flash',
    'gemini-3-flash-preview',
    'gemini-3.1-flash-lite',
  ].filter((m): m is string => Boolean(m));

  const modelsToTry = Array.from(new Set(candidateModels));
  const promptText = buildVisionPrompt(query);

  let lastError: Error | null = null;
  for (const model of modelsToTry) {
    const tryGrounding = !groundingQuotaExhausted && process.env.VISION_SEARCH_GROUNDING !== 'false';
    try {
      const { result } = await callGeminiVision(model, apiKey, image, promptText, tryGrounding);
      return result;
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || '').toLowerCase();
      if (tryGrounding && (msg.includes('429') || msg.includes('quota'))) {
        groundingQuotaExhausted = true;
      }
      if (
        tryGrounding &&
        (msg.includes('400') ||
          msg.includes('429') ||
          msg.includes('503') ||
          msg.includes('tool') ||
          msg.includes('grounding') ||
          msg.includes('quota'))
      ) {
        try {
          const { result } = await callGeminiVision(model, apiKey, image, promptText, false);
          return result;
        } catch (innerErr: any) {
          lastError = innerErr;
        }
      }
    }
  }

  throw lastError || new Error('Vision identification failed.');
}

/**
 * Formats a VisionIdentifyResult into a compact text context block for follow-up chat turns.
 * Contains only extracted text metadata — never raw image data.
 */
export function formatVisionContextMessage(result: VisionIdentifyResult): string {
  const specsText = result.specifications.map((s) => `- ${s.label}: ${s.value}`).join('\n');
  const objectsText = (result.detected_objects || [])
    .map((o) => `- ${o.name} (${o.category}): ${o.description}`)
    .join('\n');
  return `[VISION_SCAN_CONTEXT]
Object: ${result.object_name}
Manufacturer/Origin: ${result.manufacturer_or_origin || result.brand_or_origin}
Category: ${result.category}
Confidence: ${Math.round((result.confidence ?? 0) * 100)}%
Summary: ${result.summary}
${objectsText ? `Detected Objects in Frame:\n${objectsText}\n` : ''}Specifications:
${specsText}`;
}
