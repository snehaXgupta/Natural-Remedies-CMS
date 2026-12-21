import mongoose from 'mongoose';
import { Complaint, ComplaintAssignment, ComplaintAttachment, AuditLog, RootCauseAnalysis, ComplaintStageRecord, User, Department, CapaRecord, RootCause } from '../models/index.js';
import { STATUSES as S, STATUS_LABELS } from '../config/workflow.js';
import { PERMISSIONS as P } from '../auth/permissions.js';
import { AppError } from '../utils/AppError.js';
import { escapeRegex, pageMeta } from '../utils/http.js';
import { nextComplaintNumber } from './sequenceService.js';
import * as workflow from './workflowService.js';
import * as audit from './auditService.js';
import * as notifications from './notificationService.js';
import * as inApp from './inAppNotificationService.js';
import { newComplaintHandler, d1Acknowledgement } from '../mail/templates.js';
import { getSlaConfig, targetHoursForStage, buildStageSlaDetails } from './slaService.js';

/* ------------------------------------------------------------------ */
/* Visibility                                                          */
/* ------------------------------------------------------------------ */

/**
 * The MongoDB filter for complaints this user may see.
 *   complaint.view.all       every complaint
 *   complaint.view.assigned  complaints where they are the current FRP or hold
 *                            any active assignment
 * Anyone else sees nothing. Applied to every read, so a guessed id returns
 * 404, never someone else's complaint (no insecure direct object references).
 */
async function directAssignmentIds(userId) {
  const [assigned, capaComplaints, rcComplaints] = await Promise.all([
    ComplaintAssignment.distinct('complaint', { assignee: userId, active: true }),
    CapaRecord.distinct('complaint', {
      $or: [{ responsiblePerson: userId }, { erp: userId }],
      deletedAt: null,
    }),
    RootCause.distinct('complaint', { responsiblePerson: userId, deletedAt: null }),
  ]);
  return Array.from(new Set([...assigned, ...capaComplaints, ...rcComplaints].map(String)));
}

export async function visibilityFilter(user, permissions) {
  if (permissions.has(P.COMPLAINT_VIEW_ALL) || user?.roles?.includes('admin')) return {};
  if (permissions.has(P.COMPLAINT_VIEW_ASSIGNED)) {
    const [allIds, managedDepts] = await Promise.all([
      directAssignmentIds(user._id),
      Department.distinct('_id', { manager: user._id, isActive: true }),
    ]);
    const managedReportIds = await User.distinct('_id', {
      $or: [
        { manager: user._id },
        ...(managedDepts.length ? [{ department: { $in: managedDepts } }] : []),
      ],
    });
    const frpIds = Array.from(new Set([String(user._id), ...managedReportIds.map(String)]));
    return { $or: [{ createdBy: user._id }, { frp: { $in: frpIds } }, { _id: { $in: allIds } }] };
  }
  return { _id: { $in: [] } };
}

/** Load one complaint the user may see, or 404. */
export async function findVisible(id, user, permissions, { lean = false } = {}) {
  if (!mongoose.isValidObjectId(id)) throw AppError.notFound('Complaint');
  const scope = await visibilityFilter(user, permissions);
  const q = Complaint.findOne({ $and: [{ _id: id }, scope] });
  const doc = await (lean ? q.lean() : q);
  if (!doc) throw AppError.notFound('Complaint');
  return doc;
}

/* ------------------------------------------------------------------ */
/* Create                                                              */
/* ------------------------------------------------------------------ */

const D1_FIELDS = [
  'complaintDate',
  'requester',
  'sbu',
  'country',
  'headQuarter',
  'shortDescription',
  'additionalRemarks',
  'category',
  'customer',
  'reportedProduct',
  'coordinator',
];

function pickD1(input) {
  const out = {};
  for (const k of D1_FIELDS) if (input[k] !== undefined) out[k] = input[k];
  return out;
}

/**
 * Register a complaint. Number generation, the record, the "register"
 * transition (Submitted → Acknowledgement pending) and the audit entries
 * commit together or not at all. If the transaction is retried after a
 * transient error, the number may skip, but it is never reused.
 *
 * `actor` is null for complaints arriving from WhatsApp (Phase 9).
 */
