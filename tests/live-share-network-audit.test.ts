import { describe, it, expect } from 'vitest';
import { inspectWireIngress, inspectLiveRequest, type AuditPolicy, type AuditRequest } from '../e2e/fixtures/live-share-audit';

const origin = 'http://127.0.0.1:4179';
const edit = { id: 'edit-copy', token: 'synthetic-edit-token', key: 'synthetic-edit-key' };
const view = { id: 'view-copy', token: 'synthetic-view-token', key: 'synthetic-view-key' };
const base: AuditPolicy = { origin, capabilities: [edit, view], plaintextMarkers: ['SYNTHETIC-DOCUMENT'] };
const editor: AuditPolicy = { ...base, recipient: { grant: edit, mayWrite: true } };
const viewer: AuditPolicy = { ...base, recipient: { grant: view, mayWrite: false } };
const chosenView: AuditPolicy = { ...base, recipient: { grant: edit, mayWrite: false } };
const request = (authorization: string, overrides: Partial<AuditRequest> = {}): AuditRequest => ({
  url: origin + '/api/v1/live/' + edit.id, method: 'GET', body: '', headers: { authorization }, ...overrides,
});

describe('synthetic Live Share browser network audit', () => {
  it('allows only exact authorized scoped recipient traffic and ordinary owner credentials', () => {
    const okay = { usedGrant: true, violations: [] };
    expect(inspectLiveRequest(request('Live ' + edit.token), editor)).toEqual(okay);
    expect(inspectLiveRequest(request('Live ' + edit.token, { method: 'PUT' }), editor)).toEqual(okay);
    expect(inspectLiveRequest(request('Live ' + edit.token, { url: origin + '/api/v1/live/' + edit.id + '/content?revision=2' }), editor)).toEqual(okay);
    expect(inspectLiveRequest(request('Live ' + view.token, { url: origin + '/api/v1/live/' + view.id }), viewer)).toEqual(okay);
    expect(inspectLiveRequest(request('Bearer synthetic-owner-jwt', { url: origin + '/api/v1/account/me' }), base)).toEqual({ usedGrant: false, violations: [] });
  });

  it('detects Bearer key/token leakage even on an otherwise ordinary owner request', () => {
    for (const secret of [edit.key, edit.token, view.key, view.token]) {
      const result = inspectLiveRequest(request('Bearer ' + secret, { url: origin + '/api/v1/account/me' }), base);
      expect(result.usedGrant).toBe(false);
      expect(result.violations).toContain('capability outside its scoped authorization header');
      const guest = inspectLiveRequest(request('Bearer ' + secret), editor);
      expect(guest.usedGrant).toBe(false);
      expect(guest.violations).toContain('capability outside its scoped authorization header');
      expect(guest.violations).toContain('recipient API request lacks the scoped grant');
    }
  });

  it('detects unrecognized and other-known Live tokens in a specific recipient context', () => {
    for (const token of ['not-an-issued-token', view.token]) {
      const result = inspectLiveRequest(request('Live ' + token), editor);
      expect(result.usedGrant).toBe(false);
      expect(result.violations).toContain('unexpected grant authorization');
      expect(result.violations).toContain('recipient API request lacks the scoped grant');
    }
    const badPolicy: AuditPolicy = { ...base, recipient: { grant: { id: edit.id, token: 'unknown-policy-token' }, mayWrite: true } };
    expect(inspectLiveRequest(request('Live unknown-policy-token'), badPolicy).violations).toContain('unknown expected recipient grant');
    const owner = inspectLiveRequest(request('Live ' + edit.token), base);
    expect(owner.usedGrant).toBe(false);
    expect(owner.violations).toContain('capability outside its scoped authorization header');
  });

  it('does not exempt the token on a wrong path, method, origin or read-only host', () => {
    const probes: [Partial<AuditRequest>, AuditPolicy][] = [
      [{ url: origin + '/api/v1/live/' + view.id }, editor],
      [{ url: origin + '/api/v1/account/me' }, editor],
      [{ method: 'POST' }, editor],
      [{ url: origin + '/api/v1/live/' + edit.id + '/content', method: 'PUT' }, editor],
      [{ url: 'https://example.invalid/api/v1/live/' + edit.id }, editor],
      [{ method: 'PUT' }, chosenView],
      [{ url: origin + '/api/v1/live/' + view.id, method: 'PUT', headers: { authorization: 'Live ' + view.token } }, viewer],
    ];
    for (const [override, policy] of probes) {
      const result = inspectLiveRequest(request('Live ' + edit.token, override), policy);
      expect(result.usedGrant).toBe(false);
      expect(result.violations).toContain('capability outside its scoped authorization header');
    }
  });

  it('fails duplicate authorization, referrer and every other secret-bearing request surface without revealing values', () => {
    const probes: Partial<AuditRequest>[] = [
      { headers: { authorization: 'Live ' + edit.token, Authorization: 'Bearer ' + edit.key } },
      { headers: { authorization: 'Live ' + edit.token, referer: 'http://127.0.0.1:4179/editor.html' } },
      { headers: { authorization: 'Live ' + edit.token, 'x-private': edit.key } },
      { url: origin + '/api/v1/live/' + edit.id + '?bad=' + edit.key },
      { body: edit.token }, { body: 'SYNTHETIC-DOCUMENT' },
    ];
    for (const probe of probes) {
      const result = inspectLiveRequest(request('Live ' + edit.token, probe), editor);
      expect(result.violations.length).toBeGreaterThan(0);
      const rendered = JSON.stringify(result);
      for (const secret of [edit.key, edit.token, view.key, view.token, 'SYNTHETIC-DOCUMENT']) expect(rendered).not.toContain(secret);
    }
  });
});

