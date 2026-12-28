'use server';

import { gateway } from '@/lib/gateway';

export async function rotateApiKey() {
  return gateway.rotateApiKeys('default');
}
