import { useEffect, useRef, useState } from 'react';
import { Dashboard } from './components/Dashboard';
import './components/dashboard.css';
import type { PatientDashboardData } from './contracts/types';
import {
  SYNTHETIC_DEMO_DATA,
  parseAllergies,
  parseConditions,
  parseEncounters,
  parseMedications,
  parseObservations,
  parsePatient,
} from './fhir/parsers';
import {
  type FetchFn,
  buildAuthorizeUrl,
  discoverSmartConfig,
  exchangeCodeForToken,
  fetchPatientResources,
  generatePkcePair,
  validateCallbackState,
} from './smart/client';

export const DEFAULT_SANDBOX_ISS =
  'https://launch.smarthealthit.org/v/r4/sim/WzMsIiIsIiIsIkFVVE8iLDAsMCwwLCIiLCIiLCIiLCIiLCIiLCIiLCIiLDAsMV0/fhir';
export const DEFAULT_CLIENT_ID = 'smart-patient-summary-demo';
export const STANDALONE_SCOPE = 'launch/patient patient/*.rs openid fhirUser';
export const EHR_LAUNCH_SCOPE = 'launch patient/*.rs openid fhirUser';
export const SMART_SESSION_STORAGE_KEY = 'smart_launch_state';

export interface SmartSessionState {
  iss: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeVerifier: string;
  tokenEndpoint: string;
  launchMode: 'ehr' | 'standalone';
}

export interface AppProps {
  fetchFn?: FetchFn;
  onNavigate?: (url: string) => void;
}

type RouteKind = 'home' | 'launch' | 'callback';

interface AppErrorState {
  kind: 'error' | 'unauthorized';
  title: string;
  message: string;
}

function getRouteKind(pathname: string): RouteKind {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/launch' || normalized.endsWith('/launch')) {
    return 'launch';
  }
  if (normalized === '/callback' || normalized.endsWith('/callback')) {
    return 'callback';
  }
  return 'home';
}

