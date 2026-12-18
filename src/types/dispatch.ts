export type QuantityUnit = 'mCi' | 'Dose';
export type WebhookEnv = 'test' | 'production';
export type WebhookMethod = 'POST' | 'PUT';

export type DocumentKey = 'pod' | 'challan' | 'airport_pod';

export interface DocumentDefinition {
  key: DocumentKey;
  label: string;
  shortLabel: string;
  fieldName: 'pod_file' | 'challan_file' | 'airport_pod_file';
  captureField: string;
  uploadField: string;
  sourceField: string;
}

export const DOCUMENT_DEFINITIONS: DocumentDefinition[] = [
  {
    key: 'pod',
    label: 'POD (Proof of Delivery)',
    shortLabel: 'POD',
    fieldName: 'pod_file',
    captureField: 'pod_capture_timestamp',
    uploadField: 'pod_upload_timestamp',
    sourceField: 'pod_source',
  },
  {
    key: 'challan',
    label: 'Challan',
    shortLabel: 'Challan',
    fieldName: 'challan_file',
    captureField: 'challan_capture_timestamp',
    uploadField: 'challan_upload_timestamp',
    sourceField: 'challan_source',
  },
  {
    key: 'airport_pod',
    label: 'POD at Airport',
    shortLabel: 'POD at Airport',
    fieldName: 'airport_pod_file',
    captureField: 'airport_pod_capture_timestamp',
    uploadField: 'airport_pod_upload_timestamp',
    sourceField: 'airport_pod_source',
  },
];

export interface DocumentAttachment {
  file: File;
  previewUrl: string;
  isPdf: boolean;
  source: 'camera' | 'upload';
  captureTimestampIST?: string;
  captureTimestampISO?: string;
  uploadTimestampIST?: string;
  uploadTimestampISO?: string;
}

export interface MasterRecord {
  id: string;
  name: string;
  subtitle?: string;
}

export interface PublicAppConfig {
  companyName: string;
  appTitle: string;
  defaultUnit: QuantityUnit;
  timezone: string;
  dateFormat: string;
  webhookEnv: WebhookEnv;
}

export interface AdminConfigData extends PublicAppConfig {
  spreadsheetId: string;
  clientMasterTab: string;
  driverDataTab: string;
  n8nMasterDataWebhookUrl: string;
  testWebhookUrl: string;
  prodWebhookUrl: string;
  webhookMethod: WebhookMethod;
  credentialsStatus: {
    hasAdminEnvPasscode: boolean;
    hasServiceAccountJson: boolean;
    hasSheetsApiKey: boolean;
    hasN8nMasterWebhook: boolean;
    hasWebhookSecret: boolean;
  };
  persistenceNotice: string;
}
