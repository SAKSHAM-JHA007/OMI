import { LocalSmartCamPrediction, shouldEscalateToVisionSearch } from './identify';

export type SmartCamActionType = 'speak_alert' | 'email_alert' | 'log_only';

export interface SmartCamClassConfig {
  id: string;
  name: string;
  action: SmartCamActionType;
  actionMessage?: string;
}

export interface SmartCamClassState extends SmartCamClassConfig {
  sampleCount: number;
  thumbnails: string[];
}

export interface SmartCamPrediction extends LocalSmartCamPrediction {
  classId: string | null;
  label: string;
  confidence: number;
  escalate: boolean;
  action?: SmartCamActionType;
  actionMessage?: string;
}

const GRID_SIZE = 8; // 8x8 spatial RGB = 192 features + 16 luminance histogram bins = 208 dims
const LUM_BINS = 16;

/**
 * Extracts an L2-normalized spatial RGB + luminance histogram descriptor from RGBA pixel data.
 * Runs cleanly in browser (<canvas> ImageData) and Node.js without external ML runtime dependencies.
 */
export function extractVisualDescriptorFromRgba(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number
): number[] {
  if (width <= 0 || height <= 0 || pixels.length < width * height * 4) {
    return new Array(GRID_SIZE * GRID_SIZE * 3 + LUM_BINS).fill(0);
  }

  const rgbGrid = new Float64Array(GRID_SIZE * GRID_SIZE * 3);
  const cellCounts = new Uint32Array(GRID_SIZE * GRID_SIZE);
  const lumHist = new Float64Array(LUM_BINS);

  const stepX = Math.max(1, Math.floor(width / 64));
  const stepY = Math.max(1, Math.floor(height / 64));
  let totalSamples = 0;

  for (let y = 0; y < height; y += stepY) {
    const gy = Math.min(GRID_SIZE - 1, Math.floor((y / height) * GRID_SIZE));
    for (let x = 0; x < width; x += stepX) {
      const gx = Math.min(GRID_SIZE - 1, Math.floor((x / width) * GRID_SIZE));
      const idx = (y * width + x) * 4;
      const r = pixels[idx] / 255;
      const g = pixels[idx + 1] / 255;
      const b = pixels[idx + 2] / 255;

      const cellIdx = gy * GRID_SIZE + gx;
      const base = cellIdx * 3;
      rgbGrid[base] += r;
      rgbGrid[base + 1] += g;
      rgbGrid[base + 2] += b;
      cellCounts[cellIdx]++;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const bin = Math.min(LUM_BINS - 1, Math.floor(lum * LUM_BINS));
      lumHist[bin] += 1;
      totalSamples++;
    }
  }

  const vector: number[] = [];
  for (let c = 0; c < GRID_SIZE * GRID_SIZE; c++) {
    const count = cellCounts[c] || 1;
    vector.push(rgbGrid[c * 3] / count, rgbGrid[c * 3 + 1] / count, rgbGrid[c * 3 + 2] / count);
  }
  const lumDenom = totalSamples || 1;
  for (let b = 0; b < LUM_BINS; b++) {
    vector.push(lumHist[b] / lumDenom);
  }

  // L2-normalize so cosine similarity reduces to dot product
  let normSq = 0;
  for (let i = 0; i < vector.length; i++) {
    normSq += vector[i] * vector[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < vector.length; i++) {
    vector[i] = vector[i] / norm;
  }

  return vector;
}

function dotSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return Math.max(0, Math.min(1, sum));
}

interface InternalClassRecord {
  config: SmartCamClassConfig;
  samples: number[][];
  thumbnails: string[];
  centroid: number[] | null;
}

/**
 * In-browser teachable edge classifier implementing Define → Collect → Train → Test → Act.
 */
export class SmartCamEdgeClassifier {
  private classes = new Map<string, InternalClassRecord>();
  private isTrained = false;

