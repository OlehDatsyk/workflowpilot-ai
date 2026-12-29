'use client';

import { useState } from 'react';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  Dialog,
  ErrorNote,
  Loaded,
  PageHeader,
  SelectField,
  TextField,
} from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { useWorkspace } from '@/components/workspace';
import { api, ApiFailure, errorText, useApi } from '@/lib/client';
import { formatAgo } from '@/lib/format';
import { INTEGRATION_META, INTEGRATION_TYPES, type IntegrationType } from '@/lib/integrations';

type Row = {
  id: string;
  type: IntegrationType;
  name: string;
  config: Record<string, unknown>;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
};

export default function Integrations() {
  const { path, can } = useWorkspace();
  const toast = useToast();
  const state = useApi<{ integrations: Row[] }>(`${path}/integrations`);
  const [editing, setEditing] = useState<{ type: IntegrationType; row?: Row } | null>(null);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  async function test(row: Row) {
    setTesting(row.id);
    try {
      const result = await api<{ ok: boolean; message: string }>(
        'POST',
        `${path}/integrations/${row.id}/test`,
      );
      toast(`${row.name}: ${result.message}`, !result.ok);
      state.reload();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setTesting(null);
    }
  }

  return (
    <>
      <PageHeader title="Integrations">
        Credentials are encrypted and never shown again after you save them.
      </PageHeader>
      <Loaded state={state}>
        {({ integrations }) => (
          <div className="flex flex-col gap-8">
            {integrations.length > 0 && (
              <section>
                <h2 className="mb-3 text-lg">Connected</h2>
                <ul className="flex flex-col gap-1.5">
                  {integrations.map((row) => (
                    <li key={row.id} className="panel flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
                      <div className="min-w-0 flex-1 basis-52">
                        <p className="truncate font-semibold">{row.name}</p>
                        <p className="truncate text-sm text-muted">
                          {INTEGRATION_META[row.type].name}
                          {[
                            row.config.from,
                            row.config.model,
                            (row.config.hosts as string[] | undefined)?.join(', '),
                          ]
                            .filter(Boolean)
                            .map((v) => ` · ${v}`)}
                        </p>
                      </div>
                      <p className="flex items-center gap-1.5 text-sm text-muted">
                        {row.lastTestAt ? (
                          <>
                            {row.lastTestOk ? (
                              <CircleCheck className="size-4 text-ok" aria-hidden />
                            ) : (
                              <TriangleAlert className="size-4 text-bad" aria-hidden />
                            )}
                            {row.lastTestOk ? 'Worked' : 'Did not work'} {formatAgo(row.lastTestAt)}
                          </>
                        ) : INTEGRATION_META[row.type].testable ? (
                          'Not tested yet'
                        ) : (
                          'Checked when used'
                        )}
                      </p>
                      {can('admin') && (
                        <div className="flex gap-1.5">
                          {INTEGRATION_META[row.type].testable && (
                            <Button small busy={testing === row.id} onClick={() => test(row)}>
                              Test
                            </Button>
                          )}
                          <Button small onClick={() => setEditing({ type: row.type, row })}>
                            Edit
                          </Button>
                          <Button small onClick={() => setDeleting(row)}>
                            Remove
                          </Button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {(['Email', 'HTTP', 'AI'] as const).map((category) => (
              <section key={category}>
                <h2 className="mb-3 text-lg">
                  {{ Email: 'Email', HTTP: 'APIs', AI: 'AI providers' }[category]}
                </h2>
                <ul className="panel divide-y divide-line">
                  {INTEGRATION_TYPES.filter((t) => INTEGRATION_META[t].category === category).map((type) => {
                    const meta = INTEGRATION_META[type];
                    return (
                      <li key={type} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
                        <div className="min-w-0 flex-1 basis-64">
                          <p className="font-semibold">{meta.name}</p>
                          <p className="text-sm text-muted">{meta.summary}</p>
                          <p className="text-sm text-muted">Needs: {meta.needs}</p>
                        </div>
                        {can('admin') && (
                          <Button onClick={() => setEditing({ type })}>Add {meta.name}</Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
            <p className="max-w-prose text-muted">
              Webhooks and plain HTTP requests need no integration. Add them as steps in a workflow.
              {!can('admin') && ' Only workspace admins can add or change integrations.'}
            </p>
          </div>
        )}
      </Loaded>
      {editing && (
        <IntegrationForm
          {...editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            state.reload();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Remove “${deleting.name}”?`}
          action="Remove integration"
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            try {
              await api('DELETE', `${path}/integrations/${deleting.id}`);
              toast('Integration removed.');
              state.reload();
            } catch (e) {
              toast(errorText(e), true);
            }
            setDeleting(null);
          }}
        >
          Its stored credential is deleted. The key itself stays valid until you revoke it with the provider.
        </ConfirmDialog>
      )}
    </>
  );
}

function IntegrationForm({
  type,
  row,
  onClose,
  onSaved,
}: {
  type: IntegrationType;
  row?: Row;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { path } = useWorkspace();
  const toast = useToast();
  const meta = INTEGRATION_META[type];
  const [name, setName] = useState(row?.name ?? meta.name);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      meta.fields.map((f) => {
        const value = row?.config[f.name];
        return [
          f.name,
          Array.isArray(value) ? value.join(', ') : String(value ?? f.options?.[0]?.value ?? ''),
        ];
      }),
    ),
  );
  const [failure, setFailure] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    const read = (secret: boolean) =>
      Object.fromEntries(
        meta.fields
          .filter((f) => !!f.secret === secret)
          .map((f) => [
            f.name,
            f.kind === 'list'
              ? values[f.name]!.split(/[,\s]+/).filter(Boolean)
              : f.when && values[f.when.field] !== f.when.equals
                ? ''
                : values[f.name],
          ]),
      );
    const secret = read(true);
    const hasSecret = Object.values(secret).some(Boolean);
    try {
      if (row)
        await api('PATCH', `${path}/integrations/${row.id}`, {
          name,
          config: read(false),
          ...(hasSecret ? { secret } : {}),
        });
      else await api('POST', `${path}/integrations`, { type, name, config: read(false), secret });
      toast(row ? 'Changes saved.' : `${name} added.`);
      onSaved();
    } catch (e) {
      setFailure({ message: errorText(e), fields: e instanceof ApiFailure ? e.fields : {} });
      setBusy(false);
    }
  }

  return (
    <Dialog title={row ? `Edit ${row.name}` : `Add ${meta.name}`} onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-4" autoComplete="off">
        {failure && !Object.keys(failure.fields).length && <ErrorNote>{failure.message}</ErrorNote>}
        <TextField
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={failure?.fields.name}
          hint="How it appears in workflows."
        />
        {meta.fields
          .filter((f) => !f.when || values[f.when.field] === f.when.equals)
          .map((f) => {
            const shared = {
              label: f.label,
              value: values[f.name],
              error: failure?.fields[f.name],
              onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
                setValues((v) => ({ ...v, [f.name]: e.target.value })),
            };
            return f.options ? (
              <SelectField key={f.name} {...shared} options={f.options} />
            ) : (
              <TextField
                key={f.name}
                {...shared}
                type={f.secret ? 'password' : f.kind === 'number' ? 'number' : 'text'}
                autoComplete={f.secret ? 'new-password' : 'off'}
                placeholder={f.placeholder}
                optional={f.optional}
                hint={f.secret && row ? 'Leave empty to keep the stored one.' : f.hint}
              />
            );
          })}
        <Button type="submit" variant="primary" busy={busy} className="self-end">
          {row ? 'Save changes' : `Add ${meta.name}`}
        </Button>
      </form>
    </Dialog>
  );
}
