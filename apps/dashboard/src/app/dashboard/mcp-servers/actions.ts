'use server';

import { gateway } from '@/lib/gateway';

export async function registerServer(body: {
  name: string;
  endpoint_url: string;
  resource_identifier: string;
  required_scopes: string[];
}) {
  return gateway.servers.create('default', body);
}

export async function deleteServer(serverId: string) {
  return gateway.servers.remove('default', serverId);
}
