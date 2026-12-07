'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { VisionIdentifyResult } from '@/lib/vision/identify';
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
const SCENE_CHANGE_DIFF_THRESHOLD = 0.06;

function sampleFrameSignature(video: HTMLVideoElement): number[] {
  const size = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  ctx.drawImage(video, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  const sig: number[] = [];
  for (let i = 0; i < data.length; i += 4) {
    sig.push((data[i] + data[i + 1] + data[i + 2]) / (3 * 255));
  }
  return sig;
}

function meanSignatureDiff(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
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
  const narratorLoopRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastFrameSigRef = useRef<number[] | null>(null);
  const lastSpokenObjectsKeyRef = useRef<string>('');
  const isAnalyzingRef = useRef(false);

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

  const stopNarratorLoop = useCallback(() => {
    if (narratorLoopRef.current) {
      clearInterval(narratorLoopRef.current);
      narratorLoopRef.current = null;
    }
  }, []);

  const stopCameraStream = useCallback(() => {
    stopNarratorLoop();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, [stopNarratorLoop]);

  const startCameraStream = useCallback(async () => {
    stopCameraStream();
    setCameraStatus('initializing');
    setCameraError('');

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setPermissionState('unsupported');
      setCameraStatus('unavailable');
      setCameraError('Camera API unavailable in this browser. Upload an image instead.');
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
        setCameraError('Camera access blocked. Allow permission in browser settings and retry, or upload an image.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setPermissionState('unsupported');
        setCameraError('No camera detected. Upload a JPEG or PNG image.');
      } else {
        setPermissionState('prompt');
        setCameraError('Allow camera access so OMI can see objects around you.');
      }
    }
  }, [stopCameraStream]);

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
    lastFrameSigRef.current = null;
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
          // Permissions API for 'camera' not supported in this browser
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

  const captureVideoSnapshot = useCallback((maxDim = 1024): string | null => {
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
    return canvas.toDataURL('image/jpeg', 0.85);
  }, []);

  const analyzeImageDataUrl = useCallback(
    async (dataUrl: string, keepStreamAlive = false) => {
      if (isAnalyzingRef.current) return;
      isAnalyzingRef.current = true;

      if (!keepStreamAlive) {
        setCapturedPreview(dataUrl);
        stopCameraStream();
      }

      setIsAnalyzing(true);
      setAnalyzeError('');
      if (!keepStreamAlive) {
        setResult(null);
      }
      setSavedMemory('idle');
      setCopiedSpecs(false);

      try {
        const res = await fetch('/api/vision/identify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageBase64: dataUrl,
            userQuery:
              query.trim() ||
              (keepStreamAlive
                ? 'Name and briefly describe every object currently visible in the camera frame.'
                : undefined),
            conversationId: conversationId || undefined,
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

        const spokenKey =
          (scanPayload.detected_objects || [])
            .map((o) => o.name.toLowerCase())
            .sort()
            .join('|') || scanPayload.object_name.toLowerCase();

        if (!keepStreamAlive || spokenKey !== lastSpokenObjectsKeyRef.current) {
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
    [query, conversationId, stopCameraStream, onResultIdentified, speakSummary]
  );

  const handleCaptureFrame = useCallback(() => {
    if (isAnalyzingRef.current) return;
    const dataUrl = captureVideoSnapshot(1024);
    if (!dataUrl) {
      setAnalyzeError('Camera feed is still warming up. Wait a moment or upload an image.');
      return;
    }
    if (videoRef.current) {
      lastFrameSigRef.current = sampleFrameSignature(videoRef.current);
    }
    analyzeImageDataUrl(dataUrl, isLiveNarrating);
  }, [captureVideoSnapshot, analyzeImageDataUrl, isLiveNarrating]);

  useEffect(() => {
    stopNarratorLoop();
    if (!isOpen || !isLiveNarrating || cameraStatus !== 'ready' || capturedPreview) {
      return;
    }

    const runLiveCheck = () => {
      if (isAnalyzingRef.current || !videoRef.current) return;
      const sig = sampleFrameSignature(videoRef.current);
      if (sig.length === 0) return;

      const prevSig = lastFrameSigRef.current;
      if (!prevSig || meanSignatureDiff(prevSig, sig) > SCENE_CHANGE_DIFF_THRESHOLD) {
        const dataUrl = captureVideoSnapshot(1024);
        if (!dataUrl) return;
        lastFrameSigRef.current = sig;
        analyzeImageDataUrl(dataUrl, true);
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
      !isAnalyzingRef.current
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
      await analyzeImageDataUrl(dataUrl, false);
    } catch (err: any) {
      setAnalyzeError(err?.message || 'Unable to process image.');
    }
  };

  const handleCopySpecs = async () => {
    if (!result) return;
    const origin = result.manufacturer_or_origin || result.brand_or_origin;
    const objectsLines = (result.detected_objects || []).map(
      (o) => `• ${o.name} (${o.category}): ${o.description}`
    );
    const lines = [
      `${result.object_name} (${origin})`,
      `Category: ${result.category}`,
      result.summary,
      ...(objectsLines.length ? ['', 'In View:', ...objectsLines] : []),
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
    lastFrameSigRef.current = null;
    startCameraStream();
  };

  if (!isOpen) return null;

  const originLabel = result?.manufacturer_or_origin || result?.brand_or_origin;

  return (
    <div
      className="modal-overlay vision-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="OMI Vision"
    >
      <div className="vision-hud-card" onClick={(e) => e.stopPropagation()}>
        <div className="vision-hud-header">
          <div className="vision-hud-title-group">
            <span className="vision-hud-dot" />
            <h2>OMI Vision</h2>
          </div>

          <button type="button" className="close-btn" onClick={onClose} aria-label="Close OMI Vision">
            ✕
          </button>
        </div>

        <div className="vision-viewfinder">
          <span className="vision-bracket tl" aria-hidden="true" />
          <span className="vision-bracket tr" aria-hidden="true" />
          <span className="vision-bracket bl" aria-hidden="true" />
          <span className="vision-bracket br" aria-hidden="true" />

          {(isAnalyzing || isLiveNarrating) && cameraStatus === 'ready' && (
            <div className="vision-scan-beam" aria-hidden="true" />
          )}

          {capturedPreview ? (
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
              <p>{cameraError || 'Allow camera access so OMI can see objects around you.'}</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', justifyContent: 'center' }}>
                {permissionState !== 'unsupported' && (
                  <button
                    type="button"
                    className="vision-capture-btn"
                    onClick={startCameraStream}
                  >
                    {permissionState === 'denied' ? 'Retry Camera Access' : 'Allow Camera'}
                  </button>
                )}
                <button
                  type="button"
                  className="vision-secondary-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Upload Image
                </button>
              </div>
            </div>
          )}

          {cameraStatus === 'initializing' && !capturedPreview && (
            <div className="vision-status-pill">Requesting camera access...</div>
          )}

          {isAnalyzing && (
            <div className="vision-status-pill scanning">Identifying...</div>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png"
          onChange={handleFileChange}
          style={{ display: 'none' }}
        />

        <div className="vision-controls-row">
          <input
            type="text"
            className="vision-query-input"
            placeholder="Ask about what you see..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            disabled={isAnalyzing}
            aria-label="Ask about what you see"
          />

          {cameraStatus === 'ready' && !capturedPreview && (
            <button
              type="button"
              className={`vision-secondary-btn ${isLiveNarrating ? 'live-active' : ''}`}
              onClick={() => {
                lastFrameSigRef.current = null;
                setIsLiveNarrating((v) => !v);
              }}
              title="Continuously describe objects as the camera moves"
            >
              {isLiveNarrating ? 'Live · On' : 'Live'}
            </button>
          )}

          <button
            type="button"
            className="vision-secondary-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={isAnalyzing}
          >
            Upload
          </button>

          {!capturedPreview && cameraStatus === 'ready' && (
            <button
              type="button"
              className="vision-capture-btn"
              onClick={handleCaptureFrame}
              disabled={isAnalyzing}
            >
              Scan
            </button>
          )}

          {capturedPreview && !isAnalyzing && (
            <button type="button" className="vision-capture-btn" onClick={handleRescan}>
              Rescan
            </button>
          )}
        </div>

        {analyzeError && (
          <div className="vision-error-banner" role="alert">
            <span>{analyzeError}</span>
          </div>
        )}

        {result && (
          <section className="vision-spec-card" aria-label="Object Specifications">
            <div className="vision-spec-top">
              <div>
                <div className="vision-meta-line">
                  <span>{result.category}</span>
                  {originLabel && <span>· {originLabel}</span>}
                </div>
                <h3 className="vision-object-name">{result.object_name}</h3>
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
                {isSpeakingLocal ? 'Stop' : 'Speak'}
              </button>
            </div>

            <p className="vision-summary">{result.summary}</p>

            {result.detected_objects && result.detected_objects.length > 0 && (
              <div className="vision-objects-section">
                <div className="vision-section-heading">In View</div>
                <div className="vision-objects-list">
                  {result.detected_objects.map((obj, idx) => (
                    <div key={`${obj.name}-${idx}`} className="vision-detected-item">
                      <div className="vision-detected-head">
                        <strong>{obj.name}</strong>
                        <span className="vision-detected-meta">{obj.category}</span>
                      </div>
                      <p className="vision-detected-desc">{obj.description}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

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
                Ask Follow-up
              </button>

              {(result.recommended_actions || []).map((act) => (
                <button
                  key={act}
                  type="button"
                  className="vision-secondary-btn"
                  onClick={() => handleRecommendedAction(act)}
                >
                  {act}
                </button>
              ))}

              <button
                type="button"
                className="vision-secondary-btn"
                onClick={() => handleSaveToMemory(result)}
                disabled={savedMemory === 'saving' || savedMemory === 'saved'}
              >
                {savedMemory === 'saved'
                  ? 'Saved'
                  : savedMemory === 'saving'
                  ? 'Saving...'
                  : 'Save'}
              </button>

              <button type="button" className="vision-secondary-btn" onClick={handleCopySpecs}>
                {copiedSpecs ? 'Copied' : 'Copy'}
              </button>
            </div>

            {saveErrorMsg && <p className="vision-save-error">{saveErrorMsg}</p>}
          </section>
        )}
      </div>
    </div>
  );
};