export async function createComplaint(input, { actor, origin, context } = {}) {
  const result = await mongoose.connection.transaction(async (session) => {
    const complaintDate = input.complaintDate || new Date();
    const complaintNumber = await nextComplaintNumber(complaintDate, session);
    // Resolve Complaint Handler via assigned coordinator or active quality_coordinator user
    let handler = null;
    if (input.coordinator) {
      handler = await User.findById(input.coordinator).session(session).lean();
    }
    if (!handler) {
      handler = await User.findOne({ roles: 'quality_coordinator', isActive: true })
        .sort({ updatedAt: -1 })
        .session(session)
        .lean();
    }
    if (!handler) {
      handler = await User.findOne({ roles: 'admin', isActive: true }).session(session).lean();
    }

    const assignedCoordinator = input.coordinator || handler?._id || null;

    const [complaint] = await Complaint.create(
      [
        {
          ...pickD1(input),
          coordinator: assignedCoordinator,
          complaintDate,
          complaintNumber,
          origin,
          status: S.SUBMITTED,
          stage: 'D1',
          createdBy: actor?._id,
        },
      ],
      { session },
    );
    await audit.record({
      actor,
      action: 'complaint.create',
      entityType: 'Complaint',
      entityId: complaint._id,
      complaint: complaint._id,
      summary: `Registered complaint ${complaintNumber} via ${origin}`,
      after: pickD1(complaint.toObject()),
      context,
      session,
    });
    const { complaint: registered } = await workflow.perform(complaint._id, 'register', { actor, context, session });

    // 1. Notify Requester immediately that their complaint has been received
    if (complaint.requester?.email && complaint.requester.email.includes('@')) {
      const requesterEmail = d1Acknowledgement(complaint, { recipientName: complaint.requester?.name });
      await notifications.enqueue({
        type: 'D1_ACKNOWLEDGEMENT',
        channel: 'email',
        complaint: complaint._id,
        recipient: complaint.requester.email,
        dedupeKey: `COMPLAINT_REGISTRATION_ACK:${complaint._id}:${complaint.requester.email.toLowerCase()}`,
        message: requesterEmail,
        session,
      });
    }

    // 2. Notify Assigned Complaint Handler only (never blanket-email admins)
    if (handler?.email) {
      const handlerEmail = newComplaintHandler(complaint, handler);
      await notifications.enqueue({
        type: 'NEW_COMPLAINT_HANDLER',
        channel: 'email',
        complaint: complaint._id,
        recipient: handler.email,
        recipientUser: handler._id,
        dedupeKey: `NEW_COMPLAINT_HANDLER:${complaint._id}:${handler.email}`,
        message: handlerEmail,
        session,
      });

      inApp.createNotification({
        recipient: handler._id,
        complaint: complaint._id,
        title: 'New Complaint Received',
        message: `A new complaint has been logged and requires your attention: ${complaint.complaintNumber}. Please review and take necessary action.`,
        link: `/complaints/${complaint._id}`,
      }).catch(() => {});
    }

    return registered;
  });

  notifications.nudge();
  return result;
}

/* ------------------------------------------------------------------ */
/* List                                                                */
/* ------------------------------------------------------------------ */

const SORTS = {
  number: 'complaintNumber',
  date: 'complaintDate',
  updated: 'lastActivityAt',
  created: 'createdAt',
  status: 'status',
  sbu: 'sbu',
  country: 'country',
};

export async function listComplaints(query, user, permissions, page) {
  const scope = await visibilityFilter(user, permissions);
  const and = [scope];

  if (query.mine) {
    // "My assigned complaints": always narrowed to the user, even for admins.
    const allIds = await directAssignmentIds(user._id);
    and.push({ $or: [{ frp: user._id }, { _id: { $in: allIds } }] });
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search.trim()), 'i');
    and.push({
      $or: [
        { complaintNumber: rx },
        { 'requester.name': rx },
        { shortDescription: rx },
        { 'customer.name': rx },
        { 'reportedProduct.name': rx },
        { 'reportedProduct.batchNumber': rx },
        { 'd2.verifiedProduct.batchNumber': rx },
      ],
    });
  }
  if (query.status?.length) and.push({ status: { $in: query.status } });
  if (query.stage) and.push({ stage: query.stage });
  if (query.sbu) and.push({ sbu: query.sbu });
  if (query.country) and.push({ country: query.country });
  if (query.origin) and.push({ origin: query.origin });
  if (query.frp) and.push({ frp: query.frp });
  if (query.open) and.push({ status: { $ne: S.CLOSED } });
  if (query.overdue) and.push({ stageDueAt: { $lt: new Date() }, status: { $ne: S.CLOSED } });
  if (query.from || query.to) {
    const range = {};
    if (query.from) range.$gte = query.from;
    if (query.to) range.$lte = query.to;
    and.push({ complaintDate: range });
  }

  const filter = { $and: and };
  const field = SORTS[query.sort] || 'lastActivityAt';
  const dir = query.order === 'asc' ? 1 : -1;

  const [items, total] = await Promise.all([
    Complaint.find(filter)
      .sort({ [field]: dir, _id: dir })
      .skip(page.skip)
      .limit(page.limit)
      .select(
        'complaintNumber complaintDate requester sbu country customer reportedProduct d2 acknowledgement closedAt stage status priority frp origin lastActivityAt stageDueAt createdAt updatedAt createdBy',
      )
      .populate('frp', 'name')
      .populate('createdBy', 'name email')
      .lean(),
    Complaint.countDocuments(filter),
  ]);

  return {
    items: items.map((c) => ({
      ...c,
      statusLabel: STATUS_LABELS[c.status],
      creatorName: c.origin === 'WhatsApp' || !c.createdBy ? 'Bot User' : c.createdBy?.name || 'Staff User',
    })),
    meta: pageMeta(page, total),
  };
}

