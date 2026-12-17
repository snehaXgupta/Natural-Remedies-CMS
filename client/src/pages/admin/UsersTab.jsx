import { useEffect, useState } from 'react';
import { Plus, Search, Copy, Trash2, RotateCcw, Download } from 'lucide-react';
import { userApi, adminApi } from '../../api/endpoints.js';
import { readError } from '../../api/client.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { useAsync, useDebounced } from '../../lib/useAsync.js';
import { formatDateTime } from '../../lib/format.js';
import { buildXlsxBlob } from '../../utils/excelExport.js';
import { Button } from '../../components/Button.jsx';
import { Badge } from '../../components/Badge.jsx';
import { Field } from '../../components/Field.jsx';
import { Modal } from '../../components/Modal.jsx';
import { Pagination } from '../../components/Pagination.jsx';
import { Loading, ErrorState, EmptyState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { PhoneInput, validatePhone } from '../../components/PhoneInput.jsx';

const EMPTY = { name: '', email: '', employeeId: '', phone: '', designation: '', department: '', manager: '', roles: [] };

function useReferenceData(refreshTrigger = 0) {
  const [ref, setRef] = useState({ roles: [], permissionLabels: {}, departments: [], directory: [] });
  const loadRef = () => {
    Promise.all([adminApi.roles(), adminApi.departments(), userApi.directory()])
      .then(([r, d, dir]) =>
        setRef({
          roles: r.data || [],
          permissionLabels: r.meta?.permissionLabels || {},
          departments: d.data || [],
          directory: dir || [],
        })
      )
      .catch(() => {});
  };
  useEffect(loadRef, [refreshTrigger]);
  return { ...ref, reloadRef: loadRef };
}

function UserForm({ value, onChange, errors, roles, permissionLabels = {}, departments, directory = [], editingId, isEdit }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  const toggleRole = (key) =>
    onChange({ ...value, roles: value.roles.includes(key) ? value.roles.filter((r) => r !== key) : [...value.roles, key] });
  const effectivePermissions = Array.from(
    new Set(
      (value.roles || []).flatMap((k) => roles.find((r) => r.key === k)?.permissions || [])
    )
  );

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Full name" required error={errors.name} className="sm:col-span-2">
        {(p) => <input {...p} className="field-input" value={value.name} onChange={set('name')} autoComplete="off" />}
      </Field>
      <Field label="Work email" required error={errors.email}>
        {(p) => <input {...p} type="email" className="field-input" value={value.email} onChange={set('email')} autoComplete="off" />}
      </Field>
      <Field label="Employee ID" error={errors.employeeId}>
        {(p) => <input {...p} className="field-input" value={value.employeeId} onChange={set('employeeId')} />}
      </Field>
      <Field label="Mobile Number" error={errors.phone}>
        {(p) => (
          <PhoneInput
            {...p}
            value={value.phone || ''}
            onChange={(val) => onChange({ ...value, phone: val })}
          />
        )}
      </Field>
      <Field label="Department" error={errors.department}>
        {(p) => (
          <select {...p} className="field-input" value={value.department} onChange={set('department')}>
            <option value="">Not set</option>
            {departments.map((d) => (
              <option key={d._id} value={d._id}>{d.name}</option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Designation" error={errors.designation}>
        {(p) => <input {...p} className="field-input" value={value.designation} onChange={set('designation')} />}
      </Field>
      <Field label="Reporting Manager" error={errors.manager} className="sm:col-span-2">
        {(p) => (
          <select {...p} className="field-input" value={value.manager || ''} onChange={set('manager')}>
            <option value="">No manager (Head of org / Independent)</option>
            {directory
              .filter((m) => !editingId || String(m._id) !== String(editingId))
              .map((m) => (
                <option key={m._id} value={m._id}>
                  {m.name} - {m.email}
                </option>
              ))}
          </select>
        )}
      </Field>
      <fieldset className="sm:col-span-2">
        <legend className="mb-1.5 text-sm font-medium">
          Roles<span className="ml-0.5 text-bad" aria-hidden>*</span>
        </legend>
        <div className="space-y-1.5 rounded border border-line p-3">
          {roles.map((r) => (
            <label key={r.key} className="flex cursor-pointer items-start gap-2.5">
              <input type="checkbox" className="mt-1 accent-brand" checked={value.roles.includes(r.key)} onChange={() => toggleRole(r.key)} />
              <span>
                <span className="font-medium">
                  {r.name}
                  {!r.isSystem && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.2 text-[10px] font-medium text-slate-600">Custom</span>}
                </span>
                <span className="block text-sm text-ink-muted">{r.description || `${(r.permissions || []).length} permission(s)`}</span>
              </span>
            </label>
          ))}
        </div>
        {errors.roles && <p className="mt-1 text-sm text-bad">{errors.roles}</p>}
      </fieldset>
      <div className="sm:col-span-2 rounded border border-slate-200 bg-slate-50/70 p-3">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-xs font-semibold text-slate-700">Effective Permissions ({effectivePermissions.length})</span>
          <span className="text-[11px] text-slate-500">Inherited from assigned roles</span>
        </div>
        {effectivePermissions.length === 0 ? (
          <p className="text-xs text-slate-400 italic">Select one or more roles above to grant permissions.</p>
        ) : (
          <div className="flex flex-wrap gap-1">
            {effectivePermissions.map((p) => (
              <span key={p} className="rounded bg-white border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700">
                {permissionLabels[p] || p}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function clean(form) {
  const out = { ...form };
  for (const k of ['employeeId', 'phone', 'designation']) if (out[k] === '') out[k] = undefined;
  for (const k of ['department', 'manager']) if (out[k] === '' || out[k] === undefined) out[k] = null;
  return out;
}

function TemporaryPassword({ open, info, onClose }) {
  const notify = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(info.password);
      notify('Password copied.');
    } catch {
      notify('Copy failed. Select the password and copy it manually.', 'bad');
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Temporary password"
      description={info && `Share this with ${info.name} through a secure channel. It is shown only once.`}
      footer={<Button variant="primary" onClick={onClose}>Done</Button>}
    >
      {info && (
        <>
          <div className="flex items-center gap-2 rounded border border-line bg-page px-3 py-2.5">
            <code className="flex-1 select-all break-all text-lg tracking-wide">{info.password}</code>
            <Button size="sm" icon={Copy} onClick={copy}>Copy</Button>
          </div>
          <p className="mt-3 text-sm text-ink-muted">They will be asked to choose their own password the first time they sign in.</p>
        </>
      )}
    </Modal>
  );
}

export function UsersTab({ rolesVersion = 0 }) {
  const { user: me } = useAuth();
  const notify = useToast();
  const { roles, permissionLabels, departments, directory, reloadRef } = useReferenceData(rolesVersion);
  const roleName = (key) => roles.find((r) => r.key === key)?.name || key;

  const [filters, setFilters] = useState({ search: '', role: '', status: 'active', page: 1 });
  const search = useDebounced(filters.search);
  const list = useAsync(
    () => userApi.list({ search: search || undefined, role: filters.role || undefined, status: filters.status, page: filters.page }),
    [search, filters.role, filters.status, filters.page],
  );

  const [editing, setEditing] = useState(null); // null | 'new' | user
  const [confirmToggleUser, setConfirmToggleUser] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [temp, setTemp] = useState(null);

  const openNew = () => {
    setForm(EMPTY);
    setErrors({});
    setFormError(null);
    setEditing('new');
  };
  const openEdit = (u) => {
    setForm({
      name: u.name,
      email: u.email,
      employeeId: u.employeeId || '',
      phone: u.phone || '',
      designation: u.designation || '',
      department: u.department?._id || '',
      manager: u.manager?._id || (typeof u.manager === 'string' ? u.manager : ''),
      roles: u.roles,
    });
    setErrors({});
    setFormError(null);
    setEditing(u);
  };
  const close = () => setEditing(null);

  const handle = async (kind, fn) => {
    setBusy(kind);
    setErrors({});
    setFormError(null);
    try {
      await fn();
    } catch (err) {
      const e = readError(err);
      setErrors(e.fields);
      if (!Object.keys(e.fields).length) setFormError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const save = () => {
    const phoneErr = validatePhone(form.phone, { required: false });
    if (phoneErr) {
      setErrors({ phone: phoneErr });
      return;
    }
    return handle('save', async () => {
      if (editing === 'new') {
        const res = await userApi.create(clean(form));
        close();
        list.reload();
        reloadRef();
        setTemp({ name: res.data.user.name, password: res.data.temporaryPassword });
      } else {
        await userApi.update(editing._id, clean(form));
        close();
        list.reload();
        reloadRef();
        notify('Changes saved.');
      }
    });
  };

  const toggleActive = () =>
    handle('active', async () => {
      await userApi.update(editing._id, { isActive: !editing.isActive });
      notify(editing.isActive ? `${editing.name} deactivated and hidden from active users.` : `${editing.name} can sign in again.`);
      close();
      list.reload();
      reloadRef();
    });

  const handleRowConfirmToggle = async () => {
    if (!confirmToggleUser) return;
    setBusy('row-toggle');
    try {
      await userApi.update(confirmToggleUser._id, { isActive: !confirmToggleUser.isActive });
      notify(confirmToggleUser.isActive
        ? `${confirmToggleUser.name} deactivated and hidden from active users.`
        : `${confirmToggleUser.name} reactivated.`);
      setConfirmToggleUser(null);
      list.reload();
      reloadRef();
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setBusy(null);
    }
  };

  const reset = () =>
    handle('reset', async () => {
      const res = await userApi.resetPassword(editing._id);
      const name = editing.name;
      close();
      setTemp({ name, password: res.data.temporaryPassword });
    });

  const isSelf = editing && editing !== 'new' && editing._id === me._id;

  const exportUsers = async () => {
    setBusy('export');
    try {
      const allUsers = [];
      let page = 1;
      let totalPages = 1;
      do {
        const res = await userApi.list({
          search: search || undefined,
          role: filters.role || undefined,
          status: filters.status,
          page,
          limit: 100,
        });
        allUsers.push(...(res.data || []));
        totalPages = res.meta?.totalPages || 1;
        page += 1;
      } while (page <= totalPages);

      if (allUsers.length === 0) {
        notify('No users to export.', 'warn');
        return;
      }

      const cols = [
        { id: 'name', label: 'Name' },
        { id: 'email', label: 'Email' },
        { id: 'employeeId', label: 'Employee ID' },
        { id: 'department', label: 'Department' },
        { id: 'phone', label: 'Mobile Number' },
        { id: 'manager', label: 'Manager' },
        { id: 'roles', label: 'Roles' },
        { id: 'status', label: 'Status' },
        { id: 'lastLogin', label: 'Last sign-in' },
      ];

      const rows = allUsers.map((u) => ({
        name: u.name || '',
        email: u.email || '',
        employeeId: u.employeeId || '—',
        department: u.department?.name || '—',
        phone: u.phone || '—',
        manager: u.manager?.name || '—',
        roles: (u.roles || []).map((r) => roleName(r)).join(', ') || '—',
        status: !u.isActive ? 'Deactivated' : u.mustChangePassword ? 'Password not set' : 'Active',
        lastLogin: u.lastLoginAt ? formatDateTime(u.lastLoginAt) : 'Never',
      }));

      const blob = buildXlsxBlob({
        reportName: 'User Master',
        isFormatted: false,
        cols,
        rows,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `users-export-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify(`Exported ${allUsers.length} user(s) to Excel.`);
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="panel">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" aria-hidden />
          <input
            className="field-input pl-8"
            placeholder="Search name, email or employee ID"
            aria-label="Search users"
            value={filters.search}
            onChange={(e) => setFilters({ ...filters, search: e.target.value, page: 1 })}
          />
        </div>
        <select className="field-input w-auto" aria-label="Filter by role" value={filters.role} onChange={(e) => setFilters({ ...filters, role: e.target.value, page: 1 })}>
          <option value="">All roles</option>
          {roles.map((r) => (
            <option key={r.key} value={r.key}>{r.name}</option>
          ))}
        </select>
        <select className="field-input w-auto" aria-label="Filter by status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value, page: 1 })}>
          <option value="active">Active</option>
          <option value="inactive">Deactivated</option>
          <option value="all">All</option>
        </select>
        <Button variant="primary" icon={Plus} onClick={openNew}>Add user</Button>
        <Button variant="secondary" icon={Download} loading={busy === 'export'} onClick={exportUsers}>
          Export
        </Button>
      </div>

      {list.loading && !list.data ? (
        <Loading label="Loading users" />
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : list.data.length === 0 ? (
        <EmptyState title={filters.search || filters.role ? 'No users match these filters' : 'No users yet'}>
          {filters.search || filters.role ? 'Clear the search or choose a different role.' : 'Add the people who will handle complaints.'}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className={`w-full text-left ${list.loading ? 'opacity-60' : ''}`}>
            <thead className="border-b border-line bg-page/60 text-sm text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium">Name</th>
                <th scope="col" className="px-4 py-2 font-medium">Employee ID</th>
                <th scope="col" className="px-4 py-2 font-medium">Department</th>
                <th scope="col" className="px-4 py-2 font-medium">Mobile Number</th>
                <th scope="col" className="px-4 py-2 font-medium">Manager</th>
                <th scope="col" className="px-4 py-2 font-medium">Roles</th>
                <th scope="col" className="px-4 py-2 font-medium">Last sign-in</th>
                <th scope="col" className="px-4 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.map((u) => (
                <tr key={u._id} className="hover:bg-page/50">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{u.name}</span>
                      {!u.isActive && <Badge tone="bad">Deactivated</Badge>}
                      {u.isActive && u.mustChangePassword && <Badge tone="warn">Password not set</Badge>}
                    </div>
                    <div className="text-sm text-ink-muted">{u.email}</div>
                  </td>
                  <td className="px-4 py-2.5 text-ink-muted">{u.employeeId || '—'}</td>
                  <td className="px-4 py-2.5 text-ink-muted">{u.department?.name || <span className="text-ink-faint">—</span>}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-ink-muted">
                    {u.phone ? <span className="font-mono text-xs text-slate-800 whitespace-nowrap">{u.phone}</span> : <span className="text-ink-faint">—</span>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5">
                    {u.manager ? (
                      <span className="font-medium text-slate-800 text-xs">{u.manager.name}</span>
                    ) : (
                      <span className="text-ink-faint">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {u.roles.map((r) => (
                        <Badge key={r} tone={r === 'admin' ? 'brand' : 'neutral'}>{roleName(r)}</Badge>
                      ))}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-sm text-ink-muted">{u.lastLoginAt ? formatDateTime(u.lastLoginAt) : 'Never'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      <Button size="sm" variant="ghost" onClick={() => openEdit(u)}>Edit</Button>
                      {u._id !== me._id && (
                        u.isActive ? (
                          <button
                            type="button"
                            onClick={() => setConfirmToggleUser(u)}
                            className="rounded p-1.5 text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            title="Deactivate / remove from active list"
                            aria-label={`Deactivate ${u.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmToggleUser(u)}
                            className="rounded p-1.5 text-emerald-600 hover:bg-emerald-50 transition-colors cursor-pointer"
                            title="Reactivate user"
                            aria-label={`Reactivate ${u.name}`}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </button>
                        )
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination meta={list.meta} onPage={(page) => setFilters({ ...filters, page })} />

      <Modal
        open={Boolean(editing)}
        onClose={close}
        width="max-w-2xl"
        title={editing === 'new' ? 'Add user' : `Edit ${editing?.name || ''}`}
        description={editing === 'new' ? 'A temporary password is generated. They choose their own at first sign-in.' : null}
        footer={
          <>
            {editing && editing !== 'new' && !isSelf && (
              <div className="mr-auto flex gap-2">
                <Button variant="danger" loading={busy === 'active'} onClick={toggleActive}>
                  {editing.isActive ? 'Deactivate' : 'Reactivate'}
                </Button>
                {editing.isActive && <Button loading={busy === 'reset'} onClick={reset}>Reset password</Button>}
              </div>
            )}
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button variant="primary" loading={busy === 'save'} onClick={save}>
              {editing === 'new' ? 'Add user' : 'Save changes'}
            </Button>
          </>
        }
      >
        {formError && <p className="mb-4 rounded border border-bad/20 bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">{formError}</p>}
        {editing && <UserForm value={form} onChange={setForm} errors={errors} roles={roles} permissionLabels={permissionLabels} departments={departments} directory={directory} editingId={editing === 'new' ? null : editing._id} isEdit={editing !== 'new'} />}
      </Modal>

      <Modal
        open={Boolean(confirmToggleUser)}
        onClose={() => setConfirmToggleUser(null)}
        title={confirmToggleUser?.isActive ? `Deactivate ${confirmToggleUser?.name}?` : `Reactivate ${confirmToggleUser?.name}?`}
        description={confirmToggleUser?.isActive
          ? 'The user will no longer be able to sign in and will be hidden from the active user list, while all historical complaint records remain intact.'
          : 'The user will regain access to sign in with their assigned roles and permissions.'}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmToggleUser(null)}>Cancel</Button>
            <Button
              variant={confirmToggleUser?.isActive ? 'danger' : 'primary'}
              loading={busy === 'row-toggle'}
              onClick={handleRowConfirmToggle}
            >
              {confirmToggleUser?.isActive ? 'Deactivate user' : 'Reactivate user'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink-muted">
          {confirmToggleUser?.isActive
            ? `You can view or restore ${confirmToggleUser?.name} anytime by switching the Status filter to "Deactivated".`
            : `Restore active access for ${confirmToggleUser?.name} (${confirmToggleUser?.email})?`}
        </p>
      </Modal>

      <TemporaryPassword open={Boolean(temp)} info={temp} onClose={() => setTemp(null)} />
    </div>
  );
}
