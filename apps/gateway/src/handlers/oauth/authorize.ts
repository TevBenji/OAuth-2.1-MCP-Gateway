import type { Context } from 'hono';
import {
  authorizationRequests,
  getAuthorizationClient,
  hasRegisteredScopes,
} from '@oauth-mcp-gateway/db';
import type { Bindings } from '../../types/bindings';
import { AuthorizeRequestSchema } from '../../types/oauth';
import {
  createInvalidRequestError,
  createInvalidScopeError,
  createUnsupportedResponseTypeError,
  type OAuthError,
} from '../../utils/enhanced-errors';
import { isValidRedirectUri, isValidScopeString } from './register';

/** Start consent. Only the dashboard can verify a Better Auth session and finish it. */
export async function handleAuthorization(c: Context<{ Bindings: Bindings }>) {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  const invalidRequest = (message: string) =>
    c.json(createInvalidRequestError(message).toOAuthResponse(), 400);

  let parameters = new URL(c.req.url).searchParams;
  if (c.req.method === 'POST') {
    const contentType = c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase();
    if (parameters.size || contentType !== 'application/x-www-form-urlencoded') {
      return invalidRequest('Submit authorization parameters in a single form body');
    }
    parameters = new URLSearchParams(await c.req.text());
  }
  if (new Set(parameters.keys()).size !== parameters.size) {
    return invalidRequest('Duplicate authorization parameters');
  }
  if (Array.from(parameters.values()).some(value => value.includes('\0'))) {
    return invalidRequest('Invalid authorization parameters');
  }

  const request = Object.fromEntries(parameters);
  const tenantId = c.env.TENANT_ID || 'default';
  const { client_id: clientId, redirect_uri: redirectUri, state } = request;
  if (!clientId || !redirectUri || !isValidRedirectUri(redirectUri)) {
    return invalidRequest('Invalid client or redirect URI');
  }

  // No error path may redirect until the exact client and callback are trusted.
  const client = await getAuthorizationClient(c.env.DB, tenantId, clientId);
  if (!client?.redirectUris.includes(redirectUri)) {
    return invalidRequest('Invalid client or redirect URI');
  }

  const callback = new URL(redirectUri);
  function redirectError(error: OAuthError) {
    for (const [name, value] of Object.entries(error.toOAuthResponse())) {
      callback.searchParams.set(name, value);
    }
    return c.redirect(callback.toString(), 302);
  }

  if (request.response_type && request.response_type !== 'code') {
    return redirectError(createUnsupportedResponseTypeError(request.response_type, state));
  }
  const parsed = AuthorizeRequestSchema.safeParse(request);
  if (!parsed.success) {
    return redirectError(
      createInvalidRequestError(`Missing or invalid ${parsed.error.issues[0]?.path[0]}`, state)
    );
  }
  const { scope = '', code_challenge: codeChallenge } = parsed.data;
  const scopes = scope ? [...new Set(scope.split(' '))] : [];
  if ((scope && !isValidScopeString(scope)) || !hasRegisteredScopes(client.scope, scopes)) {
    return redirectError(createInvalidScopeError(scope, state));
  }

  const requestId = crypto.randomUUID();
  await c.env.DB.insert(authorizationRequests).values({
    requestId,
    clientId,
    tenantId,
    redirectUri,
    scope: scopes.join(' '),
    state: parsed.data.state,
    codeChallenge,
    expiresAt: new Date(Date.now() + 10 * 60_000),
  });

  const consent = new URL('/oauth/consent', c.env.BETTER_AUTH_URL);
  consent.searchParams.set('request', requestId);
  return c.redirect(consent.toString(), c.req.method === 'POST' ? 303 : 302);
}
