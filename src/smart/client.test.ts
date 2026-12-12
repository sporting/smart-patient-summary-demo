import { describe, expect, it, vi } from 'vitest';
import {
  buildAuthorizeUrl,
  discoverSmartConfig,
  exchangeCodeForToken,
  fetchPatientResources,
  generatePkcePair,
  validateCallbackState,
} from './client';

/**
 * 將字串轉換為無填充 Base64URL，供測試驗證 PKCE S256 挑戰碼正確性
 */
function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

describe('SMART on FHIR v2 OAuth2 PKCE 用戶端', () => {
  describe('discoverSmartConfig', () => {
    it('優先透過 .well-known/smart-configuration 探索端點並正規化尾端斜線', async () => {
      const mockFetch = vi.fn(async (_url: string) => ({
        ok: true,
        status: 200,
        json: async () => ({
          authorization_endpoint: 'https://auth.example.org/authorize',
          token_endpoint: 'https://auth.example.org/token',
        }),
      }));

      const config = await discoverSmartConfig('https://fhir.example.org/r4/', mockFetch);

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith('https://fhir.example.org/r4/.well-known/smart-configuration');
      expect(config).toEqual({
        authorizationEndpoint: 'https://auth.example.org/authorize',
        tokenEndpoint: 'https://auth.example.org/token',
      });
    });

    it('當 .well-known 回傳非 2xx 時降級至 /metadata CapabilityStatement', async () => {
      const mockFetch = vi.fn(async (url: string) => {
        if (url.endsWith('/.well-known/smart-configuration')) {
          return {
            ok: false,
            status: 404,
            json: async () => ({ error: 'not found' }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resourceType: 'CapabilityStatement',
            rest: [
              {
                mode: 'server',
                security: {
                  extension: [
                    {
                      url: 'http://fhir-registry.smarthealthit.org/StructureDefinition/oauth-uris',
                      extension: [
                        { url: 'authorize', valueUri: 'https://legacy.example.org/oauth/authorize' },
                        { url: 'token', valueUri: 'https://legacy.example.org/oauth/token' },
                      ],
                    },
                  ],
                },
              },
            ],
          }),
        };
      });

      const config = await discoverSmartConfig('https://legacy.example.org/fhir', mockFetch);

      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch).toHaveBeenNthCalledWith(
        1,
        'https://legacy.example.org/fhir/.well-known/smart-configuration',
      );
      expect(mockFetch).toHaveBeenNthCalledWith(2, 'https://legacy.example.org/fhir/metadata');
      expect(config).toEqual({
        authorizationEndpoint: 'https://legacy.example.org/oauth/authorize',
        tokenEndpoint: 'https://legacy.example.org/oauth/token',
      });
    });

    it('當 .well-known 拋出網路例外時仍降級至 /metadata', async () => {
      const mockFetch = vi.fn(async (url: string) => {
        if (url.endsWith('/.well-known/smart-configuration')) {
          throw new Error('ECONNREFUSED');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resourceType: 'CapabilityStatement',
            rest: [
              {
                security: {
                  extension: [
                    {
                      url: 'http://fhir-registry.smarthealthit.org/StructureDefinition/oauth-uris',
                      extension: [
                        { url: 'authorize', valueUrl: 'https://fallback.example.org/auth' },
                        { url: 'token', valueUrl: 'https://fallback.example.org/token' },
                      ],
                    },
                  ],
                },
              },
            ],
          }),
        };
      });

      const config = await discoverSmartConfig('https://fallback.example.org', mockFetch);

      expect(config).toEqual({
        authorizationEndpoint: 'https://fallback.example.org/auth',
        tokenEndpoint: 'https://fallback.example.org/token',
      });
    });

    it('當兩個探索端點皆失敗或缺少 OAuth URI 時拋出錯誤', async () => {
      const mockFetch = vi.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({}),
      }));

      await expect(discoverSmartConfig('https://broken.example.org', mockFetch)).rejects.toThrow();
    });
  });

  describe('generatePkcePair', () => {
    it('產生符合 RFC 7636 的 S256 PKCE 金鑰配對（無 + / =）', async () => {
      const pair = await generatePkcePair();

      expect(pair.codeVerifier.length).toBeGreaterThanOrEqual(43);
      expect(pair.codeVerifier.length).toBeLessThanOrEqual(128);
      expect(pair.codeVerifier).toMatch(/^[A-Za-z0-9\-_]+$/);
      expect(pair.codeChallenge).toMatch(/^[A-Za-z0-9\-_]+$/);
      expect(pair.codeChallenge).not.toMatch(/[+/=]/);

      const encodedVerifier = new TextEncoder().encode(pair.codeVerifier);
      const verifierBuf = new Uint8Array(encodedVerifier.length);
      verifierBuf.set(encodedVerifier);
      const digest = await crypto.subtle.digest('SHA-256', verifierBuf);
      expect(pair.codeChallenge).toBe(toBase64Url(new Uint8Array(digest)));
    });

    it('每次呼叫皆產生不同高熵隨機 verifier', async () => {
      const first = await generatePkcePair();
      const second = await generatePkcePair();

      expect(first.codeVerifier).not.toBe(second.codeVerifier);
      expect(first.codeChallenge).not.toBe(second.codeChallenge);
    });
  });

  describe('buildAuthorizeUrl', () => {
    it('組裝 Standalone Launch 授權網址且不含空 launch 參數', () => {
      const urlStr = buildAuthorizeUrl({
        authorizationEndpoint: 'https://auth.example.org/authorize',
        clientId: 'smart-demo-client',
        redirectUri: 'http://localhost:5173/callback',
        scope: 'launch/patient patient/*.rs openid fhirUser',
        state: 'state-xyz',
        aud: 'https://fhir.example.org/r4',
        codeChallenge: 'challenge-123',
      });

      const parsed = new URL(urlStr);
      expect(parsed.origin + parsed.pathname).toBe('https://auth.example.org/authorize');
      expect(parsed.searchParams.get('response_type')).toBe('code');
      expect(parsed.searchParams.get('client_id')).toBe('smart-demo-client');
      expect(parsed.searchParams.get('redirect_uri')).toBe('http://localhost:5173/callback');
      expect(parsed.searchParams.get('scope')).toBe('launch/patient patient/*.rs openid fhirUser');
      expect(parsed.searchParams.get('state')).toBe('state-xyz');
      expect(parsed.searchParams.get('aud')).toBe('https://fhir.example.org/r4');
      expect(parsed.searchParams.get('code_challenge')).toBe('challenge-123');
      expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
      expect(parsed.searchParams.has('launch')).toBe(false);
    });

    it('於 EHR Launch 時附帶 launch 參數並保留端點既有查詢字串', () => {
      const urlStr = buildAuthorizeUrl({
        authorizationEndpoint: 'https://auth.example.org/authorize?tenant=sandbox',
        clientId: 'smart-demo-client',
        redirectUri: 'http://localhost:5173/callback',
        scope: 'launch patient/*.rs',
        state: 'state-ehr',
        aud: 'https://fhir.example.org/r4',
        codeChallenge: 'challenge-ehr',
        launch: 'ehr-launch-token-999',
      });

      const parsed = new URL(urlStr);
      expect(parsed.searchParams.get('tenant')).toBe('sandbox');
      expect(parsed.searchParams.get('launch')).toBe('ehr-launch-token-999');
      expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    });
  });

  describe('validateCallbackState', () => {
    it('state 相符時正常通過驗證', () => {
      expect(() => validateCallbackState('csrf-secret-123', 'csrf-secret-123')).not.toThrow();
    });

    it('預期或回傳 state 為空或不相符時拋出錯誤', () => {
      expect(() => validateCallbackState('', 'abc')).toThrow();
      expect(() => validateCallbackState('abc', '')).toThrow();
      expect(() => validateCallbackState('   ', '   ')).toThrow();
      expect(() => validateCallbackState('expected-state', 'tampered-state')).toThrow();
    });
  });

  describe('exchangeCodeForToken', () => {
    it('以 application/x-www-form-urlencoded POST 交換並回傳標準化 TokenResponse', async () => {
      const mockFetch = vi.fn(async (_url: string, _init?: RequestInit) => ({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'synthetic-access-token',
          patient: 'synthetic-patient-01',
          scope: 'launch/patient patient/*.rs',
          expires_in: 3600,
        }),
      }));

      const token = await exchangeCodeForToken(
        {
          tokenEndpoint: 'https://auth.example.org/token',
          code: 'auth-code-01',
          redirectUri: 'http://localhost:5173/callback',
          clientId: 'smart-demo-client',
          codeVerifier: 'verifier-0123456789abcdefghijklmnopqrstuvwxyz',
        },
        mockFetch,
      );

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = mockFetch.mock.calls[0];
      expect(calledUrl).toBe('https://auth.example.org/token');
      expect(calledInit?.method).toBe('POST');
      const headers = calledInit?.headers as Record<string, string> | undefined;
      expect(headers?.['Content-Type']).toBe('application/x-www-form-urlencoded');

      const sentBody = new URLSearchParams(String(calledInit?.body));
      expect(sentBody.get('grant_type')).toBe('authorization_code');
      expect(sentBody.get('code')).toBe('auth-code-01');
      expect(sentBody.get('redirect_uri')).toBe('http://localhost:5173/callback');
      expect(sentBody.get('client_id')).toBe('smart-demo-client');
      expect(sentBody.get('code_verifier')).toBe('verifier-0123456789abcdefghijklmnopqrstuvwxyz');

      expect(token).toEqual({
        accessToken: 'synthetic-access-token',
        patientId: 'synthetic-patient-01',
        scope: 'launch/patient patient/*.rs',
        expiresIn: 3600,
      });
    });

    it('當 Token 端點回傳錯誤狀態碼時拋出錯誤', async () => {
      const mockFetch = vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: 'invalid_grant', error_description: 'code expired' }),
      }));

      await expect(
        exchangeCodeForToken(
          {
            tokenEndpoint: 'https://auth.example.org/token',
            code: 'expired-code',
            redirectUri: 'http://localhost:5173/callback',
            clientId: 'smart-demo-client',
            codeVerifier: 'verifier-0123456789abcdefghijklmnopqrstuvwxyz',
          },
          mockFetch,
        ),
      ).rejects.toThrow(/400|invalid_grant/);
    });
  });

  describe('fetchPatientResources', () => {
    it('攜帶 Bearer Token 並行取得四類 FHIR R4 資源', async () => {
      const mockFetch = vi.fn(async (url: string, _init?: RequestInit) => {
        if (url.endsWith('/Patient/pt-001')) {
          return { ok: true, status: 200, json: async () => ({ resourceType: 'Patient', id: 'pt-001' }) };
        }
        if (url.endsWith('/Observation?patient=pt-001')) {
          return { ok: true, status: 200, json: async () => ({ resourceType: 'Bundle', type: 'searchset' }) };
        }
        if (url.endsWith('/MedicationRequest?patient=pt-001')) {
          return { ok: true, status: 200, json: async () => ({ resourceType: 'Bundle', total: 0 }) };
        }
        if (url.endsWith('/Condition?patient=pt-001')) {
          return { ok: true, status: 200, json: async () => ({ resourceType: 'Bundle', total: 1 }) };
        }
        if (url.endsWith('/AllergyIntolerance?patient=pt-001')) {
          return { ok: true, status: 200, json: async () => ({ resourceType: 'Bundle', total: 1 }) };
        }
        if (url.endsWith('/Encounter?patient=pt-001')) {
          return { ok: true, status: 200, json: async () => ({ resourceType: 'Bundle', total: 2 }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      });

      const result = await fetchPatientResources(
        'https://fhir.example.org/r4/',
        'synthetic-bearer-token',
        'pt-001',
        mockFetch,
      );

      expect(mockFetch).toHaveBeenCalledTimes(6);
      for (const [, init] of mockFetch.mock.calls) {
        expect(init?.method).toBe('GET');
        const headers = init?.headers as Record<string, string> | undefined;
        expect(headers?.Authorization).toBe('Bearer synthetic-bearer-token');
      }

      expect(result).toEqual({
        patient: { resourceType: 'Patient', id: 'pt-001' },
        observations: { resourceType: 'Bundle', type: 'searchset' },
        medications: { resourceType: 'Bundle', total: 0 },
        conditions: { resourceType: 'Bundle', total: 1 },
        allergies: { resourceType: 'Bundle', total: 1 },
        encounters: { resourceType: 'Bundle', total: 2 },
      });
    });

    it('任一資源請求失敗時拋出錯誤且不洩漏 Token', async () => {
      const secretToken = 'super-secret-synthetic-bearer';
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes('/Observation')) {
          return { ok: false, status: 401, json: async () => ({ issue: 'unauthorized' }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      });

      let caught: Error | undefined;
      try {
        await fetchPatientResources('https://fhir.example.org/r4', secretToken, 'pt-001', mockFetch);
      } catch (err) {
        caught = err as Error;
      }

      expect(caught).toBeInstanceOf(Error);
      expect(caught?.message).not.toContain(secretToken);
    });
  });
});
