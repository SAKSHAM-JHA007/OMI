'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { VisionIdentifyResult } from '@/lib/vision/identify';
import {
  SmartCamActionType,
  SmartCamClassState,
  SmartCamEdgeClassifier,
  SmartCamPrediction,
  extractVisualDescriptorFromRgba,
} from '@/lib/vision/smartcamClassifier';
import { speakText, stopSpeaking } from '@/lib/tts';

export interface VisionScanPayload extends VisionIdentifyResult {
  conversationId: string;
}

interface SmartCamLensProps {
  isOpen: boolean;
  onClose: () => void;
  conversationId: string;
  initialQuery?: string;
  autoCapture?: boolean;
  liveNarrate?: boolean;
  onResultIdentified: (result: VisionScanPayload) => void;
  onAskFollowUp: (result: VisionScanPayload) => void;
  onTriggerActionPrompt?: (promptText: string, scan?: VisionScanPayload) => void;
  onSpeechStateChange?: (speaking: boolean) => void;
}

const MAX_CLIENT_BYTES = 3.8 * 1024 * 1024;
const ACTION_COOLDOWN_MS = 6000;
const SCENE_CHANGE_THRESHOLD = 0.94;

function cosineDot(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += a[i] * b[i];
  return sum;
}

export const SmartCamLens: React.FC<SmartCamLensProps> = ({
  isOpen,
  onClose,
  conversationId,
  initialQuery = '',
  autoCapture = false,
  liveNarrate = false,
  onResultIdentified,
  onAskFollowUp,
  onTriggerActionPrompt,
  onSpeechStateChange,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const autoCapturedRef = useRef(false);
  const classifierRef = useRef<SmartCamEdgeClassifier>(new SmartCamEdgeClassifier());
  const liveLoopRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const narratorLoopRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastActionTriggerRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const lastSceneDescRef = useRef<number[] | null>(null);
  const lastSpokenObjectsKeyRef = useRef<string>('');
  const isEscalatingRef = useRef(false);
  const isAnalyzingRef = useRef(false);

  const [mode, setMode] = useState<'vision' | 'smartcam'>('vision');
  const [permissionState, setPermissionState] = useState<
    'checking' | 'prompt' | 'granted' | 'denied' | 'unsupported'
  >('checking');
  const [cameraStatus, setCameraStatus] = useState<'initializing' | 'ready' | 'unavailable'>('initializing');
  const [cameraError, setCameraError] = useState('');
  const [capturedPreview, setCapturedPreview] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isLiveNarrating, setIsLiveNarrating] = useState(liveNarrate);
  const [analyzeError, setAnalyzeError] = useState('');
  const [result, setResult] = useState<VisionScanPayload | null>(null);
  const [copiedSpecs, setCopiedSpecs] = useState(false);
  const [savedMemory, setSavedMemory] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveErrorMsg, setSaveErrorMsg] = useState('');
  const [isSpeakingLocal, setIsSpeakingLocal] = useState(false);
  const [simulateSmartCamEscalation, setSimulateSmartCamEscalation] = useState(false);

  // SmartCam Edge Teachable Workflow state (Define -> Collect -> Train -> Test -> Act)
  const [smartClasses, setSmartClasses] = useState<SmartCamClassState[]>([]);
  const [newClassName, setNewClassName] = useState('');
  const [newClassAction, setNewClassAction] = useState<SmartCamActionType>('speak_alert');
  const [isTrained, setIsTrained] = useState(false);
  const [trainStatus, setTrainStatus] = useState('');
  const [isLiveTesting, setIsLiveTesting] = useState(false);
  const [autoEscalateUnknown, setAutoEscalateUnknown] = useState(true);
  const [livePrediction, setLivePrediction] = useState<SmartCamPrediction | null>(null);
  const [smartCamAlertLog, setSmartCamAlertLog] = useState<string>('');

  const stopLiveLoop = useCallback(() => {
    if (liveLoopRef.current) {
      clearInterval(liveLoopRef.current);
      liveLoopRef.current = null;
    }
    setIsLiveTesting(false);
  }, []);

  const stopNarratorLoop = useCallback(() => {
    if (narratorLoopRef.current) {
      clearInterval(narratorLoopRef.current);
      narratorLoopRef.current = null;
    }
  }, []);

  const stopCameraStream = useCallback(() => {
    stopLiveLoop();
    stopNarratorLoop();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, [stopLiveLoop, stopNarratorLoop]);

  const startCameraStream = useCallback(async () => {
    stopCameraStream();
    setCameraStatus('initializing');
    setCameraError('');

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setPermissionState('unsupported');
      setCameraStatus('unavailable');
      setCameraError('Camera API unavailable in this browser. Upload a JPEG or PNG image instead.');
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (constraintErr: any) {
        if (constraintErr?.name === 'OverconstrainedError' || constraintErr?.name === 'NotFoundError') {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } else {
          throw constraintErr;
        }
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      }
      setPermissionState('granted');
      setCameraStatus('ready');
    } catch (err: any) {
      setCameraStatus('unavailable');
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setPermissionState('denied');
        setCameraError(
          'Camera permission denied. Allow camera access in your browser site settings and click Retry, or upload an image below.'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setPermissionState('unsupported');
        setCameraError('No camera detected on this device. Upload a JPEG or PNG image below.');
      } else {
        setPermissionState('prompt');
        setCameraError('Click "Grant Camera Permission" below to allow OMI to see through your camera.');
      }
    }
  }, [stopCameraStream]);

  // Monitor browser camera permission state & auto-request on open
  useEffect(() => {
    if (!isOpen) {
      stopCameraStream();
      stopSpeaking();
      setIsSpeakingLocal(false);
      onSpeechStateChange?.(false);
      return;
    }

    setQuery(initialQuery);
    setResult(null);
    setCapturedPreview(null);
    setAnalyzeError('');
    setSavedMemory('idle');
    setSaveErrorMsg('');
    setCopiedSpecs(false);
    setIsLiveNarrating(liveNarrate);
    autoCapturedRef.current = false;
    isEscalatingRef.current = false;
    lastSceneDescRef.current = null;
    lastSpokenObjectsKeyRef.current = '';

    let permStatusObj: PermissionStatus | null = null;
    let cancelled = false;

    const initPermissionAndCamera = async () => {
      if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
        try {
          permStatusObj = await navigator.permissions.query({ name: 'camera' as PermissionName });
          if (cancelled) return;
          setPermissionState(permStatusObj.state);
          permStatusObj.onchange = () => {
            if (!permStatusObj || cancelled) return;
            setPermissionState(permStatusObj.state);
            if (permStatusObj.state === 'granted') {
              startCameraStream();
            }
          };
        } catch {
          // Permissions API for 'camera' not supported in this browser; proceed directly to getUserMedia
        }
      }
      if (!cancelled) {
        startCameraStream();
      }
    };

    initPermissionAndCamera();

    return () => {
      cancelled = true;
      if (permStatusObj) permStatusObj.onchange = null;
      stopCameraStream();
    };
  }, [isOpen, initialQuery, liveNarrate, startCameraStream, stopCameraStream, onSpeechStateChange]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const speakSummary = useCallback(
    (summaryText: string) => {
      if (!summaryText) return;
      speakText(summaryText, {
        concise: true,
        onStart: () => {
          setIsSpeakingLocal(true);
          onSpeechStateChange?.(true);
        },
        onEnd: () => {
          setIsSpeakingLocal(false);
          onSpeechStateChange?.(false);
        },
        onError: () => {
          setIsSpeakingLocal(false);
          onSpeechStateChange?.(false);
        },
      });
    },
    [onSpeechStateChange]
  );

  const captureVideoSnapshot = useCallback((maxDim = 1024): { dataUrl: string; descriptor: number[] } | null => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return null;

    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);

    const featW = 64;
    const featH = 64;
    const featCanvas = document.createElement('canvas');
    featCanvas.width = featW;
    featCanvas.height = featH;
    const featCtx = featCanvas.getContext('2d');
    let descriptor: number[] = [];
    if (featCtx) {
      featCtx.drawImage(video, 0, 0, featW, featH);
      const imgData = featCtx.getImageData(0, 0, featW, featH);
      descriptor = extractVisualDescriptorFromRgba(imgData.data, featW, featH);
    }

    return { dataUrl, descriptor };
  }, []);

  const analyzeImageDataUrl = useCallback(
    async (
      dataUrl: string,
      opts?: { localPredictionOverride?: { label?: string; confidence?: number }; keepStreamAlive?: boolean }
    ) => {
      if (isAnalyzingRef.current) return;
      isAnalyzingRef.current = true;

      if (!opts?.keepStreamAlive) {
        setCapturedPreview(dataUrl);
        stopCameraStream();
      }

      setIsAnalyzing(true);
      setAnalyzeError('');
      if (!opts?.keepStreamAlive) {
        setResult(null);
      }
      setSavedMemory('idle');
      setCopiedSpecs(false);

      try {
        const localPrediction =
          opts?.localPredictionOverride ??
          (simulateSmartCamEscalation ? { label: 'Unknown Object', confidence: 0.42 } : undefined);

        const res = await fetch('/api/vision/identify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageBase64: dataUrl,
            userQuery:
              query.trim() ||
              (opts?.keepStreamAlive
                ? 'Name and briefly describe every object currently visible in the camera frame.'
                : undefined),
            conversationId: conversationId || undefined,
            localPrediction,
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `Vision request failed (${res.status})`);
        }

        const scanPayload: VisionScanPayload = {
          ...data,
          conversationId: data.conversationId || conversationId,
        };
        setResult(scanPayload);
        onResultIdentified(scanPayload);

        const spokenKey = (scanPayload.detected_objects || [])
          .map((o) => o.name.toLowerCase())
          .sort()
          .join('|') || scanPayload.object_name.toLowerCase();

        if (!opts?.keepStreamAlive || spokenKey !== lastSpokenObjectsKeyRef.current) {
          lastSpokenObjectsKeyRef.current = spokenKey;
          const objectNames = (scanPayload.detected_objects || []).map((o) => o.name).join(', ');
          const speechText =
            scanPayload.summary ||
            (objectNames ? `I see ${objectNames}.` : `I see ${scanPayload.object_name}.`);
          speakSummary(speechText);
        }
      } catch (err: any) {
        setAnalyzeError(err?.message || 'Failed to identify object.');
      } finally {
        isAnalyzingRef.current = false;
        setIsAnalyzing(false);
      }
    },
    [query, conversationId, simulateSmartCamEscalation, stopCameraStream, onResultIdentified, speakSummary]
  );

  const handleCaptureFrame = useCallback(() => {
    if (isAnalyzingRef.current) return;
    const snap = captureVideoSnapshot(1024);
    if (!snap) {
      setAnalyzeError('Camera feed is still warming up. Wait a second or upload an image.');
      return;
    }
    lastSceneDescRef.current = snap.descriptor;
    analyzeImageDataUrl(snap.dataUrl, { keepStreamAlive: isLiveNarrating });
  }, [captureVideoSnapshot, analyzeImageDataUrl, isLiveNarrating]);

  // Live Narrator loop: watches camera & describes each newly seen object automatically
  useEffect(() => {
    stopNarratorLoop();
    if (!isOpen || mode !== 'vision' || !isLiveNarrating || cameraStatus !== 'ready' || capturedPreview) {
      return;
    }

    const runLiveCheck = () => {
      if (isAnalyzingRef.current) return;
      const snap = captureVideoSnapshot(1024);
      if (!snap || snap.descriptor.length === 0) return;

      const prevDesc = lastSceneDescRef.current;
      const similarity = prevDesc ? cosineDot(prevDesc, snap.descriptor) : 0;
      if (!prevDesc || similarity < SCENE_CHANGE_THRESHOLD) {
        lastSceneDescRef.current = snap.descriptor;
        analyzeImageDataUrl(snap.dataUrl, { keepStreamAlive: true });
      }
    };

    const initialTimer = setTimeout(runLiveCheck, 600);
    narratorLoopRef.current = setInterval(runLiveCheck, 2500);

    return () => {
      clearTimeout(initialTimer);
      stopNarratorLoop();
    };
  }, [
    isOpen,
    mode,
    isLiveNarrating,
    cameraStatus,
    capturedPreview,
    captureVideoSnapshot,
    analyzeImageDataUrl,
    stopNarratorLoop,
  ]);

  const handleVideoLoadedData = () => {
    if (
      autoCapture &&
      !isLiveNarrating &&
      !autoCapturedRef.current &&
      !capturedPreview &&
      !isAnalyzingRef.current &&
      mode === 'vision'
    ) {
      autoCapturedRef.current = true;
      setTimeout(() => {
        handleCaptureFrame();
      }, 450);
    }
  };

  const compressImageFileToDataUrl = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read selected image file.'));
      reader.onload = () => {
        const rawUrl = String(reader.result || '');
        if (file.size <= MAX_CLIENT_BYTES && (file.type === 'image/jpeg' || file.type === 'image/png')) {
          resolve(rawUrl);
          return;
        }
        const img = new Image();
        img.onerror = () => reject(new Error('Invalid image file.'));
        img.onload = () => {
          const maxDim = 1024;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Canvas context unavailable.'));
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.src = rawUrl;
      };
      reader.readAsDataURL(file);
    });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!['image/jpeg', 'image/png', 'image/jpg'].includes(file.type.toLowerCase())) {
      setAnalyzeError('Please select a JPEG or PNG image.');
      return;
    }

    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      setIsLiveNarrating(false);
      await analyzeImageDataUrl(dataUrl);
    } catch (err: any) {
      setAnalyzeError(err?.message || 'Unable to process image.');
    }
  };

  const handleCopySpecs = async () => {
    if (!result) return;
    const origin = result.manufacturer_or_origin || result.brand_or_origin;
    const objectsLines = (result.detected_objects || []).map(
      (o) => `• ${o.name} [${o.category}] (${Math.round((o.confidence ?? 0) * 100)}%): ${o.description}`
    );
    const lines = [
      `${result.object_name} (${origin})`,
      `Category: ${result.category} | Confidence: ${Math.round((result.confidence ?? 0) * 100)}%`,
      result.summary,
      ...(objectsLines.length ? ['', 'Objects in View:', ...objectsLines] : []),
      '',
      ...result.specifications.map((s) => `${s.label}: ${s.value}`),
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    setCopiedSpecs(true);
    setTimeout(() => setCopiedSpecs(false), 2000);
  };

  const handleSaveToMemory = async (scanToSave?: VisionScanPayload) => {
    const target = scanToSave || result;
    if (!target || savedMemory === 'saving' || savedMemory === 'saved') return;
    setSavedMemory('saving');
    setSaveErrorMsg('');

    const origin = target.manufacturer_or_origin || target.brand_or_origin || target.category;
    const conciseFact = `Scanned ${target.object_name} (${origin}): ${target.summary}`.slice(0, 298);
    try {
      const res = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: conciseFact }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Could not save to memory.');
      }
      setSavedMemory('saved');
    } catch (err: any) {
      setSavedMemory('error');
      setSaveErrorMsg(err?.message || 'Failed to save.');
    }
  };

  const handleRecommendedAction = (actionLabel: string) => {
    if (!result) return;
    const lower = actionLabel.toLowerCase();
    if (lower.includes('save') && lower.includes('memory')) {
      handleSaveToMemory(result);
      return;
    }
    stopSpeaking();
    onSpeechStateChange?.(false);
    if (onTriggerActionPrompt) {
      onTriggerActionPrompt(
        `${actionLabel} for ${result.object_name} (${result.manufacturer_or_origin || result.brand_or_origin})`,
        result
      );
    } else {
      onAskFollowUp(result);
    }
  };

  const handleRescan = () => {
    stopSpeaking();
    setIsSpeakingLocal(false);
    onSpeechStateChange?.(false);
    setResult(null);
    setCapturedPreview(null);
    setAnalyzeError('');
    setSavedMemory('idle');
    isEscalatingRef.current = false;
    lastSceneDescRef.current = null;
    startCameraStream();
  };

  // --- SmartCam Edge Workflow Handlers (Define -> Collect -> Train -> Test -> Act) ---
  const handleAddSmartClass = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClassName.trim()) return;
    try {
      classifierRef.current.addClass(newClassName, newClassAction);
      setSmartClasses(classifierRef.current.listClasses());
      setNewClassName('');
      setIsTrained(false);
      setTrainStatus('');
    } catch (err: any) {
      setAnalyzeError(err?.message || 'Could not add class.');
    }
  };

  const handleRemoveSmartClass = (classId: string) => {
    stopLiveLoop();
    classifierRef.current.removeClass(classId);
    setSmartClasses(classifierRef.current.listClasses());
    setIsTrained(false);
    setLivePrediction(null);
  };

  const handleCollectSample = (classId: string) => {
    const snap = captureVideoSnapshot(240);
    if (!snap || snap.descriptor.length === 0) {
      setAnalyzeError('Camera feed must be active to collect visual samples.');
      return;
    }
    classifierRef.current.addSample(classId, snap.descriptor, snap.dataUrl);
    setSmartClasses(classifierRef.current.listClasses());
    setIsTrained(false);
    setTrainStatus('');
  };

  const handleTrainSmartCam = () => {
    try {
      const stats = classifierRef.current.train();
      setIsTrained(true);
      setTrainStatus(
        `Trained ${stats.classCount} class${stats.classCount === 1 ? '' : 'es'} · ${stats.sampleCount} samples`
      );
      setAnalyzeError('');
    } catch (err: any) {
      setAnalyzeError(err?.message || 'Collect at least one sample before training.');
    }
  };

  const handleToggleLiveTest = () => {
    if (isLiveTesting) {
      stopLiveLoop();
      return;
    }
    if (!classifierRef.current.trained) {
      setAnalyzeError('Train the SmartCam classifier before starting live detection.');
      return;
    }

    setAnalyzeError('');
    setIsLiveTesting(true);

    liveLoopRef.current = setInterval(() => {
      const snap = captureVideoSnapshot(320);
      if (!snap || snap.descriptor.length === 0) return;

      const pred = classifierRef.current.predict(snap.descriptor);
      setLivePrediction(pred);

      if (pred.escalate && autoEscalateUnknown && !isEscalatingRef.current) {
        isEscalatingRef.current = true;
        stopLiveLoop();
        setSmartCamAlertLog(
          `Confidence ${Math.round(pred.confidence * 100)}% (<70%) — Escalating "${pred.label}" to Gemini Vision Search...`
        );
        setMode('vision');
        analyzeImageDataUrl(snap.dataUrl, {
          localPredictionOverride: { label: pred.label, confidence: pred.confidence },
        });
        return;
      }

      if (!pred.escalate && pred.action && pred.action !== 'log_only') {
        const now = Date.now();
        const key = `${pred.classId}:${pred.action}`;
        if (lastActionTriggerRef.current.key !== key || now - lastActionTriggerRef.current.at > ACTION_COOLDOWN_MS) {
          lastActionTriggerRef.current = { key, at: now };
          if (pred.action === 'speak_alert') {
            const msg = `SmartCam detected ${pred.label} at ${Math.round(pred.confidence * 100)} percent confidence.`;
            setSmartCamAlertLog(`🔊 Voice Alert: ${msg}`);
            speakSummary(msg);
          } else if (pred.action === 'email_alert') {
            const msg = `Draft a concise notification email reporting SmartCam edge detection of "${pred.label}" (${Math.round(pred.confidence * 100)}% confidence).`;
            setSmartCamAlertLog(`✉ Email Alert triggered for "${pred.label}"`);
            stopLiveLoop();
            if (onTriggerActionPrompt) {
              onTriggerActionPrompt(msg);
            }
          }
        }
      }
    }, 350);
  };

  if (!isOpen) return null;

  const originLabel = result?.manufacturer_or_origin || result?.brand_or_origin;

  return (
    <div
      className="modal-overlay vision-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="OMI Vision Search"
    >
      <div className="vision-hud-card" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="vision-hud-header">
          <div className="vision-hud-title-group">
            <span className="vision-hud-dot" />
            <div>
              <h2>OMI Vision Lens</h2>
              <p className="vision-hud-subtitle">
                Camera Permission: <strong style={{ color: '#9af1ff' }}>{permissionState.toUpperCase()}</strong> · Live Multi-Object &amp; Spec Search
              </p>
            </div>
          </div>

          <div className="vision-hud-header-actions">
            <div className="vision-mode-tabs" role="tablist" aria-label="Vision mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'vision'}
                className={`vision-mode-tab ${mode === 'vision' ? 'active' : ''}`}
                onClick={() => {
                  stopLiveLoop();
                  setMode('vision');
                }}
              >
                Vision Search
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'smartcam'}
                className={`vision-mode-tab ${mode === 'smartcam' ? 'active' : ''}`}
                onClick={() => {
                  setIsLiveNarrating(false);
                  setCapturedPreview(null);
                  setResult(null);
                  setMode('smartcam');
                  if (cameraStatus !== 'ready') startCameraStream();
                }}
              >
                SmartCam Edge
              </button>
            </div>

            <button type="button" className="close-btn" onClick={onClose} aria-label="Close Vision Lens">
              ✕
            </button>
          </div>
        </div>

        {/* Viewfinder / Captured Frame */}
        <div className="vision-viewfinder">
          <span className="vision-bracket tl" aria-hidden="true" />
          <span className="vision-bracket tr" aria-hidden="true" />
          <span className="vision-bracket bl" aria-hidden="true" />
          <span className="vision-bracket br" aria-hidden="true" />
          <span className="vision-reticle" aria-hidden="true" />

          {(isAnalyzing || isLiveTesting || isLiveNarrating) && cameraStatus === 'ready' && (
            <div className="vision-scan-beam" aria-hidden="true" />
          )}

          {capturedPreview && mode === 'vision' ? (
            <img src={capturedPreview} alt="Captured object frame" className="vision-media" />
          ) : cameraStatus !== 'unavailable' ? (
            <video
              ref={videoRef}
              className="vision-media"
              autoPlay
              playsInline
              muted
              onLoadedMetadata={() => {
                videoRef.current?.play().catch(() => {});
              }}
              onLoadedData={handleVideoLoadedData}
            />
          ) : (
            <div className="vision-fallback-box">
              <div className="vision-fallback-icon">◎</div>
              <p>{cameraError || 'OMI needs camera permission to see objects around you.'}</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', justifyContent: 'center' }}>
                {permissionState !== 'unsupported' && (
                  <button
                    type="button"
                    className="vision-capture-btn"
                    onClick={startCameraStream}
                  >
                    {permissionState === 'denied' ? '↺ Retry Camera Permission' : '◎ Grant Camera Permission'}
                  </button>
                )}
                <button
                  type="button"
                  className="vision-upload-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Upload JPEG / PNG Frame
                </button>
              </div>
            </div>
          )}

          {cameraStatus === 'initializing' && !capturedPreview && (
            <div className="vision-status-pill">
              Requesting camera permission... please click Allow if prompted
            </div>
          )}

          {isAnalyzing && (
            <div className="vision-status-pill scanning">Identifying objects in camera...</div>
          )}

          {mode === 'vision' && isLiveNarrating && !isAnalyzing && cameraStatus === 'ready' && (
            <div className="vision-status-pill scanning">
              Live Narrator active · Watching for objects
            </div>
          )}

          {mode === 'smartcam' && isLiveTesting && livePrediction && (
            <div className={`vision-status-pill ${livePrediction.escalate ? '' : 'scanning'}`}>
              {livePrediction.label} · {Math.round(livePrediction.confidence * 100)}%
            </div>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png"
          onChange={handleFileChange}
          style={{ display: 'none' }}
        />

        {/* Mode 1: Vision Search Controls */}
        {mode === 'vision' && (
          <div className="vision-controls-row">
            <input
              type="text"
              className="vision-query-input"
              placeholder="Optional focus query (e.g. Name every object or check specs)"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              disabled={isAnalyzing}
              aria-label="Optional object context query"
            />

            {cameraStatus === 'ready' && !capturedPreview && (
              <button
                type="button"
                className={`vision-secondary-btn ${isLiveNarrating ? 'live-active' : ''}`}
                onClick={() => {
                  lastSceneDescRef.current = null;
                  setIsLiveNarrating((v) => !v);
                }}
                title="Continuously tell the name and details of each object seen in camera"
              >
                {isLiveNarrating ? '◉ Live Narrator: ON' : '○ Live Narrator'}
              </button>
            )}

            <label className="vision-smartcam-toggle" title="Simulate SmartCam <70% confidence escalation">
              <input
                type="checkbox"
                checked={simulateSmartCamEscalation}
                onChange={(e) => setSimulateSmartCamEscalation(e.target.checked)}
              />
              <span>&lt;70% Escalation</span>
            </label>

            {!capturedPreview && cameraStatus === 'ready' && (
              <button
                type="button"
                className="vision-capture-btn"
                onClick={handleCaptureFrame}
                disabled={isAnalyzing}
              >
                ◎ Scan Objects &amp; Specs
              </button>
            )}

            <button
              type="button"
              className="vision-secondary-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={isAnalyzing}
            >
              Upload Image
            </button>

            {capturedPreview && !isAnalyzing && (
              <button type="button" className="vision-secondary-btn" onClick={handleRescan}>
                ↺ Rescan Live
              </button>
            )}
          </div>
        )}

        {/* Mode 2: Teachable Edge Vision (Define -> Collect -> Train -> Test -> Act) */}
        {mode === 'smartcam' && (
          <section className="smartcam-panel" aria-label="Teachable SmartCam Edge Workflow">
            <div className="smartcam-header-row">
              <span className="smartcam-workflow-label">
                Define → Collect → Train → Test → Act
              </span>
              <label className="vision-smartcam-toggle">
                <input
                  type="checkbox"
                  checked={autoEscalateUnknown}
                  onChange={(e) => setAutoEscalateUnknown(e.target.checked)}
                />
                <span>Auto-escalate &lt;70% to Gemini</span>
              </label>
            </div>

            <form className="smartcam-define-row" onSubmit={handleAddSmartClass}>
              <input
                type="text"
                className="vision-query-input"
                placeholder="Class name (e.g. Helmet, Healthy Plant, Arduino)"
                value={newClassName}
                onChange={(e) => setNewClassName(e.target.value)}
                aria-label="New SmartCam class name"
              />
              <select
                className="smartcam-select"
                value={newClassAction}
                onChange={(e) => setNewClassAction(e.target.value as SmartCamActionType)}
                aria-label="Automated action on detection"
              >
                <option value="speak_alert">Action: Speak Alert</option>
                <option value="email_alert">Action: Draft Email Alert</option>
                <option value="log_only">Action: Log Only</option>
              </select>
              <button type="submit" className="vision-capture-btn">
                + Define Class
              </button>
            </form>

            {smartClasses.length === 0 ? (
              <p className="smartcam-empty-hint">
                Define 1 or more classes above, capture webcam samples for each, then train locally in your browser.
              </p>
            ) : (
              <div className="smartcam-classes-grid">
                {smartClasses.map((cls) => (
                  <div key={cls.id} className="smartcam-class-card">
                    <div className="smartcam-class-top">
                      <div>
                        <strong>{cls.name}</strong>
                        <span className="smartcam-class-meta">
                          {cls.sampleCount} sample{cls.sampleCount === 1 ? '' : 's'} ·{' '}
                          {cls.action === 'speak_alert'
                            ? 'Voice Alert'
                            : cls.action === 'email_alert'
                            ? 'Email Alert'
                            : 'Log'}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="vision-context-clear"
                        onClick={() => handleRemoveSmartClass(cls.id)}
                        aria-label={`Remove class ${cls.name}`}
                      >
                        ✕
                      </button>
                    </div>

                    <div className="smartcam-class-bottom">
                      <div className="smartcam-thumbs">
                        {cls.thumbnails.map((src, i) => (
                          <img key={i} src={src} alt={`${cls.name} sample ${i + 1}`} className="smartcam-thumb" />
                        ))}
                      </div>
                      <button
                        type="button"
                        className="vision-secondary-btn"
                        onClick={() => handleCollectSample(cls.id)}
                        disabled={cameraStatus !== 'ready' || isLiveTesting}
                      >
                        + Capture Sample
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="smartcam-train-bar">
              <button
                type="button"
                className="vision-secondary-btn"
                onClick={handleTrainSmartCam}
                disabled={smartClasses.every((c) => c.sampleCount === 0) || isLiveTesting}
              >
                ⚡ Train In-Browser
              </button>

              <button
                type="button"
                className="vision-capture-btn"
                onClick={handleToggleLiveTest}
                disabled={!isTrained || cameraStatus !== 'ready'}
              >
                {isLiveTesting ? '⏹ Stop Live Test' : '▶ Start Live Test & Act'}
              </button>

              {trainStatus && <span className="smartcam-train-badge">✓ {trainStatus}</span>}
            </div>

            {livePrediction && (
              <div className="smartcam-prediction-bar">
                <span>
                  Live Detection: <strong>{livePrediction.label}</strong>
                </span>
                <span className="vision-confidence-badge">
                  {Math.round(livePrediction.confidence * 100)}%
                </span>
              </div>
            )}

            {smartCamAlertLog && <div className="smartcam-alert-log">{smartCamAlertLog}</div>}
          </section>
        )}

        {analyzeError && (
          <div className="vision-error-banner" role="alert">
            <span>⚠ {analyzeError}</span>
          </div>
        )}

        {/* Spec & Multi-Object Overlay Card */}
        {result && mode === 'vision' && (
          <section className="vision-spec-card" aria-label="Object Specifications">
            <div className="vision-spec-top">
              <div>
                <div className="vision-badges-row">
                  <span className="vision-category-badge">{result.category}</span>
                  <span className="vision-confidence-badge">
                    {Math.round((result.confidence ?? 0) * 100)}% Match
                  </span>
                  {result.grounded && (
                    <span className="vision-grounded-badge">Search Grounded</span>
                  )}
                  {result.escalated_from_smartcam && (
                    <span className="vision-escalated-badge">SmartCam Escalated</span>
                  )}
                </div>
                <h3 className="vision-object-name">{result.object_name}</h3>
                {originLabel && <p className="vision-brand-origin">{originLabel}</p>}
              </div>

              <button
                type="button"
                className={`claude-action-icon ${isSpeakingLocal ? 'active' : ''}`}
                onClick={() => {
                  if (isSpeakingLocal) {
                    stopSpeaking();
                    setIsSpeakingLocal(false);
                    onSpeechStateChange?.(false);
                  } else {
                    speakSummary(result.summary);
                  }
                }}
              >
                {isSpeakingLocal ? '⏹ Stop Voice' : '🔊 Speak Summary'}
              </button>
            </div>

            <p className="vision-summary">{result.summary}</p>

            {/* Objects Visible in Camera */}
            {result.detected_objects && result.detected_objects.length > 0 && (
              <div className="vision-objects-section">
                <div className="vision-section-heading">
                  Objects Detected in Camera ({result.detected_objects.length})
                </div>
                <div className="vision-objects-list">
                  {result.detected_objects.map((obj, idx) => (
                    <div key={`${obj.name}-${idx}`} className="vision-detected-item">
                      <div className="vision-detected-head">
                        <strong>{obj.name}</strong>
                        <span className="vision-detected-meta">
                          {obj.category} · {Math.round((obj.confidence ?? 0.85) * 100)}%
                        </span>
                      </div>
                      <p className="vision-detected-desc">{obj.description}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Structured Specifications Table */}
            <div className="vision-spec-table" role="table" aria-label="Technical specifications">
              {result.specifications.map((spec, idx) => (
                <div key={`${spec.label}-${idx}`} className="vision-spec-row" role="row">
                  <span className="vision-spec-label" role="rowheader">
                    {spec.label}
                  </span>
                  <span className="vision-spec-value" role="cell">
                    {spec.value}
                  </span>
                </div>
              ))}
            </div>

            {/* Recommended Actions */}
            {result.recommended_actions && result.recommended_actions.length > 0 && (
              <div className="vision-recommended-row">
                {result.recommended_actions.map((act) => (
                  <button
                    key={act}
                    type="button"
                    className="vision-recommended-chip"
                    onClick={() => handleRecommendedAction(act)}
                  >
                    ↗ {act}
                  </button>
                ))}
              </div>
            )}

            {/* Action Triggers */}
            <div className="vision-spec-actions">
              <button
                type="button"
                className="action-btn"
                onClick={() => {
                  stopSpeaking();
                  onSpeechStateChange?.(false);
                  onAskFollowUp(result);
                }}
              >
                ✦ Ask Follow-up
              </button>

              <button
                type="button"
                className="vision-secondary-btn"
                onClick={() => handleSaveToMemory(result)}
                disabled={savedMemory === 'saving' || savedMemory === 'saved'}
              >
                {savedMemory === 'saved'
                  ? '✓ Saved to Memory'
                  : savedMemory === 'saving'
                  ? 'Saving...'
                  : 'Save to Memory'}
              </button>

              <button type="button" className="vision-secondary-btn" onClick={handleCopySpecs}>
                {copiedSpecs ? '✓ Copied' : '⧉ Copy Specs'}
              </button>
            </div>

            {saveErrorMsg && <p className="vision-save-error">{saveErrorMsg}</p>}
          </section>
        )}
      </div>
    </div>
  );
};
