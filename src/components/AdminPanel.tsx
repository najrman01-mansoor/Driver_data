import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  Webhook,
  XCircle,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  clearCachedGoogleAccessToken,
  getCachedGoogleAccessToken,
  googleSignInForSheets,
  googleSignOut,
  subscribeGoogleAuth,
} from '../lib/googleSheetsAuth';
import type {
  AdminConfigData,
  QuantityUnit,
  WebhookEnv,
  WebhookMethod,
} from '../types/dispatch';
import { GoogleSignInButton } from './GoogleSignInButton';
import { ShreejiLogo } from './ShreejiLogo';

interface AdminPanelProps {
  onExitAdmin: () => void;
  onConfigUpdated: () => void;
}

interface SheetTabResult {
  tabName: string;
  ok: boolean;
  rowCount: number;
  activeCount: number;
  sampleNames: string[];
  error?: string;
}

export function AdminPanel({ onExitAdmin, onConfigUpdated }: AdminPanelProps) {
  const [authMode, setAuthMode] = useState<'loading' | 'claim' | 'login' | 'authenticated'>('loading');
  const [token, setToken] = useState<string | null>(null);

  // Auth form states
  const [passcodeInput, setPasscodeInput] = useState('');
  const [confirmPasscodeInput, setConfirmPasscodeInput] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoadError, setAuthLoadError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Config states
  const [config, setConfig] = useState<AdminConfigData | null>(null);
  const [configLoading, setConfigLoading] = useState(false);
  const [configLoadError, setConfigLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copiedEnv, setCopiedEnv] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Diagnostics states
  const [testingSheets, setTestingSheets] = useState(false);
  const [refreshingMaster, setRefreshingMaster] = useState(false);
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [googleSyncing, setGoogleSyncing] = useState(false);
  const [sheetsResult, setSheetsResult] = useState<{
    ok: boolean;
    source?: string;
    driverTab?: SheetTabResult;
    clientTab?: SheetTabResult;
    error?: string;
  } | null>(null);

  const [testingWebhook, setTestingWebhook] = useState<WebhookEnv | null>(null);
  const [webhookResult, setWebhookResult] = useState<{
    env: WebhookEnv;
    ok: boolean;
    status?: number;
    latencyMs?: number;
    testedUrl?: string;
    responsePreview?: string;
    error?: string;
  } | null>(null);

  const parseSafeJson = async <T,>(res: Response): Promise<{ data: T | null; rawText: string }> => {
    const rawText = await res.text();
    if (!rawText) return { data: null, rawText: '' };
    try {
      return { data: JSON.parse(rawText) as T, rawText };
    } catch {
      return { data: null, rawText };
    }
  };

  const checkAuthStatus = useCallback(async (currentToken: string | null) => {
    setAuthLoadError(null);
    try {
      const headers: Record<string, string> = {};
      if (currentToken) headers['Authorization'] = `Bearer ${currentToken}`;
      const res = await fetch('/api/admin/auth-status', { headers, cache: 'no-store' });
      const { data: json, rawText } = await parseSafeJson<{
        mode?: 'login' | 'claim';
        authenticated?: boolean;
        error?: string;
      }>(res);

      if (!res.ok || !json || (!json.mode && !json.authenticated)) {
        const snippet = json?.error || rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
        setAuthLoadError(
          `Backend API returned HTTP ${res.status}${snippet ? `: ${snippet}` : '.'} Ensure the server/API routes are deployed and running.`
        );
        setAuthMode('login');
        return;
      }

      if (json.authenticated) {
        setAuthMode('authenticated');
      } else {
        setAuthMode(json.mode || 'login');
      }
    } catch (err) {
      setAuthLoadError(
        err instanceof Error
          ? `Unable to reach backend API (${err.message}).`
          : 'Unable to reach backend API.'
      );
      setAuthMode('login');
    }
  }, []);

  useEffect(() => {
    void checkAuthStatus(null);
  }, [checkAuthStatus]);

  useEffect(() => {
    return subscribeGoogleAuth((user) => {
      setGoogleUser(user);
    });
  }, []);

  const loadAdminConfig = useCallback(async (bearerToken: string) => {
    setConfigLoading(true);
    setConfigLoadError(null);
    try {
      const res = await fetch('/api/admin/config', {
        headers: { Authorization: `Bearer ${bearerToken}` },
        cache: 'no-store',
      });
      if (res.status === 401) {
        setToken(null);
        setAuthMode('login');
        setAuthError(
          'Your admin session could not be verified across server instances. Please sign in again (and confirm ADMIN_PASSCODE or SESSION_SECRET is set in Vercel Environment Variables).'
        );
        return;
      }
      const { data: json, rawText } = await parseSafeJson<{
        success?: boolean;
        config?: AdminConfigData;
        error?: string;
      }>(res);
      if (!res.ok || !json?.success || !json.config) {
        setConfigLoadError(
          json?.error || `Failed to load admin configuration (HTTP ${res.status}${rawText ? `: ${rawText.slice(0, 120)}` : ''}).`
        );
        return;
      }
      setConfig(json.config);
    } catch (err) {
      setConfigLoadError(
        err instanceof Error ? `Network error loading config: ${err.message}` : 'Network error loading admin configuration.'
      );
    } finally {
      setConfigLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authMode === 'authenticated' && token) {
      void loadAdminConfig(token);
    }
  }, [authMode, token, loadAdminConfig]);

  const handleClaimPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (passcodeInput.length < 8) {
      setAuthError('Password must be at least 8 characters long.');
      return;
    }
    if (passcodeInput !== confirmPasscodeInput) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await fetch('/api/admin/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passcodeInput }),
      });
      const { data: json, rawText } = await parseSafeJson<{
        success?: boolean;
        token?: string;
        error?: string;
      }>(res);
      if (!res.ok || !json?.success || !json?.token) {
        const fallback = rawText
          ? `Server error (HTTP ${res.status}): ${rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)}`
          : `Unable to set administrator password (HTTP ${res.status}).`;
        setAuthError(json?.error || fallback);
        return;
      }
      setPasscodeInput('');
      setConfirmPasscodeInput('');
      setAuthLoadError(null);
      setToken(json.token);
      setAuthMode('authenticated');
    } catch {
      setAuthError('Network error while setting password.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!passcodeInput) {
      setAuthError('Please enter your administrator passcode.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: passcodeInput }),
      });
      const { data: json, rawText } = await parseSafeJson<{
        success?: boolean;
        token?: string;
        error?: string;
      }>(res);
      if (!res.ok || !json?.success || !json?.token) {
        const fallback = rawText
          ? `Server error (HTTP ${res.status}): ${rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)}`
          : `Invalid administrator passcode (HTTP ${res.status}).`;
        setAuthError(json?.error || fallback);
        return;
      }
      setPasscodeInput('');
      setAuthLoadError(null);
      setToken(json.token);
      setAuthMode('authenticated');
    } catch {
      setAuthError('Network error while verifying passcode.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = () => {
    setToken(null);
    setConfig(null);
    setConfigLoadError(null);
    setSaveMessage(null);
    setSheetsResult(null);
    setWebhookResult(null);
    setAuthMode('login');
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config || !token) return;
    setSaving(true);
    setSaveMessage(null);
    try {
      const res = await fetch('/api/admin/config', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          spreadsheetId: config.spreadsheetId,
          clientMasterTab: config.clientMasterTab,
          driverDataTab: config.driverDataTab,
          n8nMasterDataWebhookUrl: config.n8nMasterDataWebhookUrl,
          webhookEnv: config.webhookEnv,
          testWebhookUrl: config.testWebhookUrl,
          prodWebhookUrl: config.prodWebhookUrl,
          webhookMethod: config.webhookMethod,
          companyName: config.companyName,
          appTitle: config.appTitle,
          defaultUnit: config.defaultUnit,
          timezone: config.timezone,
          dateFormat: config.dateFormat,
        }),
      });
      const { data: json, rawText } = await parseSafeJson<{
        success?: boolean;
        isVercel?: boolean;
        config?: AdminConfigData;
        error?: string;
      }>(res);
      if (!res.ok || !json?.success || !json?.config) {
        setSaveMessage({
          type: 'error',
          text: json?.error || `Failed to save configuration (HTTP ${res.status}${rawText ? `: ${rawText.slice(0, 120)}` : ''}).`,
        });
        return;
      }
      setConfig(json.config);
      setSaveMessage({
        type: 'success',
        text: json.isVercel
          ? 'Saved for this active Vercel instance. To make webhook changes permanent for all drivers, copy the Environment Variables below into Vercel Project Settings and redeploy.'
          : 'Configuration saved and master cache cleared.',
      });
      onConfigUpdated();
    } catch {
      setSaveMessage({ type: 'error', text: 'Network error while saving configuration.' });
    } finally {
      setSaving(false);
    }
  };

  const handleTestSheets = async (overrideN8nMasterUrl?: string) => {
    if (!token || !config) return;
    setTestingSheets(true);
    setSheetsResult(null);
    try {
      const cachedGoogle = getCachedGoogleAccessToken();
      const res = await fetch('/api/admin/test-sheets', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          spreadsheetId: config.spreadsheetId,
          clientMasterTab: config.clientMasterTab,
          driverDataTab: config.driverDataTab,
          n8nMasterDataWebhookUrl:
            overrideN8nMasterUrl !== undefined
              ? overrideN8nMasterUrl
              : config.n8nMasterDataWebhookUrl,
          ...(cachedGoogle ? { googleAccessToken: cachedGoogle } : {}),
        }),
      });
      const { data: json, rawText } = await parseSafeJson<{
        ok?: boolean;
        source?: string;
        driverTab?: SheetTabResult;
        clientTab?: SheetTabResult;
        error?: string;
      }>(res);
      setSheetsResult({
        ok: Boolean(json?.ok),
        source: json?.source,
        driverTab: json?.driverTab,
        clientTab: json?.clientTab,
        error: json?.error || (!res.ok ? `HTTP ${res.status}: ${rawText.slice(0, 140)}` : undefined),
      });
    } catch {
      setSheetsResult({ ok: false, error: 'Network error while testing Google Sheets.' });
    } finally {
      setTestingSheets(false);
    }
  };

  const handleRefreshMaster = async () => {
    if (!token) return;
    setRefreshingMaster(true);
    setSaveMessage(null);
    try {
      const cachedGoogle = getCachedGoogleAccessToken();
      const res = await fetch('/api/admin/refresh-master', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(cachedGoogle ? { googleAccessToken: cachedGoogle } : {}),
      });
      const { data: json, rawText } = await parseSafeJson<{
        success?: boolean;
        driverCount?: number;
        clientCount?: number;
        error?: string;
      }>(res);
      if (!res.ok || !json?.success) {
        setSaveMessage({
          type: 'error',
          text: json?.error || `Failed to refresh master data (HTTP ${res.status}${rawText ? `: ${rawText.slice(0, 120)}` : ''}).`,
        });
        return;
      }
      setSaveMessage({
        type: 'success',
        text: `Master data refreshed: ${json.driverCount ?? 0} active drivers and ${json.clientCount ?? 0} active clients loaded.`,
      });
    } catch {
      setSaveMessage({ type: 'error', text: 'Network error while refreshing master data.' });
    } finally {
      setRefreshingMaster(false);
    }
  };

  const handleAdminGoogleSync = async (forcePrompt = false) => {
    if (!token || !config) return;
    setGoogleSyncing(true);
    setSheetsResult(null);
    setSaveMessage(null);
    try {
      const sendSyncRequest = async (googleToken: string) => {
        return fetch('/api/admin/sync-google', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            spreadsheetId: config.spreadsheetId,
            clientMasterTab: config.clientMasterTab,
            driverDataTab: config.driverDataTab,
            googleAccessToken: googleToken,
          }),
        });
      };

      let accessToken = forcePrompt ? null : getCachedGoogleAccessToken();
      if (!accessToken) {
        const res = await googleSignInForSheets();
        accessToken = res.accessToken;
        setGoogleUser(res.user);
      }

      let resp = await sendSyncRequest(accessToken);
      if (resp.status === 401 && !forcePrompt) {
        // Token expired; prompt fresh Google Sign-In once
        clearCachedGoogleAccessToken();
        const refreshed = await googleSignInForSheets();
        setGoogleUser(refreshed.user);
        resp = await sendSyncRequest(refreshed.accessToken);
      }

      const { data: json, rawText } = await parseSafeJson<{
        success?: boolean;
        driverCount?: number;
        clientCount?: number;
        driverTabResolved?: string;
        clientTabResolved?: string;
        drivers?: Array<{ id: string; name: string; subtitle?: string }>;
        clients?: Array<{ id: string; name: string; subtitle?: string }>;
        error?: string;
      }>(resp);

      if (!resp.ok || !json?.success) {
        setSheetsResult({
          ok: false,
          source: 'google_oauth_sync',
          error: json?.error || `Failed to sync from Google Sheets (HTTP ${resp.status}${rawText ? `: ${rawText.slice(0, 120)}` : ''}).`,
        });
        return;
      }

      if (typeof window !== 'undefined' && (json.drivers?.length || json.clients?.length)) {
        try {
          window.localStorage.setItem(
            'shreeji_master_cache_v1',
            JSON.stringify({
              drivers: json.drivers || [],
              clients: json.clients || [],
              fetchedAt: new Date().toISOString(),
            })
          );
        } catch {
          // Ignore storage quota errors
        }
      }

      setSheetsResult({
        ok: true,
        source: 'Google Account OAuth Sync',
        driverTab: {
          tabName: json.driverTabResolved || config.driverDataTab,
          ok: true,
          rowCount: json.driverCount ?? 0,
          activeCount: json.driverCount ?? 0,
          sampleNames: (json.drivers || []).slice(0, 5).map((d) => d.name),
        },
        clientTab: {
          tabName: json.clientTabResolved || config.clientMasterTab,
          ok: true,
          rowCount: json.clientCount ?? 0,
          activeCount: json.clientCount ?? 0,
          sampleNames: (json.clients || []).slice(0, 5).map((c) => c.name),
        },
      });
      setSaveMessage({
        type: 'success',
        text: `Synced ${json.driverCount ?? 0} active drivers and ${json.clientCount ?? 0} active clients from Google Sheets.`,
      });
    } catch (err) {
      setSheetsResult({
        ok: false,
        source: 'google_oauth_sync',
        error: err instanceof Error ? err.message : 'Google sign-in failed or was cancelled.',
      });
    } finally {
      setGoogleSyncing(false);
    }
  };

  const handleTestWebhook = async (env: WebhookEnv) => {
    if (!token || !config) return;
    setTestingWebhook(env);
    setWebhookResult(null);
    const urlToTest = env === 'production' ? config.prodWebhookUrl : config.testWebhookUrl;
    try {
      const res = await fetch('/api/admin/test-webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ env, url: urlToTest }),
      });
      const { data: json, rawText } = await parseSafeJson<{
        success?: boolean;
        status?: number;
        latencyMs?: number;
        testedUrl?: string;
        responsePreview?: string;
        error?: string;
      }>(res);
      setWebhookResult({
        env,
        ok: Boolean(json?.success),
        status: json?.status ?? res.status,
        latencyMs: json?.latencyMs,
        testedUrl: json?.testedUrl,
        responsePreview: json?.responsePreview,
        error: json?.error || (!res.ok ? `HTTP ${res.status}: ${rawText.slice(0, 140)}` : undefined),
      });
    } catch {
      setWebhookResult({
        env,
        ok: false,
        error: 'Network error while testing webhook endpoint.',
      });
    } finally {
      setTestingWebhook(null);
    }
  };

  // --- Auth Screens ---
  if (authMode === 'loading') {
    return (
      <div className="min-h-screen bg-[#F8F8F8] flex items-center justify-center p-4">
        <div className="flex items-center gap-2.5 text-sm text-neutral-600">
          <Loader2 className="w-5 h-5 animate-spin text-[#A50016]" />
          <span>Verifying administrator session...</span>
        </div>
      </div>
    );
  }

  if (authMode === 'claim' || authMode === 'login') {
    return (
      <div className="min-h-screen bg-[#F8F8F8] flex flex-col justify-center p-4">
        <div className="max-w-md w-full mx-auto bg-white border border-neutral-200 rounded-2xl p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-3 pb-5 border-b border-neutral-100">
            <ShreejiLogo size="md" />
            <div>
              <h1 className="font-display text-lg font-bold text-neutral-900">
                Administrator Console
              </h1>
              <p className="text-xs text-neutral-500">
                Shreeji Imaging & Diagnostics Centre Pvt. Ltd.
              </p>
            </div>
          </div>

          {authLoadError && (
            <div className="mt-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-[#A50016] flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{authLoadError}</span>
              </div>
              <button
                type="button"
                onClick={() => void checkAuthStatus(token)}
                className="shrink-0 font-semibold underline hover:no-underline"
              >
                Retry
              </button>
            </div>
          )}

          {authMode === 'claim' ? (
            <form onSubmit={handleClaimPassword} className="mt-5 space-y-4">
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 leading-relaxed">
                <p className="font-semibold flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-amber-700" />
                  First-Run Admin Setup
                </p>
                <p className="mt-1">
                  Create an administrator password to protect integration settings. You can also set{' '}
                  <code className="font-mono bg-amber-100 px-1 rounded">ADMIN_PASSCODE</code> in
                  environment variables to override this.
                </p>
              </div>

              <div>
                <label htmlFor="claim-pass" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                  New Admin Password (min 8 characters)
                </label>
                <div className="relative">
                  <input
                    id="claim-pass"
                    type={showPasscode ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    className="w-full min-h-[48px] pl-4 pr-11 py-2.5 border border-neutral-300 rounded-xl text-[15px] focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                    placeholder="Enter strong password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPasscode((prev) => !prev)}
                    aria-label={showPasscode ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-800 p-1"
                  >
                    {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="claim-confirm" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                  Confirm Password
                </label>
                <input
                  id="claim-confirm"
                  type={showPasscode ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPasscodeInput}
                  onChange={(e) => setConfirmPasscodeInput(e.target.value)}
                  className="w-full min-h-[48px] px-4 py-2.5 border border-neutral-300 rounded-xl text-[15px] focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  placeholder="Re-enter password"
                />
              </div>

              {authError && <p className="text-xs font-medium text-[#A50016]">{authError}</p>}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#A50016] hover:bg-[#820011] text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {authBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                <span>Set Admin Password & Sign In</span>
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="mt-5 space-y-4">
              <p className="text-sm text-neutral-600">
                Enter your administrator passcode to manage Google Sheets, n8n webhooks, and dispatch settings.
              </p>

              <div>
                <label htmlFor="admin-pass" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                  Administrator Passcode
                </label>
                <div className="relative">
                  <input
                    id="admin-pass"
                    type={showPasscode ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    className="w-full min-h-[48px] pl-4 pr-11 py-2.5 border border-neutral-300 rounded-xl text-[15px] focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                    placeholder="Enter passcode"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPasscode((prev) => !prev)}
                    aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-800 p-1"
                  >
                    {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {authError && <p className="text-xs font-medium text-[#A50016]">{authError}</p>}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#A50016] hover:bg-[#820011] text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {authBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>Sign In to Admin Panel</span>
              </button>
            </form>
          )}

          <button
            type="button"
            onClick={onExitAdmin}
            className="mt-5 w-full min-h-[44px] text-sm font-medium text-neutral-600 hover:text-neutral-900 inline-flex items-center justify-center gap-1.5"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Driver Dispatch Form</span>
          </button>
        </div>
      </div>
    );
  }

  // --- Authenticated Admin Workspace ---
  return (
    <div className="min-h-screen bg-[#F8F8F8] text-neutral-900">
      {/* Top Bar */}
      <header className="bg-white border-b border-neutral-200 sticky top-0 z-30">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <ShreejiLogo size="sm" />
            <div className="min-w-0">
              <p className="font-display text-sm sm:text-base font-bold text-neutral-900 truncate">
                SHREEJI ADMIN PANEL
              </p>
              <p className="text-[11px] text-neutral-500 truncate">
                Google Sheets, n8n Webhooks & App Settings
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onExitAdmin}
              className="min-h-[40px] px-3 py-1.5 rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-neutral-700 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Driver Form</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="min-h-[40px] px-3 py-1.5 rounded-lg border border-neutral-200 bg-neutral-50 hover:bg-[#FDF2F3] hover:text-[#A50016] text-xs font-semibold text-neutral-700 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {configLoadError ? (
          <div className="bg-white border border-red-200 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-sm text-[#820011]">
            <div className="flex items-start gap-2.5">
              <XCircle className="w-5 h-5 text-[#A50016] shrink-0 mt-0.5" />
              <span>{configLoadError}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (token) void loadAdminConfig(token);
              }}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[#A50016] text-white text-xs font-semibold hover:bg-[#820011] shrink-0"
            >
              Retry
            </button>
          </div>
        ) : configLoading || !config ? (
          <div className="bg-white border border-neutral-200 rounded-2xl p-10 flex items-center justify-center gap-3 text-sm text-neutral-600">
            <Loader2 className="w-5 h-5 animate-spin text-[#A50016]" />
            <span>Loading configuration...</span>
          </div>
        ) : (
          <form onSubmit={handleSaveConfig} className="space-y-6">
            {saveMessage && (
              <div
                role="status"
                className={`p-4 rounded-xl border text-sm font-medium flex items-center gap-2.5 ${
                  saveMessage.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-[#FDF2F3] border-[#A50016]/30 text-[#820011]'
                }`}
              >
                {saveMessage.type === 'success' ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
                ) : (
                  <XCircle className="w-5 h-5 text-[#A50016] shrink-0" />
                )}
                <span>{saveMessage.text}</span>
              </div>
            )}

            {/* Section A: Google Sheets Configuration */}
            <section className="bg-white border border-neutral-200 rounded-2xl p-5 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-neutral-100">
                <div className="flex items-center gap-2.5">
                  <Database className="w-5 h-5 text-[#A50016]" />
                  <div>
                    <h2 className="font-display text-base font-bold text-neutral-900">
                      A. Google Sheets Configuration
                    </h2>
                    <p className="text-xs text-neutral-500">
                      Master data source for active drivers and hospital clients
                    </p>
                  </div>
                </div>
                <div className="text-xs text-neutral-600 tabular-nums">
                  Auth:{' '}
                  <span className="font-semibold text-neutral-900">
                    {config.credentialsStatus.hasServiceAccountJson
                      ? 'Service Account (Server Env)'
                      : config.credentialsStatus.hasSheetsApiKey
                        ? 'Sheets API Key (Server Env)'
                        : config.credentialsStatus.hasN8nMasterWebhook
                          ? 'n8n Master Webhook'
                          : 'Public CSV Link'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label htmlFor="gs-id" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    Spreadsheet ID
                  </label>
                  <input
                    id="gs-id"
                    type="text"
                    value={config.spreadsheetId}
                    onChange={(e) => setConfig({ ...config, spreadsheetId: e.target.value })}
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl font-mono text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                </div>

                <div>
                  <label htmlFor="gs-client-tab" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    CLIENT MASTER Tab Name
                  </label>
                  <input
                    id="gs-client-tab"
                    type="text"
                    value={config.clientMasterTab}
                    onChange={(e) => {
                      const val = e.target.value;
                      const gidMatch = val.includes('docs.google.com/spreadsheets') ? val.match(/[?&#]gid=(\d+)/) : null;
                      setConfig({ ...config, clientMasterTab: gidMatch ? `gid=${gidMatch[1]}` : val });
                    }}
                    placeholder="CLIENT MASTER"
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                  <p className="text-[11px] text-neutral-500 mt-1">
                    Enter tab name (e.g. <code className="font-mono">CLIENT MASTER</code>) or <code className="font-mono">gid=0</code>
                  </p>
                </div>

                <div>
                  <label htmlFor="gs-driver-tab" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    DRIVER DATA Tab Name
                  </label>
                  <input
                    id="gs-driver-tab"
                    type="text"
                    value={config.driverDataTab}
                    onChange={(e) => {
                      const val = e.target.value;
                      const gidMatch = val.includes('docs.google.com/spreadsheets') ? val.match(/[?&#]gid=(\d+)/) : null;
                      setConfig({ ...config, driverDataTab: gidMatch ? `gid=${gidMatch[1]}` : val });
                    }}
                    placeholder="DRIVER DATA"
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                  <p className="text-[11px] text-neutral-500 mt-1">
                    Enter tab name (e.g. <code className="font-mono">DRIVER DATA</code>) or <code className="font-mono">gid=752804541</code>
                  </p>
                </div>

                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label htmlFor="n8n-master-url" className="block text-sm font-semibold text-neutral-800">
                      Optional n8n Master Data Webhook URL
                    </label>
                    {config.n8nMasterDataWebhookUrl.trim() && (
                      <button
                        type="button"
                        onClick={() => setConfig({ ...config, n8nMasterDataWebhookUrl: '' })}
                        className="text-xs font-semibold text-[#A50016] hover:underline"
                      >
                        Clear URL
                      </button>
                    )}
                  </div>
                  <input
                    id="n8n-master-url"
                    type="text"
                    inputMode="url"
                    value={config.n8nMasterDataWebhookUrl}
                    onChange={(e) => setConfig({ ...config, n8nMasterDataWebhookUrl: e.target.value })}
                    placeholder="Leave blank unless you built a separate GET webhook in n8n"
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl font-mono text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                  {(() => {
                    const norm = (u: string) => u.trim().replace(/\s+/g, '%20');
                    const m = norm(config.n8nMasterDataWebhookUrl);
                    const isDup =
                      Boolean(m) &&
                      (m === norm(config.testWebhookUrl) || m === norm(config.prodWebhookUrl));
                    return isDup ? (
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
                        <p className="text-xs font-medium text-amber-900">
                          Warning: This matches your POST dispatch submission webhook. Leave this field blank to read directly from Google Sheets.
                        </p>
                        <button
                          type="button"
                          onClick={() => setConfig({ ...config, n8nMasterDataWebhookUrl: '' })}
                          className="text-xs font-bold text-[#A50016] hover:underline shrink-0"
                        >
                          Remove Duplicate URL
                        </button>
                      </div>
                    ) : null;
                  })()}
                  <p className="text-xs text-neutral-500 mt-1">
                    Leave empty to connect directly via <code className="font-mono">GOOGLE_SERVICE_ACCOUNT_JSON</code>,{' '}
                    <code className="font-mono">GOOGLE_SHEETS_API_KEY</code>, or link sharing (&quot;Anyone with the link can view&quot;).
                  </p>
                </div>
              </div>

              {/* Google Account OAuth Sync Card */}
              <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-neutral-900">
                    Connect with Google Account
                  </p>
                  <p className="text-xs text-neutral-600">
                    {googleUser?.email
                      ? `Signed in as ${googleUser.email} · Sync reads your private sheet and caches lists on the server for all drivers.`
                      : 'Sign in with Google to sync private DRIVER DATA and CLIENT MASTER tabs directly.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {googleUser && getCachedGoogleAccessToken() ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleAdminGoogleSync(false)}
                        disabled={googleSyncing}
                        className="min-h-[42px] px-4 py-2 rounded-xl bg-[#A50016] hover:bg-[#820011] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${googleSyncing ? 'animate-spin' : ''}`} />
                        <span>{googleSyncing ? 'Syncing...' : 'Sync Now from Google'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void googleSignOut()}
                        className="min-h-[42px] px-3 py-2 rounded-xl border border-neutral-300 bg-white hover:bg-neutral-100 text-xs font-medium text-neutral-700"
                      >
                        Disconnect
                      </button>
                    </>
                  ) : (
                    <GoogleSignInButton
                      onClick={() => void handleAdminGoogleSync(true)}
                      loading={googleSyncing}
                      label="Sign in with Google"
                    />
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => void handleTestSheets()}
                  disabled={testingSheets}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-neutral-300 bg-white hover:bg-neutral-50 text-sm font-semibold text-neutral-800 inline-flex items-center gap-2 disabled:opacity-60"
                >
                  {testingSheets ? <Loader2 className="w-4 h-4 animate-spin text-[#A50016]" /> : <Database className="w-4 h-4 text-[#A50016]" />}
                  <span>Test Google Sheets Connection</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleRefreshMaster()}
                  disabled={refreshingMaster}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-neutral-300 bg-white hover:bg-neutral-50 text-sm font-semibold text-neutral-800 inline-flex items-center gap-2 disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 text-[#A50016] ${refreshingMaster ? 'animate-spin' : ''}`} />
                  <span>Refresh Master Data</span>
                </button>
              </div>

              {sheetsResult && (
                <div
                  className={`p-4 rounded-xl border text-xs space-y-2 ${
                    sheetsResult.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-[#FDF2F3] border-[#A50016]/30 text-[#820011]'
                  }`}
                >
                  <p className="font-semibold text-sm flex items-center gap-2">
                    {sheetsResult.ok ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    ) : (
                      <XCircle className="w-4 h-4 text-[#A50016]" />
                    )}
                    {sheetsResult.ok
                      ? `Connected successfully (${sheetsResult.source})`
                      : 'Google Sheets connection failed'}
                  </p>
                  {sheetsResult.error && <p>{sheetsResult.error}</p>}
                  {[sheetsResult.driverTab, sheetsResult.clientTab].map(
                    (tab) =>
                      tab && (
                        <div key={tab.tabName} className="pt-1 border-t border-black/10 tabular-nums">
                          <p className="font-semibold">
                            {tab.tabName}:{' '}
                            {tab.ok
                              ? `${tab.activeCount} active records (${tab.rowCount} rows)`
                              : tab.error}
                          </p>
                          {tab.sampleNames.length > 0 && (
                            <p className="text-neutral-700 mt-0.5">
                              Sample: {tab.sampleNames.join(' · ')}
                            </p>
                          )}
                        </div>
                      )
                  )}
                  {!sheetsResult.ok &&
                    (sheetsResult.driverTab?.error?.includes('requires authentication') ||
                      sheetsResult.clientTab?.error?.includes('requires authentication')) && (
                      <div className="pt-2 border-t border-black/10 flex flex-wrap items-center gap-2">
                        <GoogleSignInButton
                          onClick={() => void handleAdminGoogleSync(true)}
                          loading={googleSyncing}
                          label="Sign in with Google & Sync Now"
                        />
                        <span className="text-[11px] text-neutral-700">
                          Or set your Google Sheet Share to &quot;Anyone with the link (Viewer)&quot; for automatic driver access on Vercel.
                        </span>
                      </div>
                    )}
                  {!sheetsResult.ok && sheetsResult.error?.includes('not authorized in Firebase Authentication') && (
                    <div className="pt-2 border-t border-black/10 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof window !== 'undefined' && navigator.clipboard) {
                            void navigator.clipboard.writeText(window.location.hostname);
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg border border-[#A50016]/30 bg-white text-[#820011] font-semibold hover:bg-neutral-50"
                      >
                        Copy Domain ({typeof window !== 'undefined' ? window.location.hostname : ''})
                      </button>
                      <a
                        href="https://console.firebase.google.com/project/gen-lang-client-0962517445/authentication/settings"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-1.5 rounded-lg bg-[#A50016] text-white font-semibold hover:bg-[#820011]"
                      >
                        Open Firebase Authorized Domains
                      </a>
                    </div>
                  )}
                  {!sheetsResult.ok && sheetsResult.source === 'n8n_webhook' && (
                    <div className="pt-2 border-t border-black/10">
                      <button
                        type="button"
                        onClick={() => {
                          setConfig({ ...config, n8nMasterDataWebhookUrl: '' });
                          void handleTestSheets('');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#A50016] text-white font-semibold hover:bg-[#820011]"
                      >
                        Clear n8n Master URL &amp; Test Direct Google Sheets
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Section B: Webhook Configuration */}
            <section className="bg-white border border-neutral-200 rounded-2xl p-5 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-neutral-100">
                <div className="flex items-center gap-2.5">
                  <Webhook className="w-5 h-5 text-[#A50016]" />
                  <div>
                    <h2 className="font-display text-base font-bold text-neutral-900">
                      B. n8n Webhook Configuration
                    </h2>
                    <p className="text-xs text-neutral-500">
                      Separate Test and Production endpoints for dispatch submissions
                    </p>
                  </div>
                </div>
                <span className="text-xs text-neutral-600">
                  Active Mode:{' '}
                  <strong className={config.webhookEnv === 'production' ? 'text-emerald-700' : 'text-amber-700'}>
                    {config.webhookEnv === 'production' ? 'Production' : 'Test (ngrok)'}
                  </strong>
                </span>
              </div>

              {/* Environment Switch */}
              <div>
                <span className="block text-sm font-semibold text-neutral-800 mb-2">
                  Active Webhook Environment
                </span>
                <div className="inline-flex p-1 bg-neutral-100 rounded-xl border border-neutral-200">
                  <button
                    type="button"
                    onClick={() => setConfig({ ...config, webhookEnv: 'test' })}
                    className={`min-h-[40px] px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      config.webhookEnv === 'test'
                        ? 'bg-white text-neutral-900 shadow-xs'
                        : 'text-neutral-600 hover:text-neutral-900'
                    }`}
                  >
                    Test Endpoint
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfig({ ...config, webhookEnv: 'production' })}
                    className={`min-h-[40px] px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      config.webhookEnv === 'production'
                        ? 'bg-[#A50016] text-white shadow-xs'
                        : 'text-neutral-600 hover:text-neutral-900'
                    }`}
                  >
                    Production Endpoint
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                <div className="sm:col-span-9">
                  <label htmlFor="wh-test-url" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    Test n8n Webhook URL
                  </label>
                  <input
                    id="wh-test-url"
                    type="text"
                    inputMode="url"
                    value={config.testWebhookUrl}
                    onChange={(e) => setConfig({ ...config, testWebhookUrl: e.target.value })}
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl font-mono text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                  <p className="text-[11px] text-neutral-500 mt-1">
                    Use your active n8n path (e.g. <code className="font-mono">/webhook/driver%20test</code> or <code className="font-mono">/webhook/driver</code>) when the workflow toggle is <strong>Active</strong>, or <code className="font-mono">/webhook-test/...</code> while testing.
                  </p>
                </div>

                <div className="sm:col-span-3 flex items-end">
                  <button
                    type="button"
                    onClick={() => void handleTestWebhook('test')}
                    disabled={testingWebhook !== null}
                    className="w-full min-h-[46px] px-3.5 py-2 rounded-xl border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-neutral-800 inline-flex items-center justify-center gap-1.5"
                  >
                    {testingWebhook === 'test' ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#A50016]" />
                    ) : (
                      <Webhook className="w-4 h-4 text-[#A50016]" />
                    )}
                    <span>Test URL</span>
                  </button>
                </div>

                <div className="sm:col-span-9">
                  <label htmlFor="wh-prod-url" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    Production n8n Webhook URL
                  </label>
                  <input
                    id="wh-prod-url"
                    type="text"
                    inputMode="url"
                    value={config.prodWebhookUrl}
                    onChange={(e) => setConfig({ ...config, prodWebhookUrl: e.target.value })}
                    placeholder="https://n8n.shreejidiagnostics.com/webhook/driver"
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl font-mono text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                </div>

                <div className="sm:col-span-3 flex items-end">
                  <button
                    type="button"
                    onClick={() => void handleTestWebhook('production')}
                    disabled={testingWebhook !== null || !config.prodWebhookUrl.trim()}
                    className="w-full min-h-[46px] px-3.5 py-2 rounded-xl border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-neutral-800 inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    {testingWebhook === 'production' ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#A50016]" />
                    ) : (
                      <Webhook className="w-4 h-4 text-[#A50016]" />
                    )}
                    <span>Test Prod</span>
                  </button>
                </div>

                <div className="sm:col-span-4">
                  <label htmlFor="wh-method" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    HTTP Method
                  </label>
                  <select
                    id="wh-method"
                    value={config.webhookMethod}
                    onChange={(e) => setConfig({ ...config, webhookMethod: e.target.value as WebhookMethod })}
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl text-sm font-semibold bg-white focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  >
                    <option value="POST">POST (multipart/form-data)</option>
                    <option value="PUT">PUT (multipart/form-data)</option>
                  </select>
                </div>
              </div>

              {webhookResult && (
                <div
                  className={`p-4 rounded-xl border text-xs space-y-1.5 ${
                    webhookResult.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : 'bg-[#FDF2F3] border-[#A50016]/30 text-[#820011]'
                  }`}
                >
                  <p className="font-semibold text-sm flex items-center gap-2">
                    {webhookResult.ok ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    ) : (
                      <XCircle className="w-4 h-4 text-[#A50016]" />
                    )}
                    {webhookResult.ok
                      ? `Webhook responded HTTP ${webhookResult.status} in ${webhookResult.latencyMs}ms`
                      : `Webhook test failed: ${webhookResult.error}`}
                  </p>
                  {webhookResult.testedUrl && (
                    <p className="font-mono text-[11px] break-all opacity-80">{webhookResult.testedUrl}</p>
                  )}
                  {webhookResult.responsePreview && (
                    <pre className="p-2.5 rounded-lg bg-white/70 border border-black/10 font-mono text-[11px] overflow-x-auto">
                      {webhookResult.responsePreview}
                    </pre>
                  )}
                </div>
              )}
            </section>

            {/* Section C: Application Settings */}
            <section className="bg-white border border-neutral-200 rounded-2xl p-5 sm:p-6 space-y-5">
              <div className="flex items-center gap-2.5 pb-4 border-b border-neutral-100">
                <Settings2 className="w-5 h-5 text-[#A50016]" />
                <div>
                  <h2 className="font-display text-base font-bold text-neutral-900">
                    C. Application Settings
                  </h2>
                  <p className="text-xs text-neutral-500">
                    Branding, default quantity unit, timezone, and date formatting
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="app-company" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    Company Name
                  </label>
                  <input
                    id="app-company"
                    type="text"
                    value={config.companyName}
                    onChange={(e) => setConfig({ ...config, companyName: e.target.value })}
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                </div>

                <div>
                  <label htmlFor="app-title" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    Application Title
                  </label>
                  <input
                    id="app-title"
                    type="text"
                    value={config.appTitle}
                    onChange={(e) => setConfig({ ...config, appTitle: e.target.value })}
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                </div>

                <div>
                  <label htmlFor="app-unit" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    Default Quantity Unit
                  </label>
                  <select
                    id="app-unit"
                    value={config.defaultUnit}
                    onChange={(e) => setConfig({ ...config, defaultUnit: e.target.value as QuantityUnit })}
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl text-sm font-semibold bg-white focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  >
                    <option value="mCi">mCi</option>
                    <option value="Dose">Dose</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="app-tz" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    Timezone
                  </label>
                  <input
                    id="app-tz"
                    type="text"
                    value={config.timezone}
                    onChange={(e) => setConfig({ ...config, timezone: e.target.value })}
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                </div>

                <div>
                  <label htmlFor="app-datefmt" className="block text-sm font-semibold text-neutral-800 mb-1.5">
                    Date Format
                  </label>
                  <input
                    id="app-datefmt"
                    type="text"
                    value={config.dateFormat}
                    onChange={(e) => setConfig({ ...config, dateFormat: e.target.value })}
                    className="w-full min-h-[46px] px-3.5 py-2 border border-neutral-300 rounded-xl font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#A50016]"
                  />
                </div>
              </div>
            </section>

            {/* Save Bar */}
            <div className="bg-white border border-neutral-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <p className="text-xs text-neutral-600 leading-relaxed max-w-xl">
                {config.persistenceNotice}
              </p>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[48px] px-6 py-3 rounded-xl bg-[#A50016] hover:bg-[#820011] text-white text-sm font-bold inline-flex items-center justify-center gap-2 shrink-0 disabled:opacity-60"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                <span>Save Configuration</span>
              </button>
            </div>

            {/* Vercel Permanent Env Helper */}
            {(() => {
              const envBlock = [
                `N8N_WEBHOOK_ENV=${config.webhookEnv}`,
                `N8N_WEBHOOK_TEST_URL=${config.testWebhookUrl.trim().replace(/\s+/g, '%20')}`,
                `N8N_WEBHOOK_PROD_URL=${config.prodWebhookUrl.trim().replace(/\s+/g, '%20')}`,
                `N8N_WEBHOOK_METHOD=${config.webhookMethod}`,
                `GOOGLE_SHEETS_ID=${config.spreadsheetId.trim()}`,
                `GOOGLE_CLIENT_MASTER_TAB=${config.clientMasterTab.trim()}`,
                `GOOGLE_DRIVER_DATA_TAB=${config.driverDataTab.trim()}`,
              ].join('\n');
              return (
                <section className="bg-white border border-neutral-200 rounded-2xl p-5 sm:p-6 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <h3 className="font-display text-sm font-bold text-neutral-900">
                        Permanent Vercel Settings (Recommended)
                      </h3>
                      <p className="text-xs text-neutral-500 mt-0.5">
                        Vercel does not share temporary files across server instances. Paste these in Vercel → Project Settings → Environment Variables (Production) and redeploy so webhook changes never reset.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (typeof navigator !== 'undefined' && navigator.clipboard) {
                          void navigator.clipboard.writeText(envBlock);
                          setCopiedEnv(true);
                          setTimeout(() => setCopiedEnv(false), 2000);
                        }
                      }}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-neutral-800 inline-flex items-center justify-center gap-1.5 shrink-0"
                    >
                      {copiedEnv ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-700" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-[#A50016]" />
                          <span>Copy Variables</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="p-3.5 rounded-xl bg-neutral-50 border border-neutral-200 font-mono text-[11px] sm:text-xs text-neutral-800 overflow-x-auto leading-relaxed">
                    {envBlock}
                  </pre>
                </section>
              );
            })()}
          </form>
        )}
      </main>
    </div>
  );
}