/** Values for the list's filter dropdowns, limited to what the user can see. */
export async function filterOptions(user, permissions) {
  const scope = await visibilityFilter(user, permissions);
  const [sbus, countries] = await Promise.all([Complaint.distinct('sbu', scope), Complaint.distinct('country', scope)]);
  return { sbus: sbus.sort(), countries: countries.sort() };
}

/* ------------------------------------------------------------------ */
/* Detail                                                              */
/* ------------------------------------------------------------------ */

export async function getDetail(id, user, permissions) {
  const complaint = await findVisible(id, user, permissions);
  await complaint.populate([
    { path: 'frp', select: 'name email designation' },
    { path: 'coordinator', select: 'name email designation' },
    { path: 'd2.completedBy', select: 'name' },
    { path: 'd3.completedBy', select: 'name' },
    { path: 'd4.completedBy', select: 'name' },
    { path: 'closedBy', select: 'name' },
    { path: 'createdBy', select: 'name' },
    { path: 'acknowledgement.approvedBy', select: 'name' },
    { path: 'd2.slaExtension.requestedBy', select: 'name email' },
    { path: 'd2.slaExtension.decidedBy', select: 'name email' },
  ]);
  const attachmentCount = await ComplaintAttachment.countDocuments({ complaint: complaint._id, deletedAt: null });
  const canEditD1 =
    [S.SUBMITTED, S.D1_ACK_PENDING].includes(complaint.status) &&
    (permissions.has(P.COMPLAINT_D1_ACKNOWLEDGE) ||
      permissions.has(P.COMPLAINT_VIEW_ALL) ||
      (permissions.has(P.COMPLAINT_CREATE_MANUAL) &&
        String(complaint.createdBy?._id ?? complaint.createdBy) === String(user._id)));

  // D3 review state: who is reviewing, which version, and whether this user may decide.
  let review = null;
  let mayReview = false;
  if ([S.D3_IN_PROGRESS, S.D3_PENDING_APPROVAL, S.D3_REWORK, S.D3_APPROVED, S.D4_IN_PROGRESS, S.CLOSED].includes(complaint.status)) {
    const [analysis, assignment] = await Promise.all([
      RootCauseAnalysis.findOne({ complaint: complaint._id }, { status: 1, submissionCount: 1, lastSubmittedBy: 1, lastSubmittedAt: 1, reviewedAt: 1 })
        .populate('lastSubmittedBy', 'name')
        .lean(),
      ComplaintAssignment.findOne({ complaint: complaint._id, role: 'REVIEWER', active: true }).populate('assignee', 'name email').lean(),
    ]);
    if (analysis) {
      review = {
        analysisStatus: analysis.status,
        version: analysis.submissionCount,
        submittedBy: analysis.lastSubmittedBy,
        submittedAt: analysis.lastSubmittedAt,
        reviewer: assignment?.assignee || null,
      };
      const isAdmin = permissions.has(P.USERS_MANAGE) || user?.roles?.includes('admin');
      mayReview =
        complaint.status === S.D3_PENDING_APPROVAL &&
        (permissions.has(P.COMPLAINT_D3_REVIEW) || isAdmin) &&
        (isAdmin || String(analysis.lastSubmittedBy?._id) !== String(user._id)) &&
        (String(assignment?.assignee?._id) === String(user._id) || isAdmin);
    }
  }

  const cfg = await getSlaConfig();
  const stageTargetHours = targetHoursForStage(complaint.stage, complaint, cfg);

  const [stageRecords, slaCapas, slaAnalysis, d4TransitionLog] = await Promise.all([
    ComplaintStageRecord.find({ complaint: complaint._id }).select('stage kind at').lean(),
    CapaRecord.find({ complaint: complaint._id, deletedAt: null })
      .select('frpManagerApproval.status handlerApproval.status handlerImplementationApproval.status handlerImplementationApproval.date isClosed closedAt')
      .lean(),
    RootCauseAnalysis.findOne({ complaint: complaint._id }).select('createdAt status reviewedAt').lean(),
    ['D4', 'CLOSED'].includes(complaint.stage) && !complaint.d3?.completedAt
      ? AuditLog.findOne({
          complaint: complaint._id,
          $or: [{ 'after.stage': 'D4' }, { 'after.status': 'D4_IN_PROGRESS' }],
        })
          .sort({ at: 1 })
          .select('at')
          .lean()
      : Promise.resolve(null),
  ]);

  const stagesSla = buildStageSlaDetails({
    complaint,
    stageRecords,
    capas: slaCapas,
    analysis: slaAnalysis,
    d4TransitionAt: d4TransitionLog?.at || null,
    cfg,
  });

  let decideSlaExtension = false;
  if (complaint.d2?.slaExtension?.status === 'PENDING') {
    const isAdmin = permissions.has(P.USERS_MANAGE) || user?.roles?.includes('admin');
    const isSelfReq = complaint.d2.slaExtension.requestedBy &&
      String(complaint.d2.slaExtension.requestedBy._id ?? complaint.d2.slaExtension.requestedBy) === String(user._id);
    if (isAdmin) {
      decideSlaExtension = true;
    } else if (!isSelfReq) {
      const [{ getFrpManager }, activeRev] = await Promise.all([
        import('./d3Service.js'),
        ComplaintAssignment.findOne({ complaint: complaint._id, role: 'REVIEWER', active: true }).lean(),
      ]);
      const mgr = await getFrpManager(complaint);
      decideSlaExtension =
        (mgr && String(mgr._id) === String(user._id)) ||
        (activeRev && String(activeRev.assignee) === String(user._id));
    }
  }

  const assignable = [S.D2_IN_PROGRESS, S.D2_COMPLETED, S.D3_IN_PROGRESS, S.D3_PENDING_APPROVAL, S.D3_REWORK, S.D3_APPROVED, S.D4_IN_PROGRESS];
  return {
    complaint: { ...complaint.toJSON(), statusLabel: STATUS_LABELS[complaint.status] },
    nextActions: workflow.availableActions(complaint, permissions),
    review,
    attachmentCount,
    sla: {
      configured: true,
      targetHours: stageTargetHours,
      stageTargets: {
        D1: targetHoursForStage('D1', complaint, cfg),
        D2: targetHoursForStage('D2', complaint, cfg),
        D3: targetHoursForStage('D3', complaint, cfg),
        D4: targetHoursForStage('D4', complaint, cfg),
      },
      businessHoursOnly: Boolean(cfg.businessHoursOnly),
      warningThresholdPercent: Number(cfg.warningThresholdPercent) || 80,
      maxExtensionHours: Number(cfg.maxExtensionHours) || 72,
      stages: stagesSla,
    },
    can: {
      editD1: canEditD1,
      acknowledge: [S.SUBMITTED, S.D1_ACK_PENDING].includes(complaint.status) && permissions.has(P.COMPLAINT_D1_ACKNOWLEDGE),
      upload: permissions.has(P.ATTACHMENT_UPLOAD),
      editD2:
        complaint.status === S.D2_IN_PROGRESS &&
        permissions.has(P.COMPLAINT_D2_EDIT) &&
        (permissions.has(P.COMPLAINT_VIEW_ALL) || String(complaint.frp?._id ?? complaint.frp) === String(user._id)),
      assignFrp: assignable.includes(complaint.status) && permissions.has(P.COMPLAINT_ASSIGN),
      // Same rule as d3Service.canEdit: the current FRP, or a see-everything user, while D3 is open.
      editD3:
        [S.D3_IN_PROGRESS, S.D3_REWORK].includes(complaint.status) &&
        permissions.has(P.COMPLAINT_D3_EDIT) &&
        (String(complaint.frp?._id ?? complaint.frp) === String(user._id) || permissions.has(P.COMPLAINT_VIEW_ALL)),
      reviewD3: mayReview,
      decideSlaExtension,
    },
  };
}

