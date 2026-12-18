import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  FileCheck2,
  Loader2,
  Send,
  ShieldAlert,
} from 'lucide-react';
import {
  DOCUMENT_DEFINITIONS,
  type DocumentAttachment,
  type DocumentKey,
  type MasterRecord,
  type PublicAppConfig,
  type QuantityUnit,
} from '../types/dispatch';
import {
  formatToIndianDate,
  generateSubmissionId,
  getCurrentISTTimestamp,
  getTodayISTInputDate,
} from '../utils/istTime';
import { getCachedGoogleAccessToken, googleSignInForSheets } from '../lib/googleSheetsAuth';
import { DocumentSection } from './DocumentSection';
import { GoogleSignInButton } from './GoogleSignInButton';
import { SearchableSelect } from './SearchableSelect';
import { ShreejiLogo } from './ShreejiLogo';

interface DispatchFormProps {
  publicConfig: PublicAppConfig;
}

interface ValidationErrors {
  dispatchDate?: string;
  driverName?: string;
  hospitalName?: string;
  documents?: string;
  missingAttachments?: Record<DocumentKey, boolean>;
  quantity?: string;
}

export function DispatchForm({ publicConfig }: DispatchFormProps) {
  // Master data state
  const [drivers, setDrivers] = useState<MasterRecord[]>([]);
  const [clients, setClients] = useState<MasterRecord[]>([]);
  const [masterLoading, setMasterLoading] = useState(true);
  const [masterError, setMasterError] = useState<string | null>(null);
  const [masterNeedsSetup, setMasterNeedsSetup] = useState(false);
  const [googleSyncing, setGoogleSyncing] = useState(false);
  const [googleSyncNotice, setGoogleSyncNotice] = useState<string | null>(null);

  // Form fields (exact requested order)
  const [dispatchDateISO, setDispatchDateISO] = useState<string>(() => getTodayISTInputDate());
  const [driverName, setDriverName] = useState('');
  const [hospitalName, setHospitalName] = useState('');
  const [selectedDocs, setSelectedDocs] = useState<Record<DocumentKey, boolean>>({
    pod: false,
    challan: false,
    airport_pod: false,
  });
  const [attachments, setAttachments] = useState<Partial<Record<DocumentKey, DocumentAttachment>>>({});
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState<QuantityUnit>(publicConfig.defaultUnit || 'mCi');
  const [remarks, setRemarks] = useState('');

  // Submission state & idempotency ID
  const [submissionId, setSubmissionId] = useState<string>(() => generateSubmissionId());
  const [errors, setErrors] = useState<ValidationErrors>({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitBanner, setSubmitBanner] = useState<{
    type: 'success' | 'error';
    message: string;
    detail?: string;
    dispatchId?: string;
  } | null>(null);

  const dateInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  useEffect(() => {
    setUnit(publicConfig.defaultUnit || 'mCi');
  }, [publicConfig.defaultUnit]);

  // Revoke object URLs on unmount
  useEffect(() => {
    return () => {
      Object.values(attachmentsRef.current).forEach((att) => {
        if (att?.previewUrl) URL.revokeObjectURL(att.previewUrl);
      });
    };
  }, []);

  const saveLocalMasterCache = (nextDrivers: MasterRecord[], nextClients: MasterRecord[]) => {
    if (typeof window === 'undefined' || (nextDrivers.length === 0 && nextClients.length === 0)) return;
    try {
      window.localStorage.setItem(
        'shreeji_master_cache_v1',
        JSON.stringify({ drivers: nextDrivers, clients: nextClients, fetchedAt: new Date().toISOString() })
      );
    } catch {
      // Ignore storage quota errors
    }
  };

  const readLocalMasterCache = (): { drivers: MasterRecord[]; clients: MasterRecord[] } | null => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.localStorage.getItem('shreeji_master_cache_v1');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { drivers?: MasterRecord[]; clients?: MasterRecord[] };
      if (Array.isArray(parsed?.drivers) && Array.isArray(parsed?.clients) && (parsed.drivers.length > 0 || parsed.clients.length > 0)) {
        return { drivers: parsed.drivers, clients: parsed.clients };
      }
      return null;
    } catch {
      return null;
    }
  };

  const syncWithGoogleToken = useCallback(async (accessToken: string) => {
    const res = await fetch('/api/master-data/sync-google', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ googleAccessToken: accessToken }),
    });
    const rawText = await res.text();
    let json: {
      success?: boolean;
      drivers?: MasterRecord[];
      clients?: MasterRecord[];
      error?: string;
    } = {};
    try {
      json = JSON.parse(rawText);
    } catch {
      json = {};
    }
    if (!res.ok || !json.success) {
      throw new Error(json.error || `Failed to sync spreadsheet with Google account (HTTP ${res.status}).`);
    }
    const nextDrivers = json.drivers || [];
    const nextClients = json.clients || [];
    setDrivers(nextDrivers);
    setClients(nextClients);
    saveLocalMasterCache(nextDrivers, nextClients);
    setMasterNeedsSetup(false);
    setMasterError(null);
  }, []);

  const loadMasterData = useCallback(async (forceRefresh = false) => {
    setMasterLoading(true);
    setMasterError(null);
    setMasterNeedsSetup(false);
    try {
      const cachedGoogleToken = forceRefresh ? getCachedGoogleAccessToken() : null;
      if (cachedGoogleToken) {
        try {
          await syncWithGoogleToken(cachedGoogleToken);
          return;
        } catch {
          // Fall back to standard endpoint if cached Google token expired
        }
      }

      const res = await fetch(`/api/master-data${forceRefresh ? '?refresh=1' : ''}`);
      const rawText = await res.text();
      let json: {
        success?: boolean;
        drivers?: MasterRecord[];
        clients?: MasterRecord[];
        error?: string;
        needsSetup?: boolean;
      } = {};
      try {
        json = JSON.parse(rawText);
      } catch {
        json = {};
      }

      if (!res.ok || !json.success) {
        const localFallback = !forceRefresh ? readLocalMasterCache() : null;
        if (localFallback) {
          setDrivers(localFallback.drivers);
          setClients(localFallback.clients);
          setMasterNeedsSetup(false);
          setMasterError(null);
          return;
        }
        setDrivers([]);
        setClients([]);
        setMasterNeedsSetup(Boolean(json.needsSetup));
        setMasterError(json.error || `Unable to load driver and hospital lists (HTTP ${res.status}).`);
        return;
      }

      const nextDrivers = json.drivers || [];
      const nextClients = json.clients || [];
      setDrivers(nextDrivers);
      setClients(nextClients);
      saveLocalMasterCache(nextDrivers, nextClients);
    } catch {
      const localFallback = !forceRefresh ? readLocalMasterCache() : null;
      if (localFallback) {
        setDrivers(localFallback.drivers);
        setClients(localFallback.clients);
        setMasterNeedsSetup(false);
        setMasterError(null);
      } else {
        setMasterError('Network error while loading Google Sheets lists. Tap Sync to retry.');
      }
    } finally {
      setMasterLoading(false);
    }
  }, [syncWithGoogleToken]);

  const handleGoogleConnectAndSync = async () => {
    setGoogleSyncing(true);
    setGoogleSyncNotice(null);
    try {
      const { accessToken } = await googleSignInForSheets();
      await syncWithGoogleToken(accessToken);
    } catch (err) {
      setGoogleSyncNotice(
        err instanceof Error ? err.message : 'Google sign-in was cancelled or blocked. Please allow pop-ups and try again.'
      );
    } finally {
      setGoogleSyncing(false);
    }
  };

  useEffect(() => {
    void loadMasterData(false);
  }, [loadMasterData]);

  const indianDateDisplay = useMemo(() => formatToIndianDate(dispatchDateISO), [dispatchDateISO]);

  const activeDocDefs = useMemo(
    () => DOCUMENT_DEFINITIONS.filter((def) => selectedDocs[def.key]),
    [selectedDocs]
  );

  const handleToggleDoc = (key: DocumentKey, checked: boolean) => {
    setSelectedDocs((prev) => ({ ...prev, [key]: checked }));
    if (!checked) {
      setAttachments((prev) => {
        const existing = prev[key];
        if (existing?.previewUrl) URL.revokeObjectURL(existing.previewUrl);
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    setErrors((prev) => ({
      ...prev,
      documents: undefined,
      missingAttachments: prev.missingAttachments
        ? { ...prev.missingAttachments, [key]: false }
        : undefined,
    }));
  };

  const handleAttachDoc = (key: DocumentKey, attachment: DocumentAttachment) => {
    setAttachments((prev) => {
      const old = prev[key];
      if (old?.previewUrl && old.previewUrl !== attachment.previewUrl) {
        URL.revokeObjectURL(old.previewUrl);
      }
      return { ...prev, [key]: attachment };
    });
    setErrors((prev) => ({
      ...prev,
      missingAttachments: prev.missingAttachments
        ? { ...prev.missingAttachments, [key]: false }
        : undefined,
    }));
  };

  const handleRemoveDoc = (key: DocumentKey) => {
    setAttachments((prev) => {
      const old = prev[key];
      if (old?.previewUrl) URL.revokeObjectURL(old.previewUrl);
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const validateForm = (): boolean => {
    const nextErrors: ValidationErrors = {};
    if (!dispatchDateISO || !/^\d{2}-\d{2}-\d{4}$/.test(indianDateDisplay)) {
      nextErrors.dispatchDate = 'Please select a valid dispatch date.';
    }
    if (!driverName.trim()) {
      nextErrors.driverName = 'Please select a driver name.';
    }
    if (!hospitalName.trim()) {
      nextErrors.hospitalName = 'Please select a hospital or client name.';
    }
    if (activeDocDefs.length === 0) {
      nextErrors.documents = 'Please select at least one document (POD, Challan, or POD at Airport).';
    } else {
      const missingMap: Record<DocumentKey, boolean> = {
        pod: false,
        challan: false,
        airport_pod: false,
      };
      let hasMissing = false;
      for (const def of activeDocDefs) {
        if (!attachments[def.key]) {
          missingMap[def.key] = true;
          hasMissing = true;
        }
      }
      if (hasMissing) {
        nextErrors.missingAttachments = missingMap;
      }
    }

    const numQty = Number(quantity);
    if (!quantity.trim() || !Number.isFinite(numQty) || numQty <= 0) {
      nextErrors.quantity = 'Please enter a valid received quantity greater than zero.';
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleReviewBeforeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitBanner(null);
    if (!validateForm()) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setConfirmOpen(true);
  };

  const resetFormAfterSuccess = () => {
    Object.values(attachmentsRef.current).forEach((att) => {
      if (att?.previewUrl) URL.revokeObjectURL(att.previewUrl);
    });
    setDispatchDateISO(getTodayISTInputDate());
    setDriverName('');
    setHospitalName('');
    setSelectedDocs({ pod: false, challan: false, airport_pod: false });
    setAttachments({});
    setQuantity('');
    setUnit(publicConfig.defaultUnit || 'mCi');
    setRemarks('');
    setErrors({});
    setSubmissionId(generateSubmissionId());
  };

  const handleConfirmSubmit = async () => {
    if (submitting) return;
    setConfirmOpen(false);
    setSubmitting(true);
    setSubmitBanner(null);

    try {
      const istNow = getCurrentISTTimestamp(new Date());
      const formData = new FormData();

      formData.append('dispatch_date', indianDateDisplay);
      formData.append('driver_name', driverName.trim());
      formData.append('hospital_name', hospitalName.trim());
      formData.append('document_types', JSON.stringify(activeDocDefs.map((d) => d.shortLabel)));
      formData.append('received_quantity', String(Number(quantity)));
      formData.append('received_unit', unit);
      formData.append('remarks', remarks.trim());
      formData.append('submission_timestamp', istNow.isoIST);
      formData.append('timezone', publicConfig.timezone || 'Asia/Kolkata');
      formData.append('submission_id', submissionId);

      const docsMetadata: Array<Record<string, unknown>> = [];

      for (const def of activeDocDefs) {
        const att = attachments[def.key];
        if (!att) continue;

        formData.append(def.fieldName, att.file, att.file.name);
        formData.append(def.sourceField, att.source);

        if (att.source === 'camera' && att.captureTimestampISO) {
          formData.append(def.captureField, att.captureTimestampISO);
        } else if (att.source === 'upload' && att.uploadTimestampISO) {
          formData.append(def.uploadField, att.uploadTimestampISO);
        }

        docsMetadata.push({
          document_type: def.shortLabel,
          field_name: def.fieldName,
          filename: att.file.name,
          mime_type: att.file.type || (att.isPdf ? 'application/pdf' : 'image/jpeg'),
          size_bytes: att.file.size,
          source: att.source,
          capture_timestamp_ist: att.captureTimestampIST || null,
          capture_timestamp_iso: att.captureTimestampISO || null,
          upload_timestamp_ist: att.uploadTimestampIST || null,
          upload_timestamp_iso: att.uploadTimestampISO || null,
        });
      }

      formData.append('documents_metadata', JSON.stringify(docsMetadata));

      const response = await fetch('/api/dispatch', {
        method: 'POST',
        body: formData,
      });

      const rawText = await response.text();
      let result: {
        success?: boolean;
        message?: string;
        dispatch_id?: string;
        error?: string;
      } = {};
      try {
        result = JSON.parse(rawText);
      } catch {
        result = {
          error: rawText
            ? `Server returned HTTP ${response.status}: ${rawText.slice(0, 160)}`
            : `Server returned HTTP ${response.status}.`,
        };
      }

      if (!response.ok || !result.success) {
        setSubmitBanner({
          type: 'error',
          message: 'Submission failed. Please check your internet connection and try again.',
          detail: result.error || `Server responded with HTTP ${response.status}.`,
        });
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      resetFormAfterSuccess();
      setSubmitBanner({
        type: 'success',
        message: 'Dispatch details submitted successfully!',
        dispatchId: result.dispatch_id,
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setSubmitBanner({
        type: 'error',
        message: 'Submission failed. Please check your internet connection and try again.',
        detail: err instanceof Error ? err.message : 'Network connection interrupted.',
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setSubmitting(false);
    }
  };

  const formattedQuantityPreview =
    quantity.trim() && Number(quantity) > 0 ? `${quantity.trim()} ${unit}` : '';

  return (
    <div className="min-h-screen bg-[#F8F8F8] text-neutral-900 flex flex-col">
      {/* Compact Header */}
      <header className="bg-white border-b border-neutral-200 sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <ShreejiLogo size="md" />
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-neutral-500 truncate">
                {publicConfig.companyName}
              </p>
              <p className="font-display text-sm sm:text-base font-bold tracking-tight text-neutral-900 truncate">
                {publicConfig.appTitle}
              </p>
            </div>
          </div>
          <span className="hidden sm:inline-block text-xs text-neutral-500 font-mono tabular-nums shrink-0">
            IST · Asia/Kolkata
          </span>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          {/* Primary Mobile-First Entry Form */}
          <div className="lg:col-span-7 bg-white border border-neutral-200 rounded-2xl p-5 sm:p-7 shadow-xs">
            <div className="pb-5 border-b border-neutral-100">
              <h1 className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-neutral-900">
                {publicConfig.appTitle}
              </h1>
              <p className="text-sm text-neutral-600 mt-1">
                Enter Dispatch Delivery Details
              </p>
            </div>

            {/* Submission Result Banner */}
            {submitBanner && (
              <div
                role="status"
                className={`mt-5 p-4 rounded-xl border flex items-start gap-3 ${
                  submitBanner.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-[#FDF2F3] border-[#A50016]/30 text-[#820011]'
                }`}
              >
                {submitBanner.type === 'success' ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-5 h-5 text-[#A50016] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{submitBanner.message}</p>
                  {submitBanner.dispatchId && (
                    <p className="text-xs mt-1 font-mono tabular-nums text-emerald-800">
                      Reference ID: {submitBanner.dispatchId}
                    </p>
                  )}
                  {submitBanner.detail && (
                    <p className="text-xs mt-1 text-[#A50016]">{submitBanner.detail}</p>
                  )}
                </div>
              </div>
            )}

            {/* Google Sheets Setup / Connection Alert */}
            {masterNeedsSetup && masterError && (
              <div className="mt-5 p-4 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div className="text-xs leading-relaxed space-y-3 flex-1">
                  <div>
                    <p className="font-semibold text-sm">Connect Google Sheets to Load Drivers &amp; Hospitals</p>
                    <p className="mt-1">
                      Sign in once with the Google account that has access to the Shreeji spreadsheet, or share the Google Sheet as &quot;Anyone with the link (Viewer)&quot; so every driver&apos;s phone loads lists automatically without signing in.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <GoogleSignInButton
                      onClick={() => void handleGoogleConnectAndSync()}
                      loading={googleSyncing}
                      label="Sign in with Google to Sync Sheet"
                    />
                  </div>
                  {googleSyncNotice && (
                    <p className="text-xs font-medium text-[#A50016]">{googleSyncNotice}</p>
                  )}
                </div>
              </div>
            )}

            <form onSubmit={handleReviewBeforeSubmit} noValidate className="mt-6 space-y-6">
              {/* A. Dispatch Date */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="dispatch-date" className="block text-sm font-semibold text-neutral-800">
                    Dispatch Date
                    <span className="text-[#A50016] ml-1" aria-hidden="true">*</span>
                  </label>
                  <span className="text-xs text-neutral-500 font-mono tabular-nums">
                    Format: DD-MM-YYYY
                  </span>
                </div>

                <div
                  onClick={() => {
                    try {
                      dateInputRef.current?.showPicker?.();
                    } catch {
                      dateInputRef.current?.focus();
                    }
                  }}
                  className={`relative min-h-[52px] px-4 py-3 bg-white border rounded-xl flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                    errors.dispatchDate
                      ? 'border-[#A50016] ring-1 ring-[#A50016]/30'
                      : 'border-neutral-300 hover:border-neutral-400'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <Calendar className="w-5 h-5 text-[#A50016] shrink-0" />
                    <span className="text-[16px] font-semibold text-neutral-900 font-mono tabular-nums">
                      {indianDateDisplay}
                    </span>
                  </div>
                  <span className="text-xs font-medium text-neutral-500">Change Date</span>
                  <input
                    ref={dateInputRef}
                    id="dispatch-date"
                    type="date"
                    value={dispatchDateISO}
                    onChange={(e) => {
                      setDispatchDateISO(e.target.value);
                      setErrors((prev) => ({ ...prev, dispatchDate: undefined }));
                    }}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    aria-label="Dispatch Date"
                  />
                </div>
                {errors.dispatchDate && (
                  <p className="mt-1.5 text-xs font-medium text-[#A50016]">{errors.dispatchDate}</p>
                )}
              </div>

              {/* B. Driver Name */}
              <div>
                <SearchableSelect
                  id="driver-name"
                  label="Driver Name"
                  placeholder="Select Driver Name"
                  searchPlaceholder="Search driver name..."
                  items={drivers}
                  value={driverName}
                  onChange={(val) => {
                    setDriverName(val);
                    setErrors((prev) => ({ ...prev, driverName: undefined }));
                  }}
                  loading={masterLoading}
                  error={masterError && !masterNeedsSetup ? masterError : null}
                  onRefresh={() => void loadMasterData(true)}
                  required
                  invalid={Boolean(errors.driverName)}
                  emptyHint="No active drivers found matching your search."
                />
                {errors.driverName && (
                  <p className="mt-1.5 text-xs font-medium text-[#A50016]">{errors.driverName}</p>
                )}
              </div>

              {/* C. Hospital / Client Name */}
              <div>
                <SearchableSelect
                  id="hospital-name"
                  label="Hospital / Client Name"
                  placeholder="Select Hospital Name"
                  searchPlaceholder="Type hospital or city to search..."
                  items={clients}
                  value={hospitalName}
                  onChange={(val) => {
                    setHospitalName(val);
                    setErrors((prev) => ({ ...prev, hospitalName: undefined }));
                  }}
                  loading={masterLoading}
                  error={masterError && !masterNeedsSetup ? masterError : null}
                  onRefresh={() => void loadMasterData(true)}
                  required
                  invalid={Boolean(errors.hospitalName)}
                  emptyHint="No active hospitals found matching your search."
                />
                {errors.hospitalName && (
                  <p className="mt-1.5 text-xs font-medium text-[#A50016]">{errors.hospitalName}</p>
                )}
              </div>

              {/* D & E. Document Selection, Upload and Camera Capture */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="block text-sm font-semibold text-neutral-800">
                    Documents Required
                    <span className="text-[#A50016] ml-1" aria-hidden="true">*</span>
                  </span>
                  <span className="text-xs text-neutral-500">Select one or more</span>
                </div>

                <div className="space-y-3">
                  {DOCUMENT_DEFINITIONS.map((def) => (
                    <DocumentSection
                      key={def.key}
                      definition={def}
                      selected={selectedDocs[def.key]}
                      attachment={attachments[def.key]}
                      missingError={Boolean(errors.missingAttachments?.[def.key])}
                      onToggle={(checked) => handleToggleDoc(def.key, checked)}
                      onAttach={(att) => handleAttachDoc(def.key, att)}
                      onRemove={() => handleRemoveDoc(def.key)}
                    />
                  ))}
                </div>

                {errors.documents && (
                  <p className="mt-2 text-xs font-medium text-[#A50016]">{errors.documents}</p>
                )}
              </div>

              {/* F. Received Quantity & Unit */}
              <div>
                <label htmlFor="received-quantity" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                  Received Quantity
                  <span className="text-[#A50016] ml-1" aria-hidden="true">*</span>
                </label>

                <div className="grid grid-cols-12 gap-3">
                  <div className="col-span-7 sm:col-span-8">
                    <input
                      id="received-quantity"
                      type="number"
                      inputMode="decimal"
                      step="any"
                      min="0.0001"
                      value={quantity}
                      onChange={(e) => {
                        setQuantity(e.target.value);
                        setErrors((prev) => ({ ...prev, quantity: undefined }));
                      }}
                      placeholder="Enter Quantity"
                      className={`w-full min-h-[52px] px-4 py-3 bg-white border rounded-xl text-[16px] font-medium text-neutral-900 placeholder:text-neutral-400 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#A50016] ${
                        errors.quantity ? 'border-[#A50016]' : 'border-neutral-300'
                      }`}
                    />
                  </div>
                  <div className="col-span-5 sm:col-span-4">
                    <select
                      id="received-unit"
                      aria-label="Quantity Unit"
                      value={unit}
                      onChange={(e) => setUnit(e.target.value as QuantityUnit)}
                      className="w-full min-h-[52px] px-3.5 py-3 bg-white border border-neutral-300 rounded-xl text-[15px] font-semibold text-neutral-900 focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                    >
                      <option value="mCi">mCi</option>
                      <option value="Dose">Dose</option>
                    </select>
                  </div>
                </div>

                {formattedQuantityPreview && (
                  <p className="mt-1.5 text-xs text-neutral-600 tabular-nums">
                    Entered: <span className="font-semibold text-neutral-900">{formattedQuantityPreview}</span>
                  </p>
                )}
                {errors.quantity && (
                  <p className="mt-1.5 text-xs font-medium text-[#A50016]">{errors.quantity}</p>
                )}
              </div>

              {/* G. Additional Remarks */}
              <div>
                <label htmlFor="dispatch-remarks" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                  Additional Remarks <span className="font-normal text-neutral-500">(Optional)</span>
                </label>
                <textarea
                  id="dispatch-remarks"
                  rows={3}
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Enter delivery remarks, if any..."
                  className="w-full px-4 py-3 bg-white border border-neutral-300 rounded-xl text-[15px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#A50016] resize-y"
                />
              </div>

              {/* H. Submit Button */}
              <div className="pt-2">
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-[56px] px-6 py-4 rounded-xl bg-[#A50016] hover:bg-[#820011] active:scale-[0.99] text-white font-display text-[15px] sm:text-base font-bold tracking-wide flex items-center justify-center gap-2.5 shadow-sm transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      <span>SUBMITTING DISPATCH...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-5 h-5" />
                      <span>SUBMIT DISPATCH DETAILS</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>

          {/* Desktop Right-Hand Summary Panel (stacks cleanly below on mobile) */}
          <aside className="lg:col-span-5 space-y-5 lg:sticky lg:top-24">
            <div className="bg-white border border-neutral-200 rounded-2xl p-5 sm:p-6">
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-neutral-100">
                <h2 className="font-display text-base font-bold text-neutral-900">
                  Dispatch Summary
                </h2>
                <span className="text-xs font-mono text-neutral-500 tabular-nums">
                  {submissionId}
                </span>
              </div>

              <dl className="mt-4 space-y-3.5 text-sm">
                <div className="flex items-start justify-between gap-4">
                  <dt className="text-neutral-500">Dispatch Date</dt>
                  <dd className="font-mono font-semibold text-neutral-900 tabular-nums text-right">
                    {indianDateDisplay}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <dt className="text-neutral-500">Driver</dt>
                  <dd className="font-medium text-neutral-900 text-right">
                    {driverName || <span className="text-neutral-400">Not selected</span>}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <dt className="text-neutral-500">Hospital / Client</dt>
                  <dd className="font-medium text-neutral-900 text-right max-w-[60%] break-words">
                    {hospitalName || <span className="text-neutral-400">Not selected</span>}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <dt className="text-neutral-500">Received Quantity</dt>
                  <dd className="font-semibold text-neutral-900 tabular-nums text-right">
                    {formattedQuantityPreview || <span className="text-neutral-400 font-normal">Pending</span>}
                  </dd>
                </div>
                <div className="pt-3 border-t border-neutral-100">
                  <dt className="text-neutral-500 mb-2">Attached Documents</dt>
                  {activeDocDefs.length === 0 ? (
                    <dd className="text-neutral-400 text-xs">No document types selected yet.</dd>
                  ) : (
                    <dd className="space-y-2">
                      {activeDocDefs.map((def) => {
                        const att = attachments[def.key];
                        return (
                          <div
                            key={def.key}
                            className="flex items-center justify-between gap-2 text-xs py-1.5 px-3 rounded-lg bg-neutral-50 border border-neutral-200/80"
                          >
                            <span className="font-semibold text-neutral-800 flex items-center gap-1.5">
                              <FileCheck2
                                className={`w-4 h-4 ${
                                  att ? 'text-emerald-600' : 'text-neutral-400'
                                }`}
                              />
                              {def.shortLabel}
                            </span>
                            <span className="text-neutral-500 font-mono truncate max-w-[55%]">
                              {att ? att.file.name : 'Pending attachment'}
                            </span>
                          </div>
                        );
                      })}
                    </dd>
                  )}
                </div>
              </dl>
            </div>
          </aside>
        </div>
      </main>

      {/* Submission Confirmation Modal */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Dispatch Submission"
        >
          <div className="w-full sm:max-w-lg bg-white rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl space-y-5">
            <div>
              <h2 className="font-display text-lg font-bold text-neutral-900">
                Confirm Dispatch Submission
              </h2>
              <p className="text-sm text-neutral-600 mt-1">
                Please verify the delivery details and documents before sending.
              </p>
            </div>

            <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-4 space-y-2.5 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-neutral-500">Dispatch Date</span>
                <span className="font-mono font-semibold text-neutral-900 tabular-nums">
                  {indianDateDisplay}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-neutral-500">Driver</span>
                <span className="font-semibold text-neutral-900 text-right">{driverName}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-neutral-500">Hospital / Client</span>
                <span className="font-semibold text-neutral-900 text-right">{hospitalName}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-neutral-500">Received Quantity</span>
                <span className="font-semibold text-[#A50016] tabular-nums">
                  {Number(quantity)} {unit}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-neutral-500">Documents</span>
                <span className="font-medium text-neutral-900 text-right">
                  {activeDocDefs.map((d) => d.shortLabel).join(', ')}
                </span>
              </div>
              {remarks.trim() && (
                <div className="pt-2 border-t border-neutral-200">
                  <span className="text-neutral-500 block text-xs">Remarks</span>
                  <span className="text-neutral-800 text-xs">{remarks.trim()}</span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="min-h-[50px] px-4 py-3 rounded-xl border border-neutral-300 bg-white hover:bg-neutral-50 text-sm font-semibold text-neutral-800"
              >
                Edit Details
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmSubmit()}
                className="min-h-[50px] px-4 py-3 rounded-xl bg-[#A50016] hover:bg-[#820011] text-white text-sm font-bold"
              >
                Confirm & Submit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
