import { LinkButton } from '@/components/ui';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-start justify-center gap-3 px-6">
      <h1 className="text-2xl">This page does not exist</h1>
      <p className="text-muted">
        The link may be old, or it may belong to a workspace you are not a member of.
      </p>
      <LinkButton href="/w" variant="primary">
        Go to your workspace
      </LinkButton>
    </main>
  );
}
