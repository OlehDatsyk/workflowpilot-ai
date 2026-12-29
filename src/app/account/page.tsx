import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AccountSettings } from '@/components/account';
import { pageSession } from '@/server/auth/page';

export const metadata: Metadata = { title: 'Account' };

export default async function Account() {
  const session = await pageSession();
  if (!session) redirect('/login?next=/account');
  return <AccountSettings {...session} />;
}
