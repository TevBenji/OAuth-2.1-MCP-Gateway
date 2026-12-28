import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { decideAuthorization, getAuthorizationConsent } from '@oauth-mcp-gateway/db';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { dashboardUrl, db, getSession } from '@/lib/auth';

export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<{ request?: string | string[] }>;
}) {
  const { request } = await searchParams;
  const session = await getSession();
  if (!session && typeof request === 'string' && request) {
    redirect(`/sign-in?request=${encodeURIComponent(request)}`);
  }

  const sessionId = session?.session.id;
  const consent =
    sessionId && typeof request === 'string'
      ? await getAuthorizationConsent(db, request, sessionId)
      : null;

  // Next encrypts these captured identifiers. Only the decision comes from the form.
  async function decide(form: FormData) {
    'use server';
    const current = await getSession();
    const decision = form.get('decision');
    const origin = (await headers()).get('origin');
    if (
      origin !== new URL(dashboardUrl).origin ||
      typeof request !== 'string' ||
      !sessionId ||
      current?.session.id !== sessionId ||
      (decision !== 'approve' && decision !== 'deny')
    ) {
      redirect('/oauth/consent');
    }
    const callback = await decideAuthorization(db, request, sessionId, decision);
    redirect(callback?.toString() ?? '/oauth/consent');
  }

  return (
    <main className='flex min-h-screen items-center justify-center bg-wise-green-forest p-4'>
      <Card className='w-full max-w-lg break-words' padding='lg'>
        {consent ? (
          <>
            <CardHeader>
              <CardTitle>Review access</CardTitle>
              <CardDescription>
                Signed in as <strong>{session?.user.email}</strong> for {consent.tenantName}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <p className='font-semibold'>{consent.clientName || 'Application'}</p>
              <p className='break-all text-sm text-wise-gray-600'>{consent.clientId}</p>
              <h2 className='mb-2 mt-5 text-base font-semibold'>Requested permissions</h2>
              {consent.scope ? (
                <ul className='list-inside list-disc space-y-1'>
                  {consent.scope.split(' ').map(scope => (
                    <li key={scope}>
                      <code className='break-all text-sm'>{scope}</code>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No scopes requested.</p>
              )}
              <p className='mb-1 mt-5 font-semibold'>Return address</p>
              <p className='break-all text-sm text-wise-gray-600'>{consent.redirectUri}</p>
              <form action={decide} className='mt-7 flex gap-3'>
                <Button name='decision' value='deny' variant='outline' className='flex-1'>
                  Deny
                </Button>
                <Button name='decision' value='approve' className='flex-1'>
                  Approve
                </Button>
              </form>
            </CardContent>
          </>
        ) : (
          <CardHeader className='pb-0'>
            <CardTitle>Access unavailable</CardTitle>
            <CardDescription>
              This request has expired or your account does not have access. Start again from the
              application or ask your administrator to check your membership.
            </CardDescription>
          </CardHeader>
        )}
      </Card>
    </main>
  );
}
