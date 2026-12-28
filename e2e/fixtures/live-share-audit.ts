/** Pure containment check for the disabled Live Share browser fixture.
 * Inputs are disposable synthetic observations. Return invariant categories
 * only: never include observed credentials, headers, paths or document text. */
export type AuditCapability = { id: string; token: string; key: string };
export type AuditRecipient = { grant: Pick<AuditCapability, 'id' | 'token'>; mayWrite: boolean };
export type AuditRequest = { url: string; method: string; body: string; headers: Record<string, string>; offlineDisconnected?: boolean };
export type AuditPolicy = {
  origin: string;
  apiOrigin?: string;
  capabilities: readonly AuditCapability[];
  recipient?: AuditRecipient;
  plaintextMarkers: readonly string[];
};

/** Actual HTTP ingress check; no headers or values escape as diagnostics. */
export function inspectWireIngress(originHeader: unknown, hasCookie: boolean, siteOrigin: string): string[] {
  const violations: string[] = [];
  if (originHeader === undefined) violations.push('API request missing Origin');
  else if (originHeader !== siteOrigin) violations.push('API request wrong Origin');
  if (hasCookie) violations.push('API request includes Cookie');
  return violations;
}

export function inspectLiveRequest(request: AuditRequest, policy: AuditPolicy) {
  const url = new URL(request.url);
  const apiOrigin = policy.apiOrigin ?? policy.origin;
  const header = (name: string) => Object.entries(request.headers).find(([key]) => key.toLowerCase() === name)?.[1];
  const secrets = policy.capabilities.flatMap(capability => [capability.token, capability.key]);
  const violations = new Set<string>();
  const entries = Object.entries(request.headers);
  const authorizations = entries.filter(([name]) => name.toLowerCase() === 'authorization');
  const nonAuth = entries.filter(([name]) => name.toLowerCase() !== 'authorization');
  const authorization = authorizations.length === 1 ? authorizations[0]![1] : undefined;
  const recipient = policy.recipient;
  const expectedKnown = !!recipient && policy.capabilities.some(capability => capability.id === recipient.grant.id && capability.token === recipient.grant.token);
  const expectedBase = recipient ? '/api/v1/live/' + recipient.grant.id : undefined;
  const expectedTarget = !!recipient && (
    (request.method === 'GET' && (url.pathname === expectedBase || url.pathname === expectedBase + '/content')) ||
    (recipient.mayWrite && request.method === 'PUT' && url.pathname === expectedBase)
  );
  // There is precisely one permitted capability-bearing header: the selected
  // recipient's exact Live token on its own request path, origin and method.
  // Every other Authorization value stays in the capability leak search.
  const usedGrant = !!recipient && expectedKnown && authorization === 'Live ' + recipient.grant.token &&
    url.origin === apiOrigin && expectedTarget;
  const apiRequest = url.origin === apiOrigin && url.pathname.startsWith('/api/v1/');
  if (url.origin !== policy.origin && !apiRequest) violations.add('unexpected network origin');
  if (apiOrigin !== policy.origin && apiRequest) {
    // Chromium can report only provisional headers for a request initiated while
    // explicitly offline and conclusively failed before reaching the network.
    // The separate actual HTTP ingress audit still rejects and counts every
    // missing/wrong Origin or Cookie that physically reaches the API.
    const disconnectedWithoutOrigin = request.offlineDisconnected === true && usedGrant && header('origin') === undefined;
    for (const reason of inspectWireIngress(header('origin'), header('cookie') !== undefined, policy.origin)) {
      if (reason !== 'API request missing Origin' || !disconnectedWithoutOrigin) violations.add(reason);
    }
  }
  const preflightMethod = header('access-control-request-method');
  const preflight = !!recipient && expectedKnown && apiRequest && request.method === 'OPTIONS' &&
    !authorization && !header('cookie') && !header('referer') &&
    header('origin') === policy.origin &&
    ((preflightMethod === 'GET' && (url.pathname === expectedBase || url.pathname === expectedBase + '/content')) ||
      (preflightMethod === 'PUT' && recipient.mayWrite && url.pathname === expectedBase)) &&
    (header('access-control-request-headers') ?? '').split(',').every(h => ['authorization','content-type'].includes(h.trim().toLowerCase()));
  if (recipient && !expectedKnown) violations.add('unknown expected recipient grant');
  if (authorizations.length > 1) violations.add('multiple authorization headers');
  const scannedHeaders = usedGrant ? nonAuth : entries;
  if (secrets.some(secret => (url.pathname + url.search + request.body + JSON.stringify(scannedHeaders)).includes(secret))) {
    violations.add('capability outside its scoped authorization header');
  }
  if (policy.plaintextMarkers.some(marker => request.body.includes(marker))) violations.add('document plaintext in network body');
  if (authorizations.some(([, value]) => value.startsWith('Live '))) {
    if (!recipient || authorization !== 'Live ' + recipient.grant.token) violations.add('unexpected grant authorization');
    if (!expectedTarget) violations.add('grant sent to an unrelated path or method');
    if (entries.some(([name, value]) => name.toLowerCase() === 'referer' && !!value)) violations.add('grant request includes a referrer');
  }
  if (recipient && url.pathname.startsWith('/api/v1/') && !usedGrant && !preflight) violations.add('recipient API request lacks the scoped grant');
  return { usedGrant, violations: [...violations] };
}
