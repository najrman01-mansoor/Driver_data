# SHREEJI DRIVER DISPATCH — Setup & Deployment Guide

**Company:** Shreeji Imaging & Diagnostics Centre Pvt. Ltd.  
**Spreadsheet ID:** `1kga-FXonzerd33X0zIp77dEDjAZLlMZvk0Y4GZ9Gu-Q`  
**Test n8n Webhook:** `https://finisher-pajamas-dipping.ngrok-free.dev/webhook/driver`

---

## 1. Google Sheets Integration (`DRIVER DATA` & `CLIENT MASTER`)

The backend route `GET /api/master-data` loads drivers from `DRIVER DATA` and hospitals/clients from `CLIENT MASTER` dynamically without hardcoding. Active status filtering (`Status` / `Active` column) and duplicate removal are applied automatically.

You have **three secure connection options** (no credentials are ever exposed to the frontend browser):

### Option A — Google Service Account (Recommended for Private Spreadsheets)
1. In Google Cloud Console, enable the **Google Sheets API**.
2. Create a **Service Account** and download its JSON key.
3. Open the Google Sheet (`1kga-FXonzerd33X0zIp77dEDjAZLlMZvk0Y4GZ9Gu-Q`), click **Share**, and share **Viewer** access with the Service Account email (`...@...iam.gserviceaccount.com`).
4. Set the full JSON string as the server environment variable `GOOGLE_SERVICE_ACCOUNT_JSON` (in Vercel Project Settings or AI Studio Secrets).

### Option B — n8n Master Data Webhook
1. Create an n8n workflow triggered by a **Webhook** (`GET`), followed by two **Google Sheets** nodes reading `DRIVER DATA` and `CLIENT MASTER`.
2. Return JSON `{ "drivers": [...], "clients": [...] }`.
3. Paste that webhook URL into **Admin Panel → Optional n8n Master Data Webhook URL** (or set `N8N_MASTER_DATA_WEBHOOK_URL`).

### Option C — Link-Shared Sheet (Quickest Test Setup)
1. In Google Sheets, set **General access → Anyone with the link (Viewer)**.
2. The server automatically reads the `DRIVER DATA` and `CLIENT MASTER` tabs via CSV export.

---

## 2. n8n Webhook Integration (`multipart/form-data`)

The driver form submits to `POST /api/dispatch`, which validates files and fields, prevents duplicate submissions via `submission_id`, and forwards a `multipart/form-data` request to the active n8n webhook with `ngrok-skip-browser-warning: true` and optional `X-Webhook-Secret`.

### Form Fields Sent to n8n
- `dispatch_date` (`DD-MM-YYYY`)
- `driver_name`
- `hospital_name`
- `document_types` (JSON array, e.g. `["POD","Challan"]`)
- `received_quantity` (number)
- `received_unit` (`mCi` or `Dose`)
- `received_quantity_display` (e.g. `100 mCi`)
- `remarks`
- `submission_timestamp` (`Asia/Kolkata` ISO `+05:30`)
- `timezone` (`Asia/Kolkata`)
- `submission_id` (unique ID per entry)
- `documents_metadata` (JSON array containing each file's type, filename, MIME type, size, source `camera`/`upload`, and separate `capture_timestamp_ist` / `upload_timestamp_ist`)
- Binary file fields (only sent when selected):
  - `pod_file` + `pod_source` + `pod_capture_timestamp` / `pod_upload_timestamp`
  - `challan_file` + `challan_source` + `challan_capture_timestamp` / `challan_upload_timestamp`
  - `airport_pod_file` + `airport_pod_source` + `airport_pod_capture_timestamp` / `airport_pod_upload_timestamp`

### Expected n8n Response
Configure your **Respond to Webhook** node in n8n to return HTTP `200` with JSON:
```json
{
  "success": true,
  "message": "Dispatch details saved successfully",
  "dispatch_id": "SD-20261215-001"
}
```

### Switching from Test (ngrok) to Production
1. Open `?admin=1` and sign in.
2. Under **B. n8n Webhook Configuration**, enter your live **Production n8n Webhook URL**.
3. Click **Test Prod** to verify connectivity, select **Production Endpoint**, and click **Save Configuration** (or set `N8N_WEBHOOK_ENV=production` and `N8N_WEBHOOK_PROD_URL` in Vercel).

---

## 3. Admin Panel Setup (`?admin=1`)

- Access the Admin Panel at: `https://YOUR-DOMAIN/?admin=1`
- **Production Security**: Set `ADMIN_PASSCODE` in Vercel Environment Variables / AI Studio Secrets.
- **First-Run Preview Mode**: If `ADMIN_PASSCODE` is not set yet, opening `?admin=1` presents a one-time **First-Run Admin Setup** form to create and hash your administrator password on the server.
- All admin endpoints require a server-signed `Authorization: Bearer` token.

---

## 4. Vercel Deployment Instructions

1. Push this repository to GitHub/GitLab/Bitbucket.
2. Import the repository into **Vercel**.
3. Keep the build settings from `vercel.json`:
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
4. Add Environment Variables in **Vercel → Project Settings → Environment Variables** (select **Production**):
   - `ADMIN_PASSCODE` (required for production admin login — redeploy after setting or changing)
   - `GOOGLE_SHEETS_ID` = `1kga-FXonzerd33X0zIp77dEDjAZLlMZvk0Y4GZ9Gu-Q`
   - `GOOGLE_CLIENT_MASTER_TAB` = `CLIENT MASTER`
   - `GOOGLE_DRIVER_DATA_TAB` = `DRIVER DATA`
   - `GOOGLE_SERVICE_ACCOUNT_JSON` (or `N8N_MASTER_DATA_WEBHOOK_URL`, or share the sheet as "Anyone with the link → Viewer")
   - `N8N_WEBHOOK_ENV` = `test` (switch to `production` when live)
   - `N8N_WEBHOOK_TEST_URL` = `https://finisher-pajamas-dipping.ngrok-free.dev/webhook/driver%20test`
   - `N8N_WEBHOOK_PROD_URL` = your live production n8n webhook URL
5. Deploy. Vercel provides HTTPS automatically, enabling mobile `getUserMedia` camera access on Android and iOS, and `vercel.json` routes `/api/*` to `/api/index` and `?admin=1` to the SPA. Because Vercel serverless `/tmp` is ephemeral, always update `N8N_WEBHOOK_TEST_URL` / `N8N_WEBHOOK_PROD_URL` in Vercel Environment Variables and redeploy whenever you permanently change the webhook URL.

---

## 5. Mobile Camera Testing Instructions

1. Open the deployed HTTPS URL on an **Android (Chrome)** or **iPhone (Safari)** device (`getUserMedia` requires HTTPS outside localhost).
2. Check **POD**, **Challan**, or **POD at Airport**, then tap **Capture Using Camera**.
3. Grant camera permission when prompted; verify the **rear camera** opens by default.
4. Tap **Switch Camera** (on devices with front + rear cameras) to verify lens switching.
5. Capture a photo, verify the original image preview and `Captured: DD-MM-YYYY HH:mm:ss IST` timestamp appear, and test **Retake Photo** and **Remove**.
6. Also test **Upload Document** with a JPG/PNG and a PDF file to confirm the `Uploaded: DD-MM-YYYY HH:mm:ss IST` timestamp is recorded separately from camera captures.
