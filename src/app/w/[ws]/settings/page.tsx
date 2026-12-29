'use client';

import { useState } from 'react';
import { Button, Dialog, ErrorNote, Loaded, PageHeader, SelectField, TextField } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { useWorkspace, type Role } from '@/components/workspace';
import { api, ApiFailure, errorText, useApi } from '@/lib/client';
import { formatDate } from '@/lib/format';

type Members = {
  members: { id: string; name: string; email: string; role: Role }[];
  invitations: { id: string; email: string; role: Role; expiresAt: string }[];
};
const ROLES: { value: Role; label: string }[] = [
  { value: 'viewer', label: 'Viewer: sees everything' },
  { value: 'editor', label: 'Editor: builds and runs workflows' },
  { value: 'admin', label: 'Admin: also integrations and members' },
  { value: 'owner', label: 'Owner: also owners and deletion' },
];

export default function WorkspaceSettings() {
  const { can } = useWorkspace();
  return (
    <>
      <PageHeader title="Workspace settings" />
      <div className="flex flex-col gap-10">
        {can('admin') && <Rename />}
        <MemberSection />
        {can('admin') && <AuditLog />}
        {can('owner') && <DeleteWorkspace />}
      </div>
    </>
  );
}

function Rename() {
  const { path, name } = useWorkspace();
  const [value, setValue] = useState(name);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex max-w-md flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        try {
          await api('PATCH', path, { name: value });
          window.location.reload();
        } catch (e) {
          setError(errorText(e));
          setBusy(false);
        }
      }}
    >
      <TextField
        label="Workspace name"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        error={error}
        maxLength={100}
      />
      <Button type="submit" busy={busy} disabled={value === name} className="self-start">
        Save name
      </Button>
    </form>
  );
}

