import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import path from 'node:path';
import {
  clearMasterDataCache,
  fetchMasterData,
  syncMasterDataWithGoogleOAuth,
  testGoogleSheetsConnection,
} from './sheets.js';
import {
  claimInitialAdminPassword,
  createSessionToken,
  getAdminAuthMode,
  getAdminConfigResponse,
  getPublicConfig,
  getServerConfig,
  normalizeSheetTabInput,
  updateServerConfig,
  validateSpreadsheetId,
  validateWebhookUrl,
  verifyAdminPasscode,
  verifySessionToken,
} from './store.js';

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'application/pdf']);
const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.pdf']);

function verifyFileMagicBytes(buffer: Buffer, mimetype: string): boolean {
  if (buffer.length < 4) return false;
  if (mimetype === 'image/jpeg' || mimetype === 'image/jpg' || mimetype === 'image/pjpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimetype === 'image/png') {
    return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  }
  if (mimetype === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  return false;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024, // 20 MB per file
    files: 3,
    fields: 40,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    const mimeOk = ALLOWED_MIME_TYPES.has(mime);
    const extOk = !ext || ALLOWED_EXTENSIONS.has(ext);
    if (!mimeOk || !extOk) {
      cb(new Error('Unsupported file type. Only JPG, JPEG, PNG, and PDF files are allowed.'));
      return;
    }
    cb(null, true);
  },
});

const uploadFields = upload.fields([
  { name: 'pod_file', maxCount: 1 },
  { name: 'challan_file', maxCount: 1 },
  { name: 'airport_pod_file', maxCount: 1 },
]);

// Idempotency protection for submission_id (prevents duplicate records)
interface CachedSubmission {
  status: 'in_flight' | 'completed';
  timestamp: number;
  response?: Record<string, unknown>;
}
const submissionRegistry = new Map<string, CachedSubmission>();

function pruneSubmissionRegistry(): void {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [id, entry] of submissionRegistry.entries()) {
    if (entry.timestamp < cutoff) {
      submissionRegistry.delete(id);
    }
  }
}

function extractBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return undefined;
  }
  return authHeader.slice('Bearer '.length).trim();
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!verifySessionToken(token)) {
    res.status(401).json({
      success: false,
      error: 'Administrator authentication required.',
    });
    return;
  }
  next();
}

