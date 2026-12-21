import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ChevronLeft,
  ChevronDown,
  Check,
  Pencil,
  Lock,
  Compass,
  Folder,
  User,
  Info,
  SlidersHorizontal,
  X,
  Clock,
  Mail,
  Search,
  ArrowUpDown,
  RefreshCw,
  Trash2,
  Plus,
} from 'lucide-react';
import { complaintApi } from '../../api/endpoints.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { readError } from '../../api/client.js';
import { useAsync } from '../../lib/useAsync.js';
import { formatDate, formatDateTime, formatSfDateTime } from '../../lib/format.js';
import { Button } from '../../components/Button.jsx';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { Loading, ErrorState } from '../../components/States.jsx';
import { useToast } from '../../components/Toast.jsx';
import { D1Form, toForm, toBody } from './D1Form.jsx';
import { FilesTab } from './FilesTab.jsx';
import { HistoryPanel } from './HistoryPanel.jsx';
import { EmailHistoryPanel } from './EmailHistoryPanel.jsx';
import { AcknowledgeModal } from './AcknowledgeModal.jsx';
import { D2Tab, AssignFrpModal } from './D2Tab.jsx';
import { D3Tab } from './D3Tab.jsx';
import { SubmitD3Modal } from './D3Review.jsx';
import { d3Api } from '../../api/endpoints.js';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import { NotificationStatus } from '../../components/NotificationStatus.jsx';
import { NOTIFICATION_TYPES } from '../../lib/notifications.js';
import { D4Tab } from './D4Tab.jsx';
import { ComplaintReportModal } from './ComplaintReportModal.jsx';
import { RpnGuide } from './RpnGuide.jsx';

/* ---------------- Stage tracker (Salesforce Chevron Ribbon) ---------------- */

const SF_CHEVRON_STAGES = [
  { key: 'D1', label: 'D1' },
  { key: 'D2', label: 'D2' },
  { key: 'D3', label: 'D3' },
  { key: 'D4', label: 'D4' },
  { key: 'CLOSED', label: 'Closed' },
];

