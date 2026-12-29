'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ProposalPreview, type Proposal } from '@/components/proposal';
import { Button, ErrorNote, Field, LinkButton, Loaded, PageHeader } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';
import { api, errorText, useApi } from '@/lib/client';

export default function Assistant() {
  const { path, base, can } = useWorkspace();
  const router = useRouter();
  const state = useApi<{ configured: boolean; provider: string | null; model: string | null }>(`${path}/ai`);
  const [description, setDescription] = useState('');
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  async function generate(event: React.FormEvent) {
    event.preventDefault();
    setBusy('generate');
    setError('');
    setProposal(null);
    try {
      setProposal(
        (await api<{ proposal: Proposal }>('POST', `${path}/ai/generate`, { description })).proposal,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  }
  async function approve() {
    if (!proposal) return;
    setBusy('save');
    try {
      const { name, description: about, definition } = proposal;
      const { id } = await api<{ id: string }>('POST', `${path}/workflows`, {
        name,
        description: about,
        definition,
        source: 'assistant',
      });
      router.push(`${base}/workflows/${id}`);
    } catch (e) {
      setError(errorText(e));
      setBusy('');
    }
  }

  return (
    <>
      <PageHeader title="Assistant">
        Describe what should happen. You review the proposal before anything is saved, and new workflows start
        turned off.
      </PageHeader>
      <Loaded state={state} rows={2}>
        {({ configured, provider, model }) =>
          !can('editor') ? (
            <p className="text-muted">You need the editor role to create workflows.</p>
          ) : !configured ? (
            <div className="panel max-w-prose p-6">
              <h2 className="text-lg">No AI provider is set up</h2>
              <p className="mt-1 mb-4 text-muted">
                The assistant needs an API key from OpenAI, Anthropic or Google Gemini. Everything else in
                WorkflowPilot works without one.
                {!can('admin') && ' Ask a workspace admin to add it.'}
              </p>
              <LinkButton href={`${base}/integrations`} variant={can('admin') ? 'primary' : 'secondary'}>
                Open integrations
              </LinkButton>
            </div>
          ) : (
            <div className="flex flex-col gap-6">
              <form onSubmit={generate} className="flex max-w-3xl flex-col gap-3">
                <Field
                  label="What should the workflow do?"
                  hint={`Sent to ${provider} (${model}). Do not include passwords or keys.`}
                >
                  {(field) => (
                    <textarea
                      {...field}
                      className="control min-h-32"
                      maxLength={4000}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Every weekday at 9, fetch the open orders from our API. If there are more than 20, notify the team."
                    />
                  )}
                </Field>
                <Button
                  type="submit"
                  variant="primary"
                  busy={busy === 'generate'}
                  disabled={description.trim().length < 10}
                  className="self-start"
                >
                  {busy === 'generate' ? 'Designing, up to 2 minutes…' : 'Propose workflow'}
                </Button>
              </form>
              {error && <ErrorNote>{error}</ErrorNote>}
              {proposal && (
                <section className="panel p-5">
                  <ProposalPreview proposal={proposal} />
                  <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
                    <Button variant="primary" busy={busy === 'save'} onClick={approve}>
                      Approve and open in editor
                    </Button>
                    <Button onClick={() => setProposal(null)}>Discard</Button>
                  </div>
                </section>
              )}
            </div>
          )
        }
      </Loaded>
    </>
  );
}
