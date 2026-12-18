import { useRef, useState } from 'react';
import { Camera, Check, Eye, FileText, RotateCcw, Trash2, Upload, X } from 'lucide-react';
import type { DocumentAttachment, DocumentDefinition } from '../types/dispatch';
import { formatFileSize, getCurrentISTTimestamp } from '../utils/istTime';
import { CameraCaptureModal } from './CameraCaptureModal';

interface DocumentSectionProps {
  definition: DocumentDefinition;
  selected: boolean;
  attachment?: DocumentAttachment;
  missingError?: boolean;
  onToggle: (selected: boolean) => void;
  onAttach: (attachment: DocumentAttachment) => void;
  onRemove: () => void;
}

const ACCEPTED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'application/pdf']);
const ACCEPTED_EXT = ['.jpg', '.jpeg', '.png', '.pdf'];
const MAX_FILE_BYTES = 20 * 1024 * 1024;

export function DocumentSection({
  definition,
  selected,
  attachment,
  missingError = false,
  onToggle,
  onAttach,
  onRemove,
}: DocumentSectionProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFileError(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    const validExt = ACCEPTED_EXT.some((ext) => lowerName.endsWith(ext));
    const validMime = ACCEPTED_MIME.has(file.type.toLowerCase());
    if (!validExt || (!validMime && file.type !== '')) {
      setFileError('Please select a JPG, JPEG, PNG, or PDF file.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setFileError('File exceeds 20 MB limit. Please upload a smaller file.');
      return;
    }

    const ist = getCurrentISTTimestamp(new Date());
    const previewUrl = URL.createObjectURL(file);
    const isPdf = file.type.toLowerCase() === 'application/pdf' || lowerName.endsWith('.pdf');

    onAttach({
      file,
      previewUrl,
      isPdf,
      source: 'upload',
      uploadTimestampIST: ist.displayIST,
      uploadTimestampISO: ist.isoIST,
    });
  };

  return (
    <div
      className={`rounded-2xl border transition-colors ${
        selected
          ? missingError && !attachment
            ? 'border-[#A50016] bg-white'
            : 'border-neutral-300 bg-white'
          : 'border-neutral-200 bg-white hover:border-neutral-300'
      }`}
    >
      {/* Independent Checkbox Row */}
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        onClick={() => {
          setFileError(null);
          onToggle(!selected);
        }}
        className="w-full min-h-[54px] px-4 py-3.5 flex items-center justify-between gap-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#A50016] rounded-2xl"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <span
            className={`w-6 h-6 rounded-lg border-2 flex items-center justify-center shrink-0 transition-colors ${
              selected
                ? 'bg-[#A50016] border-[#A50016] text-white'
                : 'bg-white border-neutral-300 text-transparent'
            }`}
          >
            <Check className="w-4 h-4 stroke-[3]" />
          </span>
          <span className="text-[15px] font-semibold text-neutral-900 truncate">
            {definition.label}
          </span>
        </div>
        {selected && (
          <span className="text-xs font-medium text-neutral-500 shrink-0">
            {attachment ? 'Attached' : 'Required'}
          </span>
        )}
      </button>

      {/* Conditional Upload & Camera Capture Area */}
      {selected && (
        <div className="px-4 pb-4 pt-1 border-t border-neutral-100 space-y-3">
          <input
            ref={fileInputRef}
            type="file"
            accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
            onChange={handleFileChange}
            className="hidden"
          />

          {!attachment ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[48px] px-4 py-3 rounded-xl border border-neutral-300 bg-neutral-50 hover:bg-neutral-100 text-neutral-900 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Upload className="w-4 h-4 text-[#A50016]" />
                <span>Upload {definition.shortLabel}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFileError(null);
                  setCameraOpen(true);
                }}
                className="min-h-[48px] px-4 py-3 rounded-xl bg-[#A50016] hover:bg-[#820011] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Camera className="w-4 h-4" />
                <span>Capture Using Camera</span>
              </button>
            </div>
          ) : (
            <div className="pt-2 space-y-3">
              {/* Preview Card */}
              <div className="flex items-start gap-3 p-3 rounded-xl bg-neutral-50 border border-neutral-200">
                {attachment.isPdf ? (
                  <button
                    type="button"
                    onClick={() => setPreviewOpen(true)}
                    className="w-16 h-16 rounded-lg bg-[#FDF2F3] border border-[#A50016]/20 flex flex-col items-center justify-center text-[#A50016] shrink-0"
                    title="Preview PDF"
                  >
                    <FileText className="w-6 h-6" />
                    <span className="text-[10px] font-bold mt-0.5">PDF</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPreviewOpen(true)}
                    className="w-16 h-16 rounded-lg overflow-hidden border border-neutral-200 bg-white shrink-0 relative group"
                    title="View full image"
                  >
                    <img
                      src={attachment.previewUrl}
                      alt={`${definition.shortLabel} preview`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                )}

                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-neutral-900 truncate">
                    {attachment.file.name}
                  </p>
                  <p className="text-xs text-neutral-500 mt-0.5 tabular-nums">
                    {formatFileSize(attachment.file.size)}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span>
                      {attachment.source === 'camera' ? 'Camera Photo' : 'Uploaded File'}
                    </span>
                  </p>
                  <p className="text-xs text-neutral-600 mt-1 font-mono tabular-nums">
                    {attachment.source === 'camera' && attachment.captureTimestampIST
                      ? `Captured: ${attachment.captureTimestampIST}`
                      : `Uploaded: ${attachment.uploadTimestampIST}`}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setPreviewOpen(true)}
                  aria-label={`Preview ${definition.shortLabel}`}
                  className="p-2 rounded-lg text-neutral-500 hover:text-neutral-900 hover:bg-neutral-200/70 shrink-0"
                >
                  <Eye className="w-4 h-4" />
                </button>
              </div>

              {/* Retake / Replace / Remove */}
              <div className="flex flex-wrap items-center gap-2">
                {attachment.source === 'camera' ? (
                  <button
                    type="button"
                    onClick={() => setCameraOpen(true)}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-neutral-800 inline-flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Retake Photo</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-neutral-800 inline-flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Replace File</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setFileError(null);
                    onRemove();
                  }}
                  className="min-h-[42px] px-3.5 py-2 rounded-xl border border-neutral-200 bg-white hover:bg-[#FDF2F3] hover:border-[#A50016]/30 text-xs font-semibold text-[#A50016] inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove</span>
                </button>
              </div>
            </div>
          )}

          <p className="text-xs text-neutral-500">
            Supported formats: JPG, JPEG, PNG, PDF (max 20 MB)
          </p>

          {(fileError || (missingError && !attachment)) && (
            <p className="text-xs font-medium text-[#A50016]">
              {fileError || `Please upload or capture ${definition.shortLabel} before submitting.`}
            </p>
          )}
        </div>
      )}

      {/* Camera Capture Modal */}
      <CameraCaptureModal
        isOpen={cameraOpen}
        documentLabel={definition.label}
        documentKey={definition.key}
        onClose={() => setCameraOpen(false)}
        onCaptureComplete={(payload) => {
          setCameraOpen(false);
          onAttach({
            file: payload.file,
            previewUrl: payload.previewUrl,
            isPdf: false,
            source: 'camera',
            captureTimestampIST: payload.captureTimestampIST,
            captureTimestampISO: payload.captureTimestampISO,
          });
        }}
      />

      {/* Document Preview Lightbox Modal */}
      {previewOpen && attachment && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex flex-col"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${definition.label}`}
        >
          <div className="flex items-center justify-between px-4 py-3 bg-black/70 text-white border-b border-white/10">
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">{attachment.file.name}</p>
              <p className="text-xs text-neutral-300 font-mono tabular-nums">
                {attachment.source === 'camera'
                  ? `Captured ${attachment.captureTimestampIST}`
                  : `Uploaded ${attachment.uploadTimestampIST}`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPreviewOpen(false)}
              aria-label="Close preview"
              className="min-h-[44px] min-w-[44px] rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="flex-1 flex items-center justify-center p-4 overflow-auto">
            {attachment.isPdf ? (
              <iframe
                src={attachment.previewUrl}
                title={attachment.file.name}
                className="w-full max-w-3xl h-[80vh] rounded-xl bg-white"
              />
            ) : (
              <img
                src={attachment.previewUrl}
                alt={attachment.file.name}
                className="max-h-[82vh] max-w-full rounded-xl object-contain"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
