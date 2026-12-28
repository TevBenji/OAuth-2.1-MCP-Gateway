/**
 * Shared OAuth flow helpers: drive the real Hono app through client
 * registration, authorization, and token exchange.
 */
import { onTestFinished } from 'vitest';
import { eq } from 'drizzle-orm';
import app from '../../src/index';
import {
  authSchema,
  users,
  decideAuthorization,
  getAuthorizationConsent,
} from '@oauth-mcp-gateway/db';
import type { Bindings } from '../../src/types/bindings';
import { generateCodeVerifier, createS256CodeChallenge } from '../../src/services/oauth/pkce';

/** Build a form-encoded POST RequestInit. */
export const form = (params: Record<string, string>) => ({
  method: 'POST' as const,
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(params).toString(),
});

export interface RegisteredClient {
  client_id: string;
  client_secret?: string;
  redirect_uri: string;
}

/** Register an OAuth client through POST /oauth/register. */
export async function registerTestClient(
  env: Bindings,
  overrides: Record<string, unknown> = {}
): Promise<RegisteredClient> {
  const redirectUris = (overrides.redirect_uris as string[]) ?? [
    'https://client.example.com/callback',
  ];
  const res = await app.request(
    '/oauth/register',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test Client',
        redirect_uris: redirectUris,
        token_endpoint_auth_method: 'none',
        scope: 'mcp:tools:read mcp:resources:read',
        ...overrides,
      }),
    },
    env
  );
  if (res.status !== 201) {
    throw new Error(`Client registration failed (${res.status}): ${await res.text()}`);
  }
  const body = (await res.json()) as { client_id: string; client_secret?: string };
  return {
    client_id: body.client_id,
    client_secret: body.client_secret,
    redirect_uri: redirectUris[0]!,
  };
}

/** Seed a Better Auth session. Only explicit tenant links confer membership. */
export async function signedInAccount(
  environment: Bindings,
  tenantId: string | null = 'default',
  status: typeof users.$inferInsert.status = 'active'
) {
  const accountId = crypto.randomUUID();
  const email = `${accountId}@example.com`;
  const sessionId = crypto.randomUUID();
  await environment.DB.insert(authSchema.user).values({ id: accountId, email, name: 'Test user' });
  onTestFinished(async () => {
    await environment.DB.delete(authSchema.user).where(eq(authSchema.user.id, accountId));
  });
  await environment.DB.insert(authSchema.session).values({
    id: sessionId,
    userId: accountId,
    token: crypto.randomUUID(),
    expiresAt: new Date(Date.now() + 60_000),
  });
  const userId = crypto.randomUUID();
  if (tenantId) {
    await environment.DB.insert(users).values({
      userId,
      tenantId,
      email,
      dashboardUserId: accountId,
      status,
    });
  }
  return { sessionId, userId, email };
}

/** Follow the pending request through the same database checks as the consent page. */
export async function getAuthorizationCode(
  env: Bindings,
  params: {
    client_id: string;
    redirect_uri: string;
    code_challenge: string;
    scope?: string;
    state?: string;
  }
): Promise<string> {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.client_id,
    redirect_uri: params.redirect_uri,
    scope: params.scope ?? 'mcp:tools:read mcp:resources:read',
    state: params.state ?? 'test-state',
    code_challenge: params.code_challenge,
    code_challenge_method: 'S256',
  });
  const res = await app.request(`/oauth/authorize?${query.toString()}`, {}, env);
  if (res.status !== 302) {
    throw new Error(`Authorization failed (${res.status}): ${await res.text()}`);
  }
  const location = new URL(res.headers.get('Location')!);
  const requestId = location.searchParams.get('request');
  if (!requestId || location.searchParams.has('code')) throw new Error('Expected pending consent');
  const { sessionId } = await signedInAccount(env, env.TENANT_ID);
  const consent = await getAuthorizationConsent(env.DB, requestId, sessionId);
  if (!consent) throw new Error('Cannot review request');
  const callback = await decideAuthorization(env.DB, requestId, sessionId, 'approve');
  const code = callback?.searchParams.get('code');
  if (!code) throw new Error('Cannot approve request');
  return code;
}

export interface TokenSet {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
}

/** Full authorization-code + PKCE flow; returns the issued tokens. */
export async function completeOAuthFlow(
  env: Bindings,
  options: { scope?: string; grantTypes?: string[] } = {}
): Promise<TokenSet & { client: RegisteredClient }> {
  const client = await registerTestClient(env, { grant_types: options.grantTypes });
  const verifier = generateCodeVerifier();
  const challenge = await createS256CodeChallenge(verifier);
  const code = await getAuthorizationCode(env, {
    client_id: client.client_id,
    redirect_uri: client.redirect_uri,
    code_challenge: challenge,
    scope: options.scope,
  });
  const res = await app.request(
    '/oauth/token',
    form({
      grant_type: 'authorization_code',
      code,
      redirect_uri: client.redirect_uri,
      client_id: client.client_id,
      code_verifier: verifier,
    }),
    env
  );
  if (res.status !== 200) {
    throw new Error(`Token exchange failed (${res.status}): ${await res.text()}`);
  }
  const tokens = (await res.json()) as TokenSet;
  return { ...tokens, client };
}
