'use server';

import { gateway, type ClientRegistration } from '@/lib/gateway';

export async function createTenant(body: { name: string; domain: string; description?: string }) {
  return gateway.tenants.create(body);
}

export async function updateTenant(
  tenantId: string,
  body: {
    name?: string;
    description?: string;
    limits?: {
      max_users?: number;
      max_mcp_servers?: number;
      max_oauth_clients?: number;
      max_requests_per_minute?: number;
    };
    settings?: {
      enable_audit_logging?: boolean;
      enable_session_management?: boolean;
      enable_rate_limiting?: boolean;
      allow_custom_scopes?: boolean;
      require_mfa?: boolean;
    };
  }
) {
  return gateway.tenants.update(tenantId, body);
}

export async function deleteTenant(tenantId: string) {
  return gateway.tenants.remove(tenantId);
}

export async function createClient(
  tenantId: string,
  body: {
    client_name: string;
    redirect_uris: string[];
    scope?: string;
    token_endpoint_auth_method: string;
  }
): Promise<ClientRegistration> {
  return gateway.clients.create(tenantId, body);
}

export async function deleteClient(tenantId: string, clientId: string) {
  return gateway.clients.remove(tenantId, clientId);
}
