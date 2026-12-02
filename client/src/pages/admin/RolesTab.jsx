import { useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2 } from 'lucide-react';
import { adminApi } from '../../api/endpoints.js';
import { readError } from '../../api/client.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { Button } from '../../components/Button.jsx';
import { Badge } from '../../components/Badge.jsx';
import { Field } from '../../components/Field.jsx';
import { Modal } from '../../components/Modal.jsx';
import { Loading, ErrorState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';

const GROUPS = [
  { title: 'Complaints', match: (p) => p.startsWith('complaint.') || p.startsWith('attachment.') },
  { title: 'Oversight', match: (p) => ['reports.view', 'audit.view', 'notifications.view', 'notifications.retry'].includes(p) },
  { title: 'Administration', match: (p) => ['users.manage', 'roles.manage', 'departments.manage', 'settings.manage'].includes(p) },
];

const EMPTY_ROLE_FORM = { name: '', key: '', description: '', permissions: [] };

const toSlugKey = (name) =>
  String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

export function RolesTab({ onRolesChanged }) {
  const { can } = useAuth();
  const editable = can('roles.manage');
  const notify = useToast();
  const [state, setState] = useState({ loading: true, error: null, roles: [], labels: {} });
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);

  // Create / Edit custom role modal
  const [roleModal, setRoleModal] = useState(null); // null | 'new' | roleObj
  const [roleForm, setRoleForm] = useState(EMPTY_ROLE_FORM);
  const [keyTouched, setKeyTouched] = useState(false);
  const [roleError, setRoleError] = useState(null);
  const [savingRole, setSavingRole] = useState(false);

  // Delete role confirm modal
  const [deletingRole, setDeletingRole] = useState(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const load = () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    adminApi
      .roles()
      .then((res) => {
        setState({ loading: false, error: null, roles: res.data, labels: res.meta.permissionLabels });
        setDraft(Object.fromEntries(res.data.map((r) => [r.key, new Set(r.permissions)])));
      })
      .catch((err) => setState((s) => ({ ...s, loading: false, error: readError(err).message })));
  };
  useEffect(load, []);

  const changed = useMemo(
    () =>
      state.roles.filter((r) => {
        const d = draft[r.key];
        return d && (d.size !== r.permissions.length || r.permissions.some((p) => !d.has(p)));
      }),
    [state.roles, draft],
  );

  const toggle = (roleKey, perm) => {
    setDraft((d) => {
      const next = new Set(d[roleKey]);
      if (next.has(perm)) next.delete(perm);
      else next.add(perm);
      return { ...d, [roleKey]: next };
    });
  };

  const save = async () => {
    setSaving(true);
    try {
      for (const r of changed) await adminApi.updateRole(r.key, [...draft[r.key]]);
      notify(`Permissions updated for ${changed.map((r) => r.name).join(', ')}. Changes apply within 30 seconds.`);
      load();
      onRolesChanged?.();
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setSaving(false);
    }
  };

  const openCreateRole = () => {
    setRoleForm(EMPTY_ROLE_FORM);
    setKeyTouched(false);
    setRoleError(null);
    setRoleModal('new');
  };

  const openEditRole = (role) => {
    setRoleForm({
      name: role.name || '',
      key: role.key || '',
      description: role.description || '',
      permissions: [...(draft[role.key] || role.permissions || [])],
    });
    setKeyTouched(true);
    setRoleError(null);
    setRoleModal(role);
  };

  const toggleModalPerm = (perm) => {
    setRoleForm((prev) => ({
      ...prev,
      permissions: prev.permissions.includes(perm)
        ? prev.permissions.filter((p) => p !== perm)
        : [...prev.permissions, perm],
    }));
  };

  const handleSaveRole = async () => {
    if (!roleForm.name.trim()) {
      setRoleError('Enter a role name.');
      return;
    }
    setSavingRole(true);
    setRoleError(null);
    try {
      if (roleModal === 'new') {
        const payload = {
          name: roleForm.name.trim(),
          key: roleForm.key.trim() || undefined,
          description: roleForm.description.trim() || undefined,
          permissions: roleForm.permissions,
        };
        const res = await adminApi.createRole(payload);
        notify(`Created role "${res.data.name}".`);
      } else {
        await adminApi.updateRoleDetails(roleModal.key, {
          ...(roleModal.isSystem ? {} : { name: roleForm.name.trim() }),
          description: roleForm.description.trim(),
          permissions: roleForm.permissions,
        });
        notify(`Updated role "${roleForm.name.trim()}".`);
      }
      setRoleModal(null);
      load();
      onRolesChanged?.();
    } catch (err) {
      setRoleError(readError(err).message);
    } finally {
      setSavingRole(false);
    }
  };

  const handleDeleteRole = async () => {
    if (!deletingRole) return;
    setDeletingBusy(true);
    try {
      await adminApi.deleteRole(deletingRole.key);
      notify(`Deleted role "${deletingRole.name}".`);
      setDeletingRole(null);
      load();
      onRolesChanged?.();
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setDeletingBusy(false);
    }
  };

  if (state.loading && !state.roles.length) return <div className="panel"><Loading label="Loading roles" /></div>;
  if (state.error) return <div className="panel"><ErrorState message={state.error} onRetry={load} /></div>;

  const perms = Object.keys(state.labels);

  return (
    <div className="panel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <p className="max-w-2xl text-xs sm:text-sm text-ink-muted">
          {editable
            ? 'Create custom roles, edit role descriptions, and configure permissions per role in the matrix below.'
            : 'You can view role permissions. Only administrators can change them.'}
        </p>
        {editable && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" icon={Plus} onClick={openCreateRole}>New role</Button>
            <Button variant="ghost" disabled={!changed.length || saving} onClick={load}>Discard</Button>
            <Button variant="primary" disabled={!changed.length} loading={saving} onClick={save}>
              Save changes{changed.length ? ` (${changed.length})` : ''}
            </Button>
          </div>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead className="border-b border-line bg-page/60 text-sm">
            <tr>
              <th scope="col" className="sticky left-0 bg-page px-4 py-2 font-medium text-ink-muted">Permission</th>
              {state.roles.map((r) => (
                <th key={r.key} scope="col" className="min-w-[8.5rem] px-3 py-2 text-center font-medium align-top" title={r.description}>
                  <div className="flex flex-col items-center gap-1">
                    <div className="flex items-center gap-1">
                      <span>{r.name}</span>
                      {editable && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditRole(r)}
                            className="rounded p-0.5 text-ink-muted hover:bg-slate-200/70 hover:text-ink"
                            title={`Edit ${r.name}`}
                            aria-label={`Edit ${r.name}`}
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          {!r.isSystem && (
                            <button
                              type="button"
                              onClick={() => setDeletingRole(r)}
                              className="rounded p-0.5 text-rose-500 hover:bg-rose-50 hover:text-rose-700"
                              title={`Delete ${r.name}`}
                              aria-label={`Delete ${r.name}`}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                    <span className="text-[10px] font-normal text-ink-faint">
                      {r.isSystem ? 'Built-in' : 'Custom'}
                    </span>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          {GROUPS.map((g) => (
            <tbody key={g.title} className="divide-y divide-line border-b border-line">
              <tr>
                <th colSpan={state.roles.length + 1} scope="colgroup" className="bg-surface px-4 pb-1 pt-3 text-sm font-semibold">
                  {g.title}
                </th>
              </tr>
              {perms.filter(g.match).map((p) => (
                <tr key={p} className="hover:bg-page/50">
                  <th scope="row" className="sticky left-0 bg-surface px-4 py-2 font-normal text-xs sm:text-sm">{state.labels[p]}</th>
                  {state.roles.map((r) => {
                    const locked = r.key === 'admin' && p === 'roles.manage';
                    return (
                      <td key={r.key} className="px-3 py-2 text-center">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-brand disabled:opacity-50"
                          checked={draft[r.key]?.has(p) || false}
                          disabled={!editable || locked}
                          onChange={() => toggle(r.key, p)}
                          aria-label={`${r.name}: ${state.labels[p]}`}
                          title={locked ? 'Administrators always keep this so access can be recovered.' : undefined}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>

      {/* Create / Edit Role Modal */}
      <Modal
        open={Boolean(roleModal)}
        onClose={() => setRoleModal(null)}
        width="max-w-2xl"
        title={roleModal === 'new' ? 'Create custom role' : `Edit role: ${roleModal?.name || ''}`}
        description={roleModal === 'new' ? 'Define a new role name and select the permissions assigned to it.' : 'Update role details and permissions.'}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRoleModal(null)}>Cancel</Button>
            <Button variant="primary" loading={savingRole} onClick={handleSaveRole}>
              {roleModal === 'new' ? 'Create role' : 'Save role'}
            </Button>
          </>
        }
      >
        {roleError && <p className="mb-3 rounded border border-bad/20 bg-bad-soft px-3 py-2 text-xs text-bad" role="alert">{roleError}</p>}
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Role name" required>
              {(p) => (
                <input
                  {...p}
                  className="field-input"
                  disabled={Boolean(roleModal && roleModal !== 'new' && roleModal.isSystem)}
                  value={roleForm.name}
                  onChange={(e) => {
                    const val = e.target.value;
                    setRoleForm((prev) => ({
                      ...prev,
                      name: val,
                      ...(roleModal === 'new' && !keyTouched ? { key: toSlugKey(val) } : {}),
                    }));
                  }}
                  placeholder="e.g. QA Auditor"
                />
              )}
            </Field>
            <Field label="Role key" hint={roleModal === 'new' ? 'Lowercase identifier (auto-generated)' : 'Cannot change key'}>
              {(p) => (
                <input
                  {...p}
                  className="field-input font-mono text-xs"
                  disabled={roleModal !== 'new'}
                  value={roleForm.key}
                  onChange={(e) => {
                    setKeyTouched(true);
                    setRoleForm((prev) => ({ ...prev, key: e.target.value }));
                  }}
                  placeholder="e.g. qa_auditor"
                />
              )}
            </Field>
          </div>
          <Field label="Description">
            {(p) => (
              <input
                {...p}
                className="field-input"
                value={roleForm.description}
                onChange={(e) => setRoleForm((prev) => ({ ...prev, description: e.target.value }))}
                placeholder="Brief summary of what this role handles"
              />
            )}
          </Field>
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-medium">Permissions ({roleForm.permissions.length} selected)</span>
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setRoleForm((prev) => ({ ...prev, permissions: [...perms] }))}
                  className="text-[#0176d3] hover:underline"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={() => setRoleForm((prev) => ({
                    ...prev,
                    permissions: roleModal?.key === 'admin' ? ['roles.manage'] : [],
                  }))}
                  className="text-slate-500 hover:underline"
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="max-h-60 overflow-y-auto rounded border border-line divide-y divide-line">
              {GROUPS.map((g) => (
                <div key={g.title} className="p-3 space-y-1.5">
                  <div className="text-xs font-semibold uppercase tracking-wide text-ink-muted flex items-center justify-between">
                    <span>{g.title}</span>
                    <Badge tone="neutral">{perms.filter(g.match).filter((p) => roleForm.permissions.includes(p)).length}/{perms.filter(g.match).length}</Badge>
                  </div>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {perms.filter(g.match).map((p) => {
                      const locked = roleModal?.key === 'admin' && p === 'roles.manage';
                      return (
                        <label key={p} className="flex items-start gap-2 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            className="mt-0.5 accent-brand"
                            checked={roleForm.permissions.includes(p)}
                            disabled={locked}
                            onChange={() => toggleModalPerm(p)}
                          />
                          <span>{state.labels[p]}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Modal>

      {/* Delete Role Confirmation Modal */}
      <Modal
        open={Boolean(deletingRole)}
        onClose={() => setDeletingRole(null)}
        title={`Delete role "${deletingRole?.name || ''}"?`}
        description="Custom roles can be deleted only when no active users are assigned to them. Existing deactivated users will automatically lose this role."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeletingRole(null)}>Cancel</Button>
            <Button variant="danger" loading={deletingBusy} onClick={handleDeleteRole}>Delete role</Button>
          </>
        }
      >
        <p className="text-sm text-ink-muted">
          Are you sure you want to permanently remove the custom role <strong>{deletingRole?.name}</strong> (<code>{deletingRole?.key}</code>)?
        </p>
      </Modal>
    </div>
  );
}