function generateRandomState(): string {
  const webCrypto = globalThis.crypto;
  if (!webCrypto || typeof webCrypto.getRandomValues !== 'function') {
    throw new Error('目前瀏覽器環境不支援安全亂數產生器 (Web Crypto API)');
  }
  const bytes = new Uint8Array(24);
  webCrypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function saveSessionState(session: SmartSessionState): void {
  window.sessionStorage.setItem(SMART_SESSION_STORAGE_KEY, JSON.stringify(session));
}

function readAndClearSessionState(): SmartSessionState | null {
  try {
    const raw = window.sessionStorage.getItem(SMART_SESSION_STORAGE_KEY);
    window.sessionStorage.removeItem(SMART_SESSION_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<SmartSessionState>;
    if (
      !parsed ||
      typeof parsed.iss !== 'string' ||
      typeof parsed.clientId !== 'string' ||
      typeof parsed.redirectUri !== 'string' ||
      typeof parsed.state !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      typeof parsed.tokenEndpoint !== 'string'
    ) {
      return null;
    }
    return {
      iss: parsed.iss,
      clientId: parsed.clientId,
      redirectUri: parsed.redirectUri,
      state: parsed.state,
      codeVerifier: parsed.codeVerifier,
      tokenEndpoint: parsed.tokenEndpoint,
      launchMode: parsed.launchMode === 'ehr' ? 'ehr' : 'standalone',
    };
  } catch {
    try {
      window.sessionStorage.removeItem(SMART_SESSION_STORAGE_KEY);
    } catch {
      // 忽略清理異常
    }
    return null;
  }
}

function classifyError(error: unknown, fallbackTitle: string): AppErrorState {
  const message = error instanceof Error ? error.message : '發生未預期錯誤，請稍後再試。';
  const isUnauthorized = /401|403|unauthorized|access_denied|state 驗證失敗|csrf|forbidden/i.test(
    message,
  );
  return {
    kind: isUnauthorized ? 'unauthorized' : 'error',
    title: isUnauthorized
      ? '授權驗證失敗或存取遭拒 (Unauthorized / Access Denied)'
      : fallbackTitle,
    message,
  };
}

function getCallbackRedirectUri(): string {
  const origin =
    window.location.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'http://localhost:5173';
  // Respect the deployment base path (e.g. GitHub Pages project subpath);
  // BASE_URL is '/' in dev and '/<repo>/' in the Pages build.
  const base = import.meta.env.BASE_URL || '/';
  return new URL(`${base}callback`, origin).toString();
}

export function App({ fetchFn, onNavigate }: AppProps) {
  const [route, setRoute] = useState<RouteKind>(() => getRouteKind(window.location.pathname));
  const [issInput, setIssInput] = useState(DEFAULT_SANDBOX_ISS);
  const [clientIdInput, setClientIdInput] = useState(DEFAULT_CLIENT_ID);
  const [isLaunching, setIsLaunching] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState<string | null>(() => {
    const initialRoute = getRouteKind(window.location.pathname);
    if (initialRoute === 'launch') {
      return '正在進行 SMART EHR Launch 端點探索與 PKCE 驗證...';
    }
    if (initialRoute === 'callback') {
      return '正在驗證 OAuth 狀態、交換 Token 並載入 FHIR R4 病患資料...';
    }
    return null;
  });
  const [errorState, setErrorState] = useState<AppErrorState | null>(null);
  const [dashboardData, setDashboardData] = useState<PatientDashboardData | null>(null);
  const [uiStyle, setUiStyle] = useState<string>('default');

  useEffect(() => {
    if (uiStyle === 'default') {
      delete document.documentElement.dataset.uiStyle;
    } else {
      document.documentElement.dataset.uiStyle = uiStyle;
    }
  }, [uiStyle]);

  const launchInFlightRef = useRef<{ key: string; promise: Promise<void> } | null>(null);
  const callbackInFlightRef = useRef<{ key: string; promise: Promise<PatientDashboardData> } | null>(
    null,
  );

  const navigateExternal = (url: string) => {
    if (onNavigate) {
      onNavigate(url);
      return;
    }
    window.location.assign(url);
  };

  // 處理 /launch（EHR Launch）
  useEffect(() => {
    if (route !== 'launch') {
      return;
    }

    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const iss = params.get('iss')?.trim() ?? '';
    const launch = params.get('launch')?.trim() ?? '';
    const clientId = params.get('client_id')?.trim() || DEFAULT_CLIENT_ID;
    const launchKey = `${iss}|${launch}|${clientId}`;

    const runEhrLaunch = async () => {
      if (!iss || !launch) {
        throw new Error(
          'EHR Launch 缺少必要查詢參數：請確認 URL 包含 ?iss=<FHIR_SERVER>&launch=<LAUNCH_TOKEN>。',
        );
      }

      const config = await discoverSmartConfig(iss, fetchFn);
      const pkce = await generatePkcePair();
      const state = generateRandomState();
      const redirectUri = getCallbackRedirectUri();
      const normalizedIss = iss.replace(/\/+$/, '');

      saveSessionState({
        iss: normalizedIss,
        clientId,
        redirectUri,
        state,
        codeVerifier: pkce.codeVerifier,
        tokenEndpoint: config.tokenEndpoint,
        launchMode: 'ehr',
      });

      const authorizeUrl = buildAuthorizeUrl({
        authorizationEndpoint: config.authorizationEndpoint,
        clientId,
        redirectUri,
        scope: EHR_LAUNCH_SCOPE,
        state,
        aud: normalizedIss,
        codeChallenge: pkce.codeChallenge,
        launch,
      });

      navigateExternal(authorizeUrl);
    };

    if (!launchInFlightRef.current || launchInFlightRef.current.key !== launchKey) {
      launchInFlightRef.current = { key: launchKey, promise: runEhrLaunch() };
    }

    setLoadingMessage('正在進行 SMART EHR Launch 端點探索與 PKCE 驗證...');
    setErrorState(null);

    launchInFlightRef.current.promise
      .then(() => {
        if (!cancelled) {
          setLoadingMessage('正在導向 SMART 授權伺服器...');
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadingMessage(null);
          setErrorState(classifyError(err, 'EHR Launch 啟動失敗 (EHR Launch Error)'));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [route, fetchFn, onNavigate]);

  // 處理 /callback（OAuth2 Callback 驗票、換票與載入病患資料）
  useEffect(() => {
    if (route !== 'callback') {
      return;
    }

    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const oauthError = params.get('error')?.trim() ?? '';
    const oauthErrorDesc = params.get('error_description')?.trim() ?? '';
    const code = params.get('code')?.trim() ?? '';
    const returnedState = params.get('state')?.trim() ?? '';
    const callbackKey = `${oauthError}|${code}|${returnedState}`;

    const runCallback = async (): Promise<PatientDashboardData> => {
      if (oauthError) {
        readAndClearSessionState();
        const detail = oauthErrorDesc ? `${oauthError}: ${oauthErrorDesc}` : oauthError;
        throw new Error(`授權伺服器拒絕存取或回傳錯誤 (${detail})`);
      }

      const saved = readAndClearSessionState();
      if (!saved) {
        throw new Error(
          '找不到有效的 SMART 啟動階段狀態（sessionStorage 已清除或過期），請返回啟動頁重新授權。',
        );
      }

      validateCallbackState(saved.state, returnedState);

      if (!code) {
        throw new Error('OAuth2 Callback 缺少必要的授權碼 (code) 參數。');
      }

      const token = await exchangeCodeForToken(
        {
          tokenEndpoint: saved.tokenEndpoint,
          code,
          redirectUri: saved.redirectUri,
          clientId: saved.clientId,
          codeVerifier: saved.codeVerifier,
        },
        fetchFn,
      );

      if (!token.patientId) {
        throw new Error(
          'Token 回應未包含病患識別碼 (patient context)，請確認已授權 launch/patient 權限範圍。',
        );
      }

      const rawResources = await fetchPatientResources(
        saved.iss,
        token.accessToken,
        token.patientId,
        fetchFn,
      );

      return {
        patient: parsePatient(rawResources.patient),
        observations: parseObservations(rawResources.observations),
        medications: parseMedications(rawResources.medications),
        conditions: parseConditions(rawResources.conditions),
        allergies: parseAllergies(rawResources.allergies),
        encounters: parseEncounters(rawResources.encounters),
        source: 'smart-live',
      };
    };

    if (!callbackInFlightRef.current || callbackInFlightRef.current.key !== callbackKey) {
      callbackInFlightRef.current = { key: callbackKey, promise: runCallback() };
    }

    setLoadingMessage('正在驗證 OAuth 狀態、交換 Token 並載入 FHIR R4 病患資料...');
    setErrorState(null);

    callbackInFlightRef.current.promise
      .then((data) => {
        if (!cancelled) {
          setDashboardData(data);
          setLoadingMessage(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadingMessage(null);
          setErrorState(classifyError(err, 'SMART Callback 處理失敗 (Callback Error)'));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [route, fetchFn]);

  const handleStandaloneLaunch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorState(null);

    const trimmedIss = issInput.trim().replace(/\/+$/, '');
    const trimmedClientId = clientIdInput.trim();

    if (!trimmedIss) {
      setErrorState({
        kind: 'error',
        title: '輸入欄位驗證失敗 (Validation Error)',
        message: '請輸入有效的 FHIR Server Base URL (iss)。',
      });
      return;
    }

    if (!trimmedClientId) {
      setErrorState({
        kind: 'error',
        title: '輸入欄位驗證失敗 (Validation Error)',
        message: '請輸入有效的 Client ID (client_id)。',
      });
      return;
    }

    setIsLaunching(true);
    try {
      const config = await discoverSmartConfig(trimmedIss, fetchFn);
      const pkce = await generatePkcePair();
      const state = generateRandomState();
      const redirectUri = getCallbackRedirectUri();

      saveSessionState({
        iss: trimmedIss,
        clientId: trimmedClientId,
        redirectUri,
        state,
        codeVerifier: pkce.codeVerifier,
        tokenEndpoint: config.tokenEndpoint,
        launchMode: 'standalone',
      });

      const authorizeUrl = buildAuthorizeUrl({
        authorizationEndpoint: config.authorizationEndpoint,
        clientId: trimmedClientId,
        redirectUri,
        scope: STANDALONE_SCOPE,
        state,
        aud: trimmedIss,
        codeChallenge: pkce.codeChallenge,
      });

      navigateExternal(authorizeUrl);
    } catch (err: unknown) {
      setErrorState(classifyError(err, 'Standalone Launch 啟動失敗 (Launch Error)'));
    } finally {
      setIsLaunching(false);
    }
  };

  const handleLoadSyntheticDemo = () => {
    setErrorState(null);
    setLoadingMessage(null);
    setDashboardData(SYNTHETIC_DEMO_DATA);
  };

  const handleResetToHome = () => {
    setDashboardData(null);
    setErrorState(null);
    setLoadingMessage(null);
    launchInFlightRef.current = null;
    callbackInFlightRef.current = null;
    if (route !== 'home') {
      window.history.pushState({}, '', '/');
      setRoute('home');
    }
  };

  return (
    <div className="app-shell">
      {/* 永久置頂非臨床合成資料免責聲明橫幅 */}
      <div className="disclaimer-banner" role="note" data-testid="disclaimer-banner">
        僅供合成測試資料驗證，非臨床診斷用途（Synthetic Sandbox Data Only — Not for Clinical
        Diagnosis）
      </div>

      {/* 應用程式頂部標題列 */}
      <header className="topbar">
        <div className="container topbar-inner">
          <div>
            <h1 className="app-title">SMART on FHIR v2 (R4) 病患摘要與檢驗看板</h1>
            <p className="app-subtitle">
              Public Client · OAuth 2.0 PKCE (S256) · EHR / Standalone Launch &amp; Synthetic Demo
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.875rem' }}>
              <span>風格：</span>
              <select
                aria-label="切換 UI 風格"
                data-testid="ui-style-switcher"
                value={uiStyle}
                onChange={(e) => setUiStyle(e.target.value)}
                style={{
                  padding: '0.4rem 0.65rem',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-surface)',
                  color: 'var(--color-text-primary)',
                }}
              >
                <option value="default">預設（臨床中性）</option>
                <option value="style-warm-hospitality">Airbnb 風格 (Warm Hospitality)</option>
                <option value="style-bold-monochrome">Uber 風格 (Bold Monochrome)</option>
                <option value="style-clean-material">Google 風格 (Clean Material)</option>
                <option value="style-social-blue">Facebook 風格 (Social Blue)</option>
                <option value="style-vibrant-editorial">Instagram 風格 (Vibrant Editorial)</option>
              </select>
            </label>
            {!dashboardData && (
              <button
                type="button"
                className="btn btn-secondary"
                data-testid="quick-demo-button"
                onClick={handleLoadSyntheticDemo}
              >
                載入合成測試病患 Demo (Load Synthetic Sandbox Demo)
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="main-content">
        <div className="container stack-lg">
          {/* 錯誤與未授權狀態提示 */}
          {errorState && (
            <section
              role="alert"
              data-testid={errorState.kind === 'unauthorized' ? 'unauthorized-state' : 'error-state'}
              className={`alert-card ${
                errorState.kind === 'unauthorized' ? 'alert-warning' : 'alert-error'
              }`}
            >
              <h2 className="alert-title">{errorState.title}</h2>
              <p className="alert-message">{errorState.message}</p>
              <div className="form-actions">
                <button type="button" className="btn" onClick={handleResetToHome}>
                  返回啟動頁 (Back to Launcher)
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleLoadSyntheticDemo}
                >
                  載入合成測試病患 Demo (Load Synthetic Sandbox Demo)
                </button>
              </div>
            </section>
          )}

          {/* /launch 或 /callback 載入中狀態 */}
          {loadingMessage && !dashboardData && !errorState && (
            <section className="card stack-sm" aria-live="polite" data-testid="loading-state">
              <h2 className="section-title">SMART OAuth2 處理中</h2>
              <p className="section-desc">{loadingMessage}</p>
            </section>
          )}

          {/* 病患摘要看板 */}
          {dashboardData && <Dashboard data={dashboardData} onReset={handleResetToHome} />}

          {/* Standalone Launch 啟動表單與 Synthetic Demo 入口 */}
          {!dashboardData && !loadingMessage && route === 'home' && (
            <div className="launch-grid">
              <section
                className="card launch-col-main"
                aria-labelledby="standalone-launch-heading"
              >
                <h2 id="standalone-launch-heading" className="section-title">
                  Standalone Launch（連線至 SMART Sandbox）
                </h2>
                <p className="section-desc">
                  使用 Public Client + OAuth 2.0 PKCE (<span className="code-inline">S256</span>)
                  與 CSRF <span className="code-inline">state</span> 驗證連線至公開合成 FHIR R4
                  測試環境。
                </p>

                <form className="stack-md" onSubmit={handleStandaloneLaunch}>
                  <div className="form-field">
                    <label htmlFor="iss-input" className="form-label">
                      FHIR Server Base URL (iss)
                    </label>
                    <input
                      id="iss-input"
                      name="iss"
                      type="url"
                      className="form-input form-input-mono"
                      value={issInput}
                      onChange={(e) => setIssInput(e.target.value)}
                      placeholder={DEFAULT_SANDBOX_ISS}
                      required
                    />
                    <p className="form-hint">
                      預設為 SMART Health IT R4 公開合成測試伺服器。
                    </p>
                  </div>

                  <div className="form-field">
                    <label htmlFor="client-id-input" className="form-label">
                      Client ID (client_id)
                    </label>
                    <input
                      id="client-id-input"
                      name="client_id"
                      type="text"
                      className="form-input form-input-mono"
                      value={clientIdInput}
                      onChange={(e) => setClientIdInput(e.target.value)}
                      placeholder={DEFAULT_CLIENT_ID}
                      required
                    />
                    <p className="form-hint">
                      請求權限範圍：<span className="code-inline">{STANDALONE_SCOPE}</span>
                    </p>
                  </div>

                  <div className="form-actions">
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={isLaunching}
                      data-testid="standalone-launch-submit"
                    >
                      {isLaunching
                        ? '正在探索端點與啟動授權...'
                        : '啟動 Standalone Launch (Launch SMART Sandbox)'}
                    </button>
                  </div>
                </form>
              </section>

              <aside className="stack-md launch-col-side">
                <section className="card stack-sm" aria-labelledby="synthetic-demo-heading">
                  <h2 id="synthetic-demo-heading" className="section-title">
                    一鍵合成測試病患 Demo
                  </h2>
                  <p className="section-desc">
                    不需外部網路連線，立即檢視內建 100% 合成病患資料（包含偏高 HbA1c、偏低
                    Potassium、用藥與診斷紀錄）。
                  </p>
                  <div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid="load-synthetic-demo-button"
                      onClick={handleLoadSyntheticDemo}
                    >
                      載入合成測試病患 Demo (Load Synthetic Sandbox Demo)
                    </button>
                  </div>
                </section>

                <section className="card stack-sm" aria-labelledby="ehr-launch-info-heading">
                  <h2 id="ehr-launch-info-heading" className="section-title">
                    EHR Launch 支援說明
                  </h2>
                  <p className="section-desc">
                    支援由 SMART Launcher 以{' '}
                    <span className="code-inline">/launch?iss=...&amp;launch=...</span>{' '}
                    自動啟動，並於授權完成後導回{' '}
                    <span className="code-inline">/callback</span> 顯示病患摘要看板。
                  </p>
                </section>
              </aside>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