export function createApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // --- Health & Public Config ---
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.get('/api/config/public', (_req, res) => {
    res.json(getPublicConfig());
  });

  // --- Master Data (Google Sheets) ---
  app.get('/api/master-data', async (req, res) => {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    try {
      const data = await fetchMasterData(forceRefresh);
      res.json({
        success: true,
        ...data,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to fetch master data from Google Sheets.';
      const needsSetup = message.includes('SPREADSHEET_PRIVATE') || message.includes('denied access');
      res.status(needsSetup ? 503 : 502).json({
        success: false,
        needsSetup,
        error: message.replace('SPREADSHEET_PRIVATE: ', ''),
        drivers: [],
        clients: [],
      });
    }
  });

  app.post('/api/master-data/sync-google', async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const bodyToken =
      typeof body.googleAccessToken === 'string'
        ? body.googleAccessToken.replace(/^Bearer\s+/i, '').trim()
        : '';
    const googleToken = extractBearerToken(req) || bodyToken;
    if (!googleToken) {
      res.status(401).json({ success: false, error: 'Google access token required.' });
      return;
    }
    try {
      // Strictly syncs the server-configured spreadsheet ID & tabs (never arbitrary client-supplied IDs)
      const data = await syncMasterDataWithGoogleOAuth(googleToken);
      res.json({
        success: true,
        ...data,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to sync from Google Sheets.';
      res.status(400).json({
        success: false,
        error: message,
      });
    }
  });

  // --- Driver Dispatch Submission -> n8n Webhook ---
  app.post('/api/dispatch', (req, res) => {
    uploadFields(req, res, async (uploadErr) => {
      if (uploadErr) {
        const msg = uploadErr instanceof Error ? uploadErr.message : 'Invalid file upload.';
        res.status(400).json({ success: false, error: msg });
        return;
      }

      pruneSubmissionRegistry();

      const body = (req.body || {}) as Record<string, string | undefined>;
      const submissionId = (body.submission_id || '').trim();
      const dispatchDate = (body.dispatch_date || '').trim();
      const driverName = (body.driver_name || '').trim();
      const hospitalName = (body.hospital_name || '').trim();
      const receivedQuantityRaw = (body.received_quantity || '').trim();
      const receivedUnit = (body.received_unit || 'mCi').trim();
      const remarks = (body.remarks || '').trim();
      const submissionTimestamp = (body.submission_timestamp || '').trim();
      const timezone = (body.timezone || 'Asia/Kolkata').trim();
      const documentTypesRaw = (body.document_types || '').trim();

      if (!submissionId || !/^[a-zA-Z0-9_-]{8,80}$/.test(submissionId)) {
        res.status(400).json({ success: false, error: 'Missing or invalid submission_id.' });
        return;
      }

      // Check duplicate / in-flight submission_id
      const existing = submissionRegistry.get(submissionId);
      if (existing) {
        if (existing.status === 'in_flight') {
          res.status(409).json({ success: false, error: 'This dispatch submission is already in progress.' });
          return;
        }
        if (existing.status === 'completed' && existing.response) {
          res.json(existing.response);
          return;
        }
      }

      // Validate mandatory form fields
      if (!/^\d{2}-\d{2}-\d{4}$/.test(dispatchDate)) {
        res.status(400).json({ success: false, error: 'Dispatch date must be in DD-MM-YYYY format.' });
        return;
      }
      if (!driverName) {
        res.status(400).json({ success: false, error: 'Driver name is required.' });
        return;
      }
      if (!hospitalName) {
        res.status(400).json({ success: false, error: 'Hospital / client name is required.' });
        return;
      }

      const hasQuantity = receivedQuantityRaw.length > 0;
      let qty: number | null = null;
      if (hasQuantity) {
        qty = Number(receivedQuantityRaw);
        if (!Number.isFinite(qty) || qty <= 0) {
          res.status(400).json({ success: false, error: 'Received quantity must be a valid number greater than zero.' });
          return;
        }
        if (receivedUnit !== 'mCi' && receivedUnit !== 'Dose') {
          res.status(400).json({ success: false, error: 'Unit must be either mCi or Dose.' });
          return;
        }
      }

      let selectedDocTypes: string[] = [];
      try {
        const parsed = JSON.parse(documentTypesRaw);
        if (Array.isArray(parsed)) {
          selectedDocTypes = parsed.map(String);
        }
      } catch {
        selectedDocTypes = documentTypesRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }

      if (selectedDocTypes.length === 0) {
        res.status(400).json({ success: false, error: 'At least one document type must be selected.' });
        return;
      }

      const files = (req.files || {}) as Record<string, Express.Multer.File[]>;
      const fileFieldMap: Array<{ label: string; field: string }> = [
        { label: 'POD', field: 'pod_file' },
        { label: 'Challan', field: 'challan_file' },
        { label: 'POD at Airport', field: 'airport_pod_file' },
      ];

      for (const item of fileFieldMap) {
        const uploaded = files[item.field]?.[0];
        if (selectedDocTypes.includes(item.label) && !uploaded) {
          res.status(400).json({
            success: false,
            error: `Attachment is required for selected document: ${item.label}.`,
          });
          return;
        }
        if (uploaded && !verifyFileMagicBytes(uploaded.buffer, uploaded.mimetype.toLowerCase())) {
          res.status(400).json({
            success: false,
            error: `Uploaded file "${uploaded.originalname}" does not match a valid JPG, PNG, or PDF file.`,
          });
          return;
        }
      }

      const cfg = getServerConfig();
      const targetUrlRaw = cfg.webhookEnv === 'production' ? cfg.prodWebhookUrl : cfg.testWebhookUrl;
      const urlCheck = validateWebhookUrl(targetUrlRaw);
      if (!urlCheck.valid || !urlCheck.normalized) {
        res.status(503).json({
          success: false,
          error:
            cfg.webhookEnv === 'production'
              ? 'Production n8n webhook URL is not configured in Admin Panel.'
              : 'Test n8n webhook URL is invalid or not configured.',
        });
        return;
      }

      submissionRegistry.set(submissionId, { status: 'in_flight', timestamp: Date.now() });

      try {
        const outboundForm = new FormData();
        outboundForm.append('dispatch_date', dispatchDate);
        outboundForm.append('driver_name', driverName);
        outboundForm.append('hospital_name', hospitalName);
        outboundForm.append('document_types', JSON.stringify(selectedDocTypes));
        outboundForm.append('received_quantity', qty !== null ? String(qty) : '');
        outboundForm.append('received_unit', qty !== null ? receivedUnit : '');
        outboundForm.append('received_quantity_display', qty !== null ? `${qty} ${receivedUnit}` : '');
        outboundForm.append('remarks', remarks);
        outboundForm.append('submission_timestamp', submissionTimestamp);
        outboundForm.append('timezone', timezone);
        outboundForm.append('submission_id', submissionId);
        outboundForm.append('webhook_environment', cfg.webhookEnv);
        outboundForm.append('company_name', cfg.companyName);

        // Pass per-document timestamps and metadata cleanly
        const metadataPassThroughFields = [
          'pod_capture_timestamp',
          'pod_upload_timestamp',
          'pod_source',
          'challan_capture_timestamp',
          'challan_upload_timestamp',
          'challan_source',
          'airport_pod_capture_timestamp',
          'airport_pod_upload_timestamp',
          'airport_pod_source',
          'documents_metadata',
        ];
        for (const key of metadataPassThroughFields) {
          if (body[key]) {
            outboundForm.append(key, body[key]!);
          }
        }

        // Attach only selected files with original filenames and consistent field names
        for (const item of fileFieldMap) {
          if (!selectedDocTypes.includes(item.label)) continue;
          const file = files[item.field]?.[0];
          if (file) {
            const blob = new Blob([new Uint8Array(file.buffer)], { type: file.mimetype });
            outboundForm.append(item.field, blob, file.originalname);
          }
        }

        const headers: Record<string, string> = {
          'ngrok-skip-browser-warning': 'true',
          Accept: 'application/json, text/plain, */*',
        };
        const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();
        if (webhookSecret) {
          headers['X-Webhook-Secret'] = webhookSecret;
        }

        const webhookRes = await fetch(urlCheck.normalized, {
          method: cfg.webhookMethod,
          headers,
          body: outboundForm,
          signal: AbortSignal.timeout(45_000),
        });

        const rawText = await webhookRes.text();
        let parsedJson: Record<string, unknown> | null = null;
        try {
          parsedJson = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          parsedJson = null;
        }

        if (!webhookRes.ok || (parsedJson && parsedJson.success === false)) {
          submissionRegistry.delete(submissionId);
          let remoteMsg =
            (parsedJson && typeof parsedJson.message === 'string' && parsedJson.message) ||
            (parsedJson && typeof parsedJson.error === 'string' && parsedJson.error) ||
            `Webhook returned HTTP ${webhookRes.status}`;

          if (webhookRes.status === 404 && remoteMsg.includes('is not registered')) {
            remoteMsg = `n8n webhook returned 404 (${remoteMsg}). Activate your workflow in n8n for /webhook/driver, or update the Test URL in ?admin=1 to /webhook-test/driver while testing.`;
          } else if (rawText.trimStart().startsWith('<!DOCTYPE') || rawText.trimStart().startsWith('<html')) {
            remoteMsg = `n8n webhook endpoint is unreachable or tunnel is offline (HTTP ${webhookRes.status}). Check ngrok and n8n status.`;
          }

          res.status(502).json({
            success: false,
            error: remoteMsg,
          });
          return;
        }

        const successResponse = {
          success: true,
          message:
            (parsedJson && typeof parsedJson.message === 'string' && parsedJson.message) ||
            'Dispatch details saved successfully',
          dispatch_id:
            (parsedJson && typeof parsedJson.dispatch_id === 'string' && parsedJson.dispatch_id) ||
            submissionId,
        };

        submissionRegistry.set(submissionId, {
          status: 'completed',
          timestamp: Date.now(),
          response: successResponse,
        });

        res.json(successResponse);
      } catch (err) {
        submissionRegistry.delete(submissionId);
        const msg = err instanceof Error ? err.message : 'Unable to reach n8n webhook endpoint.';
        res.status(502).json({
          success: false,
          error: msg,
        });
      }
    });
  });

  // --- Admin Auth Routes (never cache auth/config responses on edge/CDN) ---
  app.use('/api/admin', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  app.get('/api/admin/auth-status', (req, res) => {
    const token = extractBearerToken(req);
    res.json({
      mode: getAdminAuthMode(),
      authenticated: verifySessionToken(token),
    });
  });

  app.post('/api/admin/claim', (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const result = claimInitialAdminPassword(password);
    if (!result.ok) {
      res.status(400).json({ success: false, error: result.error });
      return;
    }
    const token = createSessionToken();
    res.json({ success: true, token });
  });

  app.post('/api/admin/login', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (!passcode || !verifyAdminPasscode(passcode)) {
      res.status(401).json({
        success: false,
        error:
          'Invalid administrator passcode. On Vercel, verify ADMIN_PASSCODE in Project Settings → Environment Variables and redeploy after changing it.',
      });
      return;
    }
    const token = createSessionToken();
    res.json({ success: true, token });
  });

  app.post('/api/admin/logout', (_req, res) => {
    res.json({ success: true });
  });

  // --- Protected Admin Config & Diagnostic Routes ---
  app.get('/api/admin/config', requireAdmin, (_req, res) => {
    res.json({
      success: true,
      config: getAdminConfigResponse(),
    });
  });

  app.put('/api/admin/config', requireAdmin, (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};

    if (typeof body.spreadsheetId === 'string') {
      const validId = validateSpreadsheetId(body.spreadsheetId);
      if (!validId) {
        res.status(400).json({ success: false, error: 'Invalid Google Spreadsheet ID or URL.' });
        return;
      }
      patch.spreadsheetId = validId;
    }

    if (typeof body.clientMasterTab === 'string') {
      const tab = normalizeSheetTabInput(body.clientMasterTab);
      if (!tab) {
        res.status(400).json({ success: false, error: 'CLIENT MASTER tab name cannot be empty.' });
        return;
      }
      patch.clientMasterTab = tab;
    }

    if (typeof body.driverDataTab === 'string') {
      const tab = normalizeSheetTabInput(body.driverDataTab);
      if (!tab) {
        res.status(400).json({ success: false, error: 'DRIVER DATA tab name cannot be empty.' });
        return;
      }
      patch.driverDataTab = tab;
    }

    for (const urlField of ['n8nMasterDataWebhookUrl', 'testWebhookUrl', 'prodWebhookUrl'] as const) {
      if (typeof body[urlField] === 'string') {
        const check = validateWebhookUrl(body[urlField] as string);
        if (!check.valid) {
          res.status(400).json({ success: false, error: `${urlField}: ${check.error}` });
          return;
        }
        patch[urlField] = check.normalized ?? '';
      }
    }

    const currentCfg = getServerConfig();
    const nextMasterUrl =
      typeof patch.n8nMasterDataWebhookUrl === 'string'
        ? patch.n8nMasterDataWebhookUrl
        : currentCfg.n8nMasterDataWebhookUrl;
    const nextTestUrl =
      typeof patch.testWebhookUrl === 'string' ? patch.testWebhookUrl : currentCfg.testWebhookUrl;
    const nextProdUrl =
      typeof patch.prodWebhookUrl === 'string' ? patch.prodWebhookUrl : currentCfg.prodWebhookUrl;

    if (nextMasterUrl && (nextMasterUrl === nextTestUrl || nextMasterUrl === nextProdUrl)) {
      res.status(400).json({
        success: false,
        error:
          'Optional n8n Master Data Webhook URL cannot be the same as your POST dispatch submission webhook. Leave it blank to read directly from Google Sheets.',
      });
      return;
    }

    const nextWebhookEnv =
      body.webhookEnv === 'test' || body.webhookEnv === 'production'
        ? body.webhookEnv
        : currentCfg.webhookEnv;

    if (nextWebhookEnv === 'test' && !nextTestUrl) {
      res.status(400).json({
        success: false,
        error: 'Test n8n Webhook URL cannot be empty while Test Endpoint is active.',
      });
      return;
    }
    if (nextWebhookEnv === 'production' && !nextProdUrl) {
      res.status(400).json({
        success: false,
        error: 'Production n8n Webhook URL cannot be empty while Production Endpoint is active.',
      });
      return;
    }

    if (body.webhookEnv === 'test' || body.webhookEnv === 'production') {
      patch.webhookEnv = body.webhookEnv;
    }
    if (body.webhookMethod === 'POST' || body.webhookMethod === 'PUT') {
      patch.webhookMethod = body.webhookMethod;
    }
    if (typeof body.companyName === 'string' && body.companyName.trim()) {
      patch.companyName = body.companyName.trim().slice(0, 140);
    }
    if (typeof body.appTitle === 'string' && body.appTitle.trim()) {
      patch.appTitle = body.appTitle.trim().slice(0, 100);
    }
    if (body.defaultUnit === 'mCi' || body.defaultUnit === 'Dose') {
      patch.defaultUnit = body.defaultUnit;
    }
    if (typeof body.timezone === 'string' && body.timezone.trim()) {
      patch.timezone = body.timezone.trim().slice(0, 60);
    }
    if (typeof body.dateFormat === 'string' && body.dateFormat.trim()) {
      patch.dateFormat = body.dateFormat.trim().slice(0, 30);
    }

    updateServerConfig(patch);
    clearMasterDataCache();

    res.json({
      success: true,
      isVercel: Boolean(process.env.VERCEL),
      config: getAdminConfigResponse(),
    });
  });

  app.post('/api/admin/test-sheets', requireAdmin, async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const overrides: Record<string, string> = {};
      if (typeof body.spreadsheetId === 'string' && body.spreadsheetId.trim()) {
        overrides.spreadsheetId = body.spreadsheetId;
      }
      if (typeof body.clientMasterTab === 'string' && body.clientMasterTab.trim()) {
        overrides.clientMasterTab = body.clientMasterTab;
      }
      if (typeof body.driverDataTab === 'string' && body.driverDataTab.trim()) {
        overrides.driverDataTab = body.driverDataTab;
      }
      if (typeof body.n8nMasterDataWebhookUrl === 'string') {
        overrides.n8nMasterDataWebhookUrl = body.n8nMasterDataWebhookUrl;
      }
      const rawGoogleToken =
        typeof body.googleAccessToken === 'string'
          ? body.googleAccessToken.replace(/^Bearer\s+/i, '').trim()
          : undefined;
      const result = await testGoogleSheetsConnection(overrides, rawGoogleToken);
      res.json({ success: result.ok, ...result });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Google Sheets test failed.',
      });
    }
  });

  app.post('/api/admin/refresh-master', requireAdmin, async (req, res) => {
    try {
      clearMasterDataCache();
      const body = (req.body || {}) as Record<string, unknown>;
      const rawGoogleToken =
        typeof body.googleAccessToken === 'string'
          ? body.googleAccessToken.replace(/^Bearer\s+/i, '').trim()
          : '';
      if (
        rawGoogleToken &&
        !process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim() &&
        !process.env.GOOGLE_SHEETS_API_KEY?.trim()
      ) {
        const data = await syncMasterDataWithGoogleOAuth(rawGoogleToken);
        res.json({ success: true, ...data });
        return;
      }
      const data = await fetchMasterData(true);
      res.json({
        success: true,
        ...data,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to refresh master data.';
      res.status(502).json({
        success: false,
        error: msg.replace(/^SPREADSHEET_PRIVATE:\s*/, ''),
      });
    }
  });

  app.post('/api/admin/sync-google', requireAdmin, async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const googleHeader = req.headers['x-google-access-token'];
    const headerToken = typeof googleHeader === 'string' ? googleHeader.replace(/^Bearer\s+/i, '').trim() : '';
    const bodyToken = typeof body.googleAccessToken === 'string' ? body.googleAccessToken.replace(/^Bearer\s+/i, '').trim() : '';
    const rawGoogleToken = bodyToken || headerToken;
    if (!rawGoogleToken) {
      res.status(400).json({ success: false, error: 'Google access token is required. Please sign in with Google again.' });
      return;
    }
    try {
      const overrides: Record<string, string> = {};
      if (typeof body.spreadsheetId === 'string' && body.spreadsheetId.trim()) {
        overrides.spreadsheetId = body.spreadsheetId;
      }
      if (typeof body.clientMasterTab === 'string' && body.clientMasterTab.trim()) {
        overrides.clientMasterTab = body.clientMasterTab;
      }
      if (typeof body.driverDataTab === 'string' && body.driverDataTab.trim()) {
        overrides.driverDataTab = body.driverDataTab;
      }
      const data = await syncMasterDataWithGoogleOAuth(rawGoogleToken, overrides);
      res.json({
        success: true,
        ...data,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to sync from Google Sheets.';
      const isExpired = message.includes('expired') || message.includes('lacks permission');
      res.status(isExpired ? 401 : 400).json({
        success: false,
        error: message,
      });
    }
  });

  app.post('/api/admin/test-webhook', requireAdmin, async (req, res) => {
    const cfg = getServerConfig();
    const targetEnv = req.body?.env === 'production' || req.body?.env === 'test' ? req.body.env : cfg.webhookEnv;
    const rawUrl =
      typeof req.body?.url === 'string'
        ? req.body.url
        : targetEnv === 'production'
          ? cfg.prodWebhookUrl
          : cfg.testWebhookUrl;

    const urlCheck = validateWebhookUrl(rawUrl);
    if (!urlCheck.valid || !urlCheck.normalized) {
      res.status(400).json({
        success: false,
        error: urlCheck.error || `No ${targetEnv} webhook URL configured.`,
      });
      return;
    }

    const startedAt = Date.now();
    try {
      const form = new FormData();
      form.append('test_ping', 'true');
      form.append('webhook_environment', targetEnv);
      form.append('dispatch_date', '15-12-2026');
      form.append('driver_name', 'ADMIN_CONNECTION_TEST');
      form.append('hospital_name', 'ADMIN_CONNECTION_TEST');
      form.append('document_types', JSON.stringify(['POD']));
      form.append('received_quantity', '1');
      form.append('received_unit', cfg.defaultUnit);
      form.append('remarks', 'Connection test ping from Shreeji Driver Dispatch Admin Panel');
      form.append('timezone', cfg.timezone);
      form.append('submission_id', `TEST-${Date.now()}`);

      const headers: Record<string, string> = {
        'ngrok-skip-browser-warning': 'true',
        Accept: 'application/json, text/plain, */*',
      };
      const webhookSecret = process.env.N8N_WEBHOOK_SECRET?.trim();
      if (webhookSecret) {
        headers['X-Webhook-Secret'] = webhookSecret;
      }

      const resp = await fetch(urlCheck.normalized, {
        method: cfg.webhookMethod,
        headers,
        body: form,
        signal: AbortSignal.timeout(15_000),
      });

      const latencyMs = Date.now() - startedAt;
      const bodyText = await resp.text();
      let errorMsg: string | undefined;
      if (!resp.ok) {
        if (resp.status === 404 && bodyText.includes('is not registered')) {
          errorMsg = `n8n webhook returned HTTP 404: workflow is not registered for ${cfg.webhookMethod} on this path. Activate the workflow in n8n or verify the exact webhook path.`;
        } else if (bodyText.trimStart().startsWith('<!DOCTYPE') || bodyText.trimStart().startsWith('<html')) {
          errorMsg = `Webhook tunnel returned an HTML error page (HTTP ${resp.status}). Verify ngrok and n8n are running.`;
        } else {
          errorMsg = `Endpoint responded with HTTP ${resp.status}.`;
        }
      }

      res.json({
        success: resp.ok,
        status: resp.status,
        latencyMs,
        testedUrl: urlCheck.normalized,
        responsePreview: bodyText.slice(0, 400),
        error: errorMsg,
      });
    } catch (err) {
      res.status(502).json({
        success: false,
        latencyMs: Date.now() - startedAt,
        testedUrl: urlCheck.normalized,
        error: err instanceof Error ? err.message : 'Unable to reach webhook endpoint.',
      });
    }
  });

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/')) {
      const statusCandidate =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status?: unknown }).status)
          : 500;
      const status = Number.isFinite(statusCandidate) && statusCandidate >= 400 && statusCandidate < 600
        ? statusCandidate
        : 500;
      const msg = err instanceof Error ? err.message : 'Unexpected server error.';
      res.status(status).json({ success: false, error: msg });
      return;
    }
    next(err);
  });

  return app;
}
