import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/auth-form';
import { pageSession } from '@/server/auth/page';
import { env } from '@/server/env';

export const metadata: Metadata = { title: 'Create account' };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  if (await pageSession()) redirect('/w');
  return (
    <AuthForm
      mode="register"
      next={typeof next === 'string' ? next : undefined}
      open={env().allowRegistration}
      demo={env().demo}
    />
  );
}
