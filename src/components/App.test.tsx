import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, DEFAULT_CLIENT_ID, DEFAULT_SANDBOX_ISS, SMART_SESSION_STORAGE_KEY } from '../App';
import { SYNTHETIC_DEMO_DATA } from '../fhir/parsers';
import type { FetchFn } from '../smart/client';
import { Dashboard } from './Dashboard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Dashboard 元件', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('應渲染病患標題卡、高/低異常徽章、用藥、診斷並支援僅顯示異常檢驗切換', async () => {
    await act(async () => {
      root.render(<Dashboard data={SYNTHETIC_DEMO_DATA} />);
    });

    expect(container.textContent).toContain('Lin, Wei-Ting (Synthetic)');
    expect(container.textContent).toContain('SYN-MRN-0001');
    expect(container.textContent).toContain('Metformin 500 mg Oral Tablet');
    expect(container.textContent).toContain('Type 2 diabetes mellitus (Synthetic)');

    const highBadges = container.querySelectorAll('.badge-high');
    const lowBadges = container.querySelectorAll('.badge-low');
    expect(highBadges.length).toBeGreaterThanOrEqual(1);
    expect(lowBadges.length).toBeGreaterThanOrEqual(1);

    const rowsBefore = container.querySelectorAll('tbody tr');
    expect(rowsBefore.length).toBe(SYNTHETIC_DEMO_DATA.observations.length);

    const toggleBtn = container.querySelector(
      '[data-testid="abnormal-filter-toggle"]',
    ) as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      toggleBtn.click();
    });

    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
    const abnormalRows = Array.from(container.querySelectorAll('tbody tr'));
    expect(abnormalRows.length).toBe(3);
    for (const row of abnormalRows) {
      const flag = row.getAttribute('data-flag');
      expect(flag === 'high' || flag === 'low').toBe(true);
    }

    await act(async () => {
      toggleBtn.click();
    });

    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelectorAll('tbody tr').length).toBe(
      SYNTHETIC_DEMO_DATA.observations.length,
    );
  });
});

