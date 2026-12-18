import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getServerConfig, normalizeSheetTabInput, validateSpreadsheetId, validateWebhookUrl } from './store.js';
import type { MasterDataResult, MasterRecord, ServerConfig, SheetTabTestResult } from './types.js';

interface CacheEntry {
  data: MasterDataResult;
  expiresAt: number;
  key: string;
}

const CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes
let cachedMasterData: CacheEntry | null = null;

function getSnapshotFilePath(): string {
  if (process.env.VERCEL) {
    return '/tmp/shreeji-master-snapshot.json';
  }
  return path.join(process.cwd(), '.data', 'master-snapshot.json');
}

interface StoredSnapshot {
  spreadsheetId: string;
  data: MasterDataResult;
}

function readMasterSnapshot(spreadsheetId: string): MasterDataResult | null {
  try {
    const filePath = getSnapshotFilePath();
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as StoredSnapshot;
    if (parsed?.spreadsheetId === spreadsheetId && parsed?.data?.drivers && parsed?.data?.clients) {
      return parsed.data;
    }
    return null;
  } catch {
    return null;
  }
}

function saveMasterSnapshot(spreadsheetId: string, data: MasterDataResult): void {
  try {
    const filePath = getSnapshotFilePath();
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const payload: StoredSnapshot = { spreadsheetId, data };
    fs.writeFileSync(filePath, JSON.stringify(payload), { encoding: 'utf-8', mode: 0o600 });
  } catch {
    // Non-fatal if filesystem is read-only
  }
}

export function clearMasterDataCache(): void {
  cachedMasterData = null;
}

// --- RFC-4180 CSV Parser ---
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const text = csvText.replace(/^\uFEFF/, ''); // strip UTF-8 BOM
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') {
          i++;
        }
        row.push(field.trim());
        if (row.some((c) => c.length > 0)) {
          rows.push(row);
        }
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field.trim());
        if (row.some((c) => c.length > 0)) {
          rows.push(row);
        }
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

// --- Active / Inactive & Column Detection ---
const INACTIVE_VALUES = new Set(['inactive', 'no', 'false', '0', 'disabled', 'off', 'blocked', 'suspended', 'closed', 'archived']);

function isRowActive(statusValue: string | undefined): boolean {
  if (!statusValue) return true;
  const normalized = statusValue.trim().toLowerCase();
  if (!normalized) return true;
  return !INACTIVE_VALUES.has(normalized);
}

function findColumnIndex(headers: string[], candidates: string[]): number {
  const normalized = headers.map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
  for (const candidate of candidates) {
    const idx = normalized.indexOf(candidate);
    if (idx !== -1) return idx;
  }
  for (const candidate of candidates) {
    const idx = normalized.findIndex((h) => h.includes(candidate));
    if (idx !== -1) return idx;
  }
  return -1;
}

function parseTabRecords(
  rows: string[][],
  kind: 'driver' | 'client'
): { records: MasterRecord[]; rawRowCount: number } {
  if (rows.length === 0) {
    return { records: [], rawRowCount: 0 };
  }

  const firstRow = rows[0].map((c) => c.trim());
  const lowerFirst = firstRow.map((c) => c.toLowerCase());
  const looksLikeHeader = lowerFirst.some((h) =>
    [
      'name',
      'driver',
      'driver name',
      'hospital',
      'hospital name',
      'client',
      'client name',
      'status',
      'active',
      'sr',
      'sr no',
      's.no',
      'id',
      'code',
      'city',
    ].some((kw) => h.includes(kw))
  );

  const headers = looksLikeHeader ? firstRow : firstRow.map((_, idx) => `col_${idx}`);
  const dataRows = looksLikeHeader ? rows.slice(1) : rows;

  const nameCandidates =
    kind === 'driver'
      ? ['driver name', 'driver_name', 'driver', 'full name', 'employee name', 'name']
      : ['hospital name', 'hospital_name', 'client name', 'client_name', 'hospital / client', 'hospital', 'client', 'customer name', 'party name', 'name'];

  let nameIdx = findColumnIndex(headers, nameCandidates);
  if (nameIdx === -1) {
    // Fallback to first column that isn't a numeric serial column
    const serialIdx = findColumnIndex(headers, ['sr', 'sr no', 's.no', 'sno', 'id', '#']);
    nameIdx = serialIdx === 0 && headers.length > 1 ? 1 : 0;
  }

  const statusIdx = findColumnIndex(headers, ['status', 'active', 'is active', 'is_active', 'enabled', 'state']);
  const subtitleIdx =
    kind === 'client'
      ? findColumnIndex(headers, ['city', 'location', 'area', 'state', 'branch', 'hospital code', 'client code', 'code'])
      : findColumnIndex(headers, ['phone', 'mobile', 'route', 'zone', 'driver code', 'code']);

  const deduped = new Map<string, MasterRecord>();

  for (const row of dataRows) {
    const rawName = (row[nameIdx] ?? '').trim();
    if (!rawName) continue;
    if (statusIdx !== -1 && !isRowActive(row[statusIdx])) {
      continue;
    }

    const key = rawName.toLowerCase().replace(/\s+/g, ' ');
    if (!deduped.has(key)) {
      const subtitle = subtitleIdx !== -1 && subtitleIdx !== nameIdx ? (row[subtitleIdx] ?? '').trim() : '';
      deduped.set(key, {
        id: key,
        name: rawName.replace(/\s+/g, ' '),
        ...(subtitle ? { subtitle } : {}),
      });
    }
  }

  const records = Array.from(deduped.values()).sort((a, b) => a.name.localeCompare(b.name, 'en-IN'));
  return { records, rawRowCount: dataRows.length };
}