  addClass(
    name: string,
    action: SmartCamActionType = 'speak_alert',
    actionMessage?: string
  ): SmartCamClassState {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('Class name cannot be empty.');
    }
    const id = `cls_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const record: InternalClassRecord = {
      config: { id, name: trimmed, action, actionMessage },
      samples: [],
      thumbnails: [],
      centroid: null,
    };
    this.classes.set(id, record);
    this.isTrained = false;
    return this.toClassState(record);
  }

  removeClass(classId: string): void {
    this.classes.delete(classId);
    this.isTrained = false;
  }

  updateClassAction(classId: string, action: SmartCamActionType, actionMessage?: string): void {
    const rec = this.classes.get(classId);
    if (!rec) return;
    rec.config.action = action;
    rec.config.actionMessage = actionMessage;
  }

  addSample(classId: string, descriptor: number[], thumbnail?: string): number {
    const rec = this.classes.get(classId);
    if (!rec) {
      throw new Error(`Unknown SmartCam class: ${classId}`);
    }
    rec.samples.push(descriptor);
    if (thumbnail) {
      rec.thumbnails = [...rec.thumbnails.slice(-3), thumbnail];
    }
    this.isTrained = false;
    return rec.samples.length;
  }

  listClasses(): SmartCamClassState[] {
    return Array.from(this.classes.values()).map((r) => this.toClassState(r));
  }

  get trained(): boolean {
    return this.isTrained;
  }

  train(): { classCount: number; sampleCount: number } {
    let classCount = 0;
    let sampleCount = 0;

    for (const rec of this.classes.values()) {
      if (rec.samples.length === 0) {
        rec.centroid = null;
        continue;
      }
      const dims = rec.samples[0].length;
      const centroid = new Array<number>(dims).fill(0);
      for (const s of rec.samples) {
        for (let i = 0; i < dims; i++) {
          centroid[i] += s[i];
        }
      }
      let normSq = 0;
      for (let i = 0; i < dims; i++) {
        centroid[i] /= rec.samples.length;
        normSq += centroid[i] * centroid[i];
      }
      const norm = Math.sqrt(normSq) || 1;
      for (let i = 0; i < dims; i++) {
        centroid[i] /= norm;
      }
      rec.centroid = centroid;
      classCount++;
      sampleCount += rec.samples.length;
    }

    if (classCount === 0 || sampleCount === 0) {
      throw new Error('Collect at least one visual sample before training.');
    }

    this.isTrained = true;
    return { classCount, sampleCount };
  }

  predict(descriptor: number[]): SmartCamPrediction {
    if (!this.isTrained) {
      return {
        classId: null,
        label: 'Unknown',
        confidence: 0,
        escalate: true,
      };
    }

    const classScores: Array<{ rec: InternalClassRecord; maxSim: number }> = [];
    for (const rec of this.classes.values()) {
      if (!rec.centroid || rec.samples.length === 0) continue;
      let maxSim = dotSimilarity(descriptor, rec.centroid);
      for (const sample of rec.samples) {
        const sim = dotSimilarity(descriptor, sample);
        if (sim > maxSim) maxSim = sim;
      }
      classScores.push({ rec, maxSim });
    }

    if (classScores.length === 0) {
      return {
        classId: null,
        label: 'Unknown',
        confidence: 0,
        escalate: true,
      };
    }

    classScores.sort((a, b) => b.maxSim - a.maxSim);
    const best = classScores[0];

    let confidence: number;
    if (classScores.length === 1) {
      // Single-class similarity mapping: high match (>0.92) gives >=0.75, dissimilar (<0.85) drops <0.70
      confidence = Math.max(0, Math.min(0.99, (best.maxSim - 0.55) / 0.45));
    } else {
      const temp = 0.08;
      const exps = classScores.map((c) => Math.exp((c.maxSim - best.maxSim) / temp));
      const sumExp = exps.reduce((acc, v) => acc + v, 0) || 1;
      const softmaxProb = exps[0] / sumExp;
      const simGate = Math.max(0, Math.min(1, (best.maxSim - 0.6) / 0.38));
      confidence = Math.max(0, Math.min(0.99, softmaxProb * simGate));
    }

    const roundedConfidence = Math.round(confidence * 100) / 100;
    const escalate = shouldEscalateToVisionSearch({
      label: best.rec.config.name,
      confidence: roundedConfidence,
    });

    if (escalate) {
      return {
        classId: best.rec.config.id,
        label: roundedConfidence < 0.45 ? 'Unknown' : best.rec.config.name,
        confidence: roundedConfidence,
        escalate: true,
      };
    }

    return {
      classId: best.rec.config.id,
      label: best.rec.config.name,
      confidence: roundedConfidence,
      escalate: false,
      action: best.rec.config.action,
      actionMessage: best.rec.config.actionMessage,
    };
  }

  private toClassState(rec: InternalClassRecord): SmartCamClassState {
    return {
      ...rec.config,
      sampleCount: rec.samples.length,
      thumbnails: rec.thumbnails,
    };
  }
}
