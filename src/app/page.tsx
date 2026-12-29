import Link from 'next/link';
import { LinkButton, Logo } from '@/components/ui';
import { pageSession } from '@/server/auth/page';

const EXAMPLE = [
  { bay: 'trigger', kind: 'Webhook', label: 'New lead', result: 'Received', time: '0.0 s' },
  { bay: 'logic', kind: 'If / else', label: 'More than 50 people?', result: 'True', time: '0.1 s' },
  {
    bay: 'action',
    kind: 'HTTP request',
    label: 'Look up company',
    result: 'Third attempt worked',
    time: '14.2 s',
  },
  {
    bay: 'action',
    kind: 'Create or update task',
    label: 'Create follow-up task',
    result: 'Created',
    time: '14.3 s',
  },
];

export default async function Landing() {
  const session = await pageSession();
  return (
    <div className="mx-auto flex min-h-dvh max-w-6xl flex-col px-5 sm:px-8">
      <header className="flex items-center justify-between py-5">
        <Logo />
        <nav className="flex items-center gap-2" aria-label="Account">
          {session ? (
            <LinkButton href="/w" variant="primary">
              Open workspace
            </LinkButton>
          ) : (
            <>
              <LinkButton href="/login" variant="quiet">
                Sign in
              </LinkButton>
              <LinkButton href="/register" variant="primary" className="hidden sm:inline-flex">
                Create account
              </LinkButton>
            </>
          )}
        </nav>
      </header>
      <main className="flex-1">
        <section className="grid items-center gap-x-14 gap-y-10 py-12 lg:grid-cols-[1fr_1.05fr] lg:py-20">
          <div>
            <h1 className="text-4xl sm:text-5xl">Automations you can follow, step by step</h1>
            <p className="mt-5 max-w-[52ch] text-lg text-muted">
              Draw a workflow on a canvas and let it run on a schedule, by webhook or by hand. Every run keeps
              a record of what each step received, returned and decided.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-4">
              <LinkButton href={session ? '/w' : '/register'} variant="primary">
                {session ? 'Open workspace' : 'Create account'}
              </LinkButton>
              <a href="#how" className="font-medium text-accent underline underline-offset-4">
                How it works
              </a>
            </div>
          </div>
          <figure>
            <ol className="flex flex-col gap-1.5">
              {EXAMPLE.map((step, i) => (
                <li
                  key={step.label}
                  className="strip sm:ml-(--indent)"
                  style={{ '--indent': `${i * 1.5}rem` } as React.CSSProperties}
                >
                  <span className="bay" data-bay={step.bay} />
                  <span className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-4 py-3">
                    <span className="text-xs text-muted">{step.kind}</span>
                    <span className="text-right font-mono text-xs text-muted">{step.time}</span>
                    <span className="font-semibold">{step.label}</span>
                    <span className="text-right text-sm text-muted">{step.result}</span>
                  </span>
                </li>
              ))}
            </ol>
            <figcaption className="mt-3 text-sm text-muted">Illustration of a run, not live data.</figcaption>
          </figure>
        </section>

        <section id="how" className="border-t border-line py-14">
          <h2 className="max-w-xl text-2xl">A trigger, some steps, and a clear record</h2>
          <dl className="mt-8 grid gap-x-12 gap-y-8 sm:grid-cols-2">
            {[
              [
                'Build it visually',
                'Connect HTTP requests, emails, tasks, notifications and AI prompts. Split the path with if/else, filter lists, and pass data from one step to the next. Mistakes are pointed out before you run anything.',
              ],
              [
                'Trust the result',
                'A step only counts as successful when the other system confirms it. Temporary problems are retried with growing pauses, and runs pick up where they stopped after a restart.',
              ],
              [
                'Keep credentials private',
                'Keys are encrypted, never shown again, and only sent to the hosts you allow. Requests to internal networks are blocked, and secrets are removed from run records.',
              ],
              [
                'Ask for a first draft',
                'Describe a workflow and an AI provider of your choice proposes one. You review every setting and approve it yourself. Without an AI key, everything else works the same.',
              ],
            ].map(([title, text]) => (
              <div key={title}>
                <dt className="text-lg font-semibold">{title}</dt>
                <dd className="mt-1.5 max-w-[60ch] text-muted">{text}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>
      <footer className="flex flex-wrap justify-between gap-3 border-t border-line py-6 text-sm text-muted">
        <span>WorkflowPilot AI is open source under the MIT licence.</span>
        <Link href="https://github.com/OlehDatsyk/workflowpilot-ai" className="underline underline-offset-2">
          Source code
        </Link>
      </footer>
    </div>
  );
}
