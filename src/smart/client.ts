import type { PkcePair, SmartConfig, TokenResponse } from '../contracts/types.ts';

export type { PkcePair, SmartConfig, TokenResponse };

/** SMART CapabilityStatement 中宣告 OAuth 端點的標準 Extension URL */
const SMART_OAUTH_URIS_EXTENSION_URL =
  'http://fhir-registry.smarthealthit.org/StructureDefinition/oauth-uris';

/** PKCE code_verifier 隨機位元組長度（48 bytes 轉 Base64URL 為 64 字元，符合 RFC 7636 的 43–128 字元規範） */
const PKCE_VERIFIER_BYTE_LENGTH = 48;

/** 與原生 fetch Response 及測試替身相容的最小回應介面 */
export interface FetchResponseLike {
  ok: boolean;
  status?: number;
  statusText?: string;
  json(): Promise<unknown>;
  text?(): Promise<string>;
}

/** 允許傳入原生 fetch 或輕量測試 Mock 的函式型別 */
export type FetchFn = (input: string, init?: RequestInit) => Promise<FetchResponseLike>;

/** buildAuthorizeUrl 參數定義 */
export interface BuildAuthorizeUrlParams {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  aud: string;
  codeChallenge: string;
  launch?: string;
}

/** exchangeCodeForToken 參數定義 */
export interface ExchangeCodeForTokenParams {
  tokenEndpoint: string;
  code: string;
  redirectUri: string;
  clientId: string;
  codeVerifier: string;
}

/** fetchPatientResources 回傳之四類 FHIR R4 原始資源集合 */
export interface PatientResourcesResult {
  patient: unknown;
  observations: unknown;
  medications: unknown;
  conditions: unknown;
  allergies: unknown;
  encounters: unknown;
}

/** 判斷未知值是否為非陣列之物件紀錄 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 驗證必要字串欄位不得為空或僅含空白字元 */
function assertNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`必要參數 ${fieldName} 不可為空`);
  }
  return value;
}

