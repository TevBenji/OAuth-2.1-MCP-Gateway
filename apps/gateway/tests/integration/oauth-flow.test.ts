import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  authSchema,
  authorizationCodes,
  authorizationRequests,
  oauthClients,
  tenants,
  users,
  decideAuthorization,
  getAuthorizationConsent,
} from '@oauth-mcp-gateway/db';
import app from '../../src/index';
import { generatePKCE } from '../../src/services/oauth/pkce';
import { createTenant } from '../helpers/db';
import { makeTestEnv } from '../helpers/env';
import { form, registerTestClient, signedInAccount } from '../helpers/oauth';

const environment = makeTestEnv();
const database = environment.DB;

async function authorizationParameters(registration: Record<string, unknown> = {}) {
  const client = await registerTestClient(environment, registration);
  const challenge = await generatePKCE();
  return {
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: client.redirect_uri,
    scope: 'mcp:tools:read',
    state: 'original-state',
    code_challenge: challenge.code_challenge,
    code_challenge_method: 'S256',
  };
}

function authorize(parameters: Record<string, string>) {
  return app.request(`/oauth/authorize?${new URLSearchParams(parameters)}`, {}, environment);
}

async function pendingRequest() {
  const parameters = await authorizationParameters({
    redirect_uris: ['https://client.example.com/callback?source=test'],
  });
  const response = await authorize(parameters);
  const location = new URL(response.headers.get('Location')!);
  expect(location.searchParams.has('code')).toBe(false);
  const requestId = location.searchParams.get('request');
  expect(requestId).toBeTruthy();
  return { requestId: requestId!, parameters };
}

async function expectLocalError(response: Response) {
  expect(response.status).toBe(400);
  expect(response.headers.has('Location')).toBe(false);
  expect(await database.select().from(authorizationCodes)).toEqual([]);
}

describe('Authorization before sign-in', () => {
  it.each(['GET', 'POST'])('starts %s authorization without issuing a code', async method => {
    const parameters = await authorizationParameters();
    const response =
      method === 'GET'
        ? await authorize(parameters)
        : await app.request('/oauth/authorize', form(parameters), environment);

    expect(await database.select().from(authorizationCodes)).toEqual([]);
    expect(response.status).toBe(method === 'GET' ? 302 : 303);
    const location = new URL(response.headers.get('Location')!);
    expect(location.origin + location.pathname).toBe('http://localhost:3000/oauth/consent');
    expect([...location.searchParams.keys()]).toEqual(['request']);
    expect(location.searchParams.get('request')).toBeTruthy();
  });

  it('never treats public POST parameters or session headers as approval', async () => {
    const parameters = await authorizationParameters();
    const response = await app.request(
      `/oauth/authorize?${new URLSearchParams(parameters)}`,
      {
        method: 'POST',
        headers: {
          'X-Session-ID': 'session',
          Cookie: 'session_id=session',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'decision=approve&user_id=member',
      },
      environment
    );
    await expectLocalError(response);
  });

  it.each([
    { client_id: 'unknown' },
    { redirect_uri: 'https://client.example.com/callback/' },
    { redirect_uri: 'https://client.example.com/callback?other=true' },
    { redirect_uri: 'https://unregistered.example.com/', response_type: 'token' },
    { redirect_uri: 'https://unregistered.example.com/', code_challenge: '' },
  ])('returns a local error for %j', async overrides => {
    await expectLocalError(await authorize({ ...(await authorizationParameters()), ...overrides }));
  });

  it('rejects duplicate redirect parameters before any redirect', async () => {
    const query = new URLSearchParams(await authorizationParameters());
    query.append('redirect_uri', 'https://unregistered.example.com/');
    await expectLocalError(await app.request(`/oauth/authorize?${query}`, {}, environment));
  });

  it.each(['inactive', 'suspended'] as const)('rejects a client that is %s', async status => {
    const parameters = await authorizationParameters();
    await database
      .update(oauthClients)
      .set({ status })
      .where(eq(oauthClients.clientId, parameters.client_id));
    await expectLocalError(await authorize(parameters));
  });

  it('rejects a registered client from another tenant', async () => {
    const parameters = await authorizationParameters();
    await createTenant('other');
    await expectLocalError(
      await app.request(
        `/oauth/authorize?${new URLSearchParams(parameters)}`,
        { headers: { 'X-Tenant-ID': 'default' } },
        makeTestEnv({ TENANT_ID: 'other' })
      )
    );
  });

  it('treats an empty client registration as granting no scopes', async () => {
    const response = await authorize(await authorizationParameters({ scope: undefined }));
    expect(new URL(response.headers.get('Location')!).searchParams.get('error')).toBe(
      'invalid_scope'
    );
    expect(await database.select().from(authorizationCodes)).toEqual([]);
  });

  it('only offers each requested permission once', async () => {
    const parameters = await authorizationParameters();
    const response = await authorize({ ...parameters, scope: 'mcp:tools:read mcp:tools:read' });
    const requestId = new URL(response.headers.get('Location')!).searchParams.get('request')!;
    const { sessionId } = await signedInAccount(environment);
    const consent = await getAuthorizationConsent(database, requestId, sessionId);
    expect(consent?.scope).toBe('mcp:tools:read');
  });

  it('rejects database control characters before attempting to store state', async () => {
    const response = await authorize({
      ...(await authorizationParameters()),
      state: 'invalid\0state',
    });
    await expectLocalError(response);
  });

  it.each([
    [{ scope: 'mcp:tools:read mcp:tools:write' }, 'invalid_scope'],
    [{ scope: 'mcp:tools:*' }, 'invalid_scope'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge_method: '' }, 'invalid_request'],
    [{ code_challenge: '' }, 'invalid_request'],
    [{ code_challenge: 'too-short' }, 'invalid_request'],
    [{ code_challenge: '+'.repeat(43) }, 'invalid_request'],
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ state: '' }, 'invalid_request'],
  ] as const)('does not authorize %j', async (overrides, error) => {
    const parameters = { ...(await authorizationParameters()), ...overrides };
    const response = await authorize(parameters);
    const location = new URL(response.headers.get('Location')!);
    expect(location.origin + location.pathname).toBe(parameters.redirect_uri);
    expect(location.searchParams.get('error')).toBe(error);
    expect(location.searchParams.get('state')).toBe(parameters.state || null);
    expect(location.searchParams.has('code')).toBe(false);
    expect(await database.select().from(authorizationCodes)).toEqual([]);
  });
});

