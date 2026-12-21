import { SystemSetting, DEFAULT_SETTINGS, Complaint } from '../models/index.js';
import { STAGES, STATUSES as S } from '../config/workflow.js';

const HOUR_MS = 3_600_000;
const IST_OFFSET_MS = 5.5 * HOUR_MS;

/** Load active SLA configuration merged with system defaults. */
export async function getSlaConfig() {
  const doc = await SystemSetting.findOne({ key: 'sla' }).lean();
  return { ...DEFAULT_SETTINGS.sla, ...(doc?.value || {}) };
}

/** True if timestamp falls on Saturday or Sunday in IST (Asia/Kolkata). */
function isWeekendIst(ms) {
  const day = new Date(ms + IST_OFFSET_MS).getUTCDay();
  return day === 0 || day === 6;
}

/**
 * Add `hours` to `startDate`.
 * When `businessHoursOnly` is true, weekend hours (Sat/Sun IST) do not count.
 */
export function addSlaHours(startDate, hours, businessHoursOnly = true) {
  const start = startDate ? new Date(startDate) : new Date();
  const h = Number(hours);
  if (!Number.isFinite(h) || h <= 0) return start;
  if (!businessHoursOnly) {
    return new Date(start.getTime() + h * HOUR_MS);
  }

  let remainingMinutes = Math.round(h * 60);
  let cursor = start.getTime();
  let guard = 0;
  while (remainingMinutes > 0 && guard < 10_000) {
    guard += 1;
    const step = Math.min(remainingMinutes, 60);
    if (!isWeekendIst(cursor)) {
      remainingMinutes -= step;
    }
    cursor += step * 60_000;
  }
  return new Date(cursor);
}

/** Resolve target SLA hours for a workflow stage using Settings + complaint overrides. */
export function targetHoursForStage(stage, complaint, cfg) {
  switch (stage) {
    case STAGES.D1:
      return Number(cfg.d1TargetHours) || 9;
    case STAGES.D2:
      return Number(cfg.d2TargetHours) || 9;
    case STAGES.D3:
      return Number(complaint?.d2?.investigation?.slaHoursD3) || Number(cfg.d3TargetHours) || 36;
    case STAGES.D4:
      return Number(complaint?.d2?.investigation?.slaHoursD4) || Number(cfg.d4TargetHours) || 18;
    default:
      return null;
  }
}

/** Compute the stage deadline Date for a complaint entering `stage`. */
export async function computeStageDueAt(stage, complaint, fromDate = new Date()) {
  if (!stage || stage === STAGES.CLOSED) return null;
  const cfg = await getSlaConfig();
  const hours = targetHoursForStage(stage, complaint, cfg);
  if (!hours) return null;
  return addSlaHours(fromDate, hours, Boolean(cfg.businessHoursOnly));
}

/** Populate `stageDueAt` on any open legacy complaints missing a deadline. */
export async function backfillMissingStageDueDates() {
  const openMissing = await Complaint.find({
    status: { $ne: S.CLOSED },
    $or: [{ stageDueAt: { $exists: false } }, { stageDueAt: null }],
  }).lean();
  if (!openMissing.length) return 0;

  const cfg = await getSlaConfig();
  let updated = 0;
  for (const c of openMissing) {
    const hours = targetHoursForStage(c.stage, c, cfg);
    if (!hours) continue;
    let base = c.lastActivityAt || c.createdAt || new Date();
    if (c.stage === STAGES.D1) base = c.createdAt || base;
    else if (c.stage === STAGES.D2) base = c.acknowledgement?.approvedAt || base;
    else if (c.stage === STAGES.D3) base = c.d2?.completedAt || base;
    const dueAt = addSlaHours(base, hours, Boolean(cfg.businessHoursOnly));
    await Complaint.updateOne({ _id: c._id, stageDueAt: null }, { $set: { stageDueAt: dueAt } });
    updated += 1;
  }
  return updated;
}