/** 驗證並解析 HTTP/HTTPS URL，阻擋 javascript: 等不安全協定 */
function parseHttpUrl(rawUrl: string, fieldName: string): URL {
  const trimmed = assertNonEmptyString(rawUrl, fieldName).trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${fieldName} 不是合法的 URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${fieldName} 僅支援 http 或 https 協定`);
  }
  return parsed;
}

/** 驗證並移除 iss 尾端多餘斜線 */
function normalizeIss(iss: string): string {
  parseHttpUrl(iss, 'iss');
  return iss.trim().replace(/\/+$/, '');
}

/** 取得瀏覽器與 Node 18+ 通用的 Web Crypto API 實例 */
function getWebCrypto(): Crypto {
  const webCrypto = globalThis.crypto;
  if (
    !webCrypto ||
    typeof webCrypto.getRandomValues !== 'function' ||
    !webCrypto.subtle ||
    typeof webCrypto.subtle.digest !== 'function'
  ) {
    throw new Error('目前執行環境不支援 Web Crypto API（getRandomValues / subtle.digest）');
  }
  return webCrypto;
}

/** 將位元組陣列編碼為無填充字元的 RFC 7636 Base64URL 字串 */
function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** 驗證單一 OAuth URI 值並回傳標準字串，不合法時回傳 null */
function parseValidEndpoint(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') {
    return null;
  }
  try {
    parseHttpUrl(value, 'endpoint');
    return value.trim();
  } catch {
    return null;
  }
}

/** 解析 .well-known/smart-configuration JSON 回應 */
function parseSmartConfigurationPayload(payload: unknown): SmartConfig | null {
  if (!isRecord(payload)) {
    return null;
  }
  const authorizationEndpoint = parseValidEndpoint(payload.authorization_endpoint);
  const tokenEndpoint = parseValidEndpoint(payload.token_endpoint);
  if (!authorizationEndpoint || !tokenEndpoint) {
    return null;
  }
  return { authorizationEndpoint, tokenEndpoint };
}

/** 從 FHIR Extension 物件取出 URI 值（支援 valueUri / valueUrl / valueString） */
function extractExtensionUri(ext: Record<string, unknown>): string | null {
  return (
    parseValidEndpoint(ext.valueUri) ??
    parseValidEndpoint(ext.valueUrl) ??
    parseValidEndpoint(ext.valueString)
  );
}

/** 解析 /metadata CapabilityStatement 中的 SMART oauth-uris extension */
function parseCapabilityStatementPayload(payload: unknown): SmartConfig | null {
  if (!isRecord(payload) || !Array.isArray(payload.rest)) {
    return null;
  }

  for (const restItem of payload.rest) {
    if (!isRecord(restItem) || !isRecord(restItem.security)) {
      continue;
    }
    const extensions = restItem.security.extension;
    if (!Array.isArray(extensions)) {
      continue;
    }

    for (const ext of extensions) {
      if (
        !isRecord(ext) ||
        ext.url !== SMART_OAUTH_URIS_EXTENSION_URL ||
        !Array.isArray(ext.extension)
      ) {
        continue;
      }

      let authorizationEndpoint: string | null = null;
      let tokenEndpoint: string | null = null;

      for (const subExt of ext.extension) {
        if (!isRecord(subExt)) {
          continue;
        }
        if (subExt.url === 'authorize') {
          authorizationEndpoint = extractExtensionUri(subExt);
        } else if (subExt.url === 'token') {
          tokenEndpoint = extractExtensionUri(subExt);
        }
      }

      if (authorizationEndpoint && tokenEndpoint) {
        return { authorizationEndpoint, tokenEndpoint };
      }
    }
  }

  return null;
}

/** 安全擷取 HTTP 錯誤回應摘要（避免重複消費 body stream 並避開機密欄位） */
async function readHttpErrorDetail(res: FetchResponseLike): Promise<string> {
  let parsedJson: unknown = null;
  let fallbackText = '';

  if (typeof res.text === 'function') {
    try {
      const rawText = (await res.text()).trim();
      if (rawText) {
        try {
          parsedJson = JSON.parse(rawText);
        } catch {
          fallbackText = rawText.slice(0, 200);
        }
      }
    } catch {
      // 忽略讀取錯誤，改用狀態文字
    }
  } else {
    try {
      parsedJson = await res.json();
    } catch {
      // 忽略讀取錯誤，改用狀態文字
    }
  }

  if (isRecord(parsedJson)) {
    const errorCode = typeof parsedJson.error === 'string' ? parsedJson.error : '';
    const errorDesc =
      typeof parsedJson.error_description === 'string' ? parsedJson.error_description : '';
    const detail = [errorCode, errorDesc].filter(Boolean).join(': ');
    if (detail) {
      return detail.slice(0, 200);
    }
  }

  return fallbackText || res.statusText || '';
}

/** 以 Bearer Token 讀取單一 FHIR JSON 資源並在錯誤時擲出不含憑證之例外 */
async function fetchAuthorizedJson(
  url: string,
  accessToken: string,
  resourceLabel: string,
  fetchFn: FetchFn,
): Promise<unknown> {
  const response = await fetchFn(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/fhir+json, application/json',
    },
  });

  if (!response.ok) {
    const statusLabel = response.status ?? 'unknown';
    const detail = await readHttpErrorDetail(response);
    const suffix = detail ? ` (${detail})` : '';
    throw new Error(`無法取得 FHIR ${resourceLabel} 資源：HTTP ${statusLabel}${suffix}`);
  }

  return response.json();
}

/**
 * 探索 SMART on FHIR v2 OAuth2 授權與換票端點。
 * 優先讀取 `{iss}/.well-known/smart-configuration`；若非 2xx、網路錯誤或欄位缺失，
 * 則自動降級讀取 `{iss}/metadata` CapabilityStatement 的 `oauth-uris` extension。
 */
export async function discoverSmartConfig(
  iss: string,
  fetchFn: FetchFn = fetch,
): Promise<SmartConfig> {
  const baseIss = normalizeIss(iss);
  const wellKnownUrl = `${baseIss}/.well-known/smart-configuration`;

  try {
    const wellKnownRes = await fetchFn(wellKnownUrl);
    if (wellKnownRes.ok) {
      const payload = await wellKnownRes.json();
      const config = parseSmartConfigurationPayload(payload);
      if (config) {
        return config;
      }
    }
  } catch {
    // .well-known 探索失敗時，降級至 FHIR /metadata CapabilityStatement
  }

  const metadataUrl = `${baseIss}/metadata`;
  let metadataRes: FetchResponseLike;
  try {
    metadataRes = await fetchFn(metadataUrl);
  } catch (err) {
    const reason = err instanceof Error ? err.message : '未知網路錯誤';
    throw new Error(`SMART 端點探索失敗：無法連線至 ${metadataUrl}（${reason}）`);
  }

  if (!metadataRes.ok) {
    const statusLabel = metadataRes.status ?? 'unknown';
    throw new Error(
      `SMART 端點探索失敗：.well-known/smart-configuration 與 /metadata 皆無法取得有效設定（HTTP ${statusLabel}）`,
    );
  }

  let metadataPayload: unknown;
  try {
    metadataPayload = await metadataRes.json();
  } catch {
    throw new Error('SMART 端點探索失敗：/metadata 回應非合法 JSON 格式');
  }

  const fallbackConfig = parseCapabilityStatementPayload(metadataPayload);
  if (!fallbackConfig) {
    throw new Error(
      'SMART 端點探索失敗：CapabilityStatement 缺少有效的 oauth-uris (authorize / token) extension',
    );
  }

  return fallbackConfig;
}

/**
 * 產生符合 RFC 7636 的 PKCE (`S256`) 金鑰配對。
 * 使用 Web Crypto API，相容現代瀏覽器與 Node.js 18+ 環境。
 */
export async function generatePkcePair(): Promise<PkcePair> {
  const webCrypto = getWebCrypto();
  const randomBytes = new Uint8Array(PKCE_VERIFIER_BYTE_LENGTH);
  webCrypto.getRandomValues(randomBytes);

  const codeVerifier = toBase64Url(randomBytes);
  const encoded = new TextEncoder().encode(codeVerifier);
  // 複製至標準 ArrayBuffer 支援嚴格 TypeScript BufferSource 型別檢查
  const verifierBuffer = new Uint8Array(encoded.length);
  verifierBuffer.set(encoded);

  const digest = await webCrypto.subtle.digest('SHA-256', verifierBuffer);
  const codeChallenge = toBase64Url(new Uint8Array(digest));

  return { codeVerifier, codeChallenge };
}

/**
 * 組裝 SMART on FHIR v2 OAuth 2.0 授權請求 URL。
 * Standalone Launch 不會附加 `launch` 參數；EHR Launch 傳入非空 `launch` 時則一併附帶。
 */
export function buildAuthorizeUrl(params: BuildAuthorizeUrlParams): string {
  const url = parseHttpUrl(params.authorizationEndpoint, 'authorizationEndpoint');
  const clientId = assertNonEmptyString(params.clientId, 'clientId');
  const redirectUri = assertNonEmptyString(params.redirectUri, 'redirectUri');
  const state = assertNonEmptyString(params.state, 'state');
  const aud = assertNonEmptyString(params.aud, 'aud');
  const codeChallenge = assertNonEmptyString(params.codeChallenge, 'codeChallenge');
  const scope = typeof params.scope === 'string' ? params.scope : '';

  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', scope);
  url.searchParams.set('state', state);
  url.searchParams.set('aud', aud);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');

  if (typeof params.launch === 'string' && params.launch.trim() !== '') {
    url.searchParams.set('launch', params.launch);
  }

  return url.toString();
}

/**
 * 嚴格比對 OAuth2 Callback 的 CSRF `state` 參數。
 * 若預期值或回傳值為空、空白或兩者不相符，立即拋出 Error 阻斷流程。
 */
export function validateCallbackState(expectedState: string, returnedState: string): void {
  if (typeof expectedState !== 'string' || expectedState.trim() === '') {
    throw new Error('OAuth state 驗證失敗：缺少預期 state 狀態');
  }
  if (typeof returnedState !== 'string' || returnedState.trim() === '') {
    throw new Error('OAuth state 驗證失敗：Callback 未提供有效的 state 參數');
  }

  let mismatch = expectedState.length ^ returnedState.length;
  const maxLen = Math.min(expectedState.length, returnedState.length);
  for (let i = 0; i < maxLen; i += 1) {
    mismatch |= expectedState.charCodeAt(i) ^ returnedState.charCodeAt(i);
  }

  if (mismatch !== 0 || expectedState !== returnedState) {
    throw new Error('OAuth state 驗證失敗：回傳 state 與預期不符');
  }
}

/**
 * 使用授權碼與 PKCE `code_verifier` 向 Token 端點交換 Access Token（POST `application/x-www-form-urlencoded`）。
 */
export async function exchangeCodeForToken(
  params: ExchangeCodeForTokenParams,
  fetchFn: FetchFn = fetch,
): Promise<TokenResponse> {
  parseHttpUrl(params.tokenEndpoint, 'tokenEndpoint');
  const tokenEndpoint = params.tokenEndpoint.trim();
  const code = assertNonEmptyString(params.code, 'code');
  const redirectUri = assertNonEmptyString(params.redirectUri, 'redirectUri');
  const clientId = assertNonEmptyString(params.clientId, 'clientId');
  const codeVerifier = assertNonEmptyString(params.codeVerifier, 'codeVerifier');

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: codeVerifier,
  });

  const response = await fetchFn(tokenEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
  });

  if (!response.ok) {
    const statusLabel = response.status ?? 'unknown';
    const detail = await readHttpErrorDetail(response);
    const suffix = detail ? ` (${detail})` : '';
    throw new Error(`OAuth2 Token 交換失敗：HTTP ${statusLabel}${suffix}`);
  }

  const payload = await response.json();
  if (!isRecord(payload) || typeof payload.access_token !== 'string' || payload.access_token.trim() === '') {
    throw new Error('OAuth2 Token 交換失敗：回應缺少有效的 access_token');
  }

  const result: TokenResponse = {
    accessToken: payload.access_token,
    patientId: typeof payload.patient === 'string' ? payload.patient : '',
    scope: typeof payload.scope === 'string' ? payload.scope : '',
  };

  if (typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in)) {
    result.expiresIn = payload.expires_in;
  }

  return result;
}

/**
 * 持 Bearer Access Token 並行向 FHIR R4 Server 讀取病患主檔、檢驗觀察、用藥醫囑與診斷條件。
 */
export async function fetchPatientResources(
  iss: string,
  accessToken: string,
  patientId: string,
  fetchFn: FetchFn = fetch,
): Promise<PatientResourcesResult> {
  const baseIss = normalizeIss(iss);
  const validToken = assertNonEmptyString(accessToken, 'accessToken');
  const validPatientId = assertNonEmptyString(patientId, 'patientId');
  const encodedPatientId = encodeURIComponent(validPatientId);

  const [patient, observations, medications, conditions, allergies, encounters] = await Promise.all([
    fetchAuthorizedJson(`${baseIss}/Patient/${encodedPatientId}`, validToken, 'Patient', fetchFn),
    fetchAuthorizedJson(
      `${baseIss}/Observation?patient=${encodedPatientId}`,
      validToken,
      'Observation',
      fetchFn,
    ),
    fetchAuthorizedJson(
      `${baseIss}/MedicationRequest?patient=${encodedPatientId}`,
      validToken,
      'MedicationRequest',
      fetchFn,
    ),
    fetchAuthorizedJson(
      `${baseIss}/Condition?patient=${encodedPatientId}`,
      validToken,
      'Condition',
      fetchFn,
    ),
    fetchAuthorizedJson(
      `${baseIss}/AllergyIntolerance?patient=${encodedPatientId}`,
      validToken,
      'AllergyIntolerance',
      fetchFn,
    ),
    fetchAuthorizedJson(
      `${baseIss}/Encounter?patient=${encodedPatientId}`,
      validToken,
      'Encounter',
      fetchFn,
    ),
  ]);

  return {
    patient,
    observations,
    medications,
    conditions,
    allergies,
    encounters,
  };
}

/** 與簡報文件名稱相容之別名匯出 */
export const fetchPatientSummaryResources = fetchPatientResources;