// --- Google Service Account JWT Auth ---
interface ServiceAccountCreds {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

let cachedServiceToken: { token: string; expiresAt: number } | null = null;

async function getServiceAccountAccessToken(saJson: string): Promise<string> {
  if (cachedServiceToken && cachedServiceToken.expiresAt > Date.now() + 30_000) {
    return cachedServiceToken.token;
  }
  const creds = JSON.parse(saJson) as ServiceAccountCreds;
  if (!creds.client_email || !creds.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key.');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const tokenUri = creds.token_uri || 'https://oauth2.googleapis.com/token';

  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claimSet = Buffer.from(
    JSON.stringify({
      iss: creds.client_email,
      scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  ).toString('base64url');

  const unsignedJwt = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedJwt);
  const signature = signer.sign(creds.private_key, 'base64url');
  const assertion = `${unsignedJwt}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const resp = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Google OAuth token exchange failed (${resp.status}): ${errText.slice(0, 200)}`);
  }

  const json = (await resp.json()) as { access_token: string; expires_in?: number };
  cachedServiceToken = {
    token: json.access_token,
    expiresAt: Date.now() + ((json.expires_in ?? 3600) - 60) * 1000,
  };
  return cachedServiceToken.token;
}

async function resolveTabTitleFromGid(
  spreadsheetId: string,
  gidStr: string,
  auth: { bearer?: string; apiKey?: string }
): Promise<string> {
  const numericGid = Number(gidStr.replace(/^gid=/, ''));
  const baseUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`;
  const url = auth.apiKey ? `${baseUrl}&key=${encodeURIComponent(auth.apiKey)}` : baseUrl;
  const headers: Record<string, string> = {};
  if (auth.bearer) {
    headers['Authorization'] = `Bearer ${auth.bearer}`;
  }
  const resp = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!resp.ok) {
    throw new Error(`Unable to resolve tab gid=${numericGid} (${resp.status}).`);
  }
  const meta = (await resp.json()) as {
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  };
  const match = meta.sheets?.find((s) => s.properties?.sheetId === numericGid);
  if (!match?.properties?.title) {
    throw new Error(`No tab found with gid=${numericGid} in this spreadsheet.`);
  }
  return match.properties.title;
}

async function fetchTabViaSheetsApi(
  spreadsheetId: string,
  tabInput: string,
  auth: { bearer?: string; apiKey?: string }
): Promise<string[][]> {
  const normalizedTab = normalizeSheetTabInput(tabInput);
  const tabName = /^gid=\d+$/.test(normalizedTab)
    ? await resolveTabTitleFromGid(spreadsheetId, normalizedTab, auth)
    : normalizedTab;

  const encodedRange = encodeURIComponent(`'${tabName.replace(/'/g, "''")}'!A:Z`);
  const baseUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodedRange}`;
  const url = auth.apiKey ? `${baseUrl}?key=${encodeURIComponent(auth.apiKey)}` : baseUrl;

  const headers: Record<string, string> = {};
  if (auth.bearer) {
    headers['Authorization'] = `Bearer ${auth.bearer}`;
  }

  const resp = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) });
  if (!resp.ok) {
    const txt = await resp.text();
    if (resp.status === 403 || resp.status === 401) {
      throw new Error(`Google Sheets API denied access (${resp.status}). Verify sheet sharing or service account permissions.`);
    }
    throw new Error(`Google Sheets API error (${resp.status}) for tab "${tabName}": ${txt.slice(0, 180)}`);
  }
  const data = (await resp.json()) as { values?: string[][] };
  return (data.values || []).map((r) => r.map((cell) => String(cell ?? '').trim()));
}

async function fetchTabViaPublicCsv(spreadsheetId: string, tabInput: string): Promise<string[][]> {
  const normalizedTab = normalizeSheetTabInput(tabInput);
  const gidMatch = normalizedTab.match(/^gid=(\d+)$/);
  const selectorParam = gidMatch
    ? `gid=${encodeURIComponent(gidMatch[1])}`
    : `sheet=${encodeURIComponent(normalizedTab)}`;

  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/gviz/tq?tqx=out:csv&${selectorParam}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  const contentType = resp.headers.get('content-type') || '';
  const body = await resp.text();

  if (!resp.ok || contentType.includes('text/html') || body.trimStart().startsWith('<!DOCTYPE') || body.trimStart().startsWith('<html')) {
    throw new Error(
      'SPREADSHEET_PRIVATE: The Google Sheet requires authentication. Share the sheet as "Anyone with the link (Viewer)", configure GOOGLE_SERVICE_ACCOUNT_JSON on the server, or use a dedicated active GET n8n Master Data webhook.'
    );
  }
  return parseCsvRows(body);
}

function normalizeN8nRecordArray(items: unknown): MasterRecord[] {
  if (!Array.isArray(items)) return [];
  const map = new Map<string, MasterRecord>();
  for (const item of items) {
    let name = '';
    let subtitle = '';
    let active = true;

    if (typeof item === 'string') {
      name = item.trim();
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const statusVal = obj.status ?? obj.Status ?? obj.active ?? obj.Active ?? obj.is_active;
      if (statusVal !== undefined && !isRowActive(String(statusVal))) {
        active = false;
      }
      const rawName =
        obj.name ??
        obj.Name ??
        obj.driver_name ??
        obj['Driver Name'] ??
        obj.hospital_name ??
        obj['Hospital Name'] ??
        obj.client_name ??
        obj['Client Name'] ??
        obj.driver ??
        obj.hospital ??
        obj.client;
      name = rawName ? String(rawName).trim() : '';
      const rawSub = obj.city ?? obj.City ?? obj.location ?? obj.Location ?? obj.code ?? obj.Code;
      subtitle = rawSub ? String(rawSub).trim() : '';
    }

    if (!active || !name) continue;
    const key = name.toLowerCase().replace(/\s+/g, ' ');
    if (!map.has(key)) {
      map.set(key, {
        id: key,
        name: name.replace(/\s+/g, ' '),
        ...(subtitle ? { subtitle } : {}),
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'en-IN'));
}

async function fetchViaN8nMasterWebhook(cfg: ServerConfig): Promise<MasterDataResult> {
  const check = validateWebhookUrl(cfg.n8nMasterDataWebhookUrl);
  if (!check.valid || !check.normalized) {
    throw new Error(check.error || 'Invalid n8n master data webhook URL.');
  }
  const url = new URL(check.normalized);
  url.searchParams.set('spreadsheet_id', cfg.spreadsheetId);
  url.searchParams.set('client_tab', cfg.clientMasterTab);
  url.searchParams.set('driver_tab', cfg.driverDataTab);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'ngrok-skip-browser-warning': 'true',
  };
  const secret = process.env.N8N_WEBHOOK_SECRET?.trim();
  if (secret) {
    headers['X-Webhook-Secret'] = secret;
  }

  const resp = await fetch(url.toString(), { headers, signal: AbortSignal.timeout(15_000) });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    let n8nDetail = '';
    try {
      const parsedErr = JSON.parse(errText) as { message?: string };
      if (parsedErr.message) n8nDetail = parsedErr.message;
    } catch {
      n8nDetail = errText.slice(0, 160);
    }
    if (resp.status === 404) {
      throw new Error(
        `n8n master data URL (${check.normalized}) returned HTTP 404${n8nDetail ? `: ${n8nDetail}` : ''}. Make sure you did not paste the POST dispatch webhook here—leave "Optional n8n Master Data Webhook URL" blank to read directly from Google Sheets, or activate a dedicated GET webhook in n8n.`
      );
    }
    throw new Error(`n8n master data endpoint returned HTTP ${resp.status}${n8nDetail ? `: ${n8nDetail}` : ''}.`);
  }
  const json = (await resp.json()) as Record<string, unknown>;
  const payload = (json.data && typeof json.data === 'object' ? json.data : json) as Record<string, unknown>;

  const drivers = normalizeN8nRecordArray(payload.drivers ?? payload.driverData ?? payload['DRIVER DATA']);
  const clients = normalizeN8nRecordArray(payload.clients ?? payload.hospitals ?? payload.clientMaster ?? payload['CLIENT MASTER']);

  return {
    drivers,
    clients,
    source: 'n8n_webhook',
    fetchedAt: new Date().toISOString(),
    driverCount: drivers.length,
    clientCount: clients.length,
  };
}

async function fetchTabRowsWithBestMethod(
  cfg: ServerConfig,
  tabName: string
): Promise<{ rows: string[][]; source: MasterDataResult['source'] }> {
  const saJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (saJson) {
    const token = await getServiceAccountAccessToken(saJson);
    const rows = await fetchTabViaSheetsApi(cfg.spreadsheetId, tabName, { bearer: token });
    return { rows, source: 'service_account' };
  }

  const apiKey = process.env.GOOGLE_SHEETS_API_KEY?.trim();
  if (apiKey) {
    const rows = await fetchTabViaSheetsApi(cfg.spreadsheetId, tabName, { apiKey });
    return { rows, source: 'api_key' };
  }

  const rows = await fetchTabViaPublicCsv(cfg.spreadsheetId, tabName);
  return { rows, source: 'public_csv' };
}

export async function fetchMasterData(forceRefresh = false): Promise<MasterDataResult> {
  const cfg = getServerConfig();
  const cacheKey = `${cfg.spreadsheetId}|${cfg.clientMasterTab}|${cfg.driverDataTab}|${cfg.n8nMasterDataWebhookUrl}`;

  if (!forceRefresh && cachedMasterData && cachedMasterData.key === cacheKey && cachedMasterData.expiresAt > Date.now()) {
    return cachedMasterData.data;
  }

  let result: MasterDataResult;

  try {
    if (cfg.n8nMasterDataWebhookUrl?.trim() && !process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim() && !process.env.GOOGLE_SHEETS_API_KEY?.trim()) {
      // Prefer n8n master data webhook when configured without direct Google credentials
      result = await fetchViaN8nMasterWebhook(cfg);
    } else {
      const [driverRes, clientRes] = await Promise.all([
        fetchTabRowsWithBestMethod(cfg, cfg.driverDataTab),
        fetchTabRowsWithBestMethod(cfg, cfg.clientMasterTab),
      ]);

      const parsedDrivers = parseTabRecords(driverRes.rows, 'driver');
      const parsedClients = parseTabRecords(clientRes.rows, 'client');

      result = {
        drivers: parsedDrivers.records,
        clients: parsedClients.records,
        source: driverRes.source,
        fetchedAt: new Date().toISOString(),
        driverCount: parsedDrivers.records.length,
        clientCount: parsedClients.records.length,
      };
    }

    saveMasterSnapshot(cfg.spreadsheetId, result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const isAuthIssue = msg.includes('SPREADSHEET_PRIVATE') || msg.includes('denied access');
    if (isAuthIssue) {
      const snapshot = readMasterSnapshot(cfg.spreadsheetId);
      if (snapshot && (snapshot.driverCount > 0 || snapshot.clientCount > 0)) {
        cachedMasterData = {
          data: snapshot,
          expiresAt: Date.now() + CACHE_TTL_MS,
          key: cacheKey,
        };
        return snapshot;
      }
    }
    throw err;
  }

  cachedMasterData = {
    data: result,
    expiresAt: Date.now() + CACHE_TTL_MS,
    key: cacheKey,
  };

  return result;
}

function matchSheetTitle(
  sheets: Array<{ sheetId?: number; title?: string }>,
  requested: string,
  fallbackKeywords: string[]
): string | null {
  const norm = normalizeSheetTabInput(requested);
  const gidMatch = norm.match(/^gid=(\d+)$/);
  if (gidMatch) {
    const gidNum = Number(gidMatch[1]);
    const found = sheets.find((s) => s.sheetId === gidNum);
    if (found?.title) return found.title;
  }
  const exact = sheets.find((s) => s.title === norm);
  if (exact?.title) return exact.title;

  const caseInsensitive = sheets.find((s) => s.title?.trim().toLowerCase() === norm.toLowerCase());
  if (caseInsensitive?.title) return caseInsensitive.title;

  for (const kw of fallbackKeywords) {
    const fuzzy = sheets.find((s) => s.title?.toLowerCase().includes(kw));
    if (fuzzy?.title) return fuzzy.title;
  }
  return null;
}

export async function syncMasterDataWithGoogleOAuth(
  accessToken: string,
  overrides?: Partial<ServerConfig>
): Promise<MasterDataResult & { driverTabResolved: string; clientTabResolved: string }> {
  const baseCfg = getServerConfig();
  const spreadsheetId = overrides?.spreadsheetId
    ? validateSpreadsheetId(overrides.spreadsheetId) || baseCfg.spreadsheetId
    : baseCfg.spreadsheetId;
  const requestedDriverTab = overrides?.driverDataTab || baseCfg.driverDataTab;
  const requestedClientTab = overrides?.clientMasterTab || baseCfg.clientMasterTab;

  const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`;
  const metaResp = await fetch(metaUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(12_000),
  });

  if (!metaResp.ok) {
    const txt = await metaResp.text();
    if (metaResp.status === 401 || metaResp.status === 403) {
      throw new Error('Google sign-in session expired or lacks permission to view this spreadsheet.');
    }
    throw new Error(`Unable to read spreadsheet metadata (${metaResp.status}): ${txt.slice(0, 180)}`);
  }

  const metaJson = (await metaResp.json()) as {
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  };
  const sheetProps = (metaJson.sheets || []).map((s) => s.properties || {});
  const availableTitles = sheetProps.map((p) => p.title).filter(Boolean).join(', ');

  const driverTabResolved = matchSheetTitle(sheetProps, requestedDriverTab, ['driver']);
  const clientTabResolved = matchSheetTitle(sheetProps, requestedClientTab, ['client', 'hospital', 'master']);

  if (!driverTabResolved) {
    throw new Error(`Could not find driver tab "${requestedDriverTab}". Available tabs: ${availableTitles}`);
  }
  if (!clientTabResolved) {
    throw new Error(`Could not find client tab "${requestedClientTab}". Available tabs: ${availableTitles}`);
  }

  const [driverRows, clientRows] = await Promise.all([
    fetchTabViaSheetsApi(spreadsheetId, driverTabResolved, { bearer: accessToken }),
    fetchTabViaSheetsApi(spreadsheetId, clientTabResolved, { bearer: accessToken }),
  ]);

  const parsedDrivers = parseTabRecords(driverRows, 'driver');
  const parsedClients = parseTabRecords(clientRows, 'client');

  const result: MasterDataResult = {
    drivers: parsedDrivers.records,
    clients: parsedClients.records,
    source: 'google_oauth_sync',
    fetchedAt: new Date().toISOString(),
    driverCount: parsedDrivers.records.length,
    clientCount: parsedClients.records.length,
  };

  saveMasterSnapshot(spreadsheetId, result);
  const cacheKey = `${baseCfg.spreadsheetId}|${baseCfg.clientMasterTab}|${baseCfg.driverDataTab}|${baseCfg.n8nMasterDataWebhookUrl}`;
  cachedMasterData = {
    data: result,
    expiresAt: Date.now() + CACHE_TTL_MS,
    key: cacheKey,
  };

  return {
    ...result,
    driverTabResolved,
    clientTabResolved,
  };
}

