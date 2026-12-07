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
  onResultIdentified: (result: VisionScanPayload) => void;
  onAskFollowUp: (result: VisionScanPayload) => void;
  onSpeechStateChange?: (speaking: boolean) => void;
}

const MAX_CLIENT_BYTES = 3.8 * 1024 * 1024; // Keep comfortable headroom under 4MB server cap

export const SmartCamLens: React.FC<SmartCamLensProps> = ({
  isOpen,
  onClose,
  conversationId,
  initialQuery = '',
  autoCapture = false,
  onResultIdentified,
  onAskFollowUp,
  onSpeechStateChange,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const autoCapturedRef = useRef(false);

  const [cameraStatus, setCameraStatus] = useState<'initializing' | 'ready' | 'unavailable'>('initializing');
  const [cameraError, setCameraError] = useState('');
  const [capturedPreview, setCapturedPreview] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState('');
  const [result, setResult] = useState<VisionScanPayload | null>(null);
  const [copiedSpecs, setCopiedSpecs] = useState(false);
  const [savedMemory, setSavedMemory] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveErrorMsg, setSaveErrorMsg] = useState('');
  const [isSpeakingLocal, setIsSpeakingLocal] = useState(false);
  const [simulateSmartCamEscalation, setSimulateSmartCamEscalation] = useState(false);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCameraStream = useCallback(async () => {
    stopCameraStream();
    setCameraStatus('initializing');
    setCameraError('');

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraStatus('unavailable');
      setCameraError('Camera API unavailable in this browser. Upload a JPEG or PNG image instead.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      setCameraStatus('ready');
    } catch (err: any) {
      setCameraStatus('unavailable');
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraError('Camera permission denied. You can upload an image below to scan instead.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setCameraError('No camera detected on this device. Upload a JPEG or PNG image below.');
      } else {
        setCameraError('Unable to access camera. Use image upload below to run Vision Search.');
      }
    }
  }, [stopCameraStream]);

  useEffect(() => {
    if (isOpen) {
      setQuery(initialQuery);
      setResult(null);
      setCapturedPreview(null);
      setAnalyzeError('');
      setSavedMemory('idle');
      setSaveErrorMsg('');
      setCopiedSpecs(false);
      autoCapturedRef.current = false;
      startCameraStream();
    } else {
      stopCameraStream();
      stopSpeaking();
      setIsSpeakingLocal(false);
      onSpeechStateChange?.(false);
    }
    return () => {
      stopCameraStream();
    };
  }, [isOpen, initialQuery, startCameraStream, stopCameraStream, onSpeechStateChange]);

  // Escape key closes HUD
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

  const analyzeImageDataUrl = useCallback(
    async (dataUrl: string) => {
      setCapturedPreview(dataUrl);
      setIsAnalyzing(true);
      setAnalyzeError('');
      setResult(null);
      setSavedMemory('idle');
      setCopiedSpecs(false);
      stopCameraStream();

      try {
        const res = await fetch('/api/vision/identify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image: dataUrl,
            query: query.trim() || undefined,
            conversationId: conversationId || undefined,
            localPrediction: simulateSmartCamEscalation
              ? { label: 'Unknown Object', confidence: 0.42 }
              : undefined,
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
        speakSummary(scanPayload.summary);
      } catch (err: any) {
        setAnalyzeError(err?.message || 'Failed to identify object.');
      } finally {
        setIsAnalyzing(false);
      }
    },
    [query, conversationId, simulateSmartCamEscalation, stopCameraStream, onResultIdentified, speakSummary]
  );

  const handleCaptureFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0 || isAnalyzing) return;

    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    analyzeImageDataUrl(dataUrl);
  }, [isAnalyzing, analyzeImageDataUrl]);

  // Auto-capture once video stream has frames if requested by voice command
  const handleVideoLoadedData = () => {
    if (autoCapture && !autoCapturedRef.current && !capturedPreview && !isAnalyzing) {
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

        // Downscale oversized images cleanly on canvas to fit under 4MB limit
        const img = new Image();
        img.onerror = () => reject(new Error('Invalid image file.'));
        img.onload = () => {
          const maxDim = 1440;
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
          resolve(canvas.toDataURL('image/jpeg', 0.84));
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
      await analyzeImageDataUrl(dataUrl);
    } catch (err: any) {
      setAnalyzeError(err?.message || 'Unable to process image.');
    }
  };

  const handleCopySpecs = async () => {
    if (!result) return;
    const lines = [
      `${result.object_name} (${result.brand_or_origin})`,
      `Category: ${result.category} | Confidence: ${Math.round((result.confidence ?? 0) * 100)}%`,
      result.summary,
      '',
      ...result.specifications.map((s) => `${s.label}: ${s.value}`),
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    setCopiedSpecs(true);
    setTimeout(() => setCopiedSpecs(false), 2000);
  };

  const handleSaveToMemory = async () => {
    if (!result || savedMemory === 'saving' || savedMemory === 'saved') return;
    setSavedMemory('saving');
    setSaveErrorMsg('');

    const conciseFact = `Scanned ${result.object_name} (${result.brand_or_origin || result.category}): ${result.summary}`.slice(0, 298);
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

  const handleRescan = () => {
    stopSpeaking();
    setIsSpeakingLocal(false);
    onSpeechStateChange?.(false);
    setResult(null);
    setCapturedPreview(null);
    setAnalyzeError('');
    setSavedMemory('idle');
    startCameraStream();
  };

  if (!isOpen) return null;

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
              <h2>OMI Vision Search</h2>
              <p className="vision-hud-subtitle">Object Identification &amp; Specification Lookup</p>
            </div>
          </div>

          <div className="vision-hud-header-actions">
            <label className="vision-smartcam-toggle" title="Simulate SmartCam <70% confidence escalation">
              <input
                type="checkbox"
                checked={simulateSmartCamEscalation}
                onChange={(e) => setSimulateSmartCamEscalation(e.target.checked)}
              />
              <span>SmartCam Escalation</span>
            </label>
            <button type="button" className="close-btn" onClick={onClose} aria-label="Close Vision Lens">
              ✕
            </button>
          </div>
        </div>

        {/* Viewfinder / Captured Frame */}
        <div className="vision-viewfinder">
          {/* Cyan Corner Brackets (#00E5FF) */}
          <span className="vision-bracket tl" aria-hidden="true" />
          <span className="vision-bracket tr" aria-hidden="true" />
          <span className="vision-bracket bl" aria-hidden="true" />
          <span className="vision-bracket br" aria-hidden="true" />
          <span className="vision-reticle" aria-hidden="true" />

          {isAnalyzing && <div className="vision-scan-beam" aria-hidden="true" />}

          {capturedPreview ? (
            <img src={capturedPreview} alt="Captured object frame" className="vision-media" />
          ) : cameraStatus !== 'unavailable' ? (
            <video
              ref={videoRef}
              className="vision-media"
              autoPlay
              playsInline
              muted
              onLoadedData={handleVideoLoadedData}
            />
          ) : (
            <div className="vision-fallback-box">
              <div className="vision-fallback-icon">◎</div>
              <p>{cameraError || 'Camera unavailable'}</p>
              <button
                type="button"
                className="vision-upload-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                Upload JPEG / PNG Frame
              </button>
            </div>
          )}

          {cameraStatus === 'initializing' && !capturedPreview && (
            <div className="vision-status-pill">Initializing camera lens...</div>
          )}

          {isAnalyzing && (
            <div className="vision-status-pill scanning">Analyzing visual specifications...</div>
          )}
        </div>

        {/* Controls Bar */}
        <div className="vision-controls-row">
          <input
            type="text"
            className="vision-query-input"
            placeholder="Optional context (e.g. What is the power rating?)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            disabled={isAnalyzing}
            aria-label="Optional object context query"
          />

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png"
            onChange={handleFileChange}
            style={{ display: 'none' }}
          />

          {!capturedPreview && cameraStatus === 'ready' && (
            <button
              type="button"
              className="vision-capture-btn"
              onClick={handleCaptureFrame}
              disabled={isAnalyzing}
            >
              ◎ Capture &amp; Identify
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
              ↺ Rescan
            </button>
          )}
        </div>

        {analyzeError && (
          <div className="vision-error-banner" role="alert">
            <span>⚠ {analyzeError}</span>
          </div>
        )}

        {/* Spec Overlay Card */}
        {result && (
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
                {result.brand_or_origin && (
                  <p className="vision-brand-origin">{result.brand_or_origin}</p>
                )}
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
                onClick={handleSaveToMemory}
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
