import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MAX_IMAGE_BYTES,
  VISION_RESPONSE_SCHEMA,
  VisionIdentifyResultSchema,
  formatVisionContextMessage,
  identifyVisionObject,
  parseAndValidateImagePayload,
  shouldEscalateToVisionSearch,
} from '../src/lib/vision/identify.ts';

// Minimal valid PNG & JPEG header buffers
const SAMPLE_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const SAMPLE_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
]);

test('parseAndValidateImagePayload accepts valid JPEG and PNG data URLs', () => {
  const pngRes = parseAndValidateImagePayload(
    `data:image/png;base64,${SAMPLE_PNG_BYTES.toString('base64')}`
  );
  assert.equal(pngRes.ok, true);
  if (pngRes.ok) {
    assert.equal(pngRes.image.mimeType, 'image/png');
    assert.equal(pngRes.image.byteLength, SAMPLE_PNG_BYTES.byteLength);
  }

  const jpgRes = parseAndValidateImagePayload(
    `data:image/jpeg;base64,${SAMPLE_JPEG_BYTES.toString('base64')}`
  );
  assert.equal(jpgRes.ok, true);
  if (jpgRes.ok) {
    assert.equal(jpgRes.image.mimeType, 'image/jpeg');
  }
});

test('parseAndValidateImagePayload rejects unsupported MIME types and spoofed headers', () => {
  const gifPayload = `data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}`;
  const gifRes = parseAndValidateImagePayload(gifPayload);
  assert.equal(gifRes.ok, false);
  if (!gifRes.ok) {
    assert.equal(gifRes.status, 400);
  }

  const spoofedRes = parseAndValidateImagePayload(
    `data:image/png;base64,${SAMPLE_JPEG_BYTES.toString('base64')}`
  );
  assert.equal(spoofedRes.ok, false);
  if (!spoofedRes.ok) {
    assert.equal(spoofedRes.status, 400);
    assert.match(spoofedRes.error, /does not match/i);
  }
});

test('parseAndValidateImagePayload enforces 4MB max image size', () => {
  const oversizedBuffer = Buffer.alloc(MAX_IMAGE_BYTES + 128);
  SAMPLE_JPEG_BYTES.copy(oversizedBuffer);
  const res = parseAndValidateImagePayload(
    `data:image/jpeg;base64,${oversizedBuffer.toString('base64')}`
  );
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 413);
    assert.match(res.error, /4MB/i);
  }
});

test('shouldEscalateToVisionSearch escalates when class is unknown or confidence < 70%', () => {
  assert.equal(shouldEscalateToVisionSearch(null), true);
  assert.equal(shouldEscalateToVisionSearch({ label: 'Unknown', confidence: 0.95 }), true);
  assert.equal(shouldEscalateToVisionSearch({ label: 'Capacitor', confidence: 0.69 }), true);
  assert.equal(shouldEscalateToVisionSearch({ label: 'Capacitor', confidence: 0.7 }), false);
  assert.equal(shouldEscalateToVisionSearch({ label: 'Arduino Uno', confidence: 0.91 }), false);
});

test('identifyVisionObject returns schema-valid result with >= 3 specs in offline mock mode', async () => {
  const prevPrimary = process.env.PRIMARY_MODEL;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.PRIMARY_MODEL = 'mock';
  delete process.env.GEMINI_API_KEY;

  try {
    const parsed = parseAndValidateImagePayload(
      `data:image/jpeg;base64,${SAMPLE_JPEG_BYTES.toString('base64')}`
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const result = await identifyVisionObject({
      image: parsed.image,
      query: 'Identify this board',
      localPrediction: { label: 'Unknown Board', confidence: 0.41 },
    });

    const validated = VisionIdentifyResultSchema.parse(result);
    assert.ok(validated.specifications.length >= 3);
    assert.equal(result.escalated_from_smartcam, true);
    assert.ok(VISION_RESPONSE_SCHEMA.required.includes('specifications'));

    const ctxMsg = formatVisionContextMessage(result);
    assert.match(ctxMsg, /\[VISION_SCAN_CONTEXT\]/);
    assert.match(ctxMsg, new RegExp(result.object_name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  } finally {
    if (prevPrimary !== undefined) process.env.PRIMARY_MODEL = prevPrimary;
    else delete process.env.PRIMARY_MODEL;
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});

test('orchestrator registers scan_object_with_camera tool and keeps Gemini keys server-side', () => {
  const registrySrc = fs.readFileSync(new URL('../src/lib/agent/tools/index.ts', import.meta.url), 'utf8');
  const visionToolSrc = fs.readFileSync(new URL('../src/lib/agent/tools/vision.ts', import.meta.url), 'utf8');
  const loopSrc = fs.readFileSync(new URL('../src/lib/agent/loop.ts', import.meta.url), 'utf8');

  assert.match(registrySrc, /scan_object_with_camera:\s*scanObjectWithCameraTool/);
  assert.match(visionToolSrc, /name:\s*'scan_object_with_camera'/);
  assert.match(visionToolSrc, /OPEN_CAMERA_LENS/);
  assert.match(loopSrc, /scan_object_with_camera/);
  assert.match(loopSrc, /\[VISION_SCAN_CONTEXT\]/);

  const clientFiles = [
    new URL('../src/components/SmartCamLens.tsx', import.meta.url),
    new URL('../src/app/page.tsx', import.meta.url),
  ];
  for (const fileUrl of clientFiles) {
    const src = fs.readFileSync(fileUrl, 'utf8');
    assert.doesNotMatch(src, /GEMINI_API_KEY|NEXT_PUBLIC_GEMINI/);
  }
});