export async function testGoogleSheetsConnection(
  overrides?: Partial<ServerConfig>,
  googleAccessToken?: string
): Promise<{
  ok: boolean;
  source: string;
  driverTab: SheetTabTestResult;
  clientTab: SheetTabTestResult;
}> {
  const baseCfg = getServerConfig();
  const normalizedSpreadsheetId = overrides?.spreadsheetId
    ? validateSpreadsheetId(overrides.spreadsheetId) || baseCfg.spreadsheetId
    : baseCfg.spreadsheetId;

  const cfg: ServerConfig = {
    ...baseCfg,
    spreadsheetId: normalizedSpreadsheetId,
    clientMasterTab: overrides?.clientMasterTab
      ? normalizeSheetTabInput(overrides.clientMasterTab)
      : normalizeSheetTabInput(baseCfg.clientMasterTab),
    driverDataTab: overrides?.driverDataTab
      ? normalizeSheetTabInput(overrides.driverDataTab)
      : normalizeSheetTabInput(baseCfg.driverDataTab),
    n8nMasterDataWebhookUrl:
      overrides?.n8nMasterDataWebhookUrl !== undefined
        ? overrides.n8nMasterDataWebhookUrl.trim()
        : baseCfg.n8nMasterDataWebhookUrl,
  };

  if (cfg.n8nMasterDataWebhookUrl?.trim() && !process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim() && !process.env.GOOGLE_SHEETS_API_KEY?.trim()) {
    try {
      const data = await fetchViaN8nMasterWebhook(cfg);
      return {
        ok: true,
        source: 'n8n_webhook',
        driverTab: {
          tabName: cfg.driverDataTab,
          ok: true,
          rowCount: data.driverCount,
          activeCount: data.driverCount,
          sampleNames: data.drivers.slice(0, 5).map((d) => d.name),
        },
        clientTab: {
          tabName: cfg.clientMasterTab,
          ok: true,
          rowCount: data.clientCount,
          activeCount: data.clientCount,
          sampleNames: data.clients.slice(0, 5).map((c) => c.name),
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to connect via n8n master data webhook.';
      return {
        ok: false,
        source: 'n8n_webhook',
        driverTab: { tabName: cfg.driverDataTab, ok: false, rowCount: 0, activeCount: 0, sampleNames: [], error: msg },
        clientTab: { tabName: cfg.clientMasterTab, ok: false, rowCount: 0, activeCount: 0, sampleNames: [], error: msg },
      };
    }
  }

  let oauthFallbackError: string | null = null;
  if (googleAccessToken?.trim() && !process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim() && !process.env.GOOGLE_SHEETS_API_KEY?.trim()) {
    try {
      const synced = await syncMasterDataWithGoogleOAuth(googleAccessToken.trim(), cfg);
      return {
        ok: true,
        source: 'google_oauth_sync',
        driverTab: {
          tabName: synced.driverTabResolved,
          ok: true,
          rowCount: synced.driverCount,
          activeCount: synced.driverCount,
          sampleNames: synced.drivers.slice(0, 5).map((d) => d.name),
        },
        clientTab: {
          tabName: synced.clientTabResolved,
          ok: true,
          rowCount: synced.clientCount,
          activeCount: synced.clientCount,
          sampleNames: synced.clients.slice(0, 5).map((c) => c.name),
        },
      };
    } catch (err) {
      oauthFallbackError = err instanceof Error ? err.message : 'Google OAuth session failed.';
    }
  }

  let detectedSource = 'public_csv';

  const testTab = async (tabName: string, kind: 'driver' | 'client'): Promise<SheetTabTestResult> => {
    try {
      const { rows, source } = await fetchTabRowsWithBestMethod(cfg, tabName);
      detectedSource = source;
      const parsed = parseTabRecords(rows, kind);
      return {
        tabName,
        ok: true,
        rowCount: parsed.rawRowCount,
        activeCount: parsed.records.length,
        sampleNames: parsed.records.slice(0, 5).map((r) => r.name),
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Unable to read tab.';
      const cleanMsg = rawMsg.replace(/^SPREADSHEET_PRIVATE:\s*/, '');
      return {
        tabName,
        ok: false,
        rowCount: 0,
        activeCount: 0,
        sampleNames: [],
        error: oauthFallbackError ? `${oauthFallbackError} (${cleanMsg})` : cleanMsg,
      };
    }
  };

  const [driverTab, clientTab] = await Promise.all([
    testTab(cfg.driverDataTab, 'driver'),
    testTab(cfg.clientMasterTab, 'client'),
  ]);

  return {
    ok: driverTab.ok && clientTab.ok,
    source: detectedSource,
    driverTab,
    clientTab,
  };
}