describe('split-origin production transport', () => {
  it('permits exact pinned API and safe preflight, rejects unrelated origin and cookies', () => {
    const apiOrigin = 'http://127.0.0.1:4180';
    const policy: AuditPolicy = { ...editor, apiOrigin };
    const url = apiOrigin + '/api/v1/live/' + edit.id;
    const headers = { origin, authorization: 'Live ' + edit.token };
    expect(inspectLiveRequest(request('Live ' + edit.token, { url, headers }), policy)).toEqual({ usedGrant: true, violations: [] });
    expect(inspectLiveRequest(request('', { url, method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization,content-type' } }), policy)).toEqual({ usedGrant: false, violations: [] });
    expect(inspectLiveRequest(request('', { url, method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization,content-type' } }), { ...policy, recipient: { grant: edit, mayWrite: false } }).violations).not.toHaveLength(0);
    for (const target of [origin, 'https://evil.invalid']) expect(inspectLiveRequest(request('Live ' + edit.token, { url: target + '/api/v1/live/' + edit.id, headers }), policy).violations).not.toHaveLength(0);
    expect(inspectLiveRequest(request('Live ' + edit.token, { url, headers: { ...headers, cookie: 'synthetic=session' } }), policy).violations).not.toHaveLength(0);
  });
});

describe('proven disconnected observations and independent actual ingress', () => {
  it('exempts only missing Origin on an explicitly disconnected scoped request', () => {
    const apiOrigin = 'http://127.0.0.1:4180';
    const url = apiOrigin + '/api/v1/live/' + edit.id;
    const policy = { ...editor, apiOrigin };
    const auth = 'Live ' + edit.token;
    const baseRequest = request(auth, { url });
    expect(inspectLiveRequest(baseRequest, policy).violations).toContain('API request missing Origin');
    expect(inspectLiveRequest({ ...baseRequest, offlineDisconnected: true }, policy)).toEqual({ usedGrant: true, violations: [] });
    expect(inspectLiveRequest({ ...baseRequest, offlineDisconnected: true, headers: { authorization: auth, origin: 'https://other.invalid' } }, policy).violations).toContain('API request wrong Origin');
    expect(inspectLiveRequest({ ...baseRequest, offlineDisconnected: true, headers: { authorization: auth, cookie: '' } }, policy).violations).toContain('API request includes Cookie');
    expect(inspectLiveRequest({ ...baseRequest, offlineDisconnected: true, method: 'POST' }, policy).violations).toContain('API request missing Origin');
    expect(inspectLiveRequest({ ...baseRequest, offlineDisconnected: true, headers: { authorization: auth, 'x-leak': edit.key } }, policy).violations).toContain('capability outside its scoped authorization header');
  });
  it('never exempts missing/wrong origin or any cookie on actual HTTP ingress', () => {
    expect(inspectWireIngress(origin, false, origin)).toEqual([]);
    expect(inspectWireIngress(undefined, false, origin)).toEqual(['API request missing Origin']);
    expect(inspectWireIngress('null', false, origin)).toEqual(['API request wrong Origin']);
    expect(inspectWireIngress(origin, true, origin)).toEqual(['API request includes Cookie']);
    expect(inspectWireIngress(undefined, true, origin)).toEqual(['API request missing Origin', 'API request includes Cookie']);
  });
});