describe('App 路由與 SMART on FHIR 流程', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/');
  });

  it('首頁應顯示非臨床合成免責聲明、預填 Standalone Launch 表單並支援一鍵載入 Synthetic Demo', async () => {
    await act(async () => {
      root.render(<App />);
    });

    const banner = container.querySelector('[data-testid="disclaimer-banner"]');
    expect(banner?.textContent).toContain('非臨床診斷用途');
    expect(banner?.textContent).toContain('Not for Clinical Diagnosis');

    const issInput = container.querySelector('#iss-input') as HTMLInputElement;
    const clientIdInput = container.querySelector('#client-id-input') as HTMLInputElement;
    expect(issInput.value).toBe(DEFAULT_SANDBOX_ISS);
    expect(clientIdInput.value).toBe(DEFAULT_CLIENT_ID);

    const demoBtn = container.querySelector(
      '[data-testid="load-synthetic-demo-button"]',
    ) as HTMLButtonElement;
    await act(async () => {
      demoBtn.click();
    });

    expect(container.querySelector('[data-testid="patient-dashboard"]')).not.toBeNull();
    expect(container.textContent).toContain('Lin, Wei-Ting (Synthetic)');
  });

  it('Standalone Launch 提交後應執行 discovery、儲存 PKCE/state 至 sessionStorage 並導向授權 URL', async () => {
    const mockFetch: FetchFn = vi.fn(async (url: string) => {
      if (url.endsWith('/.well-known/smart-configuration')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            authorization_endpoint: 'https://sandbox.example.org/auth',
            token_endpoint: 'https://sandbox.example.org/token',
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
    const onNavigate = vi.fn();

    await act(async () => {
      root.render(<App fetchFn={mockFetch} onNavigate={onNavigate} />);
    });

    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    await vi.waitFor(() => {
      expect(onNavigate).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await Promise.resolve();
    });
    const redirectedUrl = new URL(onNavigate.mock.calls[0][0]);
    expect(redirectedUrl.origin + redirectedUrl.pathname).toBe('https://sandbox.example.org/auth');
    expect(redirectedUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(redirectedUrl.searchParams.has('launch')).toBe(false);
    expect(redirectedUrl.searchParams.get('aud')).toBe(DEFAULT_SANDBOX_ISS);

    const rawSession = window.sessionStorage.getItem(SMART_SESSION_STORAGE_KEY);
    expect(rawSession).not.toBeNull();
    const parsedSession = JSON.parse(rawSession as string);
    expect(parsedSession.state).toBe(redirectedUrl.searchParams.get('state'));
    expect(parsedSession.codeVerifier.length).toBeGreaterThanOrEqual(43);
  });

  it('/launch 應讀取 ?iss=&launch= 並完成 discovery、sessionStorage 暫存與授權導向', async () => {
    window.history.pushState(
      {},
      '',
      '/launch?iss=https%3A%2F%2Fehr.example.org%2Fr4&launch=launch-token-123',
    );

    const mockFetch: FetchFn = vi.fn(async (url: string) => {
      if (url === 'https://ehr.example.org/r4/.well-known/smart-configuration') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            authorization_endpoint: 'https://ehr.example.org/oauth/authorize',
            token_endpoint: 'https://ehr.example.org/oauth/token',
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
    const onNavigate = vi.fn();

    await act(async () => {
      root.render(<App fetchFn={mockFetch} onNavigate={onNavigate} />);
    });

    await vi.waitFor(() => {
      expect(onNavigate).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await Promise.resolve();
    });
    const redirectedUrl = new URL(onNavigate.mock.calls[0][0]);
    expect(redirectedUrl.searchParams.get('launch')).toBe('launch-token-123');
    expect(redirectedUrl.searchParams.get('aud')).toBe('https://ehr.example.org/r4');
    expect(redirectedUrl.searchParams.get('code_challenge_method')).toBe('S256');

    const stored = JSON.parse(window.sessionStorage.getItem(SMART_SESSION_STORAGE_KEY) as string);
    expect(stored.launchMode).toBe('ehr');
    expect(stored.state).toBe(redirectedUrl.searchParams.get('state'));
  });

  it('/launch 缺少必要參數時應顯示錯誤狀態', async () => {
    window.history.pushState({}, '', '/launch?iss=https%3A%2F%2Fehr.example.org%2Fr4');

    await act(async () => {
      root.render(<App />);
    });

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="error-state"]')).not.toBeNull();
    });

    const errorAlert = container.querySelector('[data-testid="error-state"]');
    expect(errorAlert?.textContent).toContain('iss');
  });

  it('/callback 應驗證 state、換票、抓取六類 FHIR 資源並顯示 Dashboard（且不洩漏 Token）', async () => {
    const secretToken = 'synthetic-secret-token-should-not-leak';
    window.sessionStorage.setItem(
      SMART_SESSION_STORAGE_KEY,
      JSON.stringify({
        iss: 'https://fhir.example.org/r4',
        clientId: 'smart-patient-summary-demo',
        redirectUri: 'http://localhost:3000/callback',
        state: 'expected-csrf-state-123',
        codeVerifier: 'verifier-0123456789abcdefghijklmnopqrstuvwxyz',
        tokenEndpoint: 'https://auth.example.org/token',
        launchMode: 'standalone',
      }),
    );
    window.history.pushState({}, '', '/callback?code=auth-code-99&state=expected-csrf-state-123');

    const mockFetch: FetchFn = vi.fn(async (url: string) => {
      if (url === 'https://auth.example.org/token') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: secretToken,
            patient: 'pt-live-1',
            scope: 'launch/patient patient/*.rs',
          }),
        };
      }
      if (url === 'https://fhir.example.org/r4/Patient/pt-live-1') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resourceType: 'Patient',
            id: 'pt-live-1',
            name: [{ family: '王', given: ['小華'] }],
            gender: 'male',
            birthDate: '1990-01-02',
          }),
        };
      }
      if (url === 'https://fhir.example.org/r4/Observation?patient=pt-live-1') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resourceType: 'Bundle',
            entry: [
              {
                resource: {
                  resourceType: 'Observation',
                  id: 'obs-1',
                  code: { text: 'Glucose' },
                  valueQuantity: { value: 180, unit: 'mg/dL' },
                  referenceRange: [{ low: { value: 70 }, high: { value: 99 } }],
                  effectiveDateTime: '2026-12-01',
                },
              },
            ],
          }),
        };
      }
      if (url === 'https://fhir.example.org/r4/MedicationRequest?patient=pt-live-1') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resourceType: 'Bundle',
            entry: [
              {
                resource: {
                  resourceType: 'MedicationRequest',
                  id: 'med-1',
                  status: 'active',
                  medicationCodeableConcept: { text: 'Atorvastatin 20 mg' },
                  dosageInstruction: [{ text: '20 mg once daily' }],
                },
              },
            ],
          }),
        };
      }
      if (url === 'https://fhir.example.org/r4/Condition?patient=pt-live-1') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resourceType: 'Bundle',
            entry: [
              {
                resource: {
                  resourceType: 'Condition',
                  id: 'cond-1',
                  code: { text: 'Hyperlipidemia' },
                  clinicalStatus: { coding: [{ code: 'active' }] },
                  recordedDate: '2025-05-01',
                },
              },
            ],
          }),
        };
      }
      if (url === 'https://fhir.example.org/r4/AllergyIntolerance?patient=pt-live-1') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resourceType: 'Bundle',
            entry: [
              {
                resource: {
                  resourceType: 'AllergyIntolerance',
                  id: 'alg-1',
                  code: { text: 'Penicillin' },
                  category: ['medication'],
                  criticality: 'high',
                  clinicalStatus: { coding: [{ code: 'active' }] },
                },
              },
            ],
          }),
        };
      }
      if (url === 'https://fhir.example.org/r4/Encounter?patient=pt-live-1') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resourceType: 'Bundle',
            entry: [
              {
                resource: {
                  resourceType: 'Encounter',
                  id: 'enc-1',
                  status: 'finished',
                  type: [{ text: '門診追蹤' }],
                  period: { start: '2026-12-01T09:00:00+08:00' },
                },
              },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    await act(async () => {
      root.render(<App fetchFn={mockFetch} />);
    });

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="patient-dashboard"]')).not.toBeNull();
    });

    expect(window.sessionStorage.getItem(SMART_SESSION_STORAGE_KEY)).toBeNull();
    expect(container.textContent).toContain('王小華');
    expect(container.textContent).toContain('Glucose');
    expect(container.textContent).toContain('偏高 High');
    expect(container.textContent).toContain('Atorvastatin 20 mg');
    expect(container.textContent).toContain('Hyperlipidemia');
    expect(container.textContent).not.toContain(secretToken);
  });

  it('/callback 當 state 不符時應阻斷並顯示未授權警告且清除 sessionStorage', async () => {
    window.sessionStorage.setItem(
      SMART_SESSION_STORAGE_KEY,
      JSON.stringify({
        iss: 'https://fhir.example.org/r4',
        clientId: 'smart-patient-summary-demo',
        redirectUri: 'http://localhost:3000/callback',
        state: 'expected-state',
        codeVerifier: 'verifier-0123456789abcdefghijklmnopqrstuvwxyz',
        tokenEndpoint: 'https://auth.example.org/token',
        launchMode: 'standalone',
      }),
    );
    window.history.pushState({}, '', '/callback?code=auth-code-99&state=tampered-state');

    await act(async () => {
      root.render(<App />);
    });

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="unauthorized-state"]')).not.toBeNull();
    });

    expect(window.sessionStorage.getItem(SMART_SESSION_STORAGE_KEY)).toBeNull();
    const unauthorized = container.querySelector('[data-testid="unauthorized-state"]');
    expect(unauthorized).not.toBeNull();
  });

  it('/callback 當授權伺服器回傳 access_denied 時應顯示未授權狀態', async () => {
    window.history.pushState(
      {},
      '',
      '/callback?error=access_denied&error_description=User+denied+consent',
    );

    await act(async () => {
      root.render(<App />);
    });

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="unauthorized-state"]')).not.toBeNull();
    });

    const unauthorized = container.querySelector('[data-testid="unauthorized-state"]');
    expect(unauthorized?.textContent).toContain('access_denied');
  });
});
