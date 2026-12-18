import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, RefreshCw, RotateCcw, Upload, X } from 'lucide-react';
import { getCurrentISTTimestamp } from '../utils/istTime';

interface CameraCaptureModalProps {
  isOpen: boolean;
  documentLabel: string;
  documentKey: string;
  onClose: () => void;
  onCaptureComplete: (payload: {
    file: File;
    previewUrl: string;
    captureTimestampIST: string;
    captureTimestampISO: string;
  }) => void;
}

export function CameraCaptureModal({
  isOpen,
  documentLabel,
  documentKey,
  onClose,
  onCaptureComplete,
}: CameraCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fallbackInputRef = useRef<HTMLInputElement>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [capturedPreview, setCapturedPreview] = useState<{
    file: File;
    previewUrl: string;
    captureTimestampIST: string;
    captureTimestampISO: string;
  } | null>(null);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user') => {
      stopStream();
      setCameraError(null);
      setStarting(true);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setStarting(false);
        setCameraError('Live camera preview is not supported in this browser. Use the Device Camera button below.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }

        if (navigator.mediaDevices.enumerateDevices) {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = devices.filter((d) => d.kind === 'videoinput');
          setHasMultipleCameras(videoInputs.length > 1);
        } else {
          setHasMultipleCameras(true);
        }
      } catch (err) {
        const msg =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Camera permission was denied. Please allow camera access or use the Device Camera button below.'
            : 'Unable to access live camera stream. Use the Device Camera button below to take a photo.';
        setCameraError(msg);
      } finally {
        setStarting(false);
      }
    },
    [stopStream]
  );

  useEffect(() => {
    if (!isOpen) {
      stopStream();
      if (capturedPreview) {
        URL.revokeObjectURL(capturedPreview.previewUrl);
        setCapturedPreview(null);
      }
      setCameraError(null);
      return;
    }

    if (!capturedPreview) {
      void startCamera(facingMode);
    }

    return () => {
      stopStream();
    };
  }, [isOpen, facingMode, capturedPreview, startCamera, stopStream]);

  if (!isOpen) return null;

  const handleTakePhoto = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return;

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Preserve original unwatermarked camera frame
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const ist = getCurrentISTTimestamp(new Date());

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const filename = `${documentKey.toUpperCase()}_${ist.compact}.jpg`;
        const file = new File([blob], filename, { type: 'image/jpeg', lastModified: Date.now() });
        const previewUrl = URL.createObjectURL(file);
        stopStream();
        setCapturedPreview({
          file,
          previewUrl,
          captureTimestampIST: ist.displayIST,
          captureTimestampISO: ist.isoIST,
        });
      },
      'image/jpeg',
      0.92
    );
  };

  const handleRetake = () => {
    if (capturedPreview) {
      URL.revokeObjectURL(capturedPreview.previewUrl);
      setCapturedPreview(null);
    }
  };

  const handleConfirm = () => {
    if (!capturedPreview) return;
    const payload = capturedPreview;
    setCapturedPreview(null);
    onCaptureComplete(payload);
  };

  const handleFallbackCapture = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const ist = getCurrentISTTimestamp(new Date());
    const previewUrl = URL.createObjectURL(file);
    stopStream();
    setCapturedPreview({
      file,
      previewUrl,
      captureTimestampIST: ist.displayIST,
      captureTimestampISO: ist.isoIST,
    });
    e.target.value = '';
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/95 flex flex-col justify-between"
      role="dialog"
      aria-modal="true"
      aria-label={`Capture ${documentLabel}`}
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between px-4 py-3 bg-black/70 text-white border-b border-white/10">
        <div className="min-w-0">
          <p className="text-xs text-neutral-300">Capture Document</p>
          <p className="text-sm font-semibold truncate">{documentLabel}</p>
        </div>
        <div className="flex items-center gap-2">
          {!capturedPreview && hasMultipleCameras && !cameraError && (
            <button
              type="button"
              onClick={() => setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))}
              className="min-h-[44px] px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Switch Camera</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera"
            className="min-h-[44px] min-w-[44px] rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Viewfinder or Captured Preview */}
      <div className="flex-1 flex items-center justify-center overflow-hidden p-3">
        {capturedPreview ? (
          <div className="w-full h-full flex flex-col items-center justify-center gap-3">
            <img
              src={capturedPreview.previewUrl}
              alt={`Captured ${documentLabel}`}
              className="max-h-[68vh] max-w-full rounded-xl object-contain border border-white/20"
            />
            <p className="text-xs text-neutral-300 font-mono tabular-nums">
              Captured at {capturedPreview.captureTimestampIST}
            </p>
          </div>
        ) : cameraError ? (
          <div className="max-w-sm w-full bg-neutral-900 border border-white/15 rounded-2xl p-6 text-center text-white space-y-4">
            <Camera className="w-10 h-10 text-[#A50016] mx-auto" />
            <p className="text-sm text-neutral-200 leading-relaxed">{cameraError}</p>
            <input
              ref={fallbackInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleFallbackCapture}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fallbackInputRef.current?.click()}
              className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#A50016] hover:bg-[#820011] text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              <Upload className="w-4 h-4" />
              <span>Open Device Camera</span>
            </button>
          </div>
        ) : (
          <div className="relative w-full h-full flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="max-h-[72vh] max-w-full rounded-xl object-contain bg-neutral-950"
            />
            {starting && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-white text-sm">
                Starting rear camera...
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      <div className="px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] bg-black/80 border-t border-white/10">
        {capturedPreview ? (
          <div className="max-w-md mx-auto grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleRetake}
              className="min-h-[50px] px-4 py-3 rounded-xl bg-white/15 hover:bg-white/25 text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Retake</span>
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="min-h-[50px] px-4 py-3 rounded-xl bg-[#A50016] hover:bg-[#820011] text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              <Check className="w-4 h-4" />
              <span>Use Photo</span>
            </button>
          </div>
        ) : (
          <div className="max-w-md mx-auto flex items-center justify-center gap-4">
            {!cameraError && (
              <button
                type="button"
                onClick={handleTakePhoto}
                disabled={starting}
                className="w-16 h-16 rounded-full bg-white border-4 border-[#A50016] flex items-center justify-center shadow-lg active:scale-95 transition-transform disabled:opacity-50"
                aria-label="Capture photograph"
              >
                <span className="w-12 h-12 rounded-full bg-[#A50016]" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
