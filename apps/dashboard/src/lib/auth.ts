/**
 * better-auth server configuration.
 *
 * A Better Auth account authenticates a person. Tenant membership and
 * dashboard administration are separate, explicitly assigned permissions.
 */
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { headers } from 'next/headers';
import { createDb, authSchema, isValidDashboardUrl } from '@oauth-mcp-gateway/db';

// Local Compose runs the optimized Next.js build with ENVIRONMENT=development.
const environment =
  process.env.ENVIRONMENT || (process.env.NODE_ENV === 'production' ? 'production' : 'development');
export const dashboardUrl = process.env.BETTER_AUTH_URL?.trim() || 'http://localhost:3000';
if (!isValidDashboardUrl(dashboardUrl, environment)) {
  throw new Error('BETTER_AUTH_URL must use HTTPS without credentials outside local development');
}

export const { db } = createDb(process.env.DATABASE_URL ?? '');
export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: 'pg', schema: authSchema }),
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: dashboardUrl,
  emailAndPassword: {
    enabled: true,
    disableSignUp: process.env.DASHBOARD_ALLOW_SIGNUP !== 'true',
  },
  plugins: [nextCookies()],
});

/** Server-side session lookup; returns null when not signed in. */
export async function getSession() {
  return auth.api.getSession({ headers: await headers() });
}

export function isDashboardAdministrator(userId: string) {
  return Boolean(
    userId && process.env.DASHBOARD_ADMIN_USER_IDS?.split(',').some(id => id.trim() === userId)
  );
}
