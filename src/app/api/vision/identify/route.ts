import { NextRequest, NextResponse } from 'next/server';
import { db, DEFAULT_USER_ID } from '@/lib/db';
import {
  formatVisionContextMessage,
  identifyVisionObject,
  parseAndValidateImagePayload,
  shouldEscalateToVisionSearch,
} from '@/lib/vision/identify';
import { loadRenderSecretsIfPresent } from '@/lib/vision/serverSecrets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  loadRenderSecretsIfPresent();
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY);
  const primaryModel = process.env.PRIMARY_MODEL || null;
  const isMock = !hasGeminiKey || primaryModel?.toLowerCase() === 'mock';
  return NextResponse.json({
    ok: true,
    mode: isMock ? 'mock' : 'live',
    hasGeminiKey,
    primaryModel,
    visionModel: process.env.VISION_MODEL || null,
    nodeVersion: process.version,
  });
}

export async function POST(req: NextRequest) {
  try {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const {
      imageBase64,
      image,
      mimeType,
      userQuery,
      query,
      conversationId: existingConvId,
      localPrediction,
    } = body || {};

    const resolvedImage = imageBase64 ?? image;
    const resolvedQuery = userQuery ?? query;

    if (localPrediction && !shouldEscalateToVisionSearch(localPrediction)) {
      return NextResponse.json(
        {
          escalated: false,
          skipped: true,
          reason: 'Local SmartCam confidence >= 70%; cloud Vision Search escalation not required.',
        },
        { status: 200 }
      );
    }

    const validation = parseAndValidateImagePayload(resolvedImage, mimeType);
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: validation.status });
    }

    if (resolvedQuery !== undefined && typeof resolvedQuery !== 'string') {
      return NextResponse.json({ error: 'Query must be a string.' }, { status: 400 });
    }

    loadRenderSecretsIfPresent();

    // Ephemeral in-memory analysis: `validation.image` is discarded once this function returns.
    const result = await identifyVisionObject({
      image: validation.image,
      query: typeof resolvedQuery === 'string' ? resolvedQuery : undefined,
      localPrediction: localPrediction || null,
    });

    // Store text-only scan metadata in temporary conversation context so follow-ups retain object awareness.
    const userId = DEFAULT_USER_ID;
    const conversationId =
      typeof existingConvId === 'string' && existingConvId.trim()
        ? existingConvId.trim()
        : `conv_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    if (!existingConvId) {
      const title = `Vision: ${result.object_name}`.slice(0, 44);
      db.prepare(`
        INSERT OR IGNORE INTO conversations (id, user_id, title)
        VALUES (?, ?, ?)
      `).run(conversationId, userId, title);
    }

    const contextText = formatVisionContextMessage(result);
    db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content)
      VALUES (?, ?, 'assistant', ?)
    `).run(`msg_${Date.now()}_v`, conversationId, contextText);

    return NextResponse.json({
      ...result,
      conversationId,
    });
  } catch (err: any) {
    console.error('API /api/vision/identify error:', err);
    return NextResponse.json(
      { error: err?.message || 'Vision identification failed.' },
      { status: 500 }
    );
  }
}
