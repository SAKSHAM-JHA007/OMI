import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import {
  MAX_IMAGE_BYTES,
  VISION_RESPONSE_SCHEMA,
  VisionIdentifyResultSchema,
  formatVisionContextMessage,
  identifyVisionObject,
  parseAndValidateImagePayload,
  shouldEscalateToVisionSearch,
} from '../src/lib/vision/identify.ts';

function loadTsModule(tsPath, deps = {}) {
  const source = fs.readFileSync(tsPath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  const req = createRequire(tsPath);
  const customRequire = (id) => (id in deps ? deps[id] : req(id));
  const fn = vm.runInThisContext(`(function(exports, require, module) {\n${compiled}\n})`);
  fn(mod.exports, customRequire, mod);
  return mod.exports;
}

function makeSolidRgbaFrame(width, height, r, g, b) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    buf[o] = r;
    buf[o + 1] = g;
    buf[o + 2] = b;
    buf[o + 3] = 255;
  }
  return buf;
}

function makeSplitRgbaFrame(width, height) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const topHalf = y < height / 2;
      buf[o] = topHalf ? 20 : 230;
      buf[o + 1] = topHalf ? 220 : 210;
      buf[o + 2] = topHalf ? 40 : 20;
      buf[o + 3] = 255;
    }
  }
  return buf;
}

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

test('identifyVisionObject returns PRD v2.0 schema fields with >= 3 specs and recommended_actions', async () => {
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
    assert.ok(result.manufacturer_or_origin.length > 0);
    assert.ok(Array.isArray(result.detected_objects) && result.detected_objects.length >= 1);
    assert.ok(Array.isArray(result.recommended_actions) && result.recommended_actions.length >= 3);
    assert.equal(result.escalated_from_smartcam, true);
    assert.ok(VISION_RESPONSE_SCHEMA.required.includes('manufacturer_or_origin'));
    assert.ok(VISION_RESPONSE_SCHEMA.required.includes('detected_objects'));

    const ctxMsg = formatVisionContextMessage(result);
    assert.match(ctxMsg, /\[VISION_SCAN_CONTEXT\]/);
    assert.match(ctxMsg, /Detected Objects in Frame:/);
    assert.match(ctxMsg, new RegExp(result.object_name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  } finally {
    if (prevPrimary !== undefined) process.env.PRIMARY_MODEL = prevPrimary;
    else delete process.env.PRIMARY_MODEL;
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
  }
});

test('SmartCamEdgeClassifier executes Define -> Collect -> Train -> Test -> Act and escalates unseen patterns', () => {
  const { SmartCamEdgeClassifier, extractVisualDescriptorFromRgba } = loadTsModule(
    new URL('../src/lib/vision/smartcamClassifier.ts', import.meta.url),
    { './identify': { shouldEscalateToVisionSearch } }
  );

  const classifier = new SmartCamEdgeClassifier();
  const helmet = classifier.addClass('Safety Helmet', 'speak_alert');
  const bare = classifier.addClass('No Helmet', 'email_alert');

  const redDesc = extractVisualDescriptorFromRgba(makeSolidRgbaFrame(32, 32, 235, 30, 30), 32, 32);
  const blueDesc = extractVisualDescriptorFromRgba(makeSolidRgbaFrame(32, 32, 20, 40, 235), 32, 32);
  const unseenDesc = extractVisualDescriptorFromRgba(makeSplitRgbaFrame(32, 32), 32, 32);

  classifier.addSample(helmet.id, redDesc);
  classifier.addSample(bare.id, blueDesc);
  const stats = classifier.train();
  assert.equal(stats.classCount, 2);
  assert.equal(stats.sampleCount, 2);

  const predHelmet = classifier.predict(redDesc);
  assert.equal(predHelmet.label, 'Safety Helmet');
  assert.equal(predHelmet.escalate, false);
  assert.equal(predHelmet.action, 'speak_alert');
  assert.ok(predHelmet.confidence >= 0.7);

  const predBare = classifier.predict(blueDesc);
  assert.equal(predBare.label, 'No Helmet');
  assert.equal(predBare.action, 'email_alert');
  assert.equal(predBare.escalate, false);

  const predUnknown = classifier.predict(unseenDesc);
  assert.equal(predUnknown.escalate, true);
  assert.ok(predUnknown.confidence < 0.7);
});

test('orchestrator registers trigger_omi_vision_search + rules/PRD docs and keeps Gemini keys server-side', () => {
  const registrySrc = fs.readFileSync(new URL('../src/lib/agent/tools/index.ts', import.meta.url), 'utf8');
  const visionToolSrc = fs.readFileSync(new URL('../src/lib/agent/tools/vision.ts', import.meta.url), 'utf8');
  const loopSrc = fs.readFileSync(new URL('../src/lib/agent/loop.ts', import.meta.url), 'utf8');

  assert.match(registrySrc, /trigger_omi_vision_search:\s*triggerOmiVisionSearchTool/);
  assert.match(registrySrc, /scan_object_with_camera:\s*scanObjectWithCameraTool/);
  assert.match(visionToolSrc, /name:\s*'trigger_omi_vision_search'/);
  assert.match(visionToolSrc, /focus_query/);
  assert.match(visionToolSrc, /live_narrate/);
  assert.match(loopSrc, /trigger_omi_vision_search/);
  assert.match(loopSrc, /\[VISION_SCAN_CONTEXT\]/);

  assert.equal(
    fs.existsSync(new URL('../.agents/rules/omi-vision-arch.md', import.meta.url)),
    true
  );
  assert.equal(
    fs.existsSync(new URL('../docs/PRD_OMI_Vision_Search_V2.md', import.meta.url)),
    true
  );

  const clientFiles = [
    new URL('../src/components/SmartCamLens.tsx', import.meta.url),
    new URL('../src/app/page.tsx', import.meta.url),
  ];
  for (const fileUrl of clientFiles) {
    const src = fs.readFileSync(fileUrl, 'utf8');
    assert.doesNotMatch(src, /GEMINI_API_KEY|NEXT_PUBLIC_GEMINI/);
  }
});