/* ------------------------------------------------------------------ */
/* D1 edit                                                             */
/* ------------------------------------------------------------------ */

/**
 * Correct D1 information before acknowledgement. `version` must be the __v
 * the user loaded; if someone saved in between, the edit is refused with 409
 * instead of overwriting their change.
 */
export async function updateD1(id, { version, ...input }, { user, permissions, context }) {
  if (!permissions.has(P.COMPLAINT_D1_ACKNOWLEDGE) && !permissions.has(P.COMPLAINT_CREATE_MANUAL)) {
    throw AppError.forbidden();
  }
  const complaint = await findVisible(id, user, permissions);
  const isCreator = String(complaint.createdBy?._id ?? complaint.createdBy) === String(user._id);
  if (!permissions.has(P.COMPLAINT_D1_ACKNOWLEDGE) && !permissions.has(P.COMPLAINT_VIEW_ALL) && !isCreator) {
    throw AppError.forbidden('Only the creator or Complaint Handler can edit D1 details.');
  }
  if (![S.SUBMITTED, S.D1_ACK_PENDING].includes(complaint.status)) {
    throw AppError.conflict('D1 details are locked once the complaint has been acknowledged.');
  }
  if (complaint.__v !== version) {
    throw AppError.conflict('Someone else changed this complaint after you opened it. Reload to see their changes, then edit again.');
  }

  const before = pickD1(complaint.toObject());
  const changes = pickD1(input);
  // Set each group separately: a nested group (requester, customer, product)
  // is replaced as a whole, so a sub-field the user emptied is cleared.
  for (const [key, value] of Object.entries(changes)) complaint.set(key, value);
  complaint.lastActivityAt = new Date();
  await complaint.save();

  const diff = audit.diff(before, pickD1(complaint.toObject()));
  if (Object.keys(diff.after).length) {
    await audit.record({
      actor: user,
      action: 'complaint.d1.update',
      entityType: 'Complaint',
      entityId: complaint._id,
      complaint: complaint._id,
      summary: 'Edited D1 details',
      ...diff,
      context,
    });
  }
  return getDetail(id, user, permissions);
}

