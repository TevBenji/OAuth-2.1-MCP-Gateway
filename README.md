# OAuth 2.1 MCP Gateway

![CI](https://github.com/TevBenji/OAuth-2.1-MCP-Gateway/actions/workflows/ci.yml/badge.svg) ![license](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square) ![oauth](https://img.shields.io/badge/OAuth_2.1-PKCE_required-f97316?style=flat-square) ![mcp](https://img.shields.io/badge/MCP-gateway-8b5cf6?style=flat-square) ![pg](https://img.shields.io/badge/PostgreSQL-self--hosted-4169E1?style=flat-square&logo=postgresql&logoColor=white)

A self-hosted OAuth 2.1 authorization server and reverse proxy for
[Model Context Protocol](https://modelcontextprotocol.io) servers. Put it in
front of your MCP servers and replace static API keys with PKCE-mandatory
OAuth flows, audience-scoped JWTs, and per-tenant access control.

Built entirely on free, open-source software: Node.js, [Hono](https://hono.dev),
PostgreSQL, [Drizzle ORM](https://orm.drizzle.team), Next.js, and
[better-auth](https://better-auth.com). No vendor lock-in — it runs anywhere a
container and a Postgres database run.

## Features

- **OAuth authorization** requires S256 PKCE, sign-in and explicit consent from
  an active tenant member. Clients can request only registered scopes. Refresh
  token issuance and rotation require the `refresh_token` grant.
- **MCP reverse proxy** — routes `/mcp/:serverId/*` to registered upstream
  MCP servers behind Bearer-JWT auth and scope checks
- **Multi-tenant** — tenant memberships, OAuth clients, MCP servers, and API keys
- **Audit logging** — structured, compliance-taggable audit trail with
  retention policies
- **Admin dashboard** — Next.js UI for tenants, clients, MCP servers, audit
  logs, and analytics. Access requires an explicitly listed Better Auth user ID.
- **Rate limiting** and session management out of the box — in-memory
  counters per process by default, or Postgres-backed shared counters and IP
  blocks across replicas (`RATE_LIMIT_STORAGE=postgres`)

## Quickstart

```bash
git clone https://github.com/TevBenji/OAuth-2.1-MCP-Gateway.git
cd OAuth-2.1-MCP-Gateway
docker compose up -d
```

- Gateway: http://localhost:8787 (`/health`, discovery at
  `/.well-known/oauth-authorization-server`)
- Dashboard and consent page at http://localhost:3000

Sign up at http://localhost:3000/sign-up. This creates a login only. An operator
links the verified Better Auth account ID to `users.dashboard_user_id` on an
active member of the gateway's tenant. Dashboard administrators are assigned
separately through `DASHBOARD_ADMIN_USER_IDS`. See the
[account setup instructions](docs/quickstart.md#grant-access).

**Upgrading an existing installation?** [Review client scopes](docs/deployment.md#review-existing-client-scopes)
before rollout. Registrations with no scopes need an explicit grant before
they can request permissions.

Register a client with read scopes for the local example.

```bash
curl -X POST http://localhost:8787/oauth/register \
  -H "Content-Type: application/json" \
  -d '{"redirect_uris":["http://localhost:3000/"],"client_name":"my-client","token_endpoint_auth_method":"none","scope":"mcp:tools:read mcp:resources:read","grant_types":["authorization_code"]}'
```

Open the authorization request in a browser. After sign-in, review the client,
return address and permissions. **Approve** issues one code. **Deny** returns
`access_denied`. The [quickstart](docs/quickstart.md) includes the exchange
and a client configured for refresh tokens.

## Development

Requirements: Node.js 20+, pnpm, Docker (for Postgres).

```bash
docker compose up -d postgres
pnpm install
pnpm dev                     # gateway on :8787 (migrations run at boot)
pnpm --filter @oauth-mcp-gateway/dashboard dev   # dashboard on :3000
```

Load the settings in [.env.example](.env.example) into the environment for
each service. Run the two development servers in separate terminals. Set
`TEST_DATABASE_URL` to a disposable PostgreSQL database before running
`pnpm test`. The suite deletes tenant data.

## Repository layout

```
apps/gateway/          # The OAuth 2.1 gateway (Hono on Node.js)
apps/dashboard/        # Admin dashboard (Next.js + better-auth)
packages/db/           # Shared PostgreSQL schema + migrations (Drizzle)
packages/sdk-typescript/
packages/sdk-python/
docs/                  # API reference, architecture, deployment guides
```

## Deployment

**Docker (any host):** `docker compose up -d` — see
[docs/deployment.md](docs/deployment.md) for production notes (TLS, secrets,
backups).

**Railway:** create a project with a Postgres database and two services built
from `Dockerfile` (gateway) and `apps/dashboard/Dockerfile` (dashboard).
Step-by-step in [docs/deployment.md](docs/deployment.md).

## Configuration

| Variable | Service | Description |
|---|---|---|
| `DATABASE_URL` | both | PostgreSQL connection string |
| `JWT_SECRET` | gateway | JWT signing secret (≥ 32 chars in production) |
| `JWT_ISSUER` | gateway | Public base URL of the gateway |
| `CORS_ORIGINS` | gateway | Comma-separated allowed origins |
| `ADMIN_TOKEN` | gateway | Service token for `/admin/api/*` (required in production) |
| `BETTER_AUTH_URL` | both | The same public dashboard URL on both services. Use HTTPS in production. |
| `BETTER_AUTH_SECRET` | dashboard | Session signing secret |
| `GATEWAY_URL` / `GATEWAY_ADMIN_TOKEN` | dashboard | How the dashboard reaches the gateway |
| `DASHBOARD_ADMIN_USER_IDS` | dashboard | Comma-separated Better Auth user IDs with administrator access. Empty grants nobody access. |
| `DASHBOARD_ALLOW_SIGNUP` | dashboard | Allow new logins to be created. No permissions are granted on sign-up. |

Full list in [.env.example](.env.example).

## Contributing

Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
Security issues: see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
