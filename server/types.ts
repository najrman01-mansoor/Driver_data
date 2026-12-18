export type QuantityUnit = 'mCi' | 'Dose';
export type WebhookEnv = 'test' | 'production';
export type WebhookMethod = 'POST' | 'PUT';

export interface PublicAppConfig {
  companyName: string;
  appTitle: string;
  defaultUnit: QuantityUnit;
  timezone: string;
  dateFormat: string;
  webhookEnv: WebhookEnv;
}

export interface ServerConfig extends PublicAppConfig {
  spreadsheetId: string;
  clientMasterTab: string;
  driverDataTab: string;
  n8nMasterDataWebhookUrl: string;
  testWebhookUrl: string;
  prodWebhookUrl: string;
  webhookMethod: WebhookMethod;
}

export interface AdminConfigResponse extends ServerConfig {
  credentialsStatus: {
    hasAdminEnvPasscode: boolean;
    hasServiceAccountJson: boolean;
    hasSheetsApiKey: boolean;
    hasN8nMasterWebhook: boolean;
    hasWebhookSecret: boolean;
  };
  persistenceNotice: string;
}

export interface MasterRecord {
  id: string;
  name: string;
  subtitle?: string;
}

export interface MasterDataResult {
  drivers: MasterRecord[];
  clients: MasterRecord[];
  source: 'service_account' | 'api_key' | 'n8n_webhook' | 'public_csv' | 'google_oauth_sync';
  fetchedAt: string;
  driverCount: number;
  clientCount: number;
}

export interface SheetTabTestResult {
  tabName: string;
  ok: boolean;
  rowCount: number;
  activeCount: number;
  sampleNames: string[];
  error?: string;
}
