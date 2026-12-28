# Deployment Guide

Deploy the Node.js gateway and the Next.js dashboard against the same PostgreSQL database. The dashboard handles sign-in and consent, so it must be reachable from users' browsers even if they never administer the gateway.

## Components

| Service | Source | Port | Notes |
|-----------|--------|------|-------|
| gateway | `Dockerfile` (repo root) | 8787 | OAuth server + MCP proxy. Runs Drizzle migrations automatically at boot. |
| dashboard | `apps/dashboard/Dockerfile` | 3000 | Better Auth email/password login, consent and administrator UI. |
| postgres | `postgres:16-alpine` | 5432 | Single database shared by gateway and dashboard. |

## Docker Compose (self-host)

```bash
git clone https://github.com/TevBenji/OAuth-2.1-MCP-Gateway.git
cd OAuth-2.1-MCP-Gateway
docker compose up -d
```

- Gateway: http://localhost:8787 (`GET /health` to verify)
- Dashboard: http://localhost:3000

The bundled `docker-compose.yml` sets `ENVIRONMENT=development` on both services and uses local credentials. For production, override the service environment in Compose, set `ENVIRONMENT=production` on both, replace all secrets and database credentials, and set public HTTPS origins. Editing a shell variable alone does not replace a hardcoded Compose setting.

### Development without containers for the apps

```bash
docker compose up -d postgres
pnpm install
pnpm dev          # gateway on :8787 (tsx watch)
pnpm --filter @oauth-mcp-gateway/dashboard dev   # in a second terminal
```

Load the settings from [.env.example](../.env.example) into the services' environments. The gateway applies migrations from `packages/db/migrations` at startup. On upgrade, let migration `0004_authorization_requests` finish before sending browser traffic to the new dashboard. Existing accounts need explicit membership links and administrator assignments.

## Public URLs

Set `BETTER_AUTH_URL` to the **same dashboard URL on both services**, for example `https://dashboard.example.com`. The gateway uses it to start consent. The dashboard uses it for Better Auth and checks the origin of consent submissions. Preserve the public host and origin through the reverse proxy.

Local development accepts HTTP on loopback hosts and defaults to `http://localhost:3000` when the value is blank. Production and staging require an explicit HTTPS URL without embedded credentials. The dashboard uses `ENVIRONMENT` when set and otherwise follows Next.js production mode. Supply an HTTPS `BETTER_AUTH_URL` when running `pnpm build`. The Docker builder uses a placeholder, so set the real URL on the running service as well.

## Environment Variables

### Gateway

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `ENVIRONMENT` | No | `development` | Set to `production` on deployed services. |
| `PORT` | No | `8787` | HTTP listen port. |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string. |
| `JWT_SECRET` | Yes | — | Signing secret for access tokens. Use at least 32 characters in production. |
| `JWT_ISSUER` | Production | `http://localhost:8787` | Public gateway URL used for discovery and the token issuer. |
| `BETTER_AUTH_URL` | Staging and production | `http://localhost:3000` | Public dashboard URL used for sign-in and consent. |
| `CORS_ORIGINS` | No | `http://localhost:3000` | Comma-separated list of allowed origins. |
| `ADMIN_TOKEN` | Production | — | Service token for `/admin/api/*`. Production startup fails if it is missing. |
| `TENANT_ID` | No | `default` | Tenant used for single-tenant deployments. |

### Dashboard

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | Same PostgreSQL database as the gateway. |
| `ENVIRONMENT` | No | Set to `production` in production. The local Compose stack explicitly selects development. |
| `BETTER_AUTH_SECRET` | Yes | Secret for better-auth session signing. |
| `BETTER_AUTH_URL` | Staging and production | Same public dashboard URL as the gateway's `BETTER_AUTH_URL`. |
| `GATEWAY_URL` | Yes | URL the dashboard uses to reach the gateway (`http://gateway:8787` inside compose). |
| `GATEWAY_ADMIN_TOKEN` | Yes | Must match the gateway's `ADMIN_TOKEN`. |
| `DASHBOARD_ALLOW_SIGNUP` | No | Set to `true` to allow account creation. Sign-up grants no permissions. |
| `DASHBOARD_ADMIN_USER_IDS` | For administration | Comma-separated Better Auth account IDs. An empty list gives no one administrator access. |

## Assign access

Temporarily enable sign-up if needed. After the user creates an account, verify the person's identity and the Better Auth ID in `"user".id` before granting access. These two permissions are independent.

- **Dashboard administration** gives management access across tenants. Add trusted account IDs to `DASHBOARD_ADMIN_USER_IDS` and restart the dashboard with that environment. Remove an ID and restart to revoke administrator access.
- **Tenant membership** lets an active user review an authorization request for that tenant. Link `users.dashboard_user_id` to the verified Better Auth ID. A matching email address alone grants no access. The tenant, member, and OAuth client must all be active.

