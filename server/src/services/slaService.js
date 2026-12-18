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
