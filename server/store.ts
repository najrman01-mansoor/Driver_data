import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AdminConfigResponse, PublicAppConfig, ServerConfig } from './types.js';

const DEFAULT_SPREADSHEET_ID = '1kga-FXonzerd33X0zIp77dEDjAZLlMZvk0Y4GZ9Gu-Q';
const DEFAULT_TEST_WEBHOOK_URL = 'https://finisher-pajamas-dipping.ngrok-free.dev/webhook/driver%20test';

interface PersistedFileState {
  config?: Partial<ServerConfig>;
  adminPasswordHash?: string;
}

// Ephemeral fallback signing key when SESSION_SECRET and ADMIN_PASSCODE are not provided in env
const RUNTIME_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

export function getEnvAdminPasscode(): string {
  const raw = process.env.ADMIN_PASSCODE?.trim() || '';
  if (!raw) return '';
  // Unwrap accidental matching quotes copied into hosting environment variables (e.g. "secret")
  return raw.replace(/^(['"])(.*)\1$/, '$2').trim();
}

function getSessionSecret(): string {
  const explicit = process.env.SESSION_SECRET?.trim();
  if (explicit) return explicit;
  const adminPass = getEnvAdminPasscode();
  if (adminPass) {
    return crypto.createHmac('sha256', adminPass).update('shreeji-admin-session-key-v1').digest('hex');
  }
  return RUNTIME_SESSION_SECRET;
}

function getStoreFilePath(): string {
  if (process.env.VERCEL) {
    return '/tmp/shreeji-dispatch-config.json';
  }
  return path.join(process.cwd(), '.data', 'config.json');
}

function readPersistedState(): PersistedFileState {
  const filePath = getStoreFilePath();
  try {
    if (!fs.existsSync(filePath)) {
      return {};
    }
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as PersistedFileState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedState(state: PersistedFileState): void {
  const filePath = getStoreFilePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2), { encoding: 'utf-8', mode: 0o600 });
}

export function getEnvDefaultConfig(): ServerConfig {
  const envWebhookEnv = process.env.N8N_WEBHOOK_ENV?.trim().toLowerCase() === 'production' ? 'production' : 'test';
  const envMethod = process.env.N8N_WEBHOOK_METHOD?.trim().toUpperCase() === 'PUT' ? 'PUT' : 'POST';
  const envDefaultUnit = process.env.DEFAULT_QUANTITY_UNIT?.trim() === 'Dose' ? 'Dose' : 'mCi';

  return {
    spreadsheetId: process.env.GOOGLE_SHEETS_ID?.trim() || DEFAULT_SPREADSHEET_ID,
    clientMasterTab: process.env.GOOGLE_CLIENT_MASTER_TAB?.trim() || 'CLIENT MASTER',
    driverDataTab: process.env.GOOGLE_DRIVER_DATA_TAB?.trim() || 'DRIVER DATA',
    n8nMasterDataWebhookUrl: process.env.N8N_MASTER_DATA_WEBHOOK_URL?.trim() || '',
    webhookEnv: envWebhookEnv,
    testWebhookUrl: process.env.N8N_WEBHOOK_TEST_URL?.trim() || DEFAULT_TEST_WEBHOOK_URL,
    prodWebhookUrl: process.env.N8N_WEBHOOK_PROD_URL?.trim() || '',
    webhookMethod: envMethod,
    companyName: process.env.APP_COMPANY_NAME?.trim() || 'Shreeji Imaging & Diagnostics Centre Pvt. Ltd.',
    appTitle: process.env.APP_TITLE?.trim() || 'SHREEJI DRIVER DISPATCH',
    defaultUnit: envDefaultUnit,
    timezone: 'Asia/Kolkata',
    dateFormat: 'DD-MM-YYYY',
  };
}

export function getServerConfig(): ServerConfig {
  const defaults = getEnvDefaultConfig();
  const persisted = readPersistedState().config || {};
  return {
    ...defaults,
    ...persisted,
    // Keep strict invariant values unless explicitly edited in admin
    spreadsheetId: validateSpreadsheetId(persisted.spreadsheetId || '') || defaults.spreadsheetId,
    clientMasterTab: normalizeSheetTabInput(persisted.clientMasterTab || '') || defaults.clientMasterTab,
    driverDataTab: normalizeSheetTabInput(persisted.driverDataTab || '') || defaults.driverDataTab,
    n8nMasterDataWebhookUrl: persisted.n8nMasterDataWebhookUrl ?? defaults.n8nMasterDataWebhookUrl,
    webhookEnv: persisted.webhookEnv === 'production' || persisted.webhookEnv === 'test' ? persisted.webhookEnv : defaults.webhookEnv,
    testWebhookUrl: persisted.testWebhookUrl?.trim() ? persisted.testWebhookUrl.trim() : defaults.testWebhookUrl,
    prodWebhookUrl: persisted.prodWebhookUrl?.trim() ? persisted.prodWebhookUrl.trim() : defaults.prodWebhookUrl,
    webhookMethod: persisted.webhookMethod === 'PUT' || persisted.webhookMethod === 'POST' ? persisted.webhookMethod : defaults.webhookMethod,
    companyName: persisted.companyName?.trim() || defaults.companyName,
    appTitle: persisted.appTitle?.trim() || defaults.appTitle,
    defaultUnit: persisted.defaultUnit === 'Dose' || persisted.defaultUnit === 'mCi' ? persisted.defaultUnit : defaults.defaultUnit,
    timezone: persisted.timezone?.trim() || defaults.timezone,
    dateFormat: persisted.dateFormat?.trim() || defaults.dateFormat,
  };
}

export function getPublicConfig(): PublicAppConfig {
  const cfg = getServerConfig();
  return {
    companyName: cfg.companyName,
    appTitle: cfg.appTitle,
    defaultUnit: cfg.defaultUnit,
    timezone: cfg.timezone,
    dateFormat: cfg.dateFormat,
    webhookEnv: cfg.webhookEnv,
  };
}

export function getAdminConfigResponse(): AdminConfigResponse {
  const cfg = getServerConfig();
  return {
    ...cfg,
    credentialsStatus: {
      hasAdminEnvPasscode: Boolean(getEnvAdminPasscode()),
      hasServiceAccountJson: Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()),
      hasSheetsApiKey: Boolean(process.env.GOOGLE_SHEETS_API_KEY?.trim()),
      hasN8nMasterWebhook: Boolean(cfg.n8nMasterDataWebhookUrl?.trim()),
      hasWebhookSecret: Boolean(process.env.N8N_WEBHOOK_SECRET?.trim()),
    },
    persistenceNotice: process.env.VERCEL
      ? 'Running on Vercel serverless: runtime edits persist for warm instances; set Environment Variables in Vercel Project Settings for permanent configuration across cold starts.'
      : 'Runtime configuration is saved securely on the server. Set Environment Variables for permanent infrastructure defaults.',
  };
}

export function updateServerConfig(patch: Partial<ServerConfig>): ServerConfig {
  const current = readPersistedState();
  const nextConfig: Partial<ServerConfig> = {
    ...(current.config || {}),
    ...patch,
  };
  writePersistedState({
    ...current,
    config: nextConfig,
  });
  return getServerConfig();
}

// --- Password Hashing & Admin Authentication ---

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPasswordHash(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) {
    return false;
  }
  return crypto.timingSafeEqual(expected, actual);
}

export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getAdminAuthMode(): 'login' | 'claim' {
  if (getEnvAdminPasscode()) {
    return 'login';
  }
  const persisted = readPersistedState();
  if (persisted.adminPasswordHash) {
    return 'login';
  }
  return 'claim';
}

export function claimInitialAdminPassword(password: string): { ok: boolean; error?: string } {
  if (getEnvAdminPasscode()) {
    return { ok: false, error: 'Admin passcode is managed by server environment configuration.' };
  }
  const state = readPersistedState();
  if (state.adminPasswordHash) {
    return { ok: false, error: 'Admin password has already been claimed.' };
  }
  if (password.length < 8) {
    return { ok: false, error: 'Password must be at least 8 characters long.' };
  }
  writePersistedState({
    ...state,
    adminPasswordHash: hashPassword(password),
  });
  return { ok: true };
}

export function verifyAdminPasscode(input: string): boolean {
  const trimmedInput = input.trim();
  const envPass = getEnvAdminPasscode();
  if (envPass) {
    if (constantTimeEquals(input, envPass)) {
      return true;
    }
    if (trimmedInput && trimmedInput !== input) {
      return constantTimeEquals(trimmedInput, envPass);
    }
    return false;
  }
  const state = readPersistedState();
  if (!state.adminPasswordHash) {
    return false;
  }
  if (verifyPasswordHash(input, state.adminPasswordHash)) {
    return true;
  }
  if (trimmedInput && trimmedInput !== input) {
    return verifyPasswordHash(trimmedInput, state.adminPasswordHash);
  }
  return false;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export function createSessionToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      iat: Date.now(),
      exp: Date.now() + SESSION_TTL_MS,
      nonce: crypto.randomBytes(12).toString('hex'),
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string | undefined): boolean {
  if (!token || !token.includes('.')) {
    return false;
  }
  const [payload, sig] = token.split('.');
  if (!payload || !sig) {
    return false;
  }
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  if (!constantTimeEquals(sig, expectedSig)) {
    return false;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      role?: string;
      exp?: number;
    };
    if (decoded.role !== 'admin') {
      return false;
    }
    if (typeof decoded.exp !== 'number' || decoded.exp < Date.now()) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// --- SSRF Protection for Webhook & External URLs ---

function isBlockedHostnameOrIp(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function validateWebhookUrl(rawUrl: string): { valid: boolean; error?: string; normalized?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Webhook URL must start with https:// or http://.' };
  }
  if (isBlockedHostnameOrIp(parsed.hostname)) {
    return { valid: false, error: 'Private, loopback, or internal network hostnames are not permitted.' };
  }
  return { valid: true, normalized: parsed.toString() };
}

export function validateSpreadsheetId(raw: string): string | null {
  const trimmed = raw.trim();
  // Accept full Google Sheets URL or bare spreadsheet ID
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  const candidate = urlMatch ? urlMatch[1] : trimmed;
  if (!/^[a-zA-Z0-9-_]{15,80}$/.test(candidate)) {
    return null;
  }
  return candidate;
}

export function normalizeSheetTabInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // If user pasted a full Google Sheets URL, extract gid=<id>
  if (trimmed.includes('docs.google.com/spreadsheets')) {
    const gidMatch = trimmed.match(/[?&#]gid=(\d+)/);
    if (gidMatch) {
      return `gid=${gidMatch[1]}`;
    }
  }
  const bareGid = trimmed.match(/^gid[:=](\d+)$/i);
  if (bareGid) {
    return `gid=${bareGid[1]}`;
  }
  return trimmed;
}
