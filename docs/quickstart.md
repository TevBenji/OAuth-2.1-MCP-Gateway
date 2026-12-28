# Quickstart guide

Run both services locally with Docker Compose. The examples use Bash, curl,
OpenSSL, and a browser. Use a local test account and a fresh database.

## Start the stack

```bash
git clone https://github.com/TevBenji/OAuth-2.1-MCP-Gateway.git
cd OAuth-2.1-MCP-Gateway
docker compose up -d
curl -fsS http://localhost:8787/health
curl -fsS http://localhost:8787/.well-known/oauth-authorization-server
```

Compose sets `BETTER_AUTH_URL=http://localhost:3000` on **both** the gateway
and dashboard. The browser visits that address for Better Auth sign-in and
consent. The gateway applies database migrations and creates the `default`
tenant at startup.

## Grant access

1. [Create a login](http://localhost:3000/sign-up). The confirmation page
   means the account exists. It has no tenant or administrator permissions yet.
2. As the operator, open the local database.

   ```bash
   docker compose exec postgres psql -U gateway -d gateway
   ```

3. Look up the account you just created, replacing the example email. Verify
   the account with its owner before granting access. Email alone is
   insufficient proof of identity.

   ```sql
   SELECT id, name, email FROM "user" WHERE email = 'member@example.com';
   ```

4. For a **new** member, replace `VERIFIED_ACCOUNT_ID` with that ID. Check
   that the statement returns exactly one row. For an existing tenant user,
   use the [linking instructions](deployment.md#assign-access) instead.

   ```sql
   INSERT INTO users (user_id, tenant_id, dashboard_user_id, email, name, status)
   SELECT gen_random_uuid()::text, 'default', id, email, name, 'active'
   FROM "user"
   WHERE id = 'VERIFIED_ACCOUNT_ID'
   RETURNING user_id, tenant_id, dashboard_user_id, status;
   ```

   Exit psql with `\q`. The gateway uses `users.dashboard_user_id` to match
   the signed-in account. Both the tenant and its member must be active.

5. **Optional administrator access.** For the local dashboard, put only
   trusted administrator IDs in `DASHBOARD_ADMIN_USER_IDS`. Use IDs from
   `"user".id`. Recreate the dashboard and open [the dashboard](http://localhost:3000/dashboard).

   ```bash
   export DASHBOARD_ADMIN_USER_IDS='VERIFIED_ADMIN_ACCOUNT_ID'
   docker compose up -d --no-deps --force-recreate dashboard
   ```

   This list controls administration across the dashboard. An administrator
   still needs a tenant membership to approve a client.

## Register a client

This public client uses two read scopes and both supported grants. The
dashboard home page serves as a convenient return address for this local
exercise. A real application uses its own callback.

```bash
curl -fsS http://localhost:8787/oauth/register \
  -H 'Content-Type: application/json' \
  -d '{
    "client_name": "Quickstart Client",
    "redirect_uris": ["http://localhost:3000/"],
    "token_endpoint_auth_method": "none",
    "grant_types": ["authorization_code", "refresh_token"],
    "response_types": ["code"],
    "scope": "mcp:tools:read mcp:resources:read"
  }'
```

Copy the returned `client_id` into the prompt in the next step. For an
access token only, register with `"grant_types": ["authorization_code"]`.
Omitting scopes registers no permissions. If a client created earlier returns
`invalid_scope`, [review its registered scopes](deployment.md#review-existing-client-scopes)
before retrying.

## Sign in and approve

Run these commands in one terminal. Keep the verifier there. Open the printed
URL in your browser.

```bash
read -r -p 'Client ID: ' CLIENT_ID
CODE_VERIFIER=$(openssl rand -hex 32)
CODE_CHALLENGE=$(printf %s "$CODE_VERIFIER" | openssl dgst -binary -sha256 | openssl base64 -A | tr '/+' '_-' | tr -d '=')
STATE=$(openssl rand -hex 16)
printf 'Expected state: %s\n' "$STATE"
echo "http://localhost:8787/oauth/authorize?response_type=code&client_id=$CLIENT_ID&redirect_uri=http%3A%2F%2Flocalhost%3A3000%2F&scope=mcp%3Atools%3Aread%20mcp%3Aresources%3Aread&state=$STATE&code_challenge=$CODE_CHALLENGE&code_challenge_method=S256"
```

The gateway checks the active client, exact redirect URI (including the
trailing slash), scopes, state and S256 challenge. An unregistered callback
returns a local error without a redirect. A valid request opens the dashboard
with a pending request that expires in ten minutes.

Sign in with the linked account. Check the client, tenant, permissions and
return address. **Deny** returns `access_denied` without a code. **Approve**
returns you to the dashboard home page. Read `state` and `code` from the
address bar. Stop if the state differs from the expected value or if the
callback contains an error.

## Exchange the code

Use the code once, within five minutes, in the terminal holding the verifier.

```bash
read -r -p 'Authorization code: ' CODE
curl -fsS http://localhost:8787/oauth/token \
  --data-urlencode 'grant_type=authorization_code' \
  --data-urlencode "code=$CODE" \
  --data-urlencode 'redirect_uri=http://localhost:3000/' \
  --data-urlencode "client_id=$CLIENT_ID" \
  --data-urlencode "code_verifier=$CODE_VERIFIER"
```

The response includes a bearer access token, its lifetime in seconds, and
the approved scopes. Only clients with the `refresh_token` grant receive a
refresh token. To refresh, supply the most recent token. Each successful
refresh replaces it.

```bash
read -r -s -p 'Refresh token: ' REFRESH_TOKEN
curl -fsS http://localhost:8787/oauth/token \
  --data-urlencode 'grant_type=refresh_token' \
  --data-urlencode "refresh_token=$REFRESH_TOKEN" \
  --data-urlencode "client_id=$CLIENT_ID"
```

## Proxy an MCP request

Replace the placeholder endpoint with a reachable MCP server before sending
this registration. The service token below is the local Compose default.

```bash
curl -fsS http://localhost:8787/admin/api/tenants/default/servers \
  -H 'Authorization: Bearer dev-admin-token' \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "My MCP Server",
    "endpoint_url": "https://my-mcp-server.example.com",
    "resource_identifier": "https://my-mcp-server.example.com",
    "required_scopes": ["mcp:tools:read"]
  }'
```

Use the server ID from registration and your current access token.

```bash
read -r -p 'Server ID: ' SERVER_ID
read -r -s -p 'Access token: ' ACCESS_TOKEN
curl -fsS "http://localhost:8787/mcp/$SERVER_ID/" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

For production origins, administrator assignment, and upgrades, see the
[deployment guide](deployment.md).