describe('Authorization consent', () => {
  it('can display consent in a read-only transaction', async () => {
    const { requestId } = await pendingRequest();
    const { sessionId } = await signedInAccount(environment);
    const consent = await database.transaction(
      transaction => getAuthorizationConsent(transaction, requestId, sessionId),
      { accessMode: 'read only' }
    );
    expect(consent?.requestId).toBe(requestId);
  });

  it('cannot approve on signup alone even if the email matches a tenant user', async () => {
    const { requestId } = await pendingRequest();
    const { sessionId, email } = await signedInAccount(environment, null);
    await database.insert(users).values({ tenantId: 'default', email });
    expect(await getAuthorizationConsent(database, requestId, sessionId)).toBeNull();
    expect(await decideAuthorization(database, requestId, sessionId, 'approve')).toBeNull();
    expect(await database.select().from(authorizationCodes)).toEqual([]);
  });

  it.each(['inactive', 'suspended', 'pending_verification'] as const)(
    'rejects a %s membership',
    async status => {
      const { requestId } = await pendingRequest();
      const { sessionId } = await signedInAccount(environment, 'default', status);
      expect(await decideAuthorization(database, requestId, sessionId, 'approve')).toBeNull();
      expect(await database.select().from(authorizationCodes)).toEqual([]);
    }
  );

  it('rejects membership in another tenant', async () => {
    const { requestId } = await pendingRequest();
    await createTenant('other');
    const { sessionId } = await signedInAccount(environment, 'other');
    expect(await decideAuthorization(database, requestId, sessionId, 'approve')).toBeNull();
    expect(await database.select().from(authorizationCodes)).toEqual([]);
  });

  it.each(['session', 'request', 'user', 'client', 'tenant', 'redirect', 'scope'])(
    'rechecks the %s after the consent page opens',
    async change => {
      const { requestId } = await pendingRequest();
      const { sessionId } = await signedInAccount(environment);
      expect(await getAuthorizationConsent(database, requestId, sessionId)).toBeTruthy();
      const past = new Date(Date.now() - 1000);
      if (change === 'session')
        await database
          .update(authSchema.session)
          .set({ expiresAt: past })
          .where(eq(authSchema.session.id, sessionId));
      if (change === 'request')
        await database.update(authorizationRequests).set({ expiresAt: past });
      if (change === 'user') await database.update(users).set({ status: 'inactive' });
      if (change === 'client') await database.update(oauthClients).set({ status: 'inactive' });
      if (change === 'tenant') await database.update(tenants).set({ status: 'suspended' });
      if (change === 'redirect') await database.update(oauthClients).set({ redirectUris: [] });
      if (change === 'scope') await database.update(oauthClients).set({ scope: null });
      expect(await decideAuthorization(database, requestId, sessionId, 'approve')).toBeNull();
      expect(await database.select().from(authorizationCodes)).toEqual([]);
    }
  );

  it('consumes a denial without issuing a code', async () => {
    const { requestId, parameters } = await pendingRequest();
    const { sessionId } = await signedInAccount(environment);
    const callback = await decideAuthorization(database, requestId, sessionId, 'deny');
    expect(callback?.searchParams.get('error')).toBe('access_denied');
    expect(callback?.searchParams.get('state')).toBe(parameters.state);
    expect(callback?.searchParams.has('code')).toBe(false);
    expect(await decideAuthorization(database, requestId, sessionId, 'approve')).toBeNull();
    expect(await database.select().from(authorizationCodes)).toEqual([]);
  });

  it('issues one code for the approved client, tenant member, callback, scope and challenge', async () => {
    const { requestId, parameters } = await pendingRequest();
    const { sessionId, userId } = await signedInAccount(environment);
    const consent = await getAuthorizationConsent(database, requestId, sessionId);
    expect(consent).toMatchObject({ clientId: parameters.client_id, scope: parameters.scope });
    expect(await database.select().from(authorizationCodes)).toEqual([]);

    const outcomes = await Promise.all(
      [1, 2].map(() => decideAuthorization(database, requestId, sessionId, 'approve'))
    );
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    const callback = outcomes.find(Boolean)!;
    expect(callback.origin + callback.pathname).toBe('https://client.example.com/callback');
    expect(callback.searchParams.get('source')).toBe('test');
    expect(callback.searchParams.get('state')).toBe(parameters.state);
    expect(callback.searchParams.get('code')).toMatch(/^auth_[a-z0-9]+$/);
    expect(await database.select().from(authorizationCodes)).toMatchObject([
      {
        code: callback.searchParams.get('code'),
        userId,
        tenantId: 'default',
        clientId: parameters.client_id,
        redirectUri: parameters.redirect_uri,
        scope: parameters.scope,
        codeChallenge: parameters.code_challenge,
        codeChallengeMethod: 'S256',
      },
    ]);
  });
});