For a new member, follow the [quickstart](quickstart.md#grant-access). For an existing member, replace all three placeholders in the following SQL and confirm exactly one row is returned. The update leaves status unchanged and preserves existing links.

```sql
UPDATE users
SET dashboard_user_id = 'VERIFIED_ACCOUNT_ID'
WHERE tenant_id = 'TENANT_ID'
  AND user_id = 'TENANT_USER_ID'
  AND dashboard_user_id IS NULL
RETURNING user_id, tenant_id, dashboard_user_id, status;
```

Use the gateway's configured `TENANT_ID` and the tenant user's `users.user_id`. To stop new approvals and token exchanges for a member, deactivate the tenant user or remove the link. Existing access tokens can remain usable until expiry.

## Review existing client scopes

Before upgrading, check clients registered without a `scope` field, including
clients created with older quickstart examples. Migration `0004` preserves
their registrations. A client with no registered scopes receives
`invalid_scope` when it requests any permission, even if the user has an
active membership. Linking an account does not change client permissions.

In PostgreSQL, replace `TENANT_ID` with the gateway's configured tenant
(`default` in local Compose). Review each application's owner and callback
before granting it any scopes.

```sql
SELECT client_id, client_name, redirect_uris, status
FROM oauth_clients
WHERE tenant_id = 'TENANT_ID' AND (scope IS NULL OR btrim(scope) = '');
```

For each approved client, replace `VERIFIED_CLIENT_ID` and `TENANT_ID` below.
Set the space-separated list to the exact scopes you approved. This example
uses the two read scopes required by the `/mcp/:serverId/*` route.

```sql
UPDATE oauth_clients
SET scope = 'mcp:tools:read mcp:resources:read', updated_at = now()
WHERE tenant_id = 'TENANT_ID'
  AND client_id = 'VERIFIED_CLIENT_ID'
  AND status = 'active'
  AND (scope IS NULL OR btrim(scope) = '')
RETURNING client_id, tenant_id, scope;
```

Confirm that exactly one row was returned. If no row was updated, check the
tenant, client status and current registration before retrying. Start a new
authorization request with the approved scopes and complete browser consent.
Leave unapproved clients unchanged.

## Production Notes

- Generate a **separate secret** with `openssl rand -base64 48` for each of `JWT_SECRET`, `ADMIN_TOKEN`, and `BETTER_AUTH_SECRET`. Never reuse the Compose defaults.
- Terminate **TLS** with a reverse proxy such as Caddy or nginx.

  ```
  # Caddyfile
  gateway.example.com {
      reverse_proxy localhost:8787
  }
  dashboard.example.com {
      reverse_proxy localhost:3000
  }
  ```

  Set `JWT_ISSUER` to the public HTTPS URL and add the dashboard origin to `CORS_ORIGINS`.
- Schedule regular **PostgreSQL backups**.

  ```bash
  docker compose exec postgres pg_dump -U gateway gateway > backup-$(date +%F).sql
  ```

  Restore with `psql -U gateway gateway < backup.sql`.
- **Rate limiting** defaults to in-process counters. Set `RATE_LIMIT_STORAGE=postgres` to share them across replicas.
- Set `DASHBOARD_ALLOW_SIGNUP=false` when registration is closed.

## Railway (hosted)

1. **Create a project** at https://railway.app and connect the repository.
2. **Add PostgreSQL** via the Railway Postgres plugin. Note the generated `DATABASE_URL`.
3. **Create the gateway service** using the root `Dockerfile` and configure its environment.
   - `DATABASE_URL` — reference the Postgres plugin variable
   - `ENVIRONMENT=production`, `JWT_SECRET`, `JWT_ISSUER`, `ADMIN_TOKEN`, `CORS_ORIGINS`, `BETTER_AUTH_URL`
   - Expose port 8787.
4. **Create the dashboard service** using `apps/dashboard/Dockerfile` and configure its environment.
   - `ENVIRONMENT=production`, `DATABASE_URL` (same Postgres), `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GATEWAY_URL` (the gateway service's URL), `GATEWAY_ADMIN_TOKEN`, `DASHBOARD_ALLOW_SIGNUP`, `DASHBOARD_ADMIN_USER_IDS`
   - Expose port 3000.
5. **Attach domains** to both services (Railway-generated or custom). Update `JWT_ISSUER`, `BETTER_AUTH_URL`, and `CORS_ORIGINS` to the final URLs and redeploy.

Migrations run automatically when the gateway starts, so no separate migration step is needed on deploy.

## Verify

```bash
curl https://gateway.example.com/health
curl https://gateway.example.com/.well-known/oauth-authorization-server
```

Run the [browser consent flow](quickstart.md#sign-in-and-approve) with a registered callback and an active linked account. Verify that denial returns `access_denied` and approval returns a one-time code with the original state. Only clients registered for `refresh_token` should receive and rotate refresh tokens.
