/**
 * Web Speech API Text-to-Speech (TTS) Engine
 * 100% Client-side, free, zero-key, zero-dependency.
 */

// Retain active utterance in memory to avoid garbage collection bug in Chromium
let activeUtterance: SpeechSynthesisUtterance | null = null;

/**
 * Clean markdown, citations, URLs, and code blocks for natural speech delivery
 */
export function cleanTextForSpeech(text: string): string {
  if (!text) return '';

  return (
    text
      // Remove code blocks
      .replace(/```[\s\S]*?```/g, ' ')
      // Remove inline code
      .replace(/`([^`]+)`/g, '$1')
      // Remove citation tags e.g. [Sourced: ...], [Inferred], [Unverified]
      .replace(/\[(?:Sourced:[^\]]+|Inferred|Unverified)\]/gi, '')
      // Remove markdown links [text](url) -> text (must precede URL stripping)
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      // Remove raw URLs
      .replace(/https?:\/\/\S+/g, '')
      // Remove markdown headers
      .replace(/^#{1,6}\s+/gm, '')
      // Remove bold and italics
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      // Remove blockquotes and bullet points
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*>\s+/gm, '')
      // Clean up multiple spaces and empty lines
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Select the best available natural English voice from the browser
 */
export function getBestVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return null;
  }

  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;

  // Prefer high quality Natural / Neural / Google / Apple voices
  const preferredVoice =
    voices.find(
      (v) =>
        v.lang.startsWith('en') &&
        (v.name.includes('Natural') ||
          v.name.includes('Neural') ||
          v.name.includes('Online') ||
          v.name.includes('Google') ||
          v.name.includes('Samantha') ||
          v.name.includes('Guy') ||
          v.name.includes('Jenny'))
    ) ||
    voices.find((v) => v.lang.startsWith('en')) ||
    voices[0];

  return preferredVoice || null;
}

/**
 * Stop any active text-to-speech immediately
 */
export function stopSpeaking(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return;
  }

  try {
    window.speechSynthesis.cancel();
    activeUtterance = null;
  } catch (err) {
    console.error('Error stopping speech synthesis:', err);
  }
}

/**
 * Extract concise summary (first 1-2 key sentences) for rapid audio delivery
 */
export function extractConciseSpeech(text: string, maxSentences = 2): string {
  const clean = cleanTextForSpeech(text);
  if (!clean) return '';

  // Extract first maxSentences ending with . ! or ?
  const sentenceMatches = clean.match(/[^.!?]+[.!?]+(?:\s+|$)/g);
  if (sentenceMatches && sentenceMatches.length > 0) {
    const subset = sentenceMatches.slice(0, maxSentences).join('').trim();
    if (subset.length >= 20) {
      return subset;
    }
  }

  // Fallback: take up to 260 characters on word boundary
  if (clean.length > 260) {
    return clean.slice(0, 260).replace(/\s+\S*$/, '') + '.';
  }

  return clean;
}

export interface SpeakOptions {
  concise?: boolean;
  rate?: number;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (error?: any) => void;
}

/**
 * Speak text out loud using the browser's speech synthesis engine
 */
export function speakText(
  text: string,
  options?: SpeakOptions
): () => void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    console.warn('Speech synthesis is not supported in this browser.');
    options?.onError?.(new Error('Speech synthesis not supported'));
    return () => {};
  }

  // Cancel any running speech before starting fresh
  stopSpeaking();

  const clean = options?.concise !== false
    ? extractConciseSpeech(text, 2)
    : cleanTextForSpeech(text);

  if (!clean) {
    options?.onEnd?.();
    return () => {};
  }

  const utterance = new SpeechSynthesisUtterance(clean);
  activeUtterance = utterance;

  // Snappy, modern conversational pace (1.25x cuts reading time dramatically)
  utterance.rate = options?.rate ?? 1.25;
  utterance.pitch = 1.0;

  const voice = getBestVoice();
  if (voice) {
    utterance.voice = voice;
  }

  utterance.onstart = () => {
    options?.onStart?.();
  };

  utterance.onend = () => {
    activeUtterance = null;
    options?.onEnd?.();
  };

  utterance.onerror = (e) => {
    activeUtterance = null;
    // 'canceled' / 'interrupted' are expected when user stops or starts another prompt
    if (e.error !== 'canceled' && e.error !== 'interrupted') {
      console.warn('Speech synthesis utterance error:', e);
      options?.onError?.(e);
    } else {
      options?.onEnd?.();
    }
  };

  // Chromium bug workaround: voices might not be loaded initially
  if (window.speechSynthesis.getVoices().length === 0) {
    window.speechSynthesis.onvoiceschanged = () => {
      const updatedVoice = getBestVoice();
      if (updatedVoice) {
        utterance.voice = updatedVoice;
      }
    };
  }

  window.speechSynthesis.speak(utterance);

  return stopSpeaking;
}
