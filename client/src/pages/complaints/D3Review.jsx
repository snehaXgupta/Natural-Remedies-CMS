import { useEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { d3Api } from '../../api/endpoints.js';
import { readError } from '../../api/client.js';
import { useAsync } from '../../lib/useAsync.js';
import { formatDate, formatDateTime } from '../../lib/format.js';
import { Modal } from '../../components/Modal.jsx';
import { Button } from '../../components/Button.jsx';
import { Badge } from '../../components/Badge.jsx';
import { Field } from '../../components/Field.jsx';
import { Loading } from '../../components/States.jsx';
import { FishboneDiagram } from './FishboneDiagram.jsx';

/* ---------------- Submit / resubmit ---------------- */

export function SubmitD3Modal({ open, complaint, resubmit, onClose, onDone, onPreviewReport }) {
  const [ready, setReady] = useState(null);
  const [reviewers, setReviewers] = useState([]);
  const [mappedManager, setMappedManager] = useState(null);
  const [reviewerId, setReviewerId] = useState('');
  const [remarks, setRemarks] = useState('');
  const [errors, setErrors] = useState(null);
  const [busy, setBusy] = useState(false);
  const key = useRef('');

  useEffect(() => {
    if (!open) return;
    key.current = `sub-${crypto.randomUUID()}`;
    setErrors(null);
    setRemarks('');
    setReady(null);
    Promise.all([d3Api.readiness(complaint._id), d3Api.reviewerCandidates()])
      .then(([r, c]) => {
        setReady(r.data.issues);
        setReviewers(c.data);
        const mapped = r.data.frpManager;
        if (mapped) {
          setMappedManager(mapped);
          setReviewerId(mapped._id);
        } else {
          const fallback = (c.data || []).find((u) => /narayan/i.test(u.name)) || (c.data?.length === 1 ? c.data[0] : null);
          if (fallback) setReviewerId(fallback._id);
        }
      })
      .catch((err) => setErrors([readError(err).message]));
  }, [open, complaint._id]);

  const submit = async () => {
    setBusy(true);
    setErrors(null);
    try {
      const res = await d3Api.submit(complaint._id, { reviewerId, remarks: remarks || undefined, idempotencyKey: key.current });
      onDone(res.data, reviewers.find((r) => r._id === reviewerId)?.name);
    } catch (err) {
      const details = err.response?.data?.error?.details;
      setErrors(details?.length ? details.map((d) => d.message) : [readError(err).message]);
    } finally {
      setBusy(false);
    }
  };

  const blocked = ready?.length > 0;
  return (
    <Modal open={open} onClose={onClose} width="max-w-xl"
      title={resubmit ? 'Resubmit for approval' : 'Submit for approval'}
      description={`${complaint.complaintNumber}. The analysis is locked while it is reviewed, and the reviewer is emailed.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          {onPreviewReport && (
            <Button variant="secondary" onClick={onPreviewReport}>
              Generate / Preview PDF
            </Button>
          )}
          <Button variant="primary" icon={Send} loading={busy} disabled={!ready || blocked || (!reviewerId && !mappedManager)} onClick={submit}>
            {resubmit ? 'Resubmit' : 'Submit'}
          </Button>
        </>
      }>
      {errors && (
        <ul className="mb-4 space-y-0.5 rounded border border-bad/20 bg-bad-soft px-3 py-2 text-sm text-bad" role="alert">{errors.map((m) => <li key={m}>{m}</li>)}</ul>
      )}
      {!ready && !errors ? (
        <Loading label="Checking the analysis" />
      ) : blocked ? (
        <div className="rounded border border-warn/30 bg-warn-soft px-4 py-3">
          <p className="font-medium text-warn">Complete these before submitting</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-ink">{ready.map((m) => <li key={m}>{m}</li>)}</ul>
        </div>
      ) : ready ? (
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-ok">✓ The analysis has everything needed for review.</p>
          {mappedManager ? (
            <div className="rounded border border-slate-200 bg-slate-50/70 p-3 space-y-1">
              <span className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
                Assigned Reviewer (FRP Manager)
              </span>
              <p className="text-sm font-medium text-slate-900">
                {mappedManager.name} {mappedManager.designation ? `(${mappedManager.designation})` : ''}
              </p>
              <p className="text-xs text-slate-500">{mappedManager.email}</p>
            </div>
          ) : (
            <Field label="Reviewer" required hint="The person who will approve or reject this analysis.">
              {(p) => (
                <select {...p} className="field-input" value={reviewerId} onChange={(e) => setReviewerId(e.target.value)}>
                  <option value="">Select a reviewer</option>
                  {reviewers.map((r) => <option key={r._id} value={r._id}>{r.name}{r.designation ? `, ${r.designation}` : ''}</option>)}
                </select>
              )}
            </Field>
          )}
          {reviewers.length === 0 && <p className="text-sm text-bad">No active user can review D3. An administrator needs to give someone the Reviewer role.</p>}
          <Field label={resubmit ? 'What changed since the rejection' : 'Remarks for the reviewer'} hint="Optional, but helps the reviewer.">
            {(p) => <textarea {...p} rows={3} maxLength={2000} className="field-input" value={remarks} onChange={(e) => setRemarks(e.target.value)} />}
          </Field>
        </div>
      ) : null}
    </Modal>
  );
}

/* ---------------- Status banner ---------------- */

export function ReviewBanner({ complaint, review, latestRejection, onApprove, onReject, canReview, isHandlerApproved = false, onStartD4 }) {
  if (!review || complaint.stage !== 'D3' && complaint.status !== 'D3_APPROVED') return null;
  const s = complaint.status;
  if (s === 'D3_PENDING_APPROVAL') {
    return (
      <div className="rounded border border-amber-300 bg-amber-50/70 p-3.5 shadow-2xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <p className="font-bold text-amber-800 text-xs sm:text-sm">Waiting for approval{review.version > 1 ? ` (version ${review.version})` : ''}</p>
          <p className="text-xs text-slate-700 mt-0.5">Submitted by <strong>{review.submittedBy?.name}</strong> on {formatDateTime(review.submittedAt)} to <strong>{review.reviewer?.name || 'the reviewer'}</strong>. The analysis is locked until a decision is made.</p>
        </div>
        {canReview && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onApprove}
              className="px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs transition-colors flex items-center gap-1"
            >
              ✓ Approve Analysis
            </button>
            <button
              type="button"
              onClick={onReject}
              className="px-3.5 py-1.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs shadow-xs transition-colors flex items-center gap-1"
            >
              ✕ Reject & Rework
            </button>
          </div>
        )}
      </div>
    );
  }
  if (s === 'D3_REWORK') {
    return (
      <div className="rounded border border-bad/25 bg-bad-soft px-4 py-3">
        <p className="font-medium text-bad">Returned for rework</p>
        {latestRejection && (
          <>
            <p className="mt-1 text-sm text-ink">{latestRejection.actor?.name} rejected version {latestRejection.version} on {formatDateTime(latestRejection.at)}:</p>
            <blockquote className="mt-1 border-l-2 border-bad/40 pl-3 text-ink">{latestRejection.remarks}</blockquote>
          </>
        )}
        <p className="mt-1.5 text-sm text-ink-muted">Correct the analysis below, then resubmit it from the next-step panel.</p>
      </div>
    );
  }
  if (s === 'D3_APPROVED') {
    if (!isHandlerApproved) {
      return (
        <div className="rounded border border-blue-200 bg-blue-50/70 p-3.5 shadow-2xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <p className="font-bold text-blue-900 text-xs sm:text-sm">FRP Manager approved{review.version > 1 ? ` (version ${review.version})` : ''} — awaiting Complaint Handler review</p>
            <p className="text-xs text-slate-700 mt-0.5">Complaint Handler must approve (or reject for rework) the root causes and CAPAs in the Identified Root Cause table below.</p>
          </div>
        </div>
      );
    }
    return (
      <div className="rounded border border-emerald-300 bg-emerald-50/70 p-3.5 shadow-2xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <p className="font-bold text-emerald-800 text-xs sm:text-sm">Analysis approved{review.version > 1 ? ` (version ${review.version})` : ''}</p>
          <p className="text-xs text-slate-700 mt-0.5">The root causes and CAPA plan are officially approved. You can now proceed to D4 Effectiveness Review.</p>
        </div>
        {onStartD4 && (
          <button
            type="button"
            onClick={onStartD4}
            className="px-3.5 py-1.5 rounded bg-[#0176d3] hover:bg-blue-700 text-white font-bold text-xs shadow-xs transition-colors shrink-0 flex items-center gap-1"
          >
            Proceed to D4 Stage &rarr;
          </button>
        )}
      </div>
    );
  }
  return null;
}

/* ---------------- Review history ---------------- */

const KIND = {
  SUBMISSION: ['Submitted', 'neutral'],
  APPROVAL: ['Approved', 'ok'],
  REJECTION: ['Rejected', 'bad'],
};

function SnapshotModal({ entry, complaintNumber, onClose }) {
  const s = entry?.snapshot;
  return (
    <Modal open={Boolean(entry)} onClose={onClose} width="max-w-4xl"
      title={entry ? `Version ${entry.version} as submitted` : ''}
      description={entry ? `Submitted by ${entry.actor?.name} on ${formatDateTime(entry.at)}${s?.reviewer ? ` to ${s.reviewer.name}` : ''}. This is a frozen copy; later edits do not change it.` : ''}
      footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
      {s && (
        <div className="space-y-5">
          <p><span className="text-ink-muted">Problem: </span>{s.problemStatement}</p>
          {s.whyWhy?.length > 0 && (
            <div>
              <h4 className="mb-1 font-semibold">Why-Why</h4>
              <ol className="space-y-1">{s.whyWhy.map((w) => <li key={w.level}><span className="font-medium text-ink-muted">Why {w.level}:</span> {w.why} <span className="text-ink-muted">→</span> {w.because}</li>)}</ol>
            </div>
          )}
          {s.methods?.includes('FISHBONE') && (
            <div>
              <h4 className="mb-2 font-semibold">Fishbone</h4>
              <FishboneDiagram categories={Object.keys(s.fishbone)} tree={s.fishbone} problem={s.problemStatement} complaintNumber={`${complaintNumber}-v${entry.version}`} />
            </div>
          )}
          <div>
            <h4 className="mb-1 font-semibold">Root causes and CAPA</h4>
            <ul className="space-y-2">
              {s.rootCauses.map((rc) => (
                <li key={rc._id} className="rounded border border-line px-3 py-2">
                  <p><Badge>{rc.category}</Badge> {rc.description}</p>
                  {rc.capas.map((c) => (
                    <p key={c._id} className="mt-1 text-sm">
                      <span className="font-medium">{c.capaNumber}</span>
                      {c.capaRequired
                        ? <> · {c.correctiveAction}{c.preventiveAction ? <>; preventive: {c.preventiveAction}</> : <span className="text-ink-faint">; no preventive action</span>} · {c.responsiblePerson}, due {formatDate(c.targetDate)}</>
                        : <> · not required: {c.description}</>}
                    </p>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function ReviewHistory({ complaintId, complaintNumber, refreshKey, onLoaded }) {
  const reviews = useAsync(() => d3Api.reviews(complaintId), [complaintId, refreshKey]);
  const [open, setOpen] = useState(null);
  useEffect(() => { if (reviews.data) onLoaded?.(reviews.data); }, [reviews.data]); // eslint-disable-line
  if (!reviews.data?.length) return null;
  return (
    <section className="border-t border-line pt-5">
      <h3 className="font-semibold">Review history</h3>
      <p className="mb-3 text-sm text-ink-muted">Every submission is kept exactly as submitted, including rejected versions.</p>
      <ol className="divide-y divide-line rounded border border-line">
        {reviews.data.map((r) => (
          <li key={r._id} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-3 py-2.5">
            <span className="w-24 shrink-0"><Badge tone={KIND[r.kind]?.[1]}>{KIND[r.kind]?.[0] || r.kind}</Badge></span>
            <div className="min-w-0 flex-1">
              <p><span className="font-medium">Version {r.version}</span> <span className="text-ink-muted">by {r.actor?.name}, {formatDateTime(r.at)}</span></p>
              {r.remarks && <p className="text-sm text-ink-muted">“{r.remarks}”</p>}
            </div>
            {r.kind === 'SUBMISSION' && <Button size="sm" variant="ghost" onClick={() => setOpen(r)}>View as submitted</Button>}
          </li>
        ))}
      </ol>
      <SnapshotModal entry={open} complaintNumber={complaintNumber} onClose={() => setOpen(null)} />
    </section>
  );
}