/** Format elapsed duration between two dates as `D:HH:MM:SS` (matches Salesforce SLA tab). */
export function formatSlaDuration(startAt, endAt) {
  if (!startAt || !endAt) return null;
  const startMs = new Date(startAt).getTime();
  const endMs = new Date(endAt).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  const totalSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  return `${days}:${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function maxDate(dates) {
  let latest = null;
  for (const d of dates) {
    if (!d) continue;
    const ms = new Date(d).getTime();
    if (Number.isFinite(ms) && (!latest || ms > latest.getTime())) latest = new Date(ms);
  }
  return latest;
}

/**
 * Build per-stage (D1, D2, D3, D4) SLA timeline, duration, completion and
 * SLA compliance details from the complaint and stage/CAPA audit records.
 */
export function buildStageSlaDetails({ complaint, stageRecords = [], capas = [], analysis = null, d4TransitionAt = null, cfg }) {
  const businessHoursOnly = Boolean(cfg?.businessHoursOnly);
  const findRecordAt = (stage, kind) => stageRecords.find((r) => r.stage === stage && r.kind === kind)?.at || null;
  const stagePassedD1 = ['D2', 'D3', 'D4', 'CLOSED'].includes(complaint.stage);
  const stagePassedD2 = ['D3', 'D4', 'CLOSED'].includes(complaint.stage);
  const stagePassedD3 = ['D4', 'CLOSED'].includes(complaint.stage);
  const isClosed = complaint.status === S.CLOSED || complaint.stage === STAGES.CLOSED;

  const evalStage = ({ startAt, ownerResponseAt, endAt, ownerName, completed, targetHours }) => {
    const dueAt = startAt && targetHours ? addSlaHours(startAt, targetHours, businessHoursOnly) : null;
    const effectiveEnd = endAt || null;
    const duration = completed && startAt && effectiveEnd ? formatSlaDuration(startAt, effectiveEnd) : null;
    let completionStatus = null;
    if (completed && effectiveEnd && dueAt) {
      completionStatus = new Date(effectiveEnd).getTime() <= dueAt.getTime() ? 'With in SLA' : 'Not in SLA';
    } else if (completed) {
      completionStatus = 'With in SLA';
    }
    const isOverdueOpen = Boolean(!completed && startAt && dueAt && Date.now() > dueAt.getTime());
    return {
      startAt: startAt || null,
      ownerResponseAt: ownerResponseAt || null,
      endAt: effectiveEnd,
      ownerName: ownerName || null,
      duration,
      completed: Boolean(completed),
      targetHours: targetHours || null,
      dueAt,
      completionStatus,
      isOverdueOpen,
    };
  };

  // D1
  const d1StartAt = complaint.createdAt || complaint.complaintDate || null;
  const d1EndAt = complaint.acknowledgement?.approvedAt || findRecordAt('D1', 'ACKNOWLEDGEMENT') || null;
  const d1Owner = complaint.coordinator?.name || complaint.acknowledgement?.approvedBy?.name || complaint.createdBy?.name || null;

  // D2
  const d2StartAt = d1EndAt || (stagePassedD1 ? d1StartAt : null);
  const d2EndAt = complaint.d2?.completedAt || findRecordAt('D2', 'COMPLETION') || null;
  const d2ExtHours = complaint.d2?.slaExtension?.status === 'APPROVED' ? (Number(complaint.d2.slaExtension.requestedHours) || 0) : 0;
  const d2Target = (targetHoursForStage(STAGES.D2, complaint, cfg) || 9) + d2ExtHours;

  // D3
  const d3StartAt = d2EndAt || (stagePassedD2 ? (analysis?.createdAt || d2StartAt) : null);
  const activeCapas = capas.filter(
    (c) => c.frpManagerApproval?.status !== 'REJECTED' && c.handlerApproval?.status !== 'REJECTED',
  );
  const latestHandlerImplAt = maxDate(
    activeCapas
      .filter((c) => c.handlerImplementationApproval?.status === 'APPROVED')
      .map((c) => c.handlerImplementationApproval?.date),
  );
  const d3EndAt = stagePassedD3 || complaint.d3?.completedAt
    ? (
        complaint.d3?.completedAt ||
        findRecordAt('D3', 'COMPLETION') ||
        latestHandlerImplAt ||
        d4TransitionAt ||
        (analysis?.status === 'APPROVED' ? analysis?.reviewedAt : null) ||
        complaint.d4?.completedAt ||
        complaint.closedAt ||
        null
      )
    : null;

  // D4
  const d4StartAt = stagePassedD3 ? (d3EndAt || d3StartAt || null) : null;
  const latestCapaClosedAt = maxDate(activeCapas.filter((c) => c.isClosed).map((c) => c.closedAt));
  const d4EndAt = isClosed ? (complaint.closedAt || complaint.d4?.completedAt || latestCapaClosedAt || null) : null;

  return {
    D1: evalStage({
      startAt: d1StartAt,
      ownerResponseAt: d1EndAt,
      endAt: d1EndAt,
      ownerName: d1Owner,
      completed: stagePassedD1 || Boolean(d1EndAt),
      targetHours: targetHoursForStage(STAGES.D1, complaint, cfg),
    }),
    D2: evalStage({
      startAt: d2StartAt,
      ownerResponseAt: d2EndAt,
      endAt: d2EndAt,
      ownerName: complaint.frp?.name || null,
      completed: stagePassedD2 || Boolean(d2EndAt),
      targetHours: d2Target,
    }),
    D3: evalStage({
      startAt: d3StartAt,
      ownerResponseAt: d3EndAt,
      endAt: d3EndAt,
      ownerName: complaint.frp?.name || null,
      completed: stagePassedD3 || Boolean(d3EndAt),
      targetHours: targetHoursForStage(STAGES.D3, complaint, cfg),
    }),
    D4: evalStage({
      startAt: d4StartAt,
      ownerResponseAt: d4EndAt,
      endAt: d4EndAt,
      ownerName: complaint.closedBy?.name || complaint.d4?.completedBy?.name || null,
      completed: isClosed,
      targetHours: targetHoursForStage(STAGES.D4, complaint, cfg),
    }),
  };
}