/* ------------------------------------------------------------------ */
/* History                                                             */
/* ------------------------------------------------------------------ */

export async function history(id, user, permissions) {
  const complaint = await findVisible(id, user, permissions, { lean: true });
  return AuditLog.find({ complaint: complaint._id })
    .sort({ at: -1, _id: -1 })
    .limit(500)
    .select('at actorName actorType action summary before after')
    .lean();
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

/**
 * Counts for the dashboard, from live data, within the user's visibility.
 * Each count maps to a list filter so the number is clickable.
 */
export async function dashboardSummary(user, permissions) {
  const scope = await visibilityFilter(user, permissions);
  const now = new Date();
  const past24h = new Date(now.getTime() - 24 * 3600 * 1000);

  const matchStage = Object.keys(scope).length ? [{ $match: scope }] : [];

  const [aggResult] = await Complaint.aggregate([
    ...matchStage,
    {
      $facet: {
        byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
        metrics: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              newLast24h: {
                $sum: { $cond: [{ $gte: ['$createdAt', past24h] }, 1, 0] },
              },
              overdue: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: [{ $type: '$stageDueAt' }, 'date'] },
                        { $lt: ['$stageDueAt', now] },
                        { $ne: ['$status', S.CLOSED] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              assignedToMe: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        user?._id ? { $eq: ['$frp', user._id] } : false,
                        { $ne: ['$status', S.CLOSED] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ],
      },
    },
  ]);

  const count = {};
  for (const item of aggResult?.byStatus || []) {
    if (item._id) count[item._id] = item.count;
  }
  const metrics = aggResult?.metrics?.[0] || { total: 0, newLast24h: 0, overdue: 0, assignedToMe: 0 };
  const sum = (...keys) => keys.reduce((n, k) => n + (count[k] || 0), 0);

  return {
    total: metrics.total || 0,
    newLast24h: metrics.newLast24h || 0,
    awaitingAcknowledgement: sum(S.SUBMITTED, S.D1_ACK_PENDING),
    awaitingAssignment: sum(S.D1_ACKNOWLEDGED, S.D2_IN_PROGRESS),
    inInvestigation: sum(S.D2_COMPLETED, S.D3_IN_PROGRESS),
    pendingApproval: sum(S.D3_PENDING_APPROVAL),
    rework: sum(S.D3_REWORK),
    inD4: sum(S.D3_APPROVED, S.D4_IN_PROGRESS),
    closed: sum(S.CLOSED),
    overdue: metrics.overdue || 0,
    assignedToMe: metrics.assignedToMe || 0,
    // Overdue needs SLA rules (OPEN_QUESTIONS Q6a); until then it is always 0.
    slaConfigured: true,
    byStatus: Object.values(S).map((key) => ({ key, label: STATUS_LABELS[key], count: count[key] || 0 })),
  };
}
