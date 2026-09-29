import assert from 'node:assert/strict';
import test from 'node:test';

// Direct test of the speech cleaning logic matching src/lib/tts.ts
function cleanTextForSpeech(text) {
  if (!text) return '';

  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[(?:Sourced:[^\]]+|Inferred|Unverified)\]/gi, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractConciseSpeech(text, maxSentences = 2) {
  const clean = cleanTextForSpeech(text);
  if (!clean) return '';

  const sentenceMatches = clean.match(/[^.!?]+[.!?]+(?:\s+|$)/g);
  if (sentenceMatches && sentenceMatches.length > 0) {
    const subset = sentenceMatches.slice(0, maxSentences).join('').trim();
    if (subset.length >= 20) {
      return subset;
    }
  }

  if (clean.length > 260) {
    return clean.slice(0, 260).replace(/\s+\S*$/, '') + '.';
  }

  return clean;
}

test('cleanTextForSpeech strips markdown, citations, and URLs for natural voice', () => {
  const sample = `
# Summary Header
Here is **bold info** and *italic note*.
[Sourced: https://example.com/api]
Checkout [the docs](https://example.com) for details.
\`\`\`ts
const x = 10;
\`\`\`
- Item 1
- Item 2
[Inferred] Conclusion text.
`;

  const cleaned = cleanTextForSpeech(sample);
  assert.equal(
    cleaned,
    'Summary Header Here is bold info and italic note. Checkout the docs for details. Item 1 Item 2 Conclusion text.'
  );
});

test('extractConciseSpeech extracts first 2 sentences for fast audio delivery', () => {
  const longText = 'Fastify is fast. Hono is lightweight. Node is widely used. Express is classic.';
  const concise = extractConciseSpeech(longText, 2);
  assert.equal(concise, 'Fastify is fast. Hono is lightweight.');
});
