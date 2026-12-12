/**
 * SMART on FHIR v2 (R4) 與病患摘要看板共用 TypeScript 契約定義
 */

/** SMART OAuth2 探索設定 */
export interface SmartConfig {
  authorizationEndpoint: string;
  tokenEndpoint: string;
}

/** RFC 7636 PKCE 金鑰配對（S256） */
export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

/** SMART OAuth2 Token 交換回應 */
export interface TokenResponse {
  accessToken: string;
  patientId: string;
  scope: string;
  expiresIn?: number;
}

/** 病患基本資料摘要 */
export interface PatientSummary {
  id: string;
  displayName: string;
  gender: string;
  birthDate: string;
  mrn: string;
}

/** 檢驗數值異常判定旗標 */
export type ObservationFlag = 'high' | 'low' | 'normal' | 'unknown';

/** 檢驗與生命徵象項目 */
export interface LabObservation {
  id: string;
  name: string;
  value: string | number;
  unit: string;
  referenceRange: string;
  flag: ObservationFlag;
  date: string;
}

/** 用藥紀錄項目 */
export interface MedicationItem {
  id: string;
  name: string;
  status: string;
  dosage: string;
}

/** 診斷／健康狀況項目 */
export interface ConditionItem {
  id: string;
  name: string;
  status: string;
  recordedDate: string;
}

/** 過敏／不耐症項目（TW Core AllergyIntolerance） */
export interface AllergyItem {
  id: string;
  name: string;
  category: string;
  criticality: string;
  status: string;
}

/** 就醫事件項目（TW Core Encounter） */
export interface EncounterItem {
  id: string;
  type: string;
  status: string;
  start: string;
  end: string;
}

/** 看板資料來源識別 */
export type DashboardDataSource = 'smart-live' | 'synthetic-demo';

/** 病患摘要看板完整資料結構 */
export interface PatientDashboardData {
  patient: PatientSummary;
  observations: LabObservation[];
  medications: MedicationItem[];
  conditions: ConditionItem[];
  allergies: AllergyItem[];
  encounters: EncounterItem[];
  source: DashboardDataSource;
}