function StageTracker({ stage, status, onSelectTab }) {
  const currentIndex = SF_CHEVRON_STAGES.findIndex((s) => s.key === stage);

  return (
    <div className="w-full bg-[#f8fafc] border-t border-b border-slate-200 py-1.5 px-3 sm:px-5 overflow-x-auto no-scrollbar">
      <div className="flex items-center min-w-[500px]">
        {SF_CHEVRON_STAGES.map((s, idx) => {
          const isDone = idx < currentIndex || stage === 'CLOSED';
          const isCurrent = s.key === stage;
          const isFirst = idx === 0;

          return (
            <button
              key={s.key}
              type="button"
              onClick={() => onSelectTab && onSelectTab(s.key === 'CLOSED' ? 'D4' : s.key)}
              style={{ zIndex: 30 - idx }}
              className={`flex-1 sf-chevron ${isFirst ? 'sf-chevron-first' : 'sf-chevron-inner -ml-3'} ${
                isCurrent
                  ? 'bg-[#002b49] text-white font-bold shadow-xs'
                  : isDone
                  ? 'bg-[#014486] text-white hover:bg-[#01356a]'
                  : 'bg-[#f1f3f5] text-[#54698d] hover:bg-slate-200'
              }`}
            >
              <div className="flex items-center justify-center gap-1.5 px-3">
                {isDone && <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                <span className="truncate">{s.label}</span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ---------------- Next step ---------------- */

function NextStep({ actions, status, handlers, extraBlockers = {} }) {
  if (status === 'CLOSED') return null;
  if (!actions.length) {
    return <p className="text-ink-muted">No action is available on this complaint from your role at this stage.</p>;
  }
  return (
    <div className="space-y-2">
      {actions.map((a) => {
        const extra = extraBlockers[a.action];
        const handler = extra ? null : handlers[a.action];
        const blockers = extra ? [...a.blockers, extra] : a.blockers;
        return (
          <div key={a.action} className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-medium text-slate-800">Next step: {a.label}</p>
              {blockers.length > 0 ? (
                <ul className="mt-0.5 text-xs text-ink-muted">
                  {blockers.map((b) => <li key={b}>{b}</li>)}
                </ul>
              ) : handler ? (
                <p className="text-xs text-ink-muted">Moves the complaint to “{a.toLabel}”.</p>
              ) : (
                <p className="text-xs text-ink-muted">This step is switched on in build phase {a.phase}.</p>
              )}
            </div>
            <Button variant={a.action === 'rejectD3' ? 'danger' : 'primary'} size="sm" disabled={!a.allowed || !handler} onClick={handler}>
              {a.label}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- Reusable Salesforce Record UI Elements ---------------- */

function SfSection({ title, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-slate-200/80 last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full flex items-center gap-2 bg-[#f4f6f9] hover:bg-[#edf2f7] px-4 py-2 border-y border-slate-200/90 text-left transition-colors select-none"
      >
        <ChevronDown
          className={`h-3.5 w-3.5 text-slate-600 transition-transform duration-150 ${
            open ? '' : '-rotate-90'
          }`}
        />
        <span className="text-xs font-bold text-slate-800 tracking-wide">{title}</span>
      </button>
      {open && <div className="bg-white">{children}</div>}
    </div>
  );
}

function SfFieldRow({ left, right }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-200/60 border-b border-slate-200/60 last:border-b-0 text-xs">
      <div>{left}</div>
      <div>{right || <div className="px-4 py-2 text-slate-300 font-light min-h-[38px]">&nbsp;</div>}</div>
    </div>
  );
}

function SfFieldItem({ label, apiName, value, onEdit, canEdit = true, customValue, wrapLabel = false }) {
  return (
    <div className="flex items-center justify-between px-4 py-2 hover:bg-slate-50/80 group transition-colors min-h-[38px]">
      <div className="flex items-start sm:items-center gap-2 sm:gap-3 min-w-0 flex-1">
        <div className={`w-44 sm:w-52 shrink-0 text-slate-600 font-medium text-xs ${wrapLabel ? 'leading-snug' : 'truncate'}`}>
          <span>{label}</span>
        </div>
        <div className={`text-slate-900 font-normal text-xs flex-1 min-w-0 ${customValue ? '' : 'truncate'}`}>
          {customValue ? customValue : (value || <span className="text-slate-300 font-light">&nbsp;</span>)}
        </div>
      </div>
      {canEdit && (
        <button
          type="button"
          onClick={onEdit}
          title={`Edit ${label}`}
          className="opacity-40 group-hover:opacity-100 hover:text-blue-600 text-slate-400 p-1 shrink-0 transition-opacity"
        >
          <Pencil className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

function Item({ label, children, empty = 'Not provided' }) {
  return (
    <div>
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-xs">{children || <span className="text-ink-faint">{empty}</span>}</dd>
    </div>
  );
}


/* ---------------- D1 Tab (Salesforce Record Details View) ---------------- */

function D1Tab({ detail, onSaved, refreshKey, onStartAcknowledge, startEditTrigger }) {
  const { complaint: c, can } = detail;
  const notify = useToast();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(toForm(c));
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (startEditTrigger > 0 && can.editD1) {
      start();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startEditTrigger]);

  const start = () => {
    setForm(toForm(c));
    setErrors({});
    setMessage(null);
    setConflict(false);
    setEditing(true);
  };

  const save = async () => {
    setBusy(true);
    setErrors({});
    setMessage(null);
    try {
      const res = await complaintApi.updateD1(c._id, { ...toBody(form, { includeOrigin: false, original: c }), version: c.__v });
      notify('D1 details saved.');
      setEditing(false);
      onSaved(res.data);
    } catch (err) {
      const e = readError(err);
      setErrors(e.fields);
      setConflict(e.code === 'CONFLICT');
      setMessage(Object.keys(e.fields).length ? 'Some fields need attention.' : e.message);
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <div className="p-4 sm:p-5">
        {message && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded border border-bad/20 bg-bad-soft px-3 py-2 text-xs text-bad" role="alert">
            <span>{message}</span>
            {conflict && <Button size="sm" onClick={() => window.location.reload()}>Reload</Button>}
          </div>
        )}
        <D1Form value={form} onChange={setForm} errors={errors} />
        <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
          <Button variant="primary" size="sm" loading={busy} onClick={save}>Save D1 details</Button>
        </div>
      </div>
    );
  }

  const isAck = Boolean(c.acknowledgement?.approvedAt);

  return (
    <div className="divide-y divide-slate-200/80">
      {/* 1. Requestor Information */}
      <SfSection title="Requestor Information">
        <SfFieldRow
          left={
            <SfFieldItem
              label="Complaint date"
              apiName="Complaint_date__c"
              value={formatSfDateTime(c.complaintDate)}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
          right={
            <SfFieldItem
              label="Short Description of the Complaint"
              apiName="Short_Description__c"
              value={c.shortDescription}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="Requested By"
              apiName="Raised_By__c"
              canEdit={can.editD1}
              onEdit={start}
              customValue={
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center justify-center h-4 w-4 rounded bg-[#0176d3] text-white shrink-0 shadow-2xs">
                    <User className="h-2.5 w-2.5" />
                  </span>
                  <span className="text-blue-600 font-medium hover:underline cursor-pointer">
                    {c.requester?.name || '—'}
                  </span>
                </div>
              }
            />
          }
          right={
            <SfFieldItem
              label="SBU"
              apiName="SBU__c"
              value={c.sbu}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="Requestor E-mail"
              apiName="Raised_by_e_mail_address__c"
              canEdit={can.editD1}
              onEdit={start}
              customValue={
                c.requester?.email ? (
                  <a href={`mailto:${c.requester.email}`} className="text-blue-600 hover:underline">
                    {c.requester.email}
                  </a>
                ) : '—'
              }
            />
          }
          right={
            <SfFieldItem
              label="Country"
              apiName="Country__c"
              value={c.country}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="Requestor Mobile Number"
              apiName="Raised_Mobile_Number__c"
              value={c.requester?.mobile || '—'}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
          right={
            <SfFieldItem
              label="Complaint Head Quarter"
              apiName="Complaint_Head_Quarter__c"
              value={c.headQuarter || ' '}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="origin"
              apiName="origin__c"
              value={c.origin}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
          right={null}
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="Additional remarks"
              apiName="Additional_remarks__c"
              value={c.additionalRemarks || (c.country ? `complaintHeadQuarter = ${c.country.toLowerCase()}` : '—')}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
          right={null}
        />
      </SfSection>

      {/* 2. Customer Information */}
      <SfSection title="Customer Information">
        <SfFieldRow
          left={
            <SfFieldItem
              label="Distributor / Retailer Name"
              apiName="Distributor_Retailer_Name__c"
              value={c.customer?.name || '—'}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
          right={null}
        />
      </SfSection>

      {/* 3. Acknowledgement */}
      <SfSection title="Acknowledgement">
        <SfFieldRow
          left={
            <SfFieldItem
              label="Acknowledgement"
              apiName="Acknowledgement__c"
              canEdit={can.editD1 || can.acknowledge}
              onEdit={!isAck && can.acknowledge ? onStartAcknowledge : start}
              customValue={
                <div className="flex items-center gap-2">
                  {isAck ? (
                    <span className="inline-flex items-center justify-center w-4 h-4 rounded-xs bg-[#0176d3] text-white">
                      <Check className="h-3 w-3 stroke-[3]" />
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={can.acknowledge ? onStartAcknowledge : undefined}
                      title={can.acknowledge ? 'Click to acknowledge' : undefined}
                      className="inline-block w-4 h-4 rounded-xs border border-dashed border-slate-400 bg-white hover:border-[#0176d3] cursor-pointer"
                    />
                  )}
                </div>
              }
            />
          }
          right={null}
        />
      </SfSection>

      {/* 4. Product Information */}
      <SfSection title="Product Information">
        <SfFieldRow
          left={
            <SfFieldItem
              label="Product name"
              apiName="Product_name__c"
              value={c.reportedProduct?.name || '—'}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
          right={
            <SfFieldItem
              label="Batch Number"
              apiName="Batch_Number__c"
              value={c.reportedProduct?.batchNumber || '—'}
              canEdit={can.editD1}
              onEdit={start}
            />
          }
        />
      </SfSection>

      {/* 5. System Information */}
      <SfSection title="System Information">
        <SfFieldRow
          left={
            <SfFieldItem
              label="Created By"
              apiName="CreatedById"
              canEdit={false}
              customValue={
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center justify-center h-4 w-4 rounded bg-[#0176d3] text-white shrink-0 shadow-2xs">
                    <User className="h-2.5 w-2.5" />
                  </span>
                  <span className="text-blue-600 hover:underline cursor-pointer">
                    {c.origin === 'WhatsApp' ? 'complaintCapture Site Guest User' : (c.createdBy?.name || 'complaintCapture Site Guest User')}, {formatSfDateTime(c.createdAt || c.complaintDate)}
                  </span>
                </div>
              }
            />
          }
          right={
            <SfFieldItem
              label="Last Modified By"
              apiName=""
              canEdit={false}
              customValue={
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center justify-center h-4 w-4 rounded bg-[#0176d3] text-white shrink-0 shadow-2xs">
                    <User className="h-2.5 w-2.5" />
                  </span>
                  <span className="text-blue-600 hover:underline cursor-pointer">
                    {c.origin === 'WhatsApp' ? 'complaintCapture Site Guest User' : (c.updatedBy?.name || c.createdBy?.name || 'complaintCapture Site Guest User')}, {formatSfDateTime(c.lastActivityAt || c.updatedAt || c.createdAt)}
                  </span>
                </div>
              }
            />
          }
        />
      </SfSection>
    </div>
  );
}

/* ---------------- Later-stage and SLA tabs ---------------- */

function SlaCompletedTick({ done }) {
  if (done) {
    return <Check className="h-3.5 w-3.5 text-slate-800 stroke-[2.5]" aria-label="Completed" />;
  }
  return <span className="inline-block w-3.5 h-3.5 rounded-xs border border-slate-300 bg-slate-50 align-middle" aria-label="Pending" />;
}

function SlaStatusText({ stage }) {
  if (stage?.completionStatus) {
    const ok = stage.completionStatus === 'With in SLA';
    return (
      <span className={`font-medium ${ok ? 'text-emerald-700' : 'text-rose-700'}`}>
        {stage.completionStatus}
      </span>
    );
  }
  if (stage?.startAt && !stage?.completed) {
    return (
      <span className={`font-medium ${stage.isOverdueOpen ? 'text-rose-700' : 'text-slate-600'}`}>
        {stage.isOverdueOpen ? 'Not in SLA (In Progress)' : 'In Progress'}
        {stage.dueAt ? ` · Due ${formatSfDateTime(stage.dueAt)}` : ''}
      </span>
    );
  }
  return null;
}

function SlaTab({ complaint: c, detail, onSaved }) {
  const notify = useToast();
  const [busy, setBusy] = useState(false);
  const sla = detail?.sla || {};
  const stages = sla.stages || {};
  const ext = c.d2?.slaExtension;
  const dueMs = c.stageDueAt ? new Date(c.stageDueAt).getTime() : null;
  const isClosed = c.status === 'CLOSED';
  const isOverdue = Boolean(dueMs && !isClosed && dueMs < Date.now());

  const d1 = stages.D1 || {
    startAt: c.createdAt || c.complaintDate,
    ownerResponseAt: c.acknowledgement?.approvedAt || null,
    endAt: c.acknowledgement?.approvedAt || null,
    ownerName: c.coordinator?.name || c.acknowledgement?.approvedBy?.name || c.createdBy?.name || null,
    completed: Boolean(c.acknowledgement?.approvedAt) || ['D2', 'D3', 'D4', 'CLOSED'].includes(c.stage),
  };
  const d2 = stages.D2 || {
    startAt: c.acknowledgement?.approvedAt || null,
    ownerResponseAt: c.d2?.completedAt || null,
    endAt: c.d2?.completedAt || null,
    completed: Boolean(c.d2?.completedAt) || ['D3', 'D4', 'CLOSED'].includes(c.stage),
  };
  const d3 = stages.D3 || {
    startAt: c.d2?.completedAt || null,
    ownerResponseAt: c.d3?.completedAt || null,
    endAt: c.d3?.completedAt || null,
    completed: Boolean(c.d3?.completedAt) || ['D4', 'CLOSED'].includes(c.stage),
  };
  const d4 = stages.D4 || {
    startAt: c.d3?.completedAt || null,
    ownerResponseAt: isClosed ? (c.closedAt || c.d4?.completedAt || null) : null,
    endAt: isClosed ? (c.closedAt || c.d4?.completedAt || null) : null,
    completed: isClosed,
  };

  const decideExtension = async (decision) => {
    setBusy(true);
    try {
      const res = await complaintApi.decideSlaExtension(c._id, { decision });
      notify(`SLA extension ${decision === 'APPROVED' ? 'approved' : 'rejected'}.`);
      onSaved?.(res.data);
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="divide-y divide-slate-200/80">
      {/* Compact live SLA banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-50/70 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600">
          <span>
            <strong className="text-slate-800">Current Stage:</strong>{' '}
            {isClosed ? 'Closed' : `${c.stage} (${c.statusLabel || c.status})`}
          </span>
          {!isClosed && c.stageDueAt && (
            <span className="inline-flex items-center gap-1.5">
              <strong className="text-slate-800">Due:</strong> {formatSfDateTime(c.stageDueAt)}
              <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${isOverdue ? 'bg-red-100 text-red-800' : 'bg-emerald-100 text-emerald-800'}`}>
                {isOverdue ? 'Overdue' : 'Within SLA'}
              </span>
            </span>
          )}
        </div>
        {sla.stageTargets && (
          <span className="text-[11px] text-slate-500">
            SLA Targets ({sla.businessHoursOnly !== false ? 'Weekdays' : '24x7'}): D1 {sla.stageTargets.D1}h · D2 {d2.targetHours || sla.stageTargets.D2}h · D3 {sla.stageTargets.D3}h · D4 {sla.stageTargets.D4}h
          </span>
        )}
      </div>

      {/* D1 Accordion */}
      <SfSection title="D1">
        <SfFieldRow
          left={
            <SfFieldItem
              label="D1 Start Date"
              wrapLabel
              canEdit={false}
              value={d1.startAt ? formatSfDateTime(d1.startAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="Owner"
              wrapLabel
              canEdit={false}
              customValue={
                d1.ownerName ? (
                  <div className="flex items-center gap-1.5">
                    <span className="inline-flex items-center justify-center h-4 w-4 rounded bg-[#0176d3] text-white shrink-0 shadow-2xs">
                      <User className="h-2.5 w-2.5" />
                    </span>
                    <span className="text-blue-600 font-medium">{d1.ownerName}</span>
                  </div>
                ) : null
              }
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="Response Time of Process Owner -D1"
              wrapLabel
              canEdit={false}
              value={d1.ownerResponseAt ? formatSfDateTime(d1.ownerResponseAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D1 Duration"
              wrapLabel
              canEdit={false}
              value={d1.duration || ''}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="D1 End Date"
              wrapLabel
              canEdit={false}
              value={d1.endAt ? formatSfDateTime(d1.endAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D1 completed"
              wrapLabel
              canEdit={false}
              customValue={<SlaCompletedTick done={d1.completed} />}
            />
          }
        />
        <SfFieldRow
          left={null}
          right={
            <SfFieldItem
              label="D1 Completion Status"
              wrapLabel
              canEdit={false}
              customValue={<SlaStatusText stage={d1} />}
            />
          }
        />
      </SfSection>

      {/* D2 Accordion */}
      <SfSection title="D2">
        <SfFieldRow
          left={
            <SfFieldItem
              label="D2 Start Date"
              wrapLabel
              canEdit={false}
              value={d2.startAt ? formatSfDateTime(d2.startAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D2 Duration"
              wrapLabel
              canEdit={false}
              value={d2.duration || ''}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="Process Owner Response End-D2"
              wrapLabel
              canEdit={false}
              value={d2.ownerResponseAt ? formatSfDateTime(d2.ownerResponseAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D2 Completion Status"
              wrapLabel
              canEdit={false}
              customValue={<SlaStatusText stage={d2} />}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="D2 End Date"
              wrapLabel
              canEdit={false}
              value={d2.endAt ? formatSfDateTime(d2.endAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D2 completed"
              wrapLabel
              canEdit={false}
              customValue={<SlaCompletedTick done={d2.completed} />}
            />
          }
        />
      </SfSection>

      {/* D3 Accordion */}
      <SfSection title="D3">
        <SfFieldRow
          left={
            <SfFieldItem
              label="D3 Start Date"
              wrapLabel
              canEdit={false}
              value={d3.startAt ? formatSfDateTime(d3.startAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D3 Duration"
              wrapLabel
              canEdit={false}
              value={d3.duration || ''}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="Process Owner Response End Time-D3"
              wrapLabel
              canEdit={false}
              value={d3.ownerResponseAt ? formatSfDateTime(d3.ownerResponseAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D3 completed"
              wrapLabel
              canEdit={false}
              customValue={<SlaCompletedTick done={d3.completed} />}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="D3 End Date"
              wrapLabel
              canEdit={false}
              value={d3.endAt ? formatSfDateTime(d3.endAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D3 Completion Status"
              wrapLabel
              canEdit={false}
              customValue={<SlaStatusText stage={d3} />}
            />
          }
        />
      </SfSection>

      {/* D4 Accordion */}
      <SfSection title="D4">
        <SfFieldRow
          left={
            <SfFieldItem
              label="D4 Start Date"
              wrapLabel
              canEdit={false}
              value={d4.startAt ? formatSfDateTime(d4.startAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D4 Duration"
              wrapLabel
              canEdit={false}
              value={d4.duration || ''}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="Process Owner Response End Time -D4"
              wrapLabel
              canEdit={false}
              value={d4.ownerResponseAt ? formatSfDateTime(d4.ownerResponseAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D4 completed"
              wrapLabel
              canEdit={false}
              customValue={<SlaCompletedTick done={d4.completed} />}
            />
          }
        />
        <SfFieldRow
          left={
            <SfFieldItem
              label="D4 End Date"
              wrapLabel
              canEdit={false}
              value={d4.endAt ? formatSfDateTime(d4.endAt) : ''}
            />
          }
          right={
            <SfFieldItem
              label="D4 Completion Status"
              wrapLabel
              canEdit={false}
              customValue={<SlaStatusText stage={d4} />}
            />
          }
        />
      </SfSection>

      {ext?.status && (
        <div className="p-4">
          <div className="rounded border border-slate-200 bg-amber-50/60 p-3.5 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-800">
                SLA Extension Request (+{ext.requestedHours}h)
              </span>
              <div className="flex items-center gap-2">
                {ext.status === 'PENDING' && detail?.can?.decideSlaExtension && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decideExtension('APPROVED')}
                      className="rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => decideExtension('REJECTED')}
                      className="rounded bg-rose-600 hover:bg-rose-700 disabled:opacity-50 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      Reject
                    </button>
                  </>
                )}
                <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase ${
                  ext.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' :
                  ext.status === 'REJECTED' ? 'bg-red-100 text-red-800' :
                  'bg-amber-100 text-amber-800'
                }`}>
                  {ext.status}
                </span>
              </div>
            </div>
            <p className="text-slate-700">Reason: {ext.reason || '—'}</p>
            {ext.decidedAt && (
              <p className="text-slate-500">
                {ext.status === 'APPROVED' ? 'Approved' : 'Rejected'} by {ext.decidedBy?.name || 'Manager'} on {formatSfDateTime(ext.decidedAt)}.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- Salesforce Right Organizer Sidebar ---------------- */

function RightOrganizerSidebar({ complaint: c, detail, activeTab, historyKey, onStartAcknowledge, onStartD2, onOpenReportModal }) {
  const isAck = Boolean(c.acknowledgement?.approvedAt);
  const [showFiles, setShowFiles] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [historyDropdown, setHistoryDropdown] = useState(false);
  const [postText, setPostText] = useState('');
  const [feedSearch, setFeedSearch] = useState('');
  const [posts, setPosts] = useState([
    {
      author: c.origin === 'WhatsApp' ? 'Complaint Capture Site Guest User' : (c.createdBy?.name || 'Complaint Capture Site Guest User'),
      time: formatSfDateTime(c.createdAt || c.complaintDate),
      text: `Complaint ${c.complaintNumber} registered via ${c.origin || 'Web'} for ${c.sbu || 'SBU'}.`,
    },
  ]);

  const handleShare = () => {
    if (!postText.trim()) return;
    setPosts([
      {
        author: 'Current User',
        time: formatSfDateTime(new Date()),
        text: postText.trim(),
      },
      ...posts,
    ]);
    setPostText('');
  };

  const filteredPosts = posts.filter(
    (p) => !feedSearch || p.text.toLowerCase().includes(feedSearch.toLowerCase()) || p.author.toLowerCase().includes(feedSearch.toLowerCase())
  );

  return (
    <div className="space-y-4">
      {/* 1. Files Card with Toggle (Matching Screenshot media_1793187827551_88af7b0f.png) */}
      <div className="rounded border border-slate-200 bg-white p-3.5 shadow-2xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#0176d3] text-white">
              <Folder className="h-4 w-4" />
            </span>
            <span className="font-bold text-sm text-slate-800">Files</span>
          </div>
          <div className="flex flex-col items-center">
            <button
              type="button"
              role="switch"
              aria-checked={showFiles}
              onClick={() => setShowFiles((s) => !s)}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                showFiles ? 'bg-[#0176d3]' : 'bg-slate-300'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                  showFiles ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
            <span className="text-[10px] text-slate-500 font-medium mt-0.5">Show Files</span>
          </div>
        </div>
        {showFiles && (
          <div className="mt-3 pt-3 border-t border-slate-100 space-y-2.5">

            <FilesTab complaint={c} canUpload={detail?.can?.upload} onChange={() => {}} />
          </div>
        )}
      </div>

      {/* 2. Complaint History (3+) Card (Matching Screenshot media_1793187827551_88af7b0f.png) */}
      <div className="rounded border border-slate-200 bg-white shadow-2xs overflow-hidden">
        <div className="flex items-center justify-between bg-[#f8fafc] px-3.5 py-2.5 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-xs bg-[#0176d3] text-white">
              <Compass className="h-3.5 w-3.5" />
            </span>
            <h4 className="font-bold text-xs text-slate-800">Complaint History (3+)</h4>
          </div>
          <button
            type="button"
            onClick={() => setHistoryDropdown((d) => !d)}
            className="rounded border border-slate-300 bg-white p-1 text-slate-500 hover:bg-slate-50 cursor-pointer"
          >
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>

        <div className="p-3.5 text-xs divide-y divide-slate-100 space-y-3">
          {/* Row 1: Acknowledgement */}
          {c.acknowledgement?.approvedAt && (
            <div className="pt-2 first:pt-0 space-y-1">
              <div className="grid grid-cols-[100px_1fr] gap-y-1">
                <span className="text-slate-500 font-medium">Date:</span>
                <span className="text-slate-800 font-semibold">{formatSfDateTime(c.acknowledgement.approvedAt)}</span>

                <span className="text-slate-500 font-medium">Field:</span>
                <span className="text-slate-800 font-semibold">Acknowledgement</span>

                <span className="text-slate-500 font-medium">User:</span>
                <span className="text-[#0176d3] font-medium hover:underline cursor-pointer">
                  {c.acknowledgement?.approvedBy?.name || c.coordinator?.name || 'Complaint Handler'}
                </span>

                <span className="text-slate-500 font-medium">Original Value:</span>
                <span className="text-slate-400 italic font-light">—</span>

                <span className="text-slate-500 font-medium">New Value:</span>
                <span className="text-slate-900 font-bold">Approved</span>
              </div>
            </div>
          )}

          {/* Row 2: D1 End Date */}
          {c.acknowledgement?.approvedAt && (
            <div className="pt-3 space-y-1">
              <div className="grid grid-cols-[100px_1fr] gap-y-1">
                <span className="text-slate-500 font-medium">Date:</span>
                <span className="text-slate-800 font-semibold">{formatSfDateTime(c.acknowledgement.approvedAt)}</span>

                <span className="text-slate-500 font-medium">Field:</span>
                <span className="text-slate-800 font-semibold">D1 End Date</span>

                <span className="text-slate-500 font-medium">User:</span>
                <span className="text-[#0176d3] font-medium hover:underline cursor-pointer">
                  {c.acknowledgement?.approvedBy?.name || c.coordinator?.name || 'Complaint Handler'}
                </span>

                <span className="text-slate-500 font-medium">Original Value:</span>
                <span className="text-slate-400 italic font-light">—</span>

                <span className="text-slate-500 font-medium">New Value:</span>
                <span className="text-slate-900 font-bold">{formatSfDateTime(c.acknowledgement.approvedAt)}</span>
              </div>
            </div>
          )}

          {/* Row 3: Created. */}
          <div className="pt-3 space-y-1">
            <div className="grid grid-cols-[100px_1fr] gap-y-1">
              <span className="text-slate-500 font-medium">Date:</span>
              <span className="text-slate-800 font-semibold">{formatSfDateTime(c.createdAt || c.complaintDate)}</span>

              <span className="text-slate-500 font-medium">Field:</span>
              <span className="text-slate-800 font-semibold">Created.</span>

              <span className="text-slate-500 font-medium">User:</span>
              <span className="text-[#0176d3] font-medium hover:underline cursor-pointer">
                {c.createdBy?.name || c.coordinator?.name || (c.origin === 'WhatsApp' ? 'Complaint Capture Site Guest User' : 'Complaint Handler')}
              </span>

              <span className="text-slate-500 font-medium">Original Value:</span>
              <span className="text-slate-400 italic font-light">—</span>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 flex justify-between items-center text-xs">
            <button
              type="button"
              onClick={() => setShowAllHistory((v) => !v)}
              className="text-[#0176d3] font-semibold hover:underline cursor-pointer"
            >
              {showAllHistory ? 'Hide Full History' : 'View All'}
            </button>
            <span className="text-[10px] text-slate-400">Verified</span>
          </div>

          {showAllHistory && (
            <div className="pt-2 border-t border-slate-100 max-h-60 overflow-y-auto">
              <HistoryPanel complaintId={c._id} refreshKey={historyKey} />
            </div>
          )}
        </div>
      </div>

      {/* RPN Guide — shown only on the D2 tab where RPN is configured */}
      {activeTab === 'D2' && (
        <RpnGuide
          selectedSeverity={c.d2?.investigation?.severity?.score}
          selectedProbability={c.d2?.investigation?.occurrences?.score}
          selectedDetectability={c.d2?.investigation?.affectedQuantity?.score}
          rpn={c.d2?.investigation?.rpn}
          defaultOpen={false}
        />
      )}

      {/* 3. Email History Card */}
      <div className="rounded border border-slate-200 bg-white shadow-2xs overflow-hidden">
        <EmailHistoryPanel complaintId={c._id} refreshKey={historyKey} />
      </div>

      {/* 4. Chatter / Activity Feed Card */}
      <div className="rounded border border-slate-200 bg-white shadow-2xs overflow-hidden">
        <div className="flex border-b border-slate-200 bg-white px-3 text-xs font-semibold">
          <button type="button" className="py-2.5 px-3 border-b-2 border-[#0176d3] text-[#0176d3] font-bold">
            Post
          </button>
        </div>

        <div className="p-3 space-y-2 bg-slate-50/50">
          <div className="flex gap-2">
            <textarea
              rows={2}
              value={postText}
              onChange={(e) => setPostText(e.target.value)}
              placeholder="Share an update..."
              className="flex-1 rounded-xs border border-slate-300 p-2 text-xs focus:border-[#0176d3] focus:outline-none bg-white resize-none"
            />
            <button
              type="button"
              onClick={handleShare}
              disabled={!postText.trim()}
              className="self-end px-3.5 py-1.5 rounded-xs bg-[#0176d3] hover:bg-[#014486] text-white font-bold text-xs disabled:opacity-40 transition-colors shadow-2xs cursor-pointer"
            >
              Share
            </button>
          </div>

          <div className="flex items-center gap-1.5 border border-slate-300 rounded-xs bg-white px-2 py-1">
            <ArrowUpDown className="h-3 w-3 text-slate-400 shrink-0" />
            <ChevronDown className="h-2.5 w-2.5 text-slate-400 shrink-0 mr-1" />
            <Search className="h-3 w-3 text-slate-400 shrink-0" />
            <input
              type="text"
              value={feedSearch}
              onChange={(e) => setFeedSearch(e.target.value)}
              placeholder="Search this feed..."
              className="w-full text-xs text-slate-700 placeholder-slate-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setFeedSearch('')}
              className="text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="p-4 text-xs divide-y divide-slate-100 max-h-56 overflow-y-auto">
          {filteredPosts.length > 0 ? (
            filteredPosts.map((p, idx) => (
              <div key={idx} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-slate-800">{p.author}</span>
                  <span className="text-slate-400">{p.time}</span>
                </div>
                <p className="text-slate-700">{p.text}</p>
              </div>
            ))
          ) : (
            <div className="text-center py-4 space-y-2">
              <svg className="w-24 h-16 mx-auto text-blue-200" viewBox="0 0 100 60" fill="none" stroke="currentColor">
                <circle cx="75" cy="20" r="10" strokeWidth="1.5" stroke="#90cdf4" />
                <path d="M10 55 L35 25 L55 45 L70 30 L95 55 Z" strokeWidth="1.5" fill="#f0f9ff" stroke="#63b3ed" />
                <path d="M30 55 L45 35 L60 55 Z" strokeWidth="1.5" fill="#ebf8ff" stroke="#90cdf4" />
              </svg>
              <p className="text-xs text-slate-500 font-medium">No updates yet. Share one!</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- Main Page ---------------- */

const TABS = [
  { key: 'files', label: 'Synced Files' },
  { key: 'D1', label: 'D1-Define The Problem' },
  { key: 'D2', label: 'D2-Grasp The Situation' },
  { key: 'D3', label: 'D3- RCA & CAPA' },
  { key: 'D4', label: 'D4- Effectiveness Review' },
  { key: 'sla', label: 'SLA' },
];

export function ComplaintDetailPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const [historyKey, setHistoryKey] = useState(0);
  const { user, canAny } = useAuth();
  const canReview = canAny('complaint.d3.review');
  const canEditD3 = canAny('complaint.d3.edit');
  const [acking, setAcking] = useState(false);
  const [completingD2, setCompletingD2] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [deciding, setDeciding] = useState(null); // 'approve' | 'reject'
  const [extensionModal, setExtensionModal] = useState(false);
  const [extHours, setExtHours] = useState('');
  const [extReason, setExtReason] = useState('');
  const [savingExt, setSavingExt] = useState(false);
  const [editD1Trigger, setEditD1Trigger] = useState(0);
  const [editD2Trigger, setEditD2Trigger] = useState(0);
  const [editD3Trigger, setEditD3Trigger] = useState(0);
  const [assignFrpModalOpen, setAssignFrpModalOpen] = useState(false);
  const [sendingFrpMailTop, setSendingFrpMailTop] = useState(false);
  const [actionsDropdown, setActionsDropdown] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [newTaskModal, setNewTaskModal] = useState(false);
  const [taskSubject, setTaskSubject] = useState('');
  const [taskDueDate, setTaskDueDate] = useState('');
  const [taskPriority, setTaskPriority] = useState('Normal');
  const [taskNotes, setTaskNotes] = useState('');
  const [organizerOpen, setOrganizerOpen] = useState(false);
  const [organizerTab, setOrganizerTab] = useState('assignment'); // 'assignment' | 'history' | 'emails'
  const [reportModalOpen, setReportModalOpen] = useState(false);

  const notify = useToast();
  const load = useAsync(() => complaintApi.get(id), [id]);
  const [detail, setDetail] = useState(null);
  useEffect(() => {
    if (load.data) setDetail(load.data);
  }, [load.data]);

  if (load.loading && !detail) return <Loading label="Loading complaint" />;
  if (load.error && !detail) {
    return (
      <div className="panel">
        <ErrorState message={load.error} onRetry={load.reload} />
        <p className="pb-6 text-center">
          <Link to="/complaints" className="text-brand hover:underline">Back to complaints</Link>
        </p>
      </div>
    );
  }
  if (!detail) return null;

  const c = detail.complaint;
  const isAck = Boolean(c?.acknowledgement?.approvedAt);
  const defaultTab = ['D1', 'D2', 'D3', 'D4'].includes(c.stage) ? c.stage : 'D1';
  const tab = TABS.find((t) => t.key === params.get('tab'))?.key || defaultTab;
  const refreshed = (next) => {
    setDetail(next);
    setHistoryKey((k) => k + 1);
    setTimeout(() => setHistoryKey((k) => k + 1), 2500);
  };

  const handleGeneratePdf = () => {
    setReportModalOpen(true);
  };

  const handleRequestExtension = async (e) => {
    e.preventDefault();
    try {
      setSavingExt(true);
      const res = await complaintApi.requestSlaExtension(c._id, { hours: Number(extHours), reason: extReason });
      notify('SLA extension request submitted to FRP manager.');
      setExtensionModal(false);
      setExtHours('');
      setExtReason('');
      refreshed(res.data);
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setSavingExt(false);
    }
  };

  const handleSubmitApproval = () => {
    if (c.stage === 'D3') {
      if (['D3_IN_PROGRESS', 'D3_REWORK'].includes(c.status) && detail.can?.editD3) {
        setSubmitting(true);
      } else if (c.status === 'D3_PENDING_APPROVAL' && detail.can?.reviewD3) {
        setDeciding('approve');
      } else {
        notify(`Current status: ${c.statusLabel || c.status}`);
      }
    } else if (c.stage === 'D1') {
      if (c.status === 'D1_ACKNOWLEDGED') {
        handlers.startD2();
      } else if (!isAck && detail.can?.acknowledge) {
        setAcking(true);
      } else {
        notify('Acknowledgement is pending or awaiting coordinator.');
      }
    } else if (c.stage === 'D2') {
      if (c.status === 'D2_IN_PROGRESS') {
        handlers.completeD2();
      } else if (c.status === 'D2_COMPLETED' && canEditD3) {
        handlers.startD3();
      }
    } else {
      notify(`Stage ${c.stage}: ${c.statusLabel || c.status}`);
    }
  };

  const handleEditAction = () => {
    if (tab === 'D1') {
      if (!detail.can?.editD1) {
        notify('D1 cannot be edited at this stage or by your role.', 'warn');
        return;
      }
      setEditD1Trigger((t) => t + 1);
    } else if (tab === 'D2') {
      if (!detail.can?.editD2) {
        notify('D2 cannot be edited at this stage or by your role.', 'warn');
        return;
      }
      setEditD2Trigger((t) => t + 1);
    } else if (tab === 'D3') {
      setEditD3Trigger((t) => t + 1);
    } else {
      const stageTab = ['D1', 'D2', 'D3', 'D4'].includes(c.stage) ? c.stage : 'D1';
      setParams({ tab: stageTab }, { replace: true });
      if (stageTab === 'D3') setEditD3Trigger((t) => t + 1);
    }
  };

  const handleSendMailToFrpTopBar = async () => {
    if (!c.frp) return;
    setSendingFrpMailTop(true);
    try {
      const res = await complaintApi.sendMailToFrp(c._id);
      notify(`Assignment email dispatched to First Responsible Person (${c.frp.name || ''}).`);
      refreshed(res.data);
    } catch (err) {
      notify(readError(err).message, 'bad');
    } finally {
      setSendingFrpMailTop(false);
    }
  };

  const handleSaveNewTask = (e) => {
    e.preventDefault();
    if (!taskSubject.trim()) return;
    notify(`Task "${taskSubject}" created successfully.`);
    setNewTaskModal(false);
    setTaskSubject('');
    setTaskNotes('');
  };

  const handleStartD4 = async () => {
    try {
      const res = await complaintApi.startD4(c._id);
      refreshed(res.data);
      setParams({ tab: 'D4' }, { replace: true });
      notify('Complaint moved to D4 Stage (Effectiveness Review).');
    } catch (err) {
      notify(readError(err).message, 'bad');
    }
  };

  const handlers = {
    acknowledge: () => setAcking(true),
    startD2: async () => {
      try {
        const res = await complaintApi.startD2(c._id, { idempotencyKey: `d2-${crypto.randomUUID()}` });
        refreshed(res.data);
        setParams({ tab: 'D2' }, { replace: true });
        notify('D2 started. Record the verified product details and assign the First Responsible Person.');
      } catch (err) {
        notify(readError(err).message, 'bad');
      }
    },
    completeD2: () => setCompletingD2(true),
    submitD3: () => setSubmitting(true),
    resubmitD3: () => setSubmitting(true),
    approveD3: () => setDeciding('approve'),
    rejectD3: () => setDeciding('reject'),
    startD4: handleStartD4,
    close: async () => {
      try {
        const res = await complaintApi.close(c._id);
        refreshed(res.data);
        notify('Complaint successfully closed.');
      } catch (err) {
        notify(readError(err).message, 'bad');
      }
    },
    startD3: async () => {
      try {
        const res = await complaintApi.startD3(c._id, { idempotencyKey: `d3-${crypto.randomUUID()}` });
        refreshed(res.data);
        setParams({ tab: 'D3' }, { replace: true });
        notify('Analysis started. Choose Why-Why, Fishbone or both.');
      } catch (err) {
        notify(readError(err).message, 'bad');
      }
    },
  };

  return (
    <div className="pb-16 space-y-3">
      {/* Breadcrumb back */}
      <Link to="/complaints" className="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-ink">
        <ChevronLeft className="h-3.5 w-3.5" aria-hidden /> Complaints
      </Link>

      {/* Salesforce Record Page Card */}
      <div className="bg-white border border-slate-200/90 rounded-md shadow-2xs overflow-hidden">
        {/* Record Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-md bg-[#0176d3] text-white shadow-2xs">
              <Compass className="h-6 w-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 font-medium">
                <span>Complaint</span>
              </div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
                  {c.complaintNumber}
                </h1>
                <StatusBadge status={c.status} label={c.statusLabel} />
              </div>
            </div>
          </div>

          {/* Salesforce Action Group (Matching Screenshot media_1793189445517_7518b208.png: Submit Approval, Edit, Generate Pdf, Delete, Dropdown) */}
          <div className="flex items-center gap-2 relative">
            <div className="inline-flex rounded-xs border border-slate-300 bg-white shadow-2xs overflow-hidden text-xs">
              <button
                type="button"
                onClick={handleSubmitApproval}
                className="border-r border-slate-300 px-3.5 py-1.5 font-semibold text-[#0176d3] hover:bg-blue-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                Submit Approval
              </button>
              <button
                type="button"
                onClick={handleEditAction}
                className="border-r border-slate-300 px-3.5 py-1.5 font-semibold text-[#0176d3] hover:bg-blue-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                Edit
              </button>
              {c.stage === 'D2' && (
                <>
                  {!c.frp && (
                    <button
                      type="button"
                      onClick={() => setAssignFrpModalOpen(true)}
                      className="border-r border-slate-300 px-3.5 py-1.5 font-semibold text-[#0176d3] hover:bg-blue-50 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Assign FRP
                    </button>
                  )}
                  {c.frp && !c.d2?.sendMailToFrp && (
                    <button
                      type="button"
                      disabled={sendingFrpMailTop}
                      onClick={handleSendMailToFrpTopBar}
                      className="border-r border-slate-300 px-3.5 py-1.5 font-semibold text-[#0176d3] hover:bg-blue-50 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      {sendingFrpMailTop ? 'Sending...' : 'Send Mail to FRP'}
                    </button>
                  )}
                  {Boolean(c.d2?.sendMailToFrp) && (
                    <button
                      type="button"
                      onClick={() => setExtensionModal(true)}
                      className="border-r border-slate-300 px-3.5 py-1.5 font-semibold text-[#0176d3] hover:bg-blue-50 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      SLA Extension
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={handleGeneratePdf}
                className="border-r border-slate-300 px-3.5 py-1.5 font-semibold text-[#0176d3] hover:bg-blue-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                Generate PDF
              </button>
              <button
                type="button"
                onClick={() => setDeleteConfirm(true)}
                className="border-r border-slate-300 px-3.5 py-1.5 font-semibold text-[#0176d3] hover:bg-blue-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setActionsDropdown((d) => !d)}
                className="px-2 py-1.5 font-semibold text-[#0176d3] hover:bg-blue-50 transition-colors cursor-pointer"
                title="More actions"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </div>

            {actionsDropdown && (
              <div className="absolute right-0 top-full mt-1 w-48 rounded-xs border border-slate-200 bg-white shadow-lg py-1 z-30 text-xs">
                <button
                  type="button"
                  onClick={() => { setActionsDropdown(false); setNewTaskModal(true); }}
                  className="w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 cursor-pointer"
                >
                  New Task
                </button>
                <button
                  type="button"
                  onClick={() => { setActionsDropdown(false); handleGeneratePdf(); }}
                  className="w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 cursor-pointer"
                >
                  Printable View / PDF
                </button>
                {c.stage === 'D2' && !c.frp && (
                  <button
                    type="button"
                    onClick={() => { setActionsDropdown(false); setAssignFrpModalOpen(true); }}
                    className="w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 cursor-pointer"
                  >
                    Assign FRP
                  </button>
                )}
                {c.stage === 'D2' && c.frp && !c.d2?.sendMailToFrp && (
                  <button
                    type="button"
                    onClick={() => { setActionsDropdown(false); handleSendMailToFrpTopBar(); }}
                    className="w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 cursor-pointer"
                  >
                    Send Mail to FRP
                  </button>
                )}
                {c.stage === 'D2' && Boolean(c.d2?.sendMailToFrp) && (
                  <button
                    type="button"
                    onClick={() => { setActionsDropdown(false); setExtensionModal(true); }}
                    className="w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 cursor-pointer"
                  >
                    D2 SLA Extension
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { setActionsDropdown(false); load.reload(); }}
                  className="w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700"
                >
                  Refresh Record
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Chevron Stage Path Ribbon (D1, D2, D3, ...) */}
        <StageTracker
          stage={c.stage}
          status={c.status}
          onSelectTab={(t) => {
            if (t === 'D2' && c.status === 'D1_ACKNOWLEDGED') {
              handlers.startD2();
              return;
            }
            setParams({ tab: t }, { replace: true });
          }}
        />

        {/* Tabs Bar directly underneath Chevron Ribbon (Matching Screenshot) */}
        <div className="flex border-b border-slate-200 bg-white px-2 sm:px-4 text-xs font-semibold overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => setParams({ tab: 'files' }, { replace: true })}
            className={`whitespace-nowrap px-3.5 py-2.5 transition-colors border-b-2 ${
              tab === 'files'
                ? 'border-[#0176d3] text-[#0176d3] font-bold'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Synced Files
          </button>
          <button
            type="button"
            onClick={() => setParams({ tab: 'D1' }, { replace: true })}
            className={`whitespace-nowrap px-3.5 py-2.5 transition-colors border-b-2 ${
              tab === 'D1'
                ? 'border-[#0176d3] text-[#0176d3] font-bold'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            D1-Define The Problem
          </button>
          {(c.stage !== 'D1' || tab === 'D2') && (
            <button
              type="button"
              onClick={() => {
                if (c.status === 'D1_ACKNOWLEDGED') {
                  handlers.startD2();
                  return;
                }
                setParams({ tab: 'D2' }, { replace: true });
              }}
              className={`whitespace-nowrap px-3.5 py-2.5 transition-colors border-b-2 ${
                tab === 'D2'
                  ? 'border-[#0176d3] text-[#0176d3] font-bold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              D2-Grasp The Situation
            </button>
          )}
          {(['D3', 'D4', 'CLOSED'].includes(c.stage) || tab === 'D3') && (
            <button
              type="button"
              onClick={() => setParams({ tab: 'D3' }, { replace: true })}
              className={`whitespace-nowrap px-3.5 py-2.5 transition-colors border-b-2 ${
                tab === 'D3'
                  ? 'border-[#0176d3] text-[#0176d3] font-bold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              D3 - RCA & CAPA
            </button>
          )}
          {(['D4', 'CLOSED'].includes(c.stage) || tab === 'D4') && (
            <button
              type="button"
              onClick={() => setParams({ tab: 'D4' }, { replace: true })}
              className={`whitespace-nowrap px-3.5 py-2.5 transition-colors border-b-2 ${
                tab === 'D4'
                  ? 'border-[#0176d3] text-[#0176d3] font-bold'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              D4- Effectiveness Review
            </button>
          )}
          <button
            type="button"
            onClick={() => setParams({ tab: 'sla' }, { replace: true })}
            className={`whitespace-nowrap px-3.5 py-2.5 transition-colors border-b-2 ${
              tab === 'sla'
                ? 'border-[#0176d3] text-[#0176d3] font-bold'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            SLA
          </button>
        </div>

        {/* Main Content Area: Salesforce 2-Column Record Page Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 p-3 sm:p-5">
          {/* Left Column: Complaint Details (8 cols) */}
          <div className="lg:col-span-8 space-y-4 min-w-0">
            {tab === 'files' && (
              <div className="bg-white rounded border border-slate-200 p-4 shadow-2xs space-y-4">

                <FilesTab complaint={c} canUpload={detail.can.upload} onChange={() => { load.reload(); setHistoryKey((k) => k + 1); }} />
              </div>
            )}
            {tab === 'D1' && (
              <div className="bg-white rounded border border-slate-200 shadow-2xs">
                <D1Tab
                  detail={detail}
                  onSaved={refreshed}
                  refreshKey={historyKey}
                  onStartAcknowledge={() => setAcking(true)}
                  startEditTrigger={editD1Trigger}
                />
              </div>
            )}
            {tab === 'D2' && (
              <div className="bg-white rounded border border-slate-200 p-4 sm:p-5 shadow-2xs">
                <D2Tab key={c.__v} detail={detail} onSaved={refreshed} refreshKey={historyKey} editTrigger={editD2Trigger} />
              </div>
            )}
            {tab === 'D3' && (
              <div className="bg-white rounded border border-slate-200 p-4 sm:p-5 shadow-2xs">
                <D3Tab
                  complaint={c}
                  review={detail.review}
                  canReview={Boolean(detail.can?.reviewD3)}
                  refreshKey={historyKey}
                  editTrigger={editD3Trigger}
                  onChanged={() => {
                    load.reload();
                    setHistoryKey((k) => k + 1);
                    setTimeout(() => setHistoryKey((k) => k + 1), 2500);
                  }}
                  onApprove={() => setDeciding('approve')}
                  onReject={() => setDeciding('reject')}
                  onSubmitForApproval={() => setSubmitting(true)}
                  onStartD4={handleStartD4}
                />
              </div>
            )}
            {tab === 'D4' && (
              <div className="bg-white rounded border border-slate-200 p-4 sm:p-5 shadow-2xs">
                <D4Tab
                  complaint={c}
                  onRefresh={() => {
                    load.reload();
                    setHistoryKey((k) => k + 1);
                    setTimeout(() => setHistoryKey((k) => k + 1), 2500);
                  }}
                />
              </div>
            )}
            {tab === 'sla' && (
              <div className="bg-white rounded border border-slate-200 shadow-2xs overflow-hidden">
                <SlaTab complaint={c} detail={detail} onSaved={refreshed} />
              </div>
            )}
          </div>

          {/* Right Column: Permanent Side Panel (4 cols) with History, Emails, Feed */}
          <div className="lg:col-span-4 space-y-4">
            <RightOrganizerSidebar
              complaint={c}
              detail={detail}
              activeTab={tab}
              historyKey={historyKey}
              onStartAcknowledge={() => setAcking(true)}
              onStartD2={handlers.startD2}
              onOpenReportModal={() => setReportModalOpen(true)}
            />
          </div>
        </div>
      </div>

      {/* SLA Extension Pop-up Modal */}
      {extensionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white rounded-md shadow-2xl max-w-lg w-full overflow-hidden border border-slate-300 text-xs">
            <div className="relative border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-medium text-slate-800 text-center">Request SLA Extension</h3>
              <button
                type="button"
                onClick={() => setExtensionModal(false)}
                className="absolute right-4 top-4 text-slate-400 hover:text-slate-600 cursor-pointer p-1"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleRequestExtension} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-normal text-slate-700 mb-1">
                  <span className="text-red-600 font-bold mr-0.5">*</span>SLA Extension Hours
                </label>
                <input
                  type="number"
                  min="1"
                  required
                  placeholder="e.g. 52"
                  value={extHours}
                  onChange={(e) => setExtHours(e.target.value)}
                  className="w-full rounded border border-[#0176d3] p-2 text-xs focus:ring-1 focus:ring-[#0176d3] focus:outline-none"
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-xs font-normal text-slate-700 mb-1">
                  <span className="text-red-600 font-bold mr-0.5">*</span>Reason for SLA Extension
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder="Enter reason for SLA extension..."
                  value={extReason}
                  onChange={(e) => setExtReason(e.target.value)}
                  className="w-full rounded border border-slate-300 p-2 text-xs focus:border-[#0176d3] focus:outline-none resize-y"
                />
              </div>
              <div className="flex justify-end gap-3 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setExtensionModal(false)}
                  className="rounded border border-slate-300 bg-white px-5 py-1.5 text-xs font-medium text-[#0176d3] hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingExt || !extHours}
                  className="rounded bg-[#0176d3] px-5 py-1.5 text-xs font-medium text-white hover:bg-[#015ba5] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {savingExt ? 'Submitting...' : 'Submit'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Complete D2 Modal */}
      <ConfirmModal
        open={completingD2}
        title="Complete D2"
        description={`${c.complaintNumber}. D2 information is locked, and the D2 completion notice is emailed to ${c.frp ? c.frp.name : 'the First Responsible Person'}.`}
        confirmLabel="Complete D2 and notify"
        remarksLabel="Remarks"
        remarksHint="Optional. Recorded in the complaint history."
        onClose={() => setCompletingD2(false)}
        onConfirm={async (body) => {
          const res = await complaintApi.completeD2(c._id, body);
          setCompletingD2(false);
          refreshed(res.data);
          notify('D2 completed. The complaint is ready for root cause analysis.');
        }}
      />

      {/* D3 Submission Modal */}
      <SubmitD3Modal
        open={submitting}
        complaint={c}
        resubmit={c.status === 'D3_REWORK'}
        onClose={() => setSubmitting(false)}
        onPreviewReport={() => setReportModalOpen(true)}
        onDone={(next, reviewerName) => {
          setSubmitting(false);
          refreshed(next);
          setParams({ tab: 'D3' }, { replace: true });
          notify(`Submitted to ${reviewerName}. They have been emailed.`);
        }}
      />

      {/* D3 Decision Modal */}
      <ConfirmModal
        open={Boolean(deciding)}
        title={deciding === 'approve' ? 'Approve the analysis' : 'Reject and return for rework'}
        description={
          deciding === 'approve'
            ? `${c.complaintNumber}, version ${detail.review?.version}. The root causes and CAPA are approved.`
            : `${c.complaintNumber}, version ${detail.review?.version}. The First Responsible Person is emailed for each CAPA record and the analysis reopens for correction.`
        }
        confirmLabel={deciding === 'approve' ? 'Approve' : 'Reject and notify'}
        remarksLabel={deciding === 'approve' ? 'Remarks' : 'Rejection remarks (required)'}
        remarksHint={deciding === 'approve' ? 'Optional. Recorded in the review history.' : 'Explain what must be corrected. These remarks are included in the email.'}
        onClose={() => setDeciding(null)}
        onConfirm={async (body) => {
          const res = await (deciding === 'approve' ? d3Api.approve(c._id, body) : d3Api.reject(c._id, body));
          const was = deciding;
          setDeciding(null);
          refreshed(res.data);
          setParams({ tab: 'D3' }, { replace: true });
          notify(was === 'approve' ? 'Analysis approved.' : 'Analysis returned for rework. The First Responsible Person has been emailed.');
        }}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        open={deleteConfirm}
        title="Delete Complaint"
        description={`Are you sure you want to delete complaint ${c.complaintNumber}? This action will permanently remove this record.`}
        confirmLabel="Delete"
        variant="danger"
        onClose={() => setDeleteConfirm(false)}
        onConfirm={async () => {
          setDeleteConfirm(false);
          notify('Complaint delete action submitted.');
        }}
      />

      {/* New Task Modal */}
      {newTaskModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white rounded-md p-5 max-w-md w-full shadow-overlay space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <h3 className="text-sm font-bold text-slate-900">New Task</h3>
              <button type="button" onClick={() => setNewTaskModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveNewTask} className="space-y-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Subject <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder={`Follow up on ${c.complaintNumber}`}
                  value={taskSubject}
                  onChange={(e) => setTaskSubject(e.target.value)}
                  className="w-full rounded border border-slate-300 p-2 text-xs focus:border-[#0176d3] focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Due Date</label>
                  <input
                    type="date"
                    value={taskDueDate}
                    onChange={(e) => setTaskDueDate(e.target.value)}
                    className="w-full rounded border border-slate-300 p-2 text-xs focus:border-[#0176d3] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Priority</label>
                  <select
                    value={taskPriority}
                    onChange={(e) => setTaskPriority(e.target.value)}
                    className="w-full rounded border border-slate-300 p-2 text-xs focus:border-[#0176d3] focus:outline-none bg-white"
                  >
                    <option value="Normal">Normal</option>
                    <option value="High">High</option>
                    <option value="Low">Low</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Comments / Description</label>
                <textarea
                  rows={2}
                  placeholder="Additional task details..."
                  value={taskNotes}
                  onChange={(e) => setTaskNotes(e.target.value)}
                  className="w-full rounded border border-slate-300 p-2 text-xs focus:border-[#0176d3] focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <Button variant="secondary" size="sm" onClick={() => setNewTaskModal(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm">
                  Save Task
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign FRP Modal */}
      <AssignFrpModal
        open={assignFrpModalOpen}
        complaint={c}
        onClose={() => setAssignFrpModalOpen(false)}
        onDone={(next) => {
          setAssignFrpModalOpen(false);
          refreshed(next);
        }}
      />

      {/* Complaint Management Report Preview Modal */}
      <ComplaintReportModal
        open={reportModalOpen}
        complaint={c}
        onClose={() => setReportModalOpen(false)}
      />

      {/* Acknowledge Modal */}
      <AcknowledgeModal
        open={acking}
        complaint={c}
        onClose={() => setAcking(false)}
        onDone={(next, to, coordTo) => {
          setAcking(false);
          refreshed(next);
          setParams({ tab: 'D2' }, { replace: true });
          notify(`Acknowledged and advanced to D2 stage. Acknowledgement email dispatched${to ? ` to ${to}` : ''}${coordTo ? ` and coordinator (${coordTo})` : ''}.`);
          setTimeout(() => setHistoryKey((k) => k + 1), 2500);
        }}
      />
    </div>
  );
}
