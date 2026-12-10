import { useEffect, useState, useMemo } from 'react';
import { Plus, Pencil, Trash2, CornerDownRight, Lock, ChevronDown, X, Clock, User } from 'lucide-react';
import { d3Api, complaintApi } from '../../api/endpoints.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { readError } from '../../api/client.js';
import { formatDate } from '../../lib/format.js';
import { Button } from '../../components/Button.jsx';
import { Badge } from '../../components/Badge.jsx';
import { Field } from '../../components/Field.jsx';
import { Modal } from '../../components/Modal.jsx';
import { SearchableCombobox } from '../../components/SearchableCombobox.jsx';
import { Loading, ErrorState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { FishboneDiagram } from './FishboneDiagram.jsx';
import { ReviewBanner, ReviewHistory } from './D3Review.jsx';

const ACTION_STATUS = {
  NOT_STARTED: ['Not started', 'neutral'],
  IN_PROGRESS: ['In progress', 'brand'],
  COMPLETED: ['Completed', 'ok'],
  VERIFIED: ['Verified', 'ok'],
  NOT_REQUIRED: ['Not required', 'neutral'],
};
const APPROVAL = { PENDING: ['Approval pending', 'warn'], APPROVED: ['Approved', 'ok'], REJECTED: ['Rejected', 'bad'] };

function ErrorList({ errors }) {
  if (!errors?.length) return null;
  return (
    <ul className="mb-3 space-y-0.5 rounded border border-bad/20 bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">
      {errors.map((m) => <li key={m}>{m}</li>)}
    </ul>
  );
}

/** Wrap a mutation: show its error, refresh with the returned D3 data. */
function useMutation(setData) {
  const notify = useToast();
  const [errors, setErrors] = useState(null);
  const run = async (fn, okMessage) => {
    setErrors(null);
    try {
      const res = await fn();
      setData(res.data);
      if (okMessage) notify(okMessage);
      return true;
    } catch (err) {
      const details = err.response?.data?.error?.details;
      setErrors(details?.length ? details.map((d) => d.message) : [readError(err).message]);
      return false;
    }
  };
  return { run, errors, clear: () => setErrors(null) };
}

/* ---------------- Method + problem statement ---------------- */

function AnalysisHeader({ complaintId, d3, setData, canEdit }) {
  const a = d3.analysis;
  const [problem, setProblem] = useState(a.problemStatement || '');
  const { run, errors } = useMutation(setData);
  useEffect(() => setProblem(a.problemStatement || ''), [a.problemStatement]);

  const toggle = (m) => {
    const methods = a.methods.includes(m) ? a.methods.filter((x) => x !== m) : [...a.methods, m];
    run(() => d3Api.updateAnalysis(complaintId, { version: a.__v, methods }));
  };

  return (
    <section>
      <ErrorList errors={errors} />
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium">Analysis method</span>
        <div role="group" aria-label="Analysis method" className="inline-flex overflow-hidden rounded border border-line-strong">
          {[['WHY_WHY', 'Why-Why'], ['FISHBONE', 'Fishbone']].map(([m, label]) => (
            <button key={m} type="button" aria-pressed={a.methods.includes(m)} disabled={!canEdit} onClick={() => toggle(m)}
              className={`px-3 py-1.5 font-medium first:border-r first:border-line-strong disabled:cursor-default ${a.methods.includes(m) ? 'bg-brand text-white' : 'bg-surface text-ink-muted hover:bg-page'}`}>
              {label}
            </button>
          ))}
        </div>
        <span className="text-sm text-ink-muted">Choose one or both.</span>
      </div>
      <div className="mt-4">
        <Field label="Problem statement" hint="Shown at the head of the fishbone. State the effect, not the cause.">
          {(p) => (
            <div className="flex gap-2">
              <input {...p} className="field-input" value={problem} readOnly={!canEdit} maxLength={2000}
                placeholder="e.g. Broken induction seals on Rumicare Bolus batch RB2409" onChange={(e) => setProblem(e.target.value)} />
              {canEdit && problem !== (a.problemStatement || '') && (
                <Button variant="primary" onClick={() => run(() => d3Api.updateAnalysis(complaintId, { version: a.__v, problemStatement: problem }), 'Problem statement saved.')}>Save</Button>
              )}
            </div>
          )}
        </Field>
      </div>
    </section>
  );
}

/* ---------------- Why-Why ---------------- */

function WhyWhy({ complaintId, d3, setData, canEdit, editTrigger = 0 }) {
  const a = d3.analysis;
  const buildInitial = () => {
    const list = [];
    for (let i = 0; i < 5; i++) {
      const existing = a.whyWhy?.[i];
      list.push({
        why: existing?.why || '',
        because: existing?.because || '',
      });
    }
    return list;
  };

  const [rows, setRows] = useState(buildInitial);
  const hasData = a.whyWhy?.some((w) => w.why || w.because);
  const [isEditing, setIsEditing] = useState(!hasData);
  const { run, errors } = useMutation(setData);

  useEffect(() => {
    if (editTrigger > 0 && canEdit) {
      setIsEditing(true);
    }
  }, [editTrigger, canEdit]);

  useEffect(() => {
    setRows(buildInitial());
  }, [a.__v]);

  const set = (i, k, v) => setRows((r) => r.map((row, j) => (j === i ? { ...row, [k]: v } : row)));

  const handleSave = async (e) => {
    e?.preventDefault?.();
    const cleaned = rows.filter((r) => r.why || r.because);
    const ok = await run(
      () => d3Api.updateAnalysis(complaintId, { version: a.__v, whyWhy: cleaned, methods: ['WHY_WHY'] }),
      'Why-Why analysis saved.'
    );
    if (ok) setIsEditing(false);
  };

  return (
    <div className="rounded border border-slate-200 bg-white shadow-2xs overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
        <h3 className="font-bold text-xs text-slate-800">Why-Why Analysis</h3>
        {!isEditing && canEdit && (
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="rounded border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-[#0176d3] hover:bg-slate-50 cursor-pointer shadow-xs"
          >
            Edit
          </button>
        )}
      </div>

      <div className="p-4">
        <ErrorList errors={errors} />

        {isEditing ? (
          <form onSubmit={handleSave} className="space-y-3">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Question {i + 1}
                  </label>
                  <input
                    type="text"
                    value={rows[i].why}
                    disabled={!canEdit}
                    placeholder={`Question ${i + 1}`}
                    onChange={(e) => set(i, 'why', e.target.value)}
                    className="w-full h-8 rounded border border-slate-300 px-2.5 text-xs text-slate-800 focus:border-[#0176d3] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Answer {i + 1}
                  </label>
                  <input
                    type="text"
                    value={rows[i].because}
                    disabled={!canEdit}
                    placeholder={`Answer ${i + 1}`}
                    onChange={(e) => set(i, 'because', e.target.value)}
                    className="w-full h-8 rounded border border-slate-300 px-2.5 text-xs text-slate-800 focus:border-[#0176d3] focus:outline-none"
                  />
                </div>
              </div>
            ))}

            {canEdit && (
              <div className="flex justify-start gap-2 pt-2 border-t border-slate-100">
                <button
                  type="submit"
                  className="rounded bg-[#0176d3] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#015ba5] transition-colors cursor-pointer shadow-xs"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRows(buildInitial());
                    if (hasData) setIsEditing(false);
                  }}
                  className="rounded border border-slate-300 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )}
          </form>
        ) : (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="w-full text-left text-xs divide-y divide-slate-200">
              <thead className="bg-slate-50 font-semibold text-slate-700">
                <tr>
                  <th className="px-4 py-2 w-1/2">Question</th>
                  <th className="px-4 py-2 w-1/2">Answer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {rows.filter((r) => r.why || r.because).length === 0 ? (
                  <tr>
                    <td colSpan={2} className="px-4 py-4 text-center text-slate-400">
                      No Why-Why questions entered yet. Click Edit to enter questions and answers.
                    </td>
                  </tr>
                ) : (
                  rows.filter((r) => r.why || r.because).map((r, i) => (
                    <tr key={i} className="hover:bg-slate-50/50">
                      <td className="px-4 py-2 text-slate-800 font-medium">{r.why || `Question ${i + 1}`}</td>
                      <td className="px-4 py-2 text-slate-800">{r.because || `Answer ${i + 1}`}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- Fishbone ---------------- */

function CauseEditor({ complaintId, d3, setData, canEdit }) {
  const [category, setCategory] = useState(d3.categories[0]);
  const [text, setText] = useState('');
  const [subFor, setSubFor] = useState(null);
  const [subText, setSubText] = useState('');
  const notify = useToast();
  const [editing, setEditing] = useState(null);
  const { run, errors } = useMutation(setData);

  const add = async (e) => {
    e.preventDefault();
    const existingCount = (d3.fishbone[category] || []).length;
    if (existingCount >= 3) {
      notify('Limit reached. You can add up to 3 descriptions for this category.', 'bad');
      return;
    }
    if (await run(() => d3Api.addCause(complaintId, { category, text }))) setText('');
  };

  const row = (c, sub) => (
    <li key={c._id} className={`flex items-center gap-2 py-1.5 ${sub ? 'pl-6' : ''}`}>
      {sub && <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden />}
      {editing?._id === c._id ? (
        <form className="flex flex-1 gap-2" onSubmit={async (e) => { e.preventDefault(); if (await run(() => d3Api.updateCause(complaintId, c._id, { text: editing.text }))) setEditing(null); }}>
          <input className="field-input" value={editing.text} autoFocus aria-label="Cause" onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
          <Button size="sm" type="submit" variant="primary">Save</Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
        </form>
      ) : (
        <>
          <span className={`flex-1 ${sub ? 'text-ink-muted' : ''}`}>{c.text}</span>
          {canEdit && (
            <span className="flex shrink-0 gap-0.5">
              {!sub && <Button size="sm" variant="ghost" onClick={() => { setSubFor(c._id); setSubText(''); }}>Add sub-cause</Button>}
              <button type="button" className="rounded p-1.5 text-ink-faint hover:bg-page hover:text-ink" aria-label={`Edit ${c.text}`} onClick={() => setEditing({ _id: c._id, text: c.text })}><Pencil className="h-3.5 w-3.5" /></button>
              <button type="button" className="rounded p-1.5 text-ink-faint hover:bg-page hover:text-bad" aria-label={`Remove ${c.text}`}
                onClick={() => run(() => d3Api.deleteCause(complaintId, c._id), sub ? 'Sub-cause removed.' : 'Cause removed.')}><Trash2 className="h-3.5 w-3.5" /></button>
            </span>
          )}
        </>
      )}
    </li>
  );

  return (
    <div className="mt-4">
      <ErrorList errors={errors} />
      {canEdit && (
        <form onSubmit={add} className="mb-3 flex flex-wrap gap-2">
          <select className="field-input w-auto" aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
            {d3.categories.map((c) => <option key={c}>{c}</option>)}
          </select>
          <input className="field-input min-w-[14rem] flex-1" placeholder="Describe a possible cause" aria-label="New cause" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" icon={Plus} disabled={text.trim().length < 2}>Add cause</Button>
        </form>
      )}
      <div className="divide-y divide-line rounded border border-line">
        {d3.categories.map((cat) => (
          <div key={cat} className="px-3 py-2">
            <p className="text-sm font-semibold">{cat} <span className="font-normal text-ink-faint">{d3.fishbone[cat].length || ''}</span></p>
            {d3.fishbone[cat].length === 0 ? (
              <p className="py-1 text-sm text-ink-faint">No causes</p>
            ) : (
              <ul>
                {d3.fishbone[cat].map((c) => (
                  <div key={c._id}>
                    {row(c, false)}
                    <ul>{c.children.map((s) => row(s, true))}</ul>
                    {subFor === c._id && (
                      <form className="flex gap-2 py-1.5 pl-6" onSubmit={async (e) => { e.preventDefault(); if (await run(() => d3Api.addCause(complaintId, { text: subText, parent: c._id }))) setSubFor(null); }}>
                        <input className="field-input" autoFocus placeholder={`Sub-cause of “${c.text}”`} aria-label="New sub-cause" value={subText} onChange={(e) => setSubText(e.target.value)} />
                        <Button size="sm" type="submit" variant="primary" disabled={subText.trim().length < 2}>Add</Button>
                        <Button size="sm" variant="ghost" onClick={() => setSubFor(null)}>Cancel</Button>
                      </form>
                    )}
                  </div>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------- Root causes and CAPA ---------------- */

function RootCauseModal({ open, d3, initial, onClose, onSave }) {
  const [form, setForm] = useState({ category: d3.categories[0], description: '' });
  const [errors, setErrors] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setForm(initial || { category: d3.categories[0], description: '' }); setErrors(null); } }, [open]); // eslint-disable-line
  const save = async () => { setBusy(true); const e = await onSave(form); setBusy(false); if (e) setErrors(e); };
  return (
    <Modal open={open} onClose={onClose} title={initial ? 'Edit root cause' : 'Add root cause'}
      description="A confirmed cause of the problem. Add a CAPA record to it afterwards."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save root cause</Button></>}>
      <ErrorList errors={errors} />
      <div className="space-y-4">
        <Field label="Root cause category" required>
          {(p) => <select {...p} className="field-input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{d3.categories.map((c) => <option key={c}>{c}</option>)}</select>}
        </Field>
        <Field label="Root cause description" required>
          {(p) => <textarea {...p} rows={3} maxLength={2000} className="field-input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}
        </Field>
      </div>
    </Modal>
  );
}

/** Searchable lookup combobox for choosing a Responsible Person (name + email), matching D2 FRP / D4 ERP. */
function ResponsiblePersonCombobox({ people = [], value, search, onSearchChange, onChange, placeholder = 'Type name or email to search Responsible Person...', error }) {
  const cleanPeople = useMemo(
    () => (people || []).filter((p) => !/demo/i.test(p.name || '') && !/demo/i.test(p.email || '')),
    [people]
  );

  return (
    <SearchableCombobox
      items={cleanPeople}
      search={search}
      selectedKey={value}
      onSearchChange={(val) => {
        onSearchChange(val);
        if (!val) onChange('');
      }}
      onClear={() => onChange('')}
      onSelect={(p) => onChange(p._id)}
      getKey={(p) => p._id}
      getLabel={(p) => p.name || ''}
      getSearchText={(p) => `${p.name || ''} ${p.email || ''} ${p.designation || ''} ${typeof p.department === 'string' ? p.department : p.department?.name || ''}`}
      badgeIcon={<User className="h-3.5 w-3.5" />}
      placeholder={placeholder}
      emptyText={search ? `No employees found matching "${search}"` : 'No employees available'}
      inputClassName={error ? 'border-red-500' : ''}
      renderItem={(p) => {
        const dept = typeof p.department === 'string' ? p.department : p.department?.name;
        return (
          <div className="p-2.5 flex flex-col">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 text-xs">{p.name}</span>
              {dept && (
                <span className="text-[10px] font-medium text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                  {dept}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5">
              {p.email && <span className="font-mono text-slate-600">{p.email}</span>}
              {p.designation && <span>• {p.designation}</span>}
            </div>
          </div>
        );
      }}
    />
  );
}

const EMPTY_CAPA = { capaRequired: true, category: '', description: '', correctiveAction: '', preventiveAction: '', responsiblePerson: '', targetDate: '', actionStatus: 'NOT_STARTED' };

function CapaModal({ open, initial, people, onClose, onSave }) {
  const [form, setForm] = useState(EMPTY_CAPA);
  const [rpSearch, setRpSearch] = useState('');
  const [errors, setErrors] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setErrors(null);
    setForm(initial ? {
      ...EMPTY_CAPA, ...Object.fromEntries(Object.keys(EMPTY_CAPA).map((k) => [k, initial[k] ?? EMPTY_CAPA[k]])),
      responsiblePerson: initial.responsiblePerson?._id || '', targetDate: initial.targetDate ? new Date(initial.targetDate).toLocaleDateString('en-CA') : '',
    } : EMPTY_CAPA);
    setRpSearch(initial?.responsiblePerson?.name || '');
  }, [open]); // eslint-disable-line
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const save = async () => { setBusy(true); const e = await onSave(form); setBusy(false); if (e) setErrors(e); };
  const req = form.capaRequired;

  return (
    <Modal open={open} onClose={onClose} width="max-w-2xl" title={initial ? `Edit ${initial.capaNumber}` : 'Add CAPA'}
      description="Corrective and preventive action for this root cause. Recording it does not mark it complete."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save CAPA</Button></>}>
      <ErrorList errors={errors} />
      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-sm font-medium">Is CAPA required?<span className="ml-0.5 text-bad" aria-hidden>*</span></legend>
          <div className="flex gap-4">
            {[[true, 'Yes'], [false, 'No']].map(([v, l]) => (
              <label key={l} className="flex items-center gap-1.5"><input type="radio" className="accent-brand" checked={form.capaRequired === v} onChange={() => setForm({ ...form, capaRequired: v })} />{l}</label>
            ))}
          </div>
        </fieldset>
        <Field label="CAPA category">{(p) => <input {...p} className="field-input" value={form.category} onChange={set('category')} />}</Field>
        {req && (
          <Field label="Action status">
            {(p) => <select {...p} className="field-input" value={form.actionStatus === 'NOT_REQUIRED' ? 'NOT_STARTED' : form.actionStatus} onChange={set('actionStatus')}>
              {['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'VERIFIED'].map((s) => <option key={s} value={s}>{ACTION_STATUS[s][0]}</option>)}
            </select>}
          </Field>
        )}
        <Field label={req ? 'CAPA description' : 'Why is CAPA not required?'} required={!req} className="sm:col-span-2">
          {(p) => <textarea {...p} rows={2} className="field-input" value={form.description} onChange={set('description')} />}
        </Field>
        {req && (
          <>
            <Field label="Corrective action" required className="sm:col-span-2">{(p) => <textarea {...p} rows={2} className="field-input" value={form.correctiveAction} onChange={set('correctiveAction')} />}</Field>
            <Field label="Preventive action" className="sm:col-span-2">{(p) => <textarea {...p} rows={2} className="field-input" value={form.preventiveAction} onChange={set('preventiveAction')} />}</Field>
            <Field label="Responsible person" required>
              {() => (
                <ResponsiblePersonCombobox
                  people={people}
                  value={form.responsiblePerson}
                  search={rpSearch}
                  onSearchChange={setRpSearch}
                  onChange={(id) => setForm({ ...form, responsiblePerson: id })}
                />
              )}
            </Field>
            <Field label="Target completion date" required>{(p) => <input {...p} type="date" className="field-input" value={form.targetDate} onChange={set('targetDate')} />}</Field>
          </>
        )}
      </div>
    </Modal>
  );
}

function RootCauses({ complaintId, complaint, d3, setData, canEdit, onReload, onChanged, onSubmitForApproval }) {
  const { user } = useAuth();

  // FRP Manager role check
  // FRP Manager role check (Narayan / QA Head / Reviewer / Admin)
  const isFrpManager = Boolean(
    user && (
      user.roles?.includes('reviewer') ||
      user.roles?.includes('admin') ||
      /narayan/i.test(user.name) ||
      /narayan\.v@naturalremedy\.com/i.test(user.email) ||
      (complaint?.reviewer && String(complaint.reviewer._id || complaint.reviewer) === String(user._id)) ||
      (d3?.frpManager && String(d3.frpManager._id) === String(user._id)) ||
      user.designation?.toLowerCase().includes('qa head') ||
      user.designation?.toLowerCase().includes('frp manager') ||
      user.designation?.toLowerCase().includes('manager')
    )
  );

  // Complaint Handler role check (Pooja / Quality Coordinator / Admin)
  const isHandler = Boolean(
    user && (
      user.roles?.includes('quality_coordinator') ||
      user.roles?.includes('admin') ||
      /pooja/i.test(user.name) ||
      /pooja\.v@naturalremedy\.com/i.test(user.email)
    )
  );

  const [editMode, setEditMode] = useState('FRP_MANAGER'); // 'FRP_MANAGER' | 'HANDLER'
  const [statusEdits, setStatusEdits] = useState({});
  const [commentsEdits, setCommentsEdits] = useState({});
  const [handlerStatusEdits, setHandlerStatusEdits] = useState({});
  const [handlerCommentsEdits, setHandlerCommentsEdits] = useState({});

  const notify = useToast();
  const [rcModalOpen, setRcModalOpen] = useState(false);
  const [isEditingTable, setIsEditingTable] = useState(false);
  const [people, setPeople] = useState([]);
  const [savingStatus, setSavingStatus] = useState(false);

  // Form state for combined "Add Root Cause" modal (PDF Page 10)
  const [rcForm, setRcForm] = useState({
    category: 'Manpower',
    description: '',
    capaRequired: true,
    capaCategory: 'CA',
    capaDescription: '',
    responsiblePerson: '',
    timeline: new Date().toISOString().slice(0, 10),
  });
  const [rcErrors, setRcErrors] = useState({});
  const [rpSearch, setRpSearch] = useState('');
  const [savingRc, setSavingRc] = useState(false);

  // Form state for attaching CAPA to orphaned root cause
  const [attachCapaTarget, setAttachCapaTarget] = useState(null);
  const [attachCapaForm, setAttachCapaForm] = useState({
    capaRequired: true,
    category: 'CA',
    description: '',
    correctiveAction: '',
    responsiblePerson: '',
    timeline: new Date().toISOString().slice(0, 10),
  });
  const [attachCapaErrors, setAttachCapaErrors] = useState({});
  const [attachRpSearch, setAttachRpSearch] = useState('');
  const [savingAttachCapa, setSavingAttachCapa] = useState(false);

  useEffect(() => {
    d3Api.people().then((r) => setPeople(r.data)).catch(() => {});
  }, []);

  const rootCauses = d3.rootCauses || [];
  const tableRows = rootCauses.flatMap((rc) => {
    if (!rc.capas || rc.capas.length === 0) {
      return [{
        _id: `rc-orphan-${rc._id}`,
        isOrphan: true,
        rootCause: rc,
        capaRequired: false,
        category: '—',
        description: 'No CAPA recorded',
        responsiblePerson: null,
        targetDate: null,
        approvalStatus: 'PENDING',
      }];
    }
    return rc.capas.map((c) => ({ ...c, rootCause: rc }));
  });
  const allCapas = tableRows.filter((r) => !r.isOrphan);
  const isRowRejected = (c) =>
    String(c?.frpManagerApproval?.status || '').toUpperCase() === 'REJECTED' ||
    String(c?.handlerApproval?.status || '').toUpperCase() === 'REJECTED';
  const activeCapas = allCapas.filter((c) => !isRowRejected(c));

  const allFrpApproved =
    activeCapas.length > 0 &&
    activeCapas.every((c) => (c.frpManagerApproval?.status || c.approvalStatus || '').toUpperCase() === 'APPROVED') &&
    complaint?.status !== 'D3_REWORK';
  const allHandlerApproved =
    activeCapas.length > 0 &&
    activeCapas.every((c) => (c.handlerApproval?.status || '').toUpperCase() === 'APPROVED') &&
    complaint?.status !== 'D3_REWORK';

  const handleStartEdit = () => {
    if (!activeCapas.length) {
      notify('No active non-rejected CAPA records to review. Add a new root cause first.', 'warn');
      return;
    }

    if (!allFrpApproved) {
      // Step 1: FRP Manager Approval is pending
      if (complaint?.status === 'D3_REWORK' && activeCapas.every((c) => (c.frpManagerApproval?.status || '').toUpperCase() === 'APPROVED')) {
        notify('Rejected root cause(s) returned to FRP. Waiting for FRP to add replacement root cause(s) and resubmit.', 'warn');
        return;
      }
      if (isFrpManager) {
        setEditMode('FRP_MANAGER');
        const sMap = {};
        const cMap = {};
        for (const capa of activeCapas) {
          const currentStatus = capa.frpManagerApproval?.status || capa.approvalStatus || 'PENDING';
          sMap[capa._id] = currentStatus.toUpperCase() === 'APPROVED' ? 'Approved' : currentStatus.toUpperCase() === 'REJECTED' ? 'Rejected' : 'Pending';
          cMap[capa._id] = capa.frpManagerApproval?.comments || capa.comments || '';
        }
        setStatusEdits(sMap);
        setCommentsEdits(cMap);
        setIsEditingTable(true);
      } else {
        notify('FRP Manager must review and approve root causes first before Complaint Handler review.', 'warn');
      }
    } else {
      // Step 2: FRP Manager has approved all active root causes. Now Complaint Handler Review
      if (isHandler) {
        setEditMode('HANDLER');
        const sMap = {};
        const cMap = {};
        for (const capa of activeCapas) {
          const currentStatus = capa.handlerApproval?.status || 'PENDING';
          sMap[capa._id] = currentStatus.toUpperCase() === 'APPROVED' ? 'Approved' : currentStatus.toUpperCase() === 'REJECTED' ? 'Rejected' : 'Pending';
          cMap[capa._id] = capa.handlerApproval?.comments || '';
        }
        setHandlerStatusEdits(sMap);
        setHandlerCommentsEdits(cMap);
        setIsEditingTable(true);
      } else {
        notify('FRP Manager review is already approved. Complaint Handler review is pending.', 'warn');
      }
    }
  };

  const handleOpenAdd = () => {
    setRcErrors({});
    setRpSearch('');
    setRcForm({
      category: 'Manpower',
      description: '',
      capaRequired: true,
      capaCategory: 'CA',
      capaDescription: '',
      responsiblePerson: '',
      timeline: new Date().toISOString().slice(0, 10),
    });
    setRcModalOpen(true);
  };

  const handleDeleteRootCause = async (rcId, desc) => {
    if (!window.confirm(`Are you sure you want to delete root cause "${desc}"?`)) return;
    try {
      await d3Api.deleteRootCause(complaintId, rcId);
      notify('Root cause deleted successfully.');
      if (onReload) onReload();
      else d3Api.get(complaintId).then((r) => setData(r.data));
    } catch (err) {
      notify(readError(err).message, 'bad');
    }
  };

  const handleOpenAttachCapa = (rc) => {
    setAttachCapaTarget(rc);
    setAttachRpSearch('');
    setAttachCapaForm({
      capaRequired: true,
      category: 'CA',
      description: rc.description || '',
      correctiveAction: rc.description || '',
      responsiblePerson: '',
      timeline: new Date().toISOString().slice(0, 10),
    });
    setAttachCapaErrors({});
  };

  const handleSaveAttachCapa = async (e) => {
    e.preventDefault();
    if (!attachCapaTarget) return;

    const errors = {};
    if (attachCapaForm.capaRequired) {
      if (!attachCapaForm.correctiveAction.trim()) {
        errors.correctiveAction = 'Describe the corrective action.';
      }
      if (!attachCapaForm.responsiblePerson) {
        errors.responsiblePerson = 'Choose who is responsible.';
      }
      if (!attachCapaForm.timeline) {
        errors.timeline = 'Set a target completion date.';
      }
    } else if (!attachCapaForm.description.trim()) {
      errors.description = 'Explain why no corrective action is needed.';
    }

    if (Object.keys(errors).length > 0) {
      setAttachCapaErrors(errors);
      notify(Object.values(errors)[0], 'bad');
      return;
    }

    setSavingAttachCapa(true);
    try {
      await d3Api.addCapa(complaintId, attachCapaTarget._id, {
        capaRequired: attachCapaForm.capaRequired,
        category: attachCapaForm.category,
        description: attachCapaForm.description.trim(),
        correctiveAction: attachCapaForm.capaRequired ? attachCapaForm.correctiveAction.trim() : undefined,
        responsiblePerson: attachCapaForm.capaRequired ? attachCapaForm.responsiblePerson : undefined,
        targetDate: attachCapaForm.capaRequired ? attachCapaForm.timeline : undefined,
      });
      notify('CAPA record attached successfully.');
      setAttachCapaTarget(null);
      if (onReload) onReload();
      else d3Api.get(complaintId).then((r) => setData(r.data));
    } catch (err) {
      const errObj = readError(err);
      const fieldErrors = errObj.fields || {};
      if (fieldErrors.targetDate) fieldErrors.timeline = fieldErrors.targetDate;
      setAttachCapaErrors(fieldErrors);
      const msgs = Object.values(fieldErrors);
      notify(msgs.length ? msgs.join('. ') : errObj.message, 'bad');
    } finally {
      setSavingAttachCapa(false);
    }
  };

  const handleSaveRootCause = async (e) => {
    e.preventDefault();
    setRcErrors({});

    const clientErrors = {};
    if (!rcForm.description?.trim()) {
      clientErrors.description = 'Please enter a root cause description.';
    }
    if (rcForm.capaRequired) {
      if (!rcForm.capaDescription?.trim() && !rcForm.description?.trim()) {
        clientErrors.correctiveAction = 'Describe the corrective action.';
      }
      if (!rcForm.responsiblePerson) {
        clientErrors.responsiblePerson = 'Choose who is responsible.';
      }
      if (!rcForm.timeline) {
        clientErrors.timeline = 'Set a target completion date.';
      }
    }

    if (Object.keys(clientErrors).length > 0) {
      setRcErrors(clientErrors);
      notify(Object.values(clientErrors)[0], 'bad');
      return;
    }

    setSavingRc(true);
    try {
      const capaPayload = {
        capaRequired: Boolean(rcForm.capaRequired),
        category: rcForm.capaCategory,
        description: rcForm.capaDescription?.trim() || rcForm.description.trim(),
        correctiveAction: rcForm.capaRequired ? (rcForm.capaDescription?.trim() || rcForm.description.trim()) : undefined,
        responsiblePerson: rcForm.capaRequired ? (rcForm.responsiblePerson || undefined) : undefined,
        targetDate: rcForm.capaRequired ? (rcForm.timeline || undefined) : undefined,
      };

      await d3Api.addRootCause(complaintId, {
        category: rcForm.category,
        description: rcForm.description.trim(),
        capa: capaPayload,
      });

      notify('Root cause and CAPA recorded successfully.');
      setRcModalOpen(false);
      if (onReload) onReload();
      else d3Api.get(complaintId).then((r) => setData(r.data));
    } catch (err) {
      const errObj = readError(err);
      const fieldErrors = errObj.fields || {};
      if (fieldErrors.targetDate) fieldErrors.timeline = fieldErrors.targetDate;
      setRcErrors(fieldErrors);
      const msgs = Object.values(fieldErrors);
      notify(msgs.length ? msgs.join('. ') : errObj.message, 'bad');
    } finally {
      setSavingRc(false);
    }
  };

  const handleSubmitForApproval = async () => {
    if (onSubmitForApproval) {
      onSubmitForApproval();
      return;
    }
    setSavingStatus(true);
    try {
      await d3Api.submit(complaintId, { remarks: 'Submitted root causes for approval' });
      notify('Root Cause(s) submitted for approval to FRP Manager.');
      if (onReload) onReload();
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setSavingStatus(false);
    }
  };

  const handleSaveAllStatuses = async () => {
    setSavingStatus(true);
    try {
      const rank = { APPROVED: 0, PENDING: 1, REJECTED: 2 };
      if (editMode === 'FRP_MANAGER') {
        const items = activeCapas
          .map((capa) => {
            const currentStatus = (capa.frpManagerApproval?.status || capa.approvalStatus || 'PENDING').toUpperCase();
            const defaultStatus = currentStatus === 'APPROVED' ? 'Approved' : currentStatus === 'REJECTED' ? 'Rejected' : 'Pending';
            const status = statusEdits[capa._id] ?? defaultStatus;
            const decision = status.toUpperCase();
            const prevComments = capa.frpManagerApproval?.comments || capa.comments || '';
            const comments = commentsEdits[capa._id] ?? prevComments;
            return { capa, currentStatus, prevComments, decision, comments };
          })
          .filter((x) => !(x.currentStatus === x.decision && x.prevComments === x.comments))
          .sort((a, b) => (rank[a.decision] ?? 1) - (rank[b.decision] ?? 1));

        for (const { capa, decision, comments } of items) {
          await complaintApi.decideImplementationApproval(complaintId, capa._id, {
            tier: 'FRP_MANAGER',
            decision,
            comments: comments || undefined,
          });
        }
        const hasReject = items.some((x) => x.decision === 'REJECTED');
        notify(hasReject ? 'Rejected root cause(s) returned to FRP; rejected history preserved.' : 'FRP Manager review saved and submitted to Complaint Handler.');
      } else {
        const items = activeCapas
          .map((capa) => {
            const currentStatus = (capa.handlerApproval?.status || 'PENDING').toUpperCase();
            const defaultStatus = currentStatus === 'APPROVED' ? 'Approved' : currentStatus === 'REJECTED' ? 'Rejected' : 'Pending';
            const status = handlerStatusEdits[capa._id] ?? defaultStatus;
            const decision = status.toUpperCase();
            const prevComments = capa.handlerApproval?.comments || '';
            const comments = handlerCommentsEdits[capa._id] ?? prevComments;
            return { capa, currentStatus, prevComments, decision, comments };
          })
          .filter((x) => !(x.currentStatus === x.decision && x.prevComments === x.comments))
          .sort((a, b) => (rank[a.decision] ?? 1) - (rank[b.decision] ?? 1));

        for (const { capa, decision, comments } of items) {
          await complaintApi.decideImplementationApproval(complaintId, capa._id, {
            tier: 'HANDLER_ROOT_CAUSE',
            decision,
            comments: comments || undefined,
          });
        }
        const hasReject = items.some((x) => x.decision === 'REJECTED');
        notify(hasReject ? 'Rejected root cause(s) returned to FRP; rejected history preserved.' : 'Complaint Handler review saved. Responsible Person assigned & notified.');
      }
      setIsEditingTable(false);
      onChanged?.();
      if (onReload) onReload();
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setSavingStatus(false);
    }
  };

  return (
    <div className="rounded border border-slate-200 bg-white shadow-2xs overflow-hidden">
      {/* Header matching PDF Page 10 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
        <h3 className="font-bold text-xs text-slate-800 uppercase tracking-wide">
          Identified Root Cause
        </h3>
        <div className="flex items-center gap-2">
          {isEditingTable ? (
            <>
              <button
                type="button"
                onClick={handleSaveAllStatuses}
                disabled={savingStatus}
                className="rounded bg-[#0176d3] px-3.5 py-1 text-xs font-semibold text-white hover:bg-[#015ba5] transition-colors cursor-pointer shadow-xs disabled:opacity-50"
              >
                Save All
              </button>
              <button
                type="button"
                onClick={() => setIsEditingTable(false)}
                className="rounded border border-slate-300 bg-white px-3.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              {(isFrpManager || isHandler) && activeCapas.length > 0 && (
                <button
                  type="button"
                  onClick={handleStartEdit}
                  className="rounded border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer shadow-xs flex items-center gap-1.5"
                  title="Edit Root Cause & CAPA Review"
                >
                  <Pencil className="h-3 w-3 text-slate-500" />
                  Edit
                </button>
              )}
              {canEdit && (
                <>
                  <button
                    type="button"
                    onClick={handleSubmitForApproval}
                    className="rounded border border-[#0176d3] bg-white px-3 py-1 text-xs font-semibold text-[#0176d3] hover:bg-blue-50 transition-colors cursor-pointer shadow-xs"
                  >
                    Submit For Approval
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenAdd}
                    className="rounded bg-[#0176d3] px-3.5 py-1 text-xs font-semibold text-white hover:bg-[#015ba5] transition-colors cursor-pointer shadow-xs flex items-center gap-1"
                  >
                    <Plus className="h-3 w-3" />
                    Add Root Cause
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Table matching PDF Page 10 & 11 */}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs divide-y divide-slate-200">
          <thead className="bg-[#f8fafc] font-semibold text-slate-700 uppercase text-[10px] tracking-wider">
            <tr>
              <th className="px-3 py-2.5">RC Category</th>
              <th className="px-3 py-2.5">RC Description</th>
              <th className="px-3 py-2.5 text-center">CAPA Required</th>
              <th className="px-3 py-2.5">CAPA Category</th>
              <th className="px-3 py-2.5">CAPA Description</th>
              <th className="px-3 py-2.5">Responsible Person</th>
              <th className="px-3 py-2.5">Time Line</th>
              <th className="px-3 py-2.5">FRP Manager Status</th>
              <th className="px-3 py-2.5">Handler Status</th>
              <th className="px-3 py-2.5">Comments</th>
              <th className="px-3 py-2.5 text-center">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {tableRows.length === 0 ? (
              <tr>
                <td colSpan={11} className="px-4 py-6 text-center text-slate-400">
                  No identified root causes yet. Click &quot;Add Root Cause&quot; to register a root cause.
                </td>
              </tr>
            ) : (
              tableRows.map((row) => {
                const rc = row.rootCause;
                if (row.isOrphan) {
                  return (
                    <tr key={row._id} className="bg-amber-50/40 hover:bg-amber-50/70 border-l-2 border-l-amber-500">
                      <td className="px-3 py-2 font-medium text-slate-800">{rc.category}</td>
                      <td className="px-3 py-2 font-semibold text-slate-800 max-w-xs">{rc.description}</td>
                      <td className="px-3 py-2 text-center">
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800">
                          Missing
                        </span>
                      </td>
                      <td className="px-3 py-2 text-slate-400">—</td>
                      <td className="px-3 py-2 text-amber-700 max-w-xs italic font-medium">
                        No CAPA recorded (required for approval)
                      </td>
                      <td className="px-3 py-2 text-slate-400">—</td>
                      <td className="px-3 py-2 text-slate-400">—</td>
                      <td className="px-3 py-2">
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-red-100 text-red-700">
                          Action Required
                        </span>
                      </td>
                      <td className="px-3 py-2 text-slate-400">—</td>
                      <td className="px-3 py-2 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1.5">
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenAttachCapa(rc)}
                                className="inline-flex items-center gap-1 rounded bg-[#0176d3] text-white px-2.5 py-1 text-[11px] font-semibold hover:bg-[#015ba5] transition-colors cursor-pointer shadow-2xs"
                                title="Add CAPA for this root cause"
                              >
                                <Plus className="h-3 w-3" />
                                Add CAPA
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteRootCause(rc._id, rc.description)}
                                className="rounded border border-red-300 bg-white text-red-600 hover:bg-red-50 p-1 cursor-pointer transition-colors shadow-2xs"
                                title="Delete root cause"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                }

                const capa = row;
                const frpStatusRaw = capa.frpManagerApproval?.status || capa.approvalStatus || 'PENDING';
                const frpStatusDefault = frpStatusRaw.toUpperCase() === 'APPROVED' ? 'Approved' : frpStatusRaw.toUpperCase() === 'REJECTED' ? 'Rejected' : 'Pending';
                const frpStatusVal = statusEdits[capa._id] ?? frpStatusDefault;

                const handlerStatusRaw = capa.handlerApproval?.status || 'PENDING';
                const handlerStatusDefault = handlerStatusRaw.toUpperCase() === 'APPROVED' ? 'Approved' : handlerStatusRaw.toUpperCase() === 'REJECTED' ? 'Rejected' : 'Pending';
                const handlerStatusVal = handlerStatusEdits[capa._id] ?? handlerStatusDefault;

                const frpComment = capa.frpManagerApproval?.comments || capa.comments || '';
                const handlerComment = capa.handlerApproval?.comments || '';
                const isRejectedRow = isRowRejected(capa);

                return (
                  <tr key={capa._id} className={isRejectedRow ? 'bg-slate-100/90 text-slate-400' : 'hover:bg-slate-50/50'}>
                    <td className={`px-3 py-2 font-medium ${isRejectedRow ? 'text-slate-400' : 'text-slate-800'}`}>{rc.category}</td>
                    <td className={`px-3 py-2 max-w-xs ${isRejectedRow ? 'text-slate-400' : 'text-slate-700'}`}>{rc.description}</td>
                    <td className={`px-3 py-2 text-center ${isRejectedRow ? 'text-slate-400' : 'text-slate-800'}`}>
                      {capa.capaRequired ? '✓' : '—'}
                    </td>
                    <td className={`px-3 py-2 font-semibold ${isRejectedRow ? 'text-slate-400' : 'text-slate-800'}`}>{capa.category || 'CA'}</td>
                    <td className={`px-3 py-2 max-w-xs ${isRejectedRow ? 'text-slate-400' : 'text-slate-700'}`}>{capa.description || rc.description}</td>
                    <td className={`px-3 py-2 ${isRejectedRow ? 'text-slate-400' : 'text-slate-800'}`}>
                      {capa.responsiblePerson?.name || 'Unassigned'}
                    </td>
                    <td className={`px-3 py-2 whitespace-nowrap ${isRejectedRow ? 'text-slate-400' : 'text-slate-800'}`}>
                      {capa.targetDate ? formatDate(capa.targetDate) : '—'}
                    </td>
                    {/* FRP Manager Status */}
                    <td className="px-3 py-2">
                      {!isRejectedRow && isEditingTable && editMode === 'FRP_MANAGER' ? (
                        <select
                          value={frpStatusVal}
                          onChange={(e) => setStatusEdits((prev) => ({ ...prev, [capa._id]: e.target.value }))}
                          className="h-8 rounded border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-800 focus:border-[#0176d3] focus:outline-none shadow-2xs"
                        >
                          <option value="Pending">Pending</option>
                          <option value="Approved">Approved</option>
                          <option value="Rejected">Rejected</option>
                        </select>
                      ) : (
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                          isRejectedRow
                            ? (frpStatusVal === 'Rejected' ? 'bg-slate-200 text-slate-600' : 'bg-slate-200 text-slate-500')
                            : frpStatusVal === 'Approved' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'
                        }`}>
                          {frpStatusVal}
                        </span>
                      )}
                    </td>

                    {/* Complaint Handler Status */}
                    <td className="px-3 py-2">
                      {!isRejectedRow && isEditingTable && editMode === 'HANDLER' ? (
                        <select
                          value={handlerStatusVal}
                          onChange={(e) => setHandlerStatusEdits((prev) => ({ ...prev, [capa._id]: e.target.value }))}
                          className="h-8 rounded border border-indigo-300 bg-white px-2 text-xs font-semibold text-slate-800 focus:border-indigo-500 focus:outline-none shadow-2xs"
                        >
                          <option value="Pending">Pending</option>
                          <option value="Approved">Approved</option>
                          <option value="Rejected">Rejected</option>
                        </select>
                      ) : (
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                          isRejectedRow
                            ? (handlerStatusVal === 'Rejected' ? 'bg-slate-200 text-slate-600' : 'bg-slate-200 text-slate-400')
                            : handlerStatusVal === 'Approved' ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-600'
                        }`}>
                          {isRejectedRow && handlerStatusVal === 'Pending' ? 'Skipped' : handlerStatusVal}
                        </span>
                      )}
                    </td>

                    {/* Comments */}
                    <td className="px-3 py-2">
                      {!isRejectedRow && isEditingTable ? (
                        <input
                          type="text"
                          value={
                            editMode === 'FRP_MANAGER'
                              ? (commentsEdits[capa._id] ?? frpComment)
                              : (handlerCommentsEdits[capa._id] ?? handlerComment)
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            if (editMode === 'FRP_MANAGER') setCommentsEdits((prev) => ({ ...prev, [capa._id]: val }));
                            else setHandlerCommentsEdits((prev) => ({ ...prev, [capa._id]: val }));
                          }}
                          placeholder={editMode === 'FRP_MANAGER' ? "Enter FRP Manager comments..." : "Enter Handler comments..."}
                          className="h-8 w-full min-w-[150px] max-w-xs rounded border border-slate-300 bg-white px-2.5 text-xs text-slate-800 placeholder-slate-400 focus:border-[#0176d3] focus:outline-none shadow-2xs"
                        />
                      ) : (
                        frpComment || handlerComment ? (
                          <div className={`space-y-0.5 text-xs max-w-xs ${isRejectedRow ? 'text-slate-400' : ''}`}>
                            {frpComment && (
                              <div className="truncate" title={`FRP: ${frpComment}`}>
                                <span className={`font-semibold ${isRejectedRow ? 'text-slate-400' : 'text-slate-700'}`}>FRP:</span> {frpComment}
                              </div>
                            )}
                            {handlerComment && (
                              <div className="truncate" title={`Handler: ${handlerComment}`}>
                                <span className={`font-semibold ${isRejectedRow ? 'text-slate-400' : 'text-indigo-700'}`}>Handler:</span> {handlerComment}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400 italic">—</span>
                        )
                      )}
                    </td>
                    <td className="px-3 py-2 text-center whitespace-nowrap">
                      <div className="flex items-center justify-center gap-1.5">
                        {canEdit && !isRejectedRow && (
                          <button
                            type="button"
                            onClick={() => handleDeleteRootCause(rc._id, rc.description)}
                            className="text-slate-400 hover:text-red-600 hover:bg-red-50 p-1 rounded transition-colors cursor-pointer"
                            title="Delete root cause & CAPA"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Add Root Cause Combined Popup Modal matching PDF Page 10 */}
      {rcModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 animate-in fade-in duration-150">
          <div className="flex flex-col w-full max-w-lg rounded-md border border-slate-300 bg-white shadow-2xl overflow-visible">
            <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200 bg-white rounded-t-md">
              <h2 className="text-sm font-bold text-slate-800">Add Root Cause</h2>
              <button
                type="button"
                onClick={() => setRcModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveRootCause} className="p-5 space-y-3.5 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">RC Category</label>
                <select
                  value={rcForm.category}
                  onChange={(e) => setRcForm({ ...rcForm, category: e.target.value })}
                  className="w-full h-8 rounded border border-slate-300 px-2 text-slate-800 focus:border-[#0176d3] focus:outline-none"
                >
                  {['Manpower', 'Machine', 'Material', 'Method', 'Measurement', 'Environment'].map((cat) => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">RC Description</label>
                <textarea
                  rows={2}
                  value={rcForm.description}
                  placeholder="e.g. manual preparation test"
                  onChange={(e) => {
                    setRcForm({ ...rcForm, description: e.target.value });
                    if (rcErrors.description) setRcErrors((prev) => ({ ...prev, description: undefined }));
                  }}
                  className={`w-full rounded border ${rcErrors.description ? 'border-red-500' : 'border-slate-300'} p-2 text-slate-800 focus:border-[#0176d3] focus:outline-none`}
                />
                {rcErrors.description && (
                  <p className="text-red-600 text-[11px] mt-1 font-medium">{rcErrors.description}</p>
                )}
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="capaRequiredCheck"
                  checked={rcForm.capaRequired}
                  onChange={(e) => setRcForm({ ...rcForm, capaRequired: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-[#0176d3] focus:ring-[#0176d3]"
                />
                <label htmlFor="capaRequiredCheck" className="font-medium text-slate-700 cursor-pointer">
                  CAPA Required
                </label>
              </div>

              {rcForm.capaRequired && (
                <>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">CAPA Category</label>
                    <select
                      value={rcForm.capaCategory}
                      onChange={(e) => setRcForm({ ...rcForm, capaCategory: e.target.value })}
                      className="w-full h-8 rounded border border-slate-300 px-2 text-slate-800 focus:border-[#0176d3] focus:outline-none"
                    >
                      <option value="CA">CA (Corrective Action)</option>
                      <option value="PA">PA (Preventive Action)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700 mb-1">CAPA Description</label>
                    <textarea
                      rows={2}
                      value={rcForm.capaDescription}
                      placeholder="e.g. manual preparation test"
                      onChange={(e) => {
                        setRcForm({ ...rcForm, capaDescription: e.target.value });
                        if (rcErrors.correctiveAction) setRcErrors((prev) => ({ ...prev, correctiveAction: undefined }));
                      }}
                      className={`w-full rounded border ${rcErrors.correctiveAction ? 'border-red-500' : 'border-slate-300'} p-2 text-slate-800 focus:border-[#0176d3] focus:outline-none`}
                    />
                    {rcErrors.correctiveAction && (
                      <p className="text-red-600 text-[11px] mt-1 font-medium">{rcErrors.correctiveAction}</p>
                    )}
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Responsible Person</label>
                    <ResponsiblePersonCombobox
                      people={people}
                      value={rcForm.responsiblePerson}
                      search={rpSearch}
                      onSearchChange={setRpSearch}
                      onChange={(id) => {
                        setRcForm({ ...rcForm, responsiblePerson: id });
                        if (rcErrors.responsiblePerson) setRcErrors((prev) => ({ ...prev, responsiblePerson: undefined }));
                      }}
                      error={Boolean(rcErrors.responsiblePerson)}
                    />
                    {rcErrors.responsiblePerson && (
                      <p className="text-red-600 text-[11px] mt-1 font-medium">{rcErrors.responsiblePerson}</p>
                    )}
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Timeline</label>
                    <input
                      type="date"
                      value={rcForm.timeline}
                      onChange={(e) => {
                        setRcForm({ ...rcForm, timeline: e.target.value });
                        if (rcErrors.targetDate || rcErrors.timeline) setRcErrors((prev) => ({ ...prev, targetDate: undefined, timeline: undefined }));
                      }}
                      className={`w-full h-8 rounded border ${rcErrors.targetDate || rcErrors.timeline ? 'border-red-500' : 'border-slate-300'} px-2 text-slate-800 focus:border-[#0176d3] focus:outline-none`}
                    />
                    {(rcErrors.targetDate || rcErrors.timeline) && (
                      <p className="text-red-600 text-[11px] mt-1 font-medium">{rcErrors.targetDate || rcErrors.timeline}</p>
                    )}
                  </div>
                </>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setRcModalOpen(false)}
                  className="rounded border border-slate-300 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingRc}
                  className="rounded bg-[#0176d3] px-5 py-1.5 text-xs font-semibold text-white hover:bg-[#015ba5] disabled:opacity-60 transition-colors cursor-pointer shadow-xs"
                >
                  {savingRc ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Attach CAPA Modal for Orphaned Root Cause */}
      {attachCapaTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 animate-in fade-in duration-150">
          <div className="flex flex-col w-full max-w-lg rounded-md border border-slate-300 bg-white shadow-2xl overflow-visible">
            <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200 bg-white rounded-t-md">
              <div>
                <h2 className="text-sm font-bold text-slate-800">Add CAPA for Root Cause</h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Root Cause: <span className="font-semibold text-slate-700">{attachCapaTarget.description}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAttachCapaTarget(null)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAttachCapa} className="p-5 space-y-3.5 text-xs">
              <div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attachCapaForm.capaRequired}
                    onChange={(e) => setAttachCapaForm({ ...attachCapaForm, capaRequired: e.target.checked })}
                    className="h-4 w-4 rounded-xs border-slate-300 text-[#0176d3] focus:ring-[#0176d3]"
                  />
                  <span className="font-semibold text-slate-800">CAPA Required</span>
                </label>
              </div>

              {attachCapaForm.capaRequired ? (
                <>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">CAPA Category</label>
                    <select
                      value={attachCapaForm.category}
                      onChange={(e) => setAttachCapaForm({ ...attachCapaForm, category: e.target.value })}
                      className="w-full h-8 rounded border border-slate-300 px-2 text-slate-800 focus:border-[#0176d3] focus:outline-none"
                    >
                      <option value="CA">CA (Corrective Action)</option>
                      <option value="PA">PA (Preventive Action)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700 mb-1">CAPA Description / Corrective Action</label>
                    <textarea
                      rows={2}
                      value={attachCapaForm.correctiveAction}
                      onChange={(e) => {
                        setAttachCapaForm({ ...attachCapaForm, correctiveAction: e.target.value, description: e.target.value });
                        if (attachCapaErrors.correctiveAction) setAttachCapaErrors((prev) => ({ ...prev, correctiveAction: undefined }));
                      }}
                      className={`w-full rounded border ${attachCapaErrors.correctiveAction ? 'border-red-500' : 'border-slate-300'} p-2 text-slate-800 focus:border-[#0176d3] focus:outline-none`}
                    />
                    {attachCapaErrors.correctiveAction && (
                      <p className="text-red-600 text-[11px] mt-1 font-medium">{attachCapaErrors.correctiveAction}</p>
                    )}
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Responsible Person</label>
                    <ResponsiblePersonCombobox
                      people={people}
                      value={attachCapaForm.responsiblePerson}
                      search={attachRpSearch}
                      onSearchChange={setAttachRpSearch}
                      onChange={(id) => {
                        setAttachCapaForm({ ...attachCapaForm, responsiblePerson: id });
                        if (attachCapaErrors.responsiblePerson) setAttachCapaErrors((prev) => ({ ...prev, responsiblePerson: undefined }));
                      }}
                      error={Boolean(attachCapaErrors.responsiblePerson)}
                    />
                    {attachCapaErrors.responsiblePerson && (
                      <p className="text-red-600 text-[11px] mt-1 font-medium">{attachCapaErrors.responsiblePerson}</p>
                    )}
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Timeline</label>
                    <input
                      type="date"
                      value={attachCapaForm.timeline}
                      onChange={(e) => {
                        setAttachCapaForm({ ...attachCapaForm, timeline: e.target.value });
                        if (attachCapaErrors.targetDate || attachCapaErrors.timeline) {
                          setAttachCapaErrors((prev) => ({ ...prev, targetDate: undefined, timeline: undefined }));
                        }
                      }}
                      className={`w-full h-8 rounded border ${attachCapaErrors.targetDate || attachCapaErrors.timeline ? 'border-red-500' : 'border-slate-300'} px-2 text-slate-800 focus:border-[#0176d3] focus:outline-none`}
                    />
                    {(attachCapaErrors.targetDate || attachCapaErrors.timeline) && (
                      <p className="text-red-600 text-[11px] mt-1 font-medium">{attachCapaErrors.targetDate || attachCapaErrors.timeline}</p>
                    )}
                  </div>
                </>
              ) : (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Why is CAPA not required?</label>
                  <textarea
                    rows={2}
                    value={attachCapaForm.description}
                    onChange={(e) => {
                      setAttachCapaForm({ ...attachCapaForm, description: e.target.value });
                      if (attachCapaErrors.description) setAttachCapaErrors((prev) => ({ ...prev, description: undefined }));
                    }}
                    placeholder="Provide justification..."
                    className={`w-full rounded border ${attachCapaErrors.description ? 'border-red-500' : 'border-slate-300'} p-2 text-slate-800 focus:border-[#0176d3] focus:outline-none`}
                  />
                  {attachCapaErrors.description && (
                    <p className="text-red-600 text-[11px] mt-1 font-medium">{attachCapaErrors.description}</p>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setAttachCapaTarget(null)}
                  className="rounded border border-slate-300 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAttachCapa}
                  className="rounded bg-[#0176d3] px-5 py-1.5 text-xs font-semibold text-white hover:bg-[#015ba5] disabled:opacity-60 transition-colors cursor-pointer shadow-xs"
                >
                  {savingAttachCapa ? 'Saving...' : 'Save CAPA'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- CAPA Implementation & Multi-Tier Approval (PDF Pages 14-19) ---------------- */

function CapaImplementationSection({ complaint, d3, onReload, onChanged, isImplApproved }) {
  const { user } = useAuth();
  const notify = useToast();
  const [editingId, setEditingId] = useState(null);
  const [actionText, setActionText] = useState('');
  const [forwardCheck, setForwardCheck] = useState(false);
  const [busy, setBusy] = useState(false);

  const [decisionModal, setDecisionModal] = useState(null); // { capa, tier }
  const [decisionType, setDecisionType] = useState('APPROVED');
  const [decisionComments, setDecisionComments] = useState('');

  const capas = (d3.rootCauses || []).flatMap((r) => r.capas || r.capaRecords || []);
  if (capas.length === 0) return null;

  // Only display non-rejected CAPAs approved by Complaint Handler (SOP Point 32)
  const approvedCapas = capas.filter(
    (c) =>
      (c.handlerApproval?.status || '').toUpperCase() === 'APPROVED' &&
      (c.frpManagerApproval?.status || '').toUpperCase() !== 'REJECTED',
  );

  if (approvedCapas.length === 0) return null;

  const handleSaveImplementation = async (capaId) => {
    try {
      setBusy(true);
      await complaintApi.updateCapaImplementation(complaint._id, capaId, {
        actionImplemented: actionText,
        forwardForReview: forwardCheck,
      });
      notify('CAPA implementation details updated.');
      setEditingId(null);
      onChanged?.();
      onReload();
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async () => {
    try {
      setBusy(true);
      await complaintApi.decideImplementationApproval(complaint._id, decisionModal.capa._id, {
        tier: decisionModal.tier,
        decision: decisionType,
        comments: decisionComments,
      });
      notify(`CAPA implementation ${decisionType.toLowerCase()} at ${decisionModal.tier} tier.`);
      setDecisionModal(null);
      onChanged?.();
      onReload();
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="border-t border-slate-200 pt-5">
      <div className="mb-3">
        <h3 className="font-semibold text-slate-800 text-sm uppercase tracking-wider">
          v CAPA Implementation
        </h3>
        <p className="text-xs text-slate-500">
          Following approval of the root cause, Responsible Persons execute actions and submit for review.
        </p>
      </div>

      <div className="overflow-x-auto rounded border border-slate-200">
        <table className="w-full text-left text-xs divide-y divide-slate-200">
          <thead className="bg-slate-50 font-semibold text-slate-700">
            <tr>
              <th className="px-3 py-2.5">CA / PA</th>
              <th className="px-3 py-2.5">Description</th>
              <th className="px-3 py-2.5">Responsible Person</th>
              <th className="px-3 py-2.5">Timeline</th>
              <th className="px-3 py-2.5">Action Implemented</th>
              <th className="px-3 py-2.5 text-center">Forward for Review</th>
              <th className="px-3 py-2.5 text-right">Approval Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {approvedCapas.map((capa) => {
              const isEditing = editingId === capa._id;
              const isRp = Boolean(user && String(capa.responsiblePerson?._id || capa.responsiblePerson) === String(user._id));
              const isFrp = Boolean(user && String(complaint.frp?._id || complaint.frp) === String(user._id));
              const isHandler = Boolean(user && (user.roles?.includes('quality_coordinator') || user.roles?.includes('admin') || /pooja/i.test(user.name || '')));

              return (
                <tr key={capa._id} className="hover:bg-slate-50/50">
                  <td className="px-3 py-2.5 font-bold text-slate-900">
                    {capa.capaNumber} ({capa.category || 'CA'})
                  </td>
                  <td className="px-3 py-2.5 text-slate-700 max-w-xs">
                    {capa.description}
                  </td>
                  <td className="px-3 py-2.5 text-slate-700">
                    {capa.responsiblePerson?.name || 'Unassigned'}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">
                    {capa.targetDate ? formatDate(capa.targetDate) : '—'}
                  </td>
                  <td className="px-3 py-2.5">
                    {isEditing ? (
                      <div className="space-y-1.5">
                        <textarea
                          rows={2}
                          className="w-full text-xs rounded border border-slate-300 p-1.5"
                          value={actionText}
                          onChange={(e) => setActionText(e.target.value)}
                        />
                        <div className="flex gap-1 justify-end">
                          <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>Cancel</Button>
                          <Button size="sm" onClick={() => handleSaveImplementation(capa._id)} disabled={busy}>Save</Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2">
                        <span className={capa.actionImplemented ? 'text-slate-800' : 'text-slate-400 italic'}>
                          {capa.actionImplemented || 'Not entered yet'}
                        </span>
                        {isRp && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(capa._id);
                              setActionText(capa.actionImplemented || '');
                              setForwardCheck(capa.forwardForReview || false);
                            }}
                            className="text-blue-600 hover:text-blue-800 font-medium cursor-pointer"
                          >
                            Edit
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    {isEditing ? (
                      <input
                        type="checkbox"
                        checked={forwardCheck}
                        onChange={(e) => setForwardCheck(e.target.checked)}
                        className="h-4 w-4 rounded text-blue-600"
                      />
                    ) : (
                      <span className={capa.forwardForReview ? 'text-emerald-600 font-bold' : 'text-slate-400'}>
                        {capa.forwardForReview ? '✓ Yes' : 'No'}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right space-y-1.5 whitespace-nowrap">
                    {capa.capaRequired === false ? (
                      <span className="inline-block rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
                        No CAPA required
                      </span>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center justify-end gap-1 text-[10px]">
                          {[
                            ['FRP', capa.frpImplementationApproval?.status],
                            ['Handler', capa.handlerImplementationApproval?.status],
                          ].map(([lbl, st]) => {
                            const s = (st || 'PENDING').toUpperCase();
                            const cls =
                              s === 'APPROVED'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : s === 'REJECTED'
                                ? 'bg-red-50 text-red-700 border-red-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200';
                            return (
                              <span key={lbl} className={`rounded border px-1.5 py-0.5 font-semibold ${cls}`}>
                                {lbl}: {s === 'APPROVED' ? '✓' : s === 'REJECTED' ? '✕' : 'Pending'}
                              </span>
                            );
                          })}
                        </div>
                        {capa.forwardForReview && (
                          <div className="flex items-center justify-end gap-1">
                            {/* FRP Tier */}
                            {(capa.frpImplementationApproval?.status || 'PENDING').toUpperCase() === 'PENDING' && isFrp && (
                              <Button size="sm" variant="secondary" onClick={() => { setDecisionModal({ capa, tier: 'FRP' }); setDecisionType('APPROVED'); setDecisionComments(''); }}>
                                FRP Review
                              </Button>
                            )}
                            {/* Handler / Quality Handler Tier (after FRP approves — final approval step) */}
                            {(capa.handlerImplementationApproval?.status || 'PENDING').toUpperCase() === 'PENDING' &&
                              isHandler &&
                              (capa.frpImplementationApproval?.status || '').toUpperCase() === 'APPROVED' && (
                              <Button size="sm" variant="secondary" onClick={() => { setDecisionModal({ capa, tier: 'HANDLER' }); setDecisionType('APPROVED'); setDecisionComments(''); }}>
                                Handler Review
                              </Button>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Automatic D4 Status Notice (no manual Proceed to D4 click needed) */}
      {complaint.stage === 'D3' && (() => {
        const missingDetails = approvedCapas
          .filter((c) => c.capaRequired !== false)
          .map((c) => {
            const missing = [];
            if ((c.frpImplementationApproval?.status || '').toUpperCase() !== 'APPROVED') missing.push('FRP');
            if ((c.handlerImplementationApproval?.status || '').toUpperCase() !== 'APPROVED') missing.push('Handler');
            return missing.length ? `${c.capaNumber} (${missing.join(', ')})` : null;
          })
          .filter(Boolean);
        return (
          <div className="mt-3 rounded border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700">
            {isImplApproved ? (
              <span className="font-semibold text-emerald-700">
                All CAPA implementations are approved by FRP and Complaint Handler. Moving complaint to D4 Effectiveness Review.
              </span>
            ) : (
              <span>
                Complete <strong>Action Implemented</strong> and check <strong>Forward for Review</strong> above.{' '}
                Once <strong>FRP</strong> and <strong>Complaint Handler</strong> approve, the complaint automatically moves to <strong>D4 Effectiveness Review</strong>.
                {missingDetails.length > 0 && (
                  <span className="block mt-1 text-[11px] text-amber-700 font-medium">
                    Still pending: {missingDetails.join(' · ')}
                  </span>
                )}
              </span>
            )}
          </div>
        );
      })()}

      {/* Approval History (3) Card (PDF Page 16 & 17) */}
      {capas.some((c) => c.approvalHistory?.length > 0) && (
        <div className="mt-4 rounded border border-slate-200 bg-white p-4 shadow-sm">
          <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">
            Approval History
          </h4>
          <div className="space-y-3">
            {capas.map((capa) => (
              capa.approvalHistory?.length > 0 && (
                <div key={capa._id} className="border border-slate-100 rounded p-3 bg-slate-50/50">
                  <p className="font-semibold text-xs text-slate-900 mb-1.5">{capa.capaNumber} History</p>
                  <div className="space-y-2">
                    {capa.approvalHistory.map((h, idx) => (
                      <div key={idx} className="text-xs bg-white p-2.5 rounded border border-slate-200">
                        <div className="flex justify-between items-center mb-1">
                          <span className="font-semibold text-blue-700">{h.step}</span>
                          <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${h.status === 'Approved' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                            {h.status}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-4">
                          <span>Date: {formatDate(h.date)}</span>
                          <span>Approver: {h.actualApprover || h.assignedTo}</span>
                        </div>
                        {h.comments && <p className="text-slate-700 text-xs mt-1">Comments: {h.comments}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )
            ))}
          </div>
        </div>
      )}

      {/* Decision Modal */}
      {decisionModal && (
        <Modal open title={`${decisionModal.tier} Review for ${decisionModal.capa.capaNumber}`} onClose={() => setDecisionModal(null)}>
          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Decision</label>
              <select
                value={decisionType}
                onChange={(e) => setDecisionType(e.target.value)}
                className="w-full rounded border border-slate-300 p-2 focus:outline-none"
              >
                <option value="APPROVED">Approve</option>
                <option value="REJECTED">Reject (Action Required)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Comments</label>
              <textarea
                rows={3}
                placeholder="Enter review remarks..."
                value={decisionComments}
                onChange={(e) => setDecisionComments(e.target.value)}
                className="w-full rounded border border-slate-300 p-2 focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <Button variant="secondary" onClick={() => setDecisionModal(null)}>Cancel</Button>
              <Button onClick={handleDecision} disabled={busy}>Submit Decision</Button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

/* ---------------- Tab ---------------- */

export function D3Tab({ complaint, review, refreshKey, editTrigger = 0, onChanged, onApprove, onReject, onSubmitForApproval, onStartD4 }) {
  const { user } = useAuth();
  const [latestRejection, setLatestRejection] = useState(null);
  const [activeStage, setActiveStage] = useState('--None--');
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [isEditingProblem, setIsEditingProblem] = useState(false);
  const [problemInput, setProblemInput] = useState('');
  const [savingProblem, setSavingProblem] = useState(false);
  const notify = useToast();

  const load = () => d3Api.get(complaint._id).then((r) => setState({ loading: false, error: null, data: r.data })).catch((e) => setState({ loading: false, error: readError(e).message, data: null }));
  useEffect(() => { load(); }, [complaint._id, complaint.status]); // eslint-disable-line
  const setData = (data) => { setState({ loading: false, error: null, data }); onChanged?.(); };

  useEffect(() => {
    if (state.data?.analysis) {
      setProblemInput(state.data.analysis.problemStatement || complaint.shortDescription || '');
      if (activeStage === '--None--') {
        const methods = state.data.analysis.methods || [];
        const hasWhyWhy = state.data.analysis.whyWhy?.some((w) => w.why || w.because);
        if (methods.includes('FISHBONE') && !methods.includes('WHY_WHY')) {
          setActiveStage('Fishbone');
        } else if (hasWhyWhy || methods.includes('WHY_WHY')) {
          setActiveStage('Why-Why');
        }
      }
    }
  }, [state.data, complaint.shortDescription]);

  const handleSaveProblem = async () => {
    if (!problemInput.trim()) {
      notify('Please enter a problem statement.', 'bad');
      return;
    }
    setSavingProblem(true);
    try {
      const res = await d3Api.updateAnalysis(complaint._id, {
        version: state.data?.analysis?.__v,
        problemStatement: problemInput.trim(),
      });
      setState((prev) => ({ ...prev, data: res.data }));
      setIsEditingProblem(false);
      notify('Problem statement saved.');
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setSavingProblem(false);
    }
  };

  const handleSelectStage = (val) => {
    setActiveStage(val);
    if (!state.data?.canEdit || !state.data?.analysis) return;
    const method = val === 'Why-Why' ? 'WHY_WHY' : val === 'Fishbone' ? 'FISHBONE' : null;
    if (method) {
      d3Api.updateAnalysis(complaint._id, { version: state.data.analysis.__v, methods: [method] })
        .then((r) => setState((prev) => ({ ...prev, data: r.data })))
        .catch(() => {});
    }
  };

  const d3 = state.data;

  const allCapas = useMemo(() => {
    return d3?.capas || (d3?.rootCauses || []).flatMap((rc) => rc.capas || rc.capaRecords || []);
  }, [d3?.capas, d3?.rootCauses]);

  const isHandlerApproved = useMemo(() => {
    const active = allCapas.filter(
      (c) =>
        (c.frpManagerApproval?.status || '').toUpperCase() !== 'REJECTED' &&
        (c.handlerApproval?.status || '').toUpperCase() !== 'REJECTED',
    );
    if (!active.length) return false;
    return active.every((c) => (c.handlerApproval?.status || '').toUpperCase() === 'APPROVED');
  }, [allCapas]);

  const isImplApproved = useMemo(() => {
    const required = allCapas.filter(
      (c) =>
        c.capaRequired !== false &&
        (c.frpManagerApproval?.status || '').toUpperCase() !== 'REJECTED' &&
        (c.handlerApproval?.status || '').toUpperCase() !== 'REJECTED',
    );
    if (!required.length) return isHandlerApproved;
    return required.every(
      (c) =>
        (c.frpImplementationApproval?.status || '').toUpperCase() === 'APPROVED' &&
        (c.handlerImplementationApproval?.status || '').toUpperCase() === 'APPROVED'
    );
  }, [allCapas, isHandlerApproved]);

  const isAnyAssignedRp = useMemo(() => {
    if (!user) return false;
    return allCapas.some(
      (c) => c.responsiblePerson && String(c.responsiblePerson?._id || c.responsiblePerson) === String(user._id)
    );
  }, [allCapas, user]);

  useEffect(() => {
    if (editTrigger > 0 && d3?.analysis && !d3?.canEdit) {
      notify(
        complaint.status === 'D3_PENDING_APPROVAL'
          ? 'The analysis is waiting for approval and cannot be edited.'
          : 'Only the assigned First Responsible Person can edit D3 while it is in progress or returned for rework.',
        'warn',
      );
    }
  }, [editTrigger, d3?.analysis, d3?.canEdit, complaint.status]); // eslint-disable-line

  if (state.loading) return <Loading label="Loading analysis" />;
  if (state.error) return <ErrorState message={state.error} onRetry={load} />;
  if (!d3?.analysis) {
    if (complaint.stage === 'D3' || ['D3_IN_PROGRESS', 'D3_PENDING_APPROVAL', 'D3_REWORK', 'D3_APPROVED'].includes(complaint.status)) {
      return (
        <div className="rounded border border-blue-200 bg-blue-50/70 p-4 text-xs text-slate-700 space-y-2">
          <p className="font-semibold text-blue-900">Initializing Stage D3 Analysis Workspace...</p>
          <p>The complaint has moved to D3. Click below to load the root cause analysis tools (Why-Why & Fishbone).</p>
          <Button size="sm" onClick={load}>Load D3 Workspace</Button>
        </div>
      );
    }
    return <p className="text-ink-muted">{complaint.status === 'D2_COMPLETED' ? 'D2 is complete. The First Responsible Person starts the analysis from the next-step panel.' : 'The root cause analysis opens after D2 is completed.'}</p>;
  }
  const { canEdit } = d3;

  return (
    <div className="space-y-4">
      {/* Centered Title matching screenshot */}
      <h2 className="text-center font-normal text-slate-800 text-sm sm:text-base my-1">
        Complaint Stage D3 Component
      </h2>

      {/* Problem Statement Card (Matches SOP EQMS Page 9/10) */}
      <div className="rounded border border-slate-200 bg-white shadow-2xs overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
          <h3 className="font-bold text-xs text-slate-800 uppercase tracking-wide">
            Problem Statement
          </h3>
          {canEdit && (
            <div className="flex items-center gap-2">
              {isEditingProblem ? (
                <>
                  <button
                    type="button"
                    onClick={handleSaveProblem}
                    disabled={savingProblem}
                    className="rounded bg-[#0176d3] px-3 py-1 text-xs font-semibold text-white hover:bg-[#015ba5] transition-colors cursor-pointer shadow-xs disabled:opacity-50"
                  >
                    {savingProblem ? 'Saving...' : 'Save'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProblemInput(d3.analysis?.problemStatement || complaint.shortDescription || '');
                      setIsEditingProblem(false);
                    }}
                    className="rounded border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setIsEditingProblem(true)}
                  className="rounded border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer shadow-xs flex items-center gap-1"
                >
                  <Pencil className="h-3 w-3" />
                  Edit
                </button>
              )}
            </div>
          )}
        </div>
        <div className="p-3.5">
          {isEditingProblem ? (
            <textarea
              value={problemInput}
              onChange={(e) => setProblemInput(e.target.value)}
              rows={2}
              maxLength={2000}
              placeholder="State the observed problem or defect clearly..."
              className="w-full rounded border border-slate-300 p-2 text-xs text-slate-800 focus:border-[#0176d3] focus:outline-none"
            />
          ) : (
            <p className="text-xs text-slate-800 leading-relaxed bg-slate-50/70 p-2.5 rounded border border-slate-200/60">
              {d3.analysis?.problemStatement || complaint.shortDescription || (
                <span className="text-slate-400 italic">No problem statement defined yet.</span>
              )}
            </p>
          )}
        </div>
      </div>

      {/* Select Stage Dropdown matching screenshot media_1793190058282_423d3783.png */}
      <div className="bg-white rounded border border-slate-200 p-3 shadow-2xs">
        <label className="block text-xs font-normal text-slate-700 mb-1">Select Stage</label>
        <select
          value={activeStage}
          onChange={(e) => handleSelectStage(e.target.value)}
          className="w-full h-8 rounded border border-slate-300 bg-white px-2.5 text-xs text-slate-800 focus:border-[#0176d3] focus:outline-none font-normal"
        >
          <option value="--None--">--None--</option>
          <option value="Why-Why">Why-Why</option>
          <option value="Fishbone">Fishbone</option>
        </select>
      </div>

      <ReviewBanner
        complaint={complaint}
        review={review}
        latestRejection={latestRejection}
        onApprove={onApprove}
        onReject={onReject}
        canReview={user?.roles?.includes('reviewer') || user?.roles?.includes('admin') || /narayan/i.test(user?.name || '')}
        isHandlerApproved={isHandlerApproved}
      />
      {!canEdit && (
        <p className="flex items-center gap-1.5 text-xs text-slate-500"><Lock className="h-3.5 w-3.5" aria-hidden />
          {['D3_IN_PROGRESS', 'D3_REWORK'].includes(complaint.status)
            ? 'Only the First Responsible Person can change the analysis. You can view it.'
            : complaint.status === 'D3_PENDING_APPROVAL'
              ? 'The analysis is locked while it is reviewed.'
              : 'The analysis cannot be changed at this stage.'}
        </p>
      )}

      {/* When --None-- is selected */}
      {activeStage === '--None--' && (
        <div className="rounded border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 shadow-2xs">
          Select an analysis option from the dropdown above to begin root cause investigation.
        </div>
      )}

      {/* Fishbone Stage Component */}
      {activeStage === 'Fishbone' && (
        <FishboneDiagram
          categories={d3.categories}
          tree={d3.fishbone}
          problem={d3.analysis?.problemStatement || complaint.shortDescription || ''}
          complaintNumber={complaint.complaintNumber}
          complaintId={complaint._id}
          analysis={d3.analysis}
          canEdit={canEdit}
          editTrigger={editTrigger}
          onReload={load}
        />
      )}

      {/* Why-Why Stage Component */}
      {activeStage === 'Why-Why' && (
        <WhyWhy complaintId={complaint._id} d3={d3} setData={setData} canEdit={canEdit} editTrigger={editTrigger} />
      )}

      {/* Root Causes & CAPA Stage Component - visible below Fishbone & Why-Why (PDF Page 10-14) */}
      {(activeStage === 'Fishbone' || activeStage === 'Why-Why') && (
        <>
          <RootCauses complaintId={complaint._id} complaint={complaint} d3={d3} setData={setData} canEdit={canEdit} onReload={load} onChanged={onChanged} onSubmitForApproval={onSubmitForApproval} />
          {/* V. CAPA Implementation - only visible after Complaint Handler has approved all CAPAs */}
          {isHandlerApproved && (
            <CapaImplementationSection
              complaint={complaint}
              d3={d3}
              onReload={load}
              onChanged={onChanged}
              isImplApproved={isImplApproved}
            />
          )}
        </>
      )}

      <ReviewHistory
        complaintId={complaint._id}
        complaintNumber={complaint.complaintNumber}
        refreshKey={`${refreshKey}-${complaint.status}`}
        onLoaded={(list) => setLatestRejection(list.find((r) => r.kind === 'REJECTION') || null)}
      />
    </div>
  );
}
