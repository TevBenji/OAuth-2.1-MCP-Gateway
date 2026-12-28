import { and, eq, gt, isNotNull } from 'drizzle-orm';
import { session } from './auth-schema.js';
import type { Db } from './index.js';
import {
  authorizationCodes,
  authorizationRequests,
  oauthClients,
  tenants,
  users,
} from './schema.js';

export async function getAuthorizationClient(
  database: Pick<Db, 'select'>,
  tenantId: string,
  clientId: string
) {
  const [client] = await database
    .select({
      clientName: oauthClients.clientName,
      tenantName: tenants.name,
      redirectUris: oauthClients.redirectUris,
      scope: oauthClients.scope,
      grantTypes: oauthClients.grantTypes,
      responseTypes: oauthClients.responseTypes,
    })
    .from(oauthClients)
    .innerJoin(tenants, eq(tenants.tenantId, oauthClients.tenantId))
    .where(
      and(
        eq(oauthClients.clientId, clientId),
        eq(oauthClients.tenantId, tenantId),
        eq(oauthClients.status, 'active'),
        eq(tenants.status, 'active')
      )
    )
    .for('share');
  if (
    !client?.grantTypes.includes('authorization_code') ||
    !client.responseTypes.includes('code')
  ) {
    return null;
  }
  return client;
}

export function hasRegisteredScopes(registered: string | null, requested: string[]) {
  const allowed = new Set(registered?.split(' '));
  return requested.every(scope => scope !== '' && allowed.has(scope));
}

export async function isActiveGrant(
  database: Db,
  tenantId: string,
  grant: { clientId: string; userId: string; scopes: string[]; redirectUri?: string }
) {
  const client = await getAuthorizationClient(database, tenantId, grant.clientId);
  if (!client || !hasRegisteredScopes(client.scope, grant.scopes)) return false;
  if (grant.redirectUri !== undefined && !client.redirectUris.includes(grant.redirectUri))
    return false;

  const [member] = await database
    .select({ userId: users.userId })
    .from(users)
    .where(
      and(
        eq(users.userId, grant.userId),
        eq(users.tenantId, tenantId),
        eq(users.status, 'active'),
        isNotNull(users.dashboardUserId)
      )
    );
  return Boolean(member);
}

/** The session identifier comes from Better Auth on the server, never the browser form. */
export async function getAuthorizationConsent(
  database: Pick<Db, 'select'>,
  requestId: string,
  sessionId: string
) {
  const [pending] = await database
    .select({ request: authorizationRequests, userId: users.userId })
    .from(authorizationRequests)
    .innerJoin(users, eq(users.tenantId, authorizationRequests.tenantId))
    .innerJoin(session, eq(session.userId, users.dashboardUserId))
    .where(
      and(
        eq(authorizationRequests.requestId, requestId),
        gt(authorizationRequests.expiresAt, new Date()),
        eq(session.id, sessionId),
        gt(session.expiresAt, new Date()),
        eq(users.status, 'active')
      )
    )
    .for('update');
  if (!pending) return null;

  const { request, userId } = pending;
  const client = await getAuthorizationClient(database, request.tenantId, request.clientId);
  if (
    !client?.redirectUris.includes(request.redirectUri) ||
    !hasRegisteredScopes(client.scope, request.scope ? request.scope.split(' ') : [])
  )
    return null;
  return { ...request, userId, clientName: client.clientName, tenantName: client.tenantName };
}

export async function decideAuthorization(
  database: Db,
  requestId: string,
  sessionId: string,
  decision: 'approve' | 'deny'
) {
  return database.transaction(async transaction => {
    // Lock the request until deletion and code issuance commit together.
    const consent = await getAuthorizationConsent(transaction, requestId, sessionId);
    if (!consent) return null;
    await transaction
      .delete(authorizationRequests)
      .where(eq(authorizationRequests.requestId, requestId));

    const callback = new URL(consent.redirectUri);
    callback.searchParams.set('state', consent.state);
    if (decision === 'approve') {
      const code = `auth_${crypto.randomUUID().replaceAll('-', '')}`;
      const { clientId, userId, tenantId, redirectUri, scope, codeChallenge } = consent;
      await transaction.insert(authorizationCodes).values({
        code,
        clientId,
        userId,
        tenantId,
        redirectUri,
        scope,
        codeChallenge,
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      callback.searchParams.set('code', code);
    } else {
      callback.searchParams.set('error', 'access_denied');
    }
    return callback;
  });
}
