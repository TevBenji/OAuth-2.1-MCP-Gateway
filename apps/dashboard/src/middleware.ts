import { NextRequest, NextResponse } from 'next/server';
import { auth, dashboardUrl, isDashboardAdministrator } from '@/lib/auth';

export async function middleware(request: NextRequest) {
  if (request.nextUrl.pathname === '/oauth/consent') {
    if (request.method === 'POST' && request.headers.get('origin') !== new URL(dashboardUrl).origin) {
      return new NextResponse('Invalid request origin', { status: 403 });
    }
    return NextResponse.next();
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || !isDashboardAdministrator(session.user.id)) {
    const signIn = new URL('/sign-in', dashboardUrl);
    if (session) signIn.searchParams.set('access', 'denied');
    else signIn.searchParams.set('redirect', request.nextUrl.pathname);
    return NextResponse.redirect(signIn);
  }
  return NextResponse.next();
}

export const config = {
  runtime: 'nodejs',
  matcher: ['/dashboard/:path*', '/onboarding/:path*', '/oauth/consent'],
};