function MemberSection() {
  const { path, user, can, role: mine } = useWorkspace();
  const toast = useToast();
  const state = useApi<Members>(`${path}/members`);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function act(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      toast(done);
      state.reload();
    } catch (e) {
      toast(errorText(e), true);
      state.reload();
    }
  }
  const roles = ROLES.filter((r) => r.value !== 'owner' || mine === 'owner');
  return (
    <section>
      <h2 className="mb-3 text-lg">Members</h2>
      <Loaded state={state} rows={2}>
        {({ members, invitations }) => (
          <ul className="panel divide-y divide-line">
            {members.map((m) => {
              const editable = can('admin') && (m.role !== 'owner' || mine === 'owner');
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-52">
                    <p className="font-medium">
                      {m.name}
                      {m.id === user.id && <span className="font-normal text-muted"> (you)</span>}
                    </p>
                    <p className="truncate text-sm text-muted">{m.email}</p>
                  </div>
                  <select
                    aria-label={`Role of ${m.name}`}
                    className="control w-auto max-w-full"
                    value={m.role}
                    disabled={!editable}
                    onChange={(e) =>
                      act(
                        () => api('PATCH', `${path}/members/${m.id}`, { role: e.target.value }),
                        'Role changed.',
                      )
                    }
                  >
                    {(editable ? roles : ROLES).map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                  {m.id === user.id ? (
                    <Button
                      small
                      onClick={async () => {
                        try {
                          await api('DELETE', `${path}/members/${m.id}`);
                          window.location.assign('/w');
                        } catch (e) {
                          toast(errorText(e), true);
                        }
                      }}
                    >
                      Leave
                    </Button>
                  ) : (
                    editable && (
                      <Button
                        small
                        onClick={() =>
                          act(() => api('DELETE', `${path}/members/${m.id}`), `${m.name} was removed.`)
                        }
                      >
                        Remove
                      </Button>
                    )
                  )}
                </li>
              );
            })}
            {invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1 basis-52">
                  <p className="truncate">{i.email}</p>
                  <p className="text-sm text-muted">
                    Invited as {i.role}, until {formatDate(i.expiresAt)}
                  </p>
                </div>
                <Button
                  small
                  onClick={() =>
                    act(() => api('DELETE', `${path}/invitations/${i.id}`), 'Invitation withdrawn.')
                  }
                >
                  Withdraw
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      {can('admin') && (
        <form
          className="mt-4 flex flex-wrap items-start gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            setBusy(true);
            setError('');
            try {
              const result = await api<{ link: string }>(
                'POST',
                `${path}/invitations`,
                Object.fromEntries(new FormData(form)),
              );
              setLink(result.link);
              form.reset();
              state.reload();
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="w-full sm:w-72">
            <TextField label="Invite by email" name="email" type="email" required error={error} />
          </div>
          <div className="w-full sm:w-72">
            <SelectField label="Role" name="role" defaultValue="editor" options={roles} />
          </div>
          <Button type="submit" busy={busy} className="sm:mt-6">
            Create invitation
          </Button>
        </form>
      )}
      {link && (
        <Dialog title="Invitation link" onClose={() => setLink('')}>
          <p className="mb-3 text-muted">
            Send this link to the person yourself. No email was sent. It works once, for 7 days, and is not
            shown again.
          </p>
          <input
            readOnly
            aria-label="Invitation link"
            className="control font-mono text-xs"
            value={link}
            onFocus={(e) => e.target.select()}
          />
          <Button
            variant="primary"
            className="mt-3"
            onClick={() =>
              navigator.clipboard.writeText(link).then(
                () => toast('Link copied.'),
                () => toast('Copying is blocked here. Select the link and copy it.', true),
              )
            }
          >
            Copy link
          </Button>
        </Dialog>
      )}
    </section>
  );
}

const ACTIONS: Record<string, string> = {
  'workspace.created': 'Workspace created',
  'workspace.renamed': 'Workspace renamed',
  'member.invited': 'Member invited',
  'member.joined': 'Member joined',
  'member.role_changed': 'Role changed',
  'member.removed': 'Member removed',
  'workflow.created': 'Workflow created',
  'workflow.saved': 'Workflow saved',
  'workflow.enabled': 'Workflow turned on',
  'workflow.disabled': 'Workflow turned off',
  'workflow.deleted': 'Workflow deleted',
  'webhook.secret_rotated': 'Webhook secret changed',
  'execution.cancelled': 'Run cancelled',
  'integration.created': 'Integration added',
  'integration.updated': 'Integration changed',
  'integration.deleted': 'Integration removed',
};
function AuditLog() {
  const { path } = useWorkspace();
  const state = useApi<{
    events: { id: string; action: string; detail: string; createdAt: string; actor: string | null }[];
  }>(`${path}/audit`);
  return (
    <section>
      <h2 className="mb-3 text-lg">Activity log</h2>
      <Loaded state={state}>
        {({ events }) => (
          <div className="panel max-h-96 overflow-auto">
            <table className="w-full min-w-xl text-left text-sm">
              <thead className="sticky top-0 bg-surface">
                <tr className="border-b border-line text-muted">
                  {['When', 'Who', 'What', 'Details'].map((h) => (
                    <th key={h} scope="col" className="px-4 py-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2 whitespace-nowrap text-muted">{formatDate(e.createdAt)}</td>
                    <td className="px-4">{e.actor ?? 'Deleted account'}</td>
                    <td className="px-4 whitespace-nowrap">{ACTIONS[e.action] ?? e.action}</td>
                    <td className="px-4 break-words text-muted">{e.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Loaded>
    </section>
  );
}

function DeleteWorkspace() {
  const { path, name } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <section>
      <h2 className="text-lg">Delete workspace</h2>
      <p className="mt-1 mb-3 text-muted">
        Removes all workflows, runs, tasks and stored credentials for every member.
      </p>
      <Button variant="danger" onClick={() => setOpen(true)}>
        Delete workspace
      </Button>
      {open && (
        <Dialog title={`Delete “${name}”?`} onClose={() => setOpen(false)}>
          <form
            className="flex flex-col gap-4"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              try {
                await api('POST', `${path}/delete`, { confirmName: value });
                window.location.assign('/w');
              } catch (e) {
                setError(e instanceof ApiFailure ? e.message : errorText(e));
                setBusy(false);
              }
            }}
          >
            <p className="text-muted">This cannot be undone.</p>
            {error && <ErrorNote>{error}</ErrorNote>}
            <TextField
              label={`Type “${name}” to confirm`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <Button type="submit" variant="danger" busy={busy} disabled={value !== name} className="self-end">
              Delete workspace
            </Button>
          </form>
        </Dialog>
      )}
    </section>
  );
}
