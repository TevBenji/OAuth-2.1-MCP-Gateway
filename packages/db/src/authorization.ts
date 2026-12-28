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

type GrantType = 'authorization_code' | 'refresh_token';

export function isValidDashboardUrl(value: string, environment: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username || url.password) return false;
  return (
    url.protocol === 'https:' ||
    (environment === 'development' &&
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  );
}

export function isActiveGrant(
  client: Pick<typeof oauthClients.$inferSelect, 'grantTypes' | 'responseTypes'>,
  grantType: GrantType
) {
  return (
    client.grantTypes.includes(grantType) &&
    (grantType !== 'authorization_code' || client.responseTypes.includes('code'))
  );
}

export async function getAuthorizationClient(
  database: Pick<Db, 'select'>,
  tenantId: string,
  clientId: string,
  grantType: GrantType = 'authorization_code'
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
    );
  return client && isActiveGrant(client, grantType) ? client : null;
}

export function hasRegisteredScopes(registered: string | null, requested: string[]) {
  const allowed = new Set(registered?.split(' '));
  return requested.every(scope => scope !== '' && allowed.has(scope));
}

export async function getActiveGrantClient(
  database: Db,
  tenantId: string,
  grant: { clientId: string; userId: string; scopes: string[]; redirectUri?: string },
  grantType: GrantType
) {
  const client = await getAuthorizationClient(database, tenantId, grant.clientId, grantType);
  if (!client || !hasRegisteredScopes(client.scope, grant.scopes)) return null;
  if (grant.redirectUri !== undefined && !client.redirectUris.includes(grant.redirectUri)) {
    return null;
  }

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
  return member ? client : null;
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
    );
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
    // Serialize decisions on this request without locking the member or their session.
    const [pending] = await transaction
      .select({ requestId: authorizationRequests.requestId })
      .from(authorizationRequests)
      .where(eq(authorizationRequests.requestId, requestId))
      .for('update', { of: authorizationRequests });
    if (!pending) return null;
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
