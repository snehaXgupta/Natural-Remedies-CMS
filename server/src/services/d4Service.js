import mongoose from 'mongoose';
import { Complaint, CapaRecord, User, RootCause, RootCauseAnalysis, ComplaintAssignment, ComplaintStageRecord } from '../models/index.js';
import { STATUSES as S, STAGES } from '../config/workflow.js';
import { AppError } from '../utils/AppError.js';
import { findVisible, getDetail } from './complaintService.js';
import { getFrpManager } from './d3Service.js';
import { computeStageDueAt } from './slaService.js';
import * as inApp from './inAppNotificationService.js';
import * as notifications from './notificationService.js';
import * as audit from './auditService.js';
import {
  capaImplementationAssignment,
  capaImplementationRejected,
  capaReviewRequired,
  d3CapaRejected,
  erpAssignment,
  capaClosedNotice,
  movedToD4Stage,
  complaintSuccessfullyClosed,
  rootCausesApprovedNotice,
} from '../mail/templates.js';
import { generateComplaintPdfBuffer } from './pdfReportService.js';

/**
 * D4 & CAPA Lifecycle Service implementing business rules from the Process Manual:
 * - Multi-tier CAPA implementation approvals (FRP, Handler, QA)
 * - Cost of Poor Quality (COPQ in INR)
 * - Effectiveness Responsible Person (ERP) assignment & review
 * - Final Complaint closure
 */


/**
 * Resolve Complaint Handler recipient(s) for operational emails.
 * Sends strictly to the assigned complaint handler (even if they also hold admin),
 * falling back to active quality_coordinator / Pooja only when unassigned — never
 * broadcasting to pure admin accounts.
 */
async function findComplaintHandlers(complaint) {
  const coordinatorId = complaint?.coordinator?._id || complaint?.coordinator;
  if (coordinatorId) {
    const assigned = await User.findOne(
      { _id: coordinatorId, isActive: true },
      { _id: 1, email: 1, name: 1 },
    ).lean();
    if (assigned) return [assigned];
  }
  return User.find(
    { roles: 'quality_coordinator', isActive: true },
    { _id: 1, email: 1, name: 1 },
  ).lean();
}

async function findQualityHeads() {
  return User.find(
    { roles: 'quality_head', isActive: true },
    { _id: 1, email: 1, name: 1 },
  ).lean();
}

/** Returns true when a root cause CAPA was rejected at D3 and kept only as an audit record. */
function isCapaRejected(c) {
  return ['frpManagerApproval', 'handlerApproval'].some(
    (k) => String(c?.[k]?.status || '').toUpperCase() === 'REJECTED',
  );
}

/** Backfill rcCategory / rcDescription from RootCause when missing on older CAPAs. */
async function ensureCapaRootCause(capa) {
  if (!capa) return null;
  if ((!capa.rcCategory || !capa.rcDescription) && capa.rootCause) {
    const rc = await RootCause.findById(capa.rootCause, { category: 1, description: 1 }).lean();
    if (rc) {
      if (!capa.rcCategory && rc.category) capa.rcCategory = rc.category;
      if (!capa.rcDescription && rc.description) capa.rcDescription = rc.description;
      return rc;
    }
  }
  return capa.rcCategory || capa.rcDescription
    ? { category: capa.rcCategory, description: capa.rcDescription }
    : null;
}

function isQualityHeadOrHandlerOrAdmin(complaint, user, permissions) {
  if (!user) return false;
  if (user.roles?.some((r) => ['admin', 'quality_head', 'quality_coordinator'].includes(r))) return true;
  if (permissions?.has('users.manage')) return true;
  const coordId = complaint?.coordinator?._id || complaint?.coordinator;
  return Boolean(coordId && String(coordId) === String(user._id));
}

async function dispatchClosureNotifications(complaint, { includeTimestampInDedupe = false } = {}) {
  const tsSuffix = includeTimestampInDedupe ? `:${Date.now()}` : '';
  if (complaint.requester?.email) {
    await notifications.enqueue({
      type: 'CLOSURE',
      complaint: complaint._id,
      recipient: complaint.requester.email,
      dedupeKey: `CLOSURE_REQUESTER:${complaint._id}${tsSuffix}`,
      message: complaintSuccessfullyClosed(complaint, {
        recipientName: complaint.requester.name,
        isHandler: false,
      }),
    });
  }

  let closureAttachments;
  try {
    const closurePdfBuf = await generateComplaintPdfBuffer(complaint);
    if (closurePdfBuf) {
      closureAttachments = [{
        filename: `customerComplaintReport-${complaint.complaintNumber}.pdf`,
        content: closurePdfBuf,
        contentType: 'application/pdf',
      }];
    }
  } catch (pdfErr) {
    console.error('PDF buffer generation failed for closure notice:', pdfErr);
  }

  const [handlers, qualityHeads] = await Promise.all([
    findComplaintHandlers(complaint),
    findQualityHeads(),
  ]);
  const sentPdfEmails = new Set();

  for (const h of handlers) {
    if (h.email) {
      sentPdfEmails.add(h.email.toLowerCase());
      await notifications.enqueue({
        type: 'CLOSURE',
        complaint: complaint._id,
        recipient: h.email,
        recipientUser: h._id,
        attachments: closureAttachments,
        dedupeKey: `CLOSURE_HANDLER:${complaint._id}:${h.email}${tsSuffix}`,
        message: complaintSuccessfullyClosed(complaint, { recipientName: h.name, isHandler: true }),
      });
    }
    await inApp.createNotification({
      recipient: h._id,
      complaint: complaint._id,
      title: 'Complaint Successfully Closed',
      message: `All CAPAs are closed. Complaint ${complaint.complaintNumber} has moved to Closed stage.`,
      link: `/complaints/${complaint._id}?tab=D4`,
    });
  }

  for (const qh of qualityHeads) {
    await inApp.createNotification({
      recipient: qh._id,
      complaint: complaint._id,
      title: 'Complaint Successfully Closed',
      message: `All CAPAs are closed. Complaint ${complaint.complaintNumber} has moved to Closed stage.`,
      link: `/complaints/${complaint._id}?tab=D4`,
    });
    const emailLower = qh.email?.toLowerCase();
    if (qh.email && !sentPdfEmails.has(emailLower)) {
      sentPdfEmails.add(emailLower);
      await notifications.enqueue({
        type: 'CLOSURE',
        complaint: complaint._id,
        recipient: qh.email,
        recipientUser: qh._id,
        attachments: closureAttachments,
        dedupeKey: `CLOSURE_QH:${complaint._id}:${qh.email}${tsSuffix}`,
        message: complaintSuccessfullyClosed(complaint, { recipientName: qh.name, isQualityHead: true }),
      });
    }
  }

  notifications.nudge();
}

/**
 * Automatically resolve the Complaint Handler's Manager from database mapping.
 */
export async function getHandlerManager(complaint) {
  if (complaint?.coordinator) {
    const coord = await User.findById(complaint.coordinator)
      .populate('manager', 'name email designation roles isActive')
      .populate({
        path: 'department',
        populate: { path: 'manager', select: 'name email designation roles isActive' },
      })
      .lean();
    if (coord?.manager && coord.manager.isActive && coord.manager.email?.includes('@')) {
      return coord.manager;
    }
    if (coord?.department?.manager && coord.department.manager.isActive && coord.department.manager.email?.includes('@')) {
      return coord.department.manager;
    }
  }

  // Fallback to active Quality Head / Admin
  const designated = await User.findOne(
    {
      roles: { $in: ['quality_head', 'admin'] },
      isActive: true,
    },
    { _id: 1, name: 1, email: 1, designation: 1, roles: 1 }
  ).lean();
  if (designated && designated.email?.includes('@')) {
    return designated;
  }
  return null;
}

async function loadVisibleCapa(complaintId, capaId, user, permissions) {
  const complaint = await findVisible(complaintId, user, permissions);
  const capa = await CapaRecord.findOne({ _id: capaId, complaint: complaint._id, deletedAt: null });
  if (!capa) throw AppError.notFound('CAPA record not found.');
  return { complaint, capa };
}

export async function updateCopq(complaintId, { logisticsCost = 0, testingCost = 0, reprocessingCost = 0 }, { user, permissions }) {
  const complaint = await findVisible(complaintId, user, permissions);
  const isErpOnComplaint = await CapaRecord.exists({ complaint: complaint._id, erp: user._id, deletedAt: null });
  if (!isQualityHeadOrHandlerOrAdmin(complaint, user, permissions) && !isErpOnComplaint) {
    throw AppError.forbidden('Only Quality Head, Complaint Handler, assigned ERP, or Admin can update COPQ.');
  }
  const totalCost = Number(logisticsCost || 0) + Number(testingCost || 0) + Number(reprocessingCost || 0);
  complaint.set('d4.copq', {
    logisticsCost: Number(logisticsCost || 0),
    testingCost: Number(testingCost || 0),
    reprocessingCost: Number(reprocessingCost || 0),
    totalCost,
  });
  complaint.lastActivityAt = new Date();
  await complaint.save();
  return getDetail(complaintId, user, permissions);
}

export async function updateCapaImplementation(complaintId, capaId, { actionImplemented, forwardForReview }, { user, permissions }) {
  const { complaint, capa } = await loadVisibleCapa(complaintId, capaId, user, permissions);
  const isRp = Boolean(capa.responsiblePerson && String(capa.responsiblePerson) === String(user._id));
  if (!isRp) {
    throw AppError.forbidden('Only the assigned Responsible Person can edit CAPA implementation and forward it for review.');
  }
  await ensureCapaRootCause(capa);

  capa.actionImplemented = actionImplemented;
  capa.forwardForReview = Boolean(forwardForReview);
  if (forwardForReview) {
    capa.actionStatus = 'IN_PROGRESS';
    const isFrpSameAsRp = complaint.frp && String(complaint.frp) === String(capa.responsiblePerson || user._id);
    const now = new Date();

    if (isFrpSameAsRp) {
      // Case 1: FRP == Responsible Person -> Auto-accepted
      capa.frpImplementationApproval = {
        status: 'APPROVED',
        comments: 'Auto-accepted (FRP is Responsible Person)',
        approver: user._id,
        date: now,
      };
      capa.approvalHistory.push({
        step: 'FRP CAPA Implementation Approval',
        status: 'Approved',
        assignedTo: user.name,
        actualApprover: user.name,
        date: now,
        comments: 'Auto-accepted',
      });
      capa.handlerImplementationApproval = { status: 'PENDING' };

      // Notify Complaint Handler
      const handlers = await findComplaintHandlers(complaint);

      for (const h of handlers) {
        await inApp.createNotification({
          recipient: h._id,
          complaint: complaint._id,
          title: 'CAPA Review Required (Handler)',
          message: `The CAPA implementation has been completed by ${user.name} and requires your review as Complaint Handler for ${capa.capaNumber}.`,
          link: `/complaints/${complaint._id}?tab=D3`,
        });
        if (h.email) {
          await notifications.enqueue({
            type: 'CAPA_REVIEW_REQUIRED',
            complaint: complaint._id,
            recipient: h.email,
            recipientUser: h._id,
            dedupeKey: `CAPA_REVIEW_HANDLER:${capa._id}:${h.email}:${Date.now()}`,
            message: capaReviewRequired(complaint, capa, {
              reviewerName: h.name,
              reviewerRole: 'Handler',
              implementedBy: user.name,
            }),
          });
        }
      }
      notifications.nudge();
    } else {
      // Case 2: FRP != Responsible Person -> Manual FRP Approval required
      capa.frpImplementationApproval = { status: 'PENDING' };
      if (complaint.frp) {
        const frp = await User.findById(complaint.frp).lean();
        if (frp) {
          await inApp.createNotification({
            recipient: frp._id,
            complaint: complaint._id,
            title: 'CAPA Review Required - FRP',
            message: `The CAPA implementation has been completed by ${user.name} and requires your review as FRP for ${capa.capaNumber}.`,
            link: `/complaints/${complaint._id}?tab=D3`,
          });
          if (frp.email) {
            await notifications.enqueue({
              type: 'CAPA_REVIEW_REQUIRED',
              complaint: complaint._id,
              recipient: frp.email,
              recipientUser: frp._id,
              dedupeKey: `CAPA_REVIEW_FRP:${capa._id}:${Date.now()}`,
              message: capaReviewRequired(complaint, capa, {
                reviewerName: frp.name,
                reviewerRole: 'FRP',
                implementedBy: user.name,
              }),
            });
            notifications.nudge();
          }
        }
      }
    }
  }

  await capa.save();
  return capa;
}

export async function decideImplementationApproval(complaintId, capaId, { tier, decision, comments }, { user, permissions }) {
  const { complaint, capa } = await loadVisibleCapa(complaintId, capaId, user, permissions);
  const rootCauseDoc = await ensureCapaRootCause(capa);
  const now = new Date();
  const isApproved = String(decision || '').toUpperCase() === 'APPROVED';
  const isRejected = String(decision || '').toUpperCase() === 'REJECTED';
  const newStatus = isApproved ? 'APPROVED' : isRejected ? 'REJECTED' : 'PENDING';
  const isAdmin = Boolean(permissions?.has?.('users.manage') || user.roles?.includes('admin'));

  // Enforce per-tier authority (important now that ordinary employees can act as FRP Manager when designated)
  if (tier === 'FRP_MANAGER') {
    const [activeReviewer, frpManager] = await Promise.all([
      ComplaintAssignment.findOne({ complaint: complaint._id, role: 'REVIEWER', active: true }).lean(),
      getFrpManager(complaint),
    ]);
    const isAssignedReviewer = activeReviewer && String(activeReviewer.assignee) === String(user._id);
    const isMappedManager = frpManager && String(frpManager._id) === String(user._id);
    const isSelfFrp = complaint.frp && String(complaint.frp) === String(user._id);
    if (!isAdmin && (!isAssignedReviewer && !isMappedManager || isSelfFrp)) {
      throw AppError.forbidden('Only the assigned FRP Manager (Reporting Manager) or Admin can review as FRP Manager.');
    }
  } else if (tier === 'HANDLER_ROOT_CAUSE' || tier === 'HANDLER') {
    const isCoord = complaint.coordinator && String(complaint.coordinator) === String(user._id);
    if (!isAdmin && !isCoord && !user.roles?.includes('quality_coordinator')) {
      throw AppError.forbidden('Only the Complaint Handler can review at this stage.');
    }
  } else if (tier === 'FRP' || tier === 'FRP_IMPLEMENTATION') {
    const isFrp = complaint.frp && String(complaint.frp) === String(user._id);
    if (!isAdmin && !isFrp) {
      throw AppError.forbidden('Only the assigned First Responsible Person can review CAPA implementation.');
    }
  } else {
    throw AppError.badRequest('Invalid approval tier.');
  }

  // If FRP Manager review from Identified Root Cause table
  if (tier === 'FRP_MANAGER') {
    if (isCapaRejected(capa)) return capa;
    capa.approvalStatus = newStatus;
    capa.frpManagerApproval = {
      status: newStatus,
      comments: comments || '',
      approver: user._id,
      date: now,
    };
    capa.approvalHistory.push({
      step: 'FRP Manager Root Cause & CAPA Review',
      status: isApproved ? 'Approved' : isRejected ? 'Rejected' : 'Pending',
      assignedTo: user.name,
      actualApprover: user.name,
      date: now,
      comments: comments || '',
    });
    if (isApproved) {
      capa.reviewStatus = 'REVIEWED';
      await capa.save();

      // Advance to Handler & notify only once ALL active (non-rejected) root causes are approved
      const allCapas = await CapaRecord.find({ complaint: complaint._id, deletedAt: null }).lean();
      const activeCapas = allCapas.filter((c) => !isCapaRejected(c));
      const allFrpDone =
        activeCapas.length > 0 &&
        activeCapas.every((c) => String(c.frpManagerApproval?.status || '').toUpperCase() === 'APPROVED');

      if (allFrpDone) {
        if ([S.D3_IN_PROGRESS, S.D3_PENDING_APPROVAL, S.D3_REWORK].includes(complaint.status)) {
          complaint.status = S.D3_APPROVED;
          complaint.lastActivityAt = now;
          await complaint.save();
          await RootCauseAnalysis.updateOne(
            { complaint: complaint._id },
            { $set: { status: 'APPROVED', reviewedAt: now, reviewedBy: user._id } }
          );
        }

        const rcIds = activeCapas.map((c) => c.rootCause).filter(Boolean);
        const rcDocs = rcIds.length ? await RootCause.find({ _id: { $in: rcIds } }, { category: 1, description: 1 }).lean() : [];
        const rcMap = new Map(rcDocs.map((r) => [String(r._id), r]));
        const enrichedActiveCapas = activeCapas.map((c) => {
          const rc = rcMap.get(String(c.rootCause));
          return {
            ...c,
            rcCategory: c.rcCategory || rc?.category,
            rcDescription: c.rcDescription || rc?.description,
          };
        });

        // Notify Complaint Handler
        const handlers = await findComplaintHandlers(complaint);
        const primaryHandlerName = handlers[0]?.name || 'Complaint Handler';

        for (const h of handlers) {
          await inApp.createNotification({
            recipient: h._id,
            complaint: complaint._id,
            title: 'FRP Manager Approved — Your Turn (Complaint Handler)',
            message: `FRP Manager (${user.name}) approved root causes for complaint ${complaint.complaintNumber}. It is now your turn to review and approve.`,
            link: `/complaints/${complaint._id}?tab=D3`,
          });
          if (h.email) {
            await notifications.enqueue({
              type: 'ROOT_CAUSES_APPROVED',
              complaint: complaint._id,
              recipient: h.email,
              recipientUser: h._id,
              dedupeKey: `RC_APPROVED_HANDLER:${complaint._id}:${enrichedActiveCapas.length}:${h.email}:${Date.now()}`,
              message: rootCausesApprovedNotice(complaint, {
                recipientName: h.name,
                managerName: user.name,
                handlerName: primaryHandlerName,
                isHandler: true,
                count: enrichedActiveCapas.length,
                rootCauses: enrichedActiveCapas,
              }),
            });
          }
        }

        // Also notify assigned FRP (SOP Point 20.n)
        if (complaint.frp) {
          const frpUser = await User.findById(complaint.frp, { _id: 1, email: 1, name: 1 }).lean();
          if (frpUser) {
            await inApp.createNotification({
              recipient: frpUser._id,
              complaint: complaint._id,
              title: 'Root Causes Approved by FRP Manager',
              message: `FRP Manager (${user.name}) approved root causes for complaint ${complaint.complaintNumber}. ${primaryHandlerName} (Complaint Handler) will review next.`,
              link: `/complaints/${complaint._id}?tab=D3`,
            });
            if (frpUser.email) {
              await notifications.enqueue({
                type: 'ROOT_CAUSES_APPROVED',
                complaint: complaint._id,
                recipient: frpUser.email,
                recipientUser: frpUser._id,
                dedupeKey: `RC_APPROVED_FRP:${complaint._id}:${enrichedActiveCapas.length}:${frpUser.email}:${Date.now()}`,
                message: rootCausesApprovedNotice(complaint, {
                  recipientName: frpUser.name,
                  managerName: user.name,
                  handlerName: primaryHandlerName,
                  isHandler: false,
                  count: enrichedActiveCapas.length,
                  rootCauses: enrichedActiveCapas,
                }),
              });
            }
          }
        }

        // Notify Quality Head(s) that FRP Manager approved Root Causes
        const qualityHeads = await findQualityHeads();
        const sentRcEmails = new Set([
          ...handlers.map((h) => h.email?.toLowerCase()).filter(Boolean),
        ]);
        if (complaint.frp) {
          const frpForEmail = await User.findById(complaint.frp, { email: 1 }).lean();
          if (frpForEmail?.email) sentRcEmails.add(frpForEmail.email.toLowerCase());
        }
        for (const qh of qualityHeads) {
          await inApp.createNotification({
            recipient: qh._id,
            complaint: complaint._id,
            title: 'All Root Causes Approved by FRP Manager',
            message: `FRP Manager (${user.name}) approved root causes for complaint ${complaint.complaintNumber}. ${primaryHandlerName} (Complaint Handler) will review next.`,
            link: `/complaints/${complaint._id}?tab=D3`,
          });
          if (qh.email && !sentRcEmails.has(qh.email.toLowerCase())) {
            await notifications.enqueue({
              type: 'ROOT_CAUSES_APPROVED',
              complaint: complaint._id,
              recipient: qh.email,
              recipientUser: qh._id,
              dedupeKey: `RC_APPROVED_QH:${complaint._id}:${enrichedActiveCapas.length}:${qh.email}:${Date.now()}`,
              message: rootCausesApprovedNotice(complaint, {
                recipientName: qh.name,
                managerName: user.name,
                handlerName: primaryHandlerName,
                isQualityHead: true,
                count: enrichedActiveCapas.length,
                rootCauses: enrichedActiveCapas,
              }),
            });
          }
        }
        notifications.nudge();
      }
      return capa;
    } else if (isRejected) {
      // Notify FRP to revise (Point 25)
      if (complaint.frp) {
        const frpUser = await User.findById(complaint.frp, { _id: 1, email: 1, name: 1 }).lean();
        if (frpUser) {
          await inApp.createNotification({
            recipient: frpUser._id,
            complaint: complaint._id,
            title: 'Root Causes Rejected by FRP Manager',
            message: `FRP Manager (${user.name}) rejected the root causes for complaint ${complaint.complaintNumber}: ${comments || 'Please revise and resubmit.'}`,
            link: `/complaints/${complaint._id}?tab=D3`,
          });
          if (frpUser.email) {
            await notifications.enqueue({
              type: 'D3_REJECTED',
              complaint: complaint._id,
              recipient: frpUser.email,
              recipientUser: frpUser._id,
              dedupeKey: `RC_REJECTED_FRPMGR:${capa._id}:${Date.now()}`,
              message: d3CapaRejected(complaint, capa, rootCauseDoc, {
                recipientName: frpUser.name,
                rejectedBy: user.name,
                stageLabel: 'FRP Manager',
                remarks: comments,
              }),
            });
            notifications.nudge();
          }
        }
      }
      if ([STAGES.D3, STAGES.D4].includes(complaint.stage) && complaint.status !== S.CLOSED) {
        complaint.stage = STAGES.D3;
        complaint.status = S.D3_REWORK;
        complaint.stageDueAt = await computeStageDueAt(STAGES.D3, complaint, now);
        complaint.lastActivityAt = now;
        await complaint.save();
      }
      const rcaDoc = await RootCauseAnalysis.findOneAndUpdate(
        { complaint: complaint._id },
        { $set: { status: 'REJECTED', reviewedAt: now, reviewedBy: user._id, rejectionComments: comments || 'Rejected by FRP Manager' } },
        { returnDocument: 'after' }
      );
      await ComplaintStageRecord.create({
        complaint: complaint._id,
        stage: 'D3',
        kind: 'REJECTION',
        actor: user._id,
        at: now,
        remarks: comments || 'Rejected by FRP Manager',
        version: rcaDoc?.submissionCount || 1,
      }).catch(() => { });
    }
    await capa.save();
    return capa;
  }

  // If Complaint Handler review from Identified Root Cause table (Points 21-23)
  if (tier === 'HANDLER_ROOT_CAUSE') {
    if (isCapaRejected(capa)) return capa;
    capa.handlerApproval = {
      status: newStatus,
      comments: comments || '',
      approver: user._id,
      date: now,
    };
    capa.approvalHistory.push({
      step: 'Complaint Handler Root Cause & CAPA Review',
      status: isApproved ? 'Approved' : isRejected ? 'Rejected' : 'Pending',
      assignedTo: user.name,
      actualApprover: user.name,
      date: now,
      comments: comments || '',
    });

    if (isApproved) {
      // Check if ALL active (non-rejected) CAPAs now have handler approval -> Advance complaint & assign/notify RPs
      const allCapas = await CapaRecord.find({ complaint: complaint._id, deletedAt: null });
      const activeCapas = allCapas.filter(
        (c) => String(c._id) === String(capa._id) || !isCapaRejected(c),
      );
      const allDone =
        activeCapas.length > 0 &&
        activeCapas.every((c) =>
          String(c._id) === String(capa._id) ? true : c.handlerApproval?.status === 'APPROVED'
        );
      if (allDone) {
        if (complaint.status !== S.D3_APPROVED && [S.D3_IN_PROGRESS, S.D3_PENDING_APPROVAL, S.D3_REWORK].includes(complaint.status)) {
          complaint.status = S.D3_APPROVED;
          complaint.lastActivityAt = now;
          await complaint.save();
        }
        await RootCauseAnalysis.updateOne(
          { complaint: complaint._id },
          { $set: { status: 'APPROVED', reviewedAt: now, reviewedBy: user._id } }
        );

        // Assign and notify Responsible Person(s) only once all active root causes are approved
        for (const c of activeCapas) {
          const targetCapa = String(c._id) === String(capa._id) ? capa : c;
          await ensureCapaRootCause(targetCapa);
          if (!targetCapa.responsiblePerson || targetCapa.capaRequired === false) continue;
          const rpUser = await User.findById(targetCapa.responsiblePerson, { name: 1, email: 1 }).lean();
          if (!rpUser) continue;

          if (rpUser.email) {
            await notifications.enqueue({
              type: 'CAPA_IMPLEMENTATION_ASSIGNMENT',
              complaint: complaint._id,
              recipient: rpUser.email,
              recipientUser: rpUser._id,
              dedupeKey: `CAPA_ASSIGNMENT:${targetCapa._id}:${rpUser._id}`,
              message: capaImplementationAssignment(complaint, targetCapa, { rpName: rpUser.name }),
            });
          }
          await inApp.createNotification({
            recipient: rpUser._id,
            complaint: complaint._id,
            title: 'Assigned as Responsible Person for CAPA',
            message: `You have been assigned as Responsible Person to implement CAPA ${targetCapa.capaNumber} for complaint ${complaint.complaintNumber}.`,
            link: `/complaints/${complaint._id}?tab=D3`,
          });
          await ComplaintAssignment.findOneAndUpdate(
            { complaint: complaint._id, role: 'RESPONSIBLE_PERSON', assignee: rpUser._id, active: true },
            {
              $setOnInsert: {
                complaint: complaint._id,
                role: 'RESPONSIBLE_PERSON',
                assignee: rpUser._id,
                assignedBy: user._id,
                assignedAt: now,
                active: true,
                reason: `Assigned as Responsible Person for CAPA ${targetCapa.capaNumber}`,
              },
            },
            { upsert: true },
          ).catch(() => { });
        }
        notifications.nudge();
      }
    } else if (isRejected) {
      // Point 30: Notify FRP via in-app notification and email to revise & resubmit
      if (complaint.frp) {
        const frpUser = await User.findById(complaint.frp, { _id: 1, email: 1, name: 1 }).lean();
        if (frpUser) {
          await inApp.createNotification({
            recipient: frpUser._id,
            complaint: complaint._id,
            title: 'Root Cause Rejected by Complaint Handler',
            message: `Complaint Handler (${user.name}) rejected CAPA ${capa.capaNumber}: ${comments || 'Please revise and resubmit.'}`,
            link: `/complaints/${complaint._id}?tab=D3`,
          });
          if (frpUser.email) {
            await notifications.enqueue({
              type: 'D3_REJECTED',
              complaint: complaint._id,
              recipient: frpUser.email,
              recipientUser: frpUser._id,
              dedupeKey: `RC_REJECTED_HANDLER:${capa._id}:${Date.now()}`,
              message: d3CapaRejected(complaint, capa, rootCauseDoc, {
                recipientName: frpUser.name,
                rejectedBy: user.name,
                stageLabel: 'Complaint Handler',
                remarks: comments,
              }),
            });
            notifications.nudge();
          }
        }
      }
      if ([STAGES.D3, STAGES.D4].includes(complaint.stage) && complaint.status !== S.CLOSED) {
        complaint.stage = STAGES.D3;
        complaint.status = S.D3_REWORK;
        complaint.stageDueAt = await computeStageDueAt(STAGES.D3, complaint, now);
        complaint.lastActivityAt = now;
        await complaint.save();
      }
      const rcaDoc = await RootCauseAnalysis.findOneAndUpdate(
        { complaint: complaint._id },
        { $set: { status: 'REJECTED', reviewedAt: now, reviewedBy: user._id, rejectionComments: comments || 'Rejected by Complaint Handler' } },
        { returnDocument: 'after' }
      );
      // Keep rejected record frozen as REJECTED for audit/PDF and leave previously approved/rejected rows intact
      capa.reviewStatus = 'REVIEWED';
      capa.approvalStatus = 'REJECTED';
      await ComplaintStageRecord.create({
        complaint: complaint._id,
        stage: 'D3',
        kind: 'REJECTION',
        actor: user._id,
        at: now,
        remarks: comments || 'Rejected by Complaint Handler',
        version: rcaDoc?.submissionCount || 1,
      }).catch(() => { });
    }
    await capa.save();
    return capa;
  }

  // Normalize tier name (handle 'FRP')
  const normalizedTier = tier === 'FRP_MANAGER' ? 'FRP' : tier;

  if (normalizedTier === 'FRP') {
    capa.frpImplementationApproval = { status: isApproved ? 'APPROVED' : 'REJECTED', comments, approver: user._id, date: now };
    capa.approvalHistory.push({
      step: 'FRP CAPA Implementation Approval',
      status: isApproved ? 'Approved' : 'Rejected',
      assignedTo: user.name,
      actualApprover: user.name,
      date: now,
      comments,
    });
    if (isApproved) {
      capa.handlerImplementationApproval = { status: 'PENDING' };
      // Notify Complaint Handler
      const handlers = await findComplaintHandlers(complaint);

      for (const h of handlers) {
        await inApp.createNotification({
          recipient: h._id,
          complaint: complaint._id,
          title: 'CAPA Review Required (Handler)',
          message: `CAPA implementation for ${capa.capaNumber} was approved by FRP (${user.name}) and requires Handler review.`,
          link: `/complaints/${complaint._id}?tab=D3`,
        });
        if (h.email) {
          await notifications.enqueue({
            type: 'CAPA_REVIEW_REQUIRED',
            complaint: complaint._id,
            recipient: h.email,
            recipientUser: h._id,
            dedupeKey: `CAPA_REVIEW_HANDLER:${capa._id}:${h.email}:${Date.now()}`,
            message: capaReviewRequired(complaint, capa, {
              reviewerName: h.name,
              reviewerRole: 'Handler',
              implementedBy: user.name,
            }),
          });
        }
      }
      notifications.nudge();
    }
  } else if (normalizedTier === 'HANDLER') {
    capa.handlerImplementationApproval = { status: isApproved ? 'APPROVED' : 'REJECTED', comments, approver: user._id, date: now };
    capa.approvalHistory.push({
      step: 'Handler CAPA Implementation Approval',
      status: isApproved ? 'Approved' : 'Rejected',
      assignedTo: user.name,
      actualApprover: user.name,
      date: now,
      comments,
    });
    if (isApproved) {
      // 2-step approval ends at Complaint Handler (Quality Handler) — no 3rd QA tier needed
      capa.actionStatus = 'COMPLETED';
    }
  }

  // If rejected at ANY tier: reset forwardForReview and notify Responsible Person per SOP Points 28-30
  if (!isApproved) {
    capa.forwardForReview = false;
    capa.actionStatus = 'IN_PROGRESS';

    const rpUser = capa.responsiblePerson ? await User.findById(capa.responsiblePerson).lean() : null;
    if (rpUser) {
      await inApp.createNotification({
        recipient: rpUser._id,
        complaint: complaint._id,
        title: `CAPA Implementation Rejected (${normalizedTier})`,
        message: `Your CAPA implementation for ${capa.capaNumber} was rejected by ${user.name} (${normalizedTier}). Remarks: ${comments || 'No remarks provided'}. Please revise and resubmit.`,
        link: `/complaints/${complaint._id}?tab=D3`,
      });

      if (rpUser.email) {
        await notifications.enqueue({
          type: 'CAPA_IMPLEMENTATION_REJECTED',
          complaint: complaint._id,
          recipient: rpUser.email,
          recipientUser: rpUser._id,
          dedupeKey: `CAPA_IMPL_REJECT:${capa._id}:${normalizedTier}:${Date.now()}`,
          message: capaImplementationRejected(complaint, capa, {
            recipientName: rpUser.name,
            rejectedBy: user.name,
            tier: normalizedTier,
            remarks: comments,
          }),
        });
        notifications.nudge();
      }
    }
  }

  await capa.save();

  // Once Complaint Handler approves (final 2nd step), automatically advance complaint to D4
  if (normalizedTier === 'HANDLER' && isApproved) {
    const allCapas = await CapaRecord.find({
      complaint: complaint._id,
      deletedAt: null,
      capaRequired: { $ne: false },
      'frpManagerApproval.status': { $ne: 'REJECTED' },
      'handlerApproval.status': { $ne: 'REJECTED' },
    }).lean();
    const allApproved = allCapas.length > 0 && allCapas.every(
      (c) => c.frpImplementationApproval?.status === 'APPROVED' && c.handlerImplementationApproval?.status === 'APPROVED'
    );
    if (complaint.stage === STAGES.D3 && allApproved) {
      complaint.stage = STAGES.D4;
      complaint.status = S.D4_IN_PROGRESS;
      complaint.stageDueAt = await computeStageDueAt(STAGES.D4, complaint, now);
      complaint.set('d3.completedBy', user._id);
      complaint.set('d3.completedAt', now);
      complaint.lastActivityAt = now;
      await complaint.save();
      await ComplaintStageRecord.create({
        complaint: complaint._id,
        stage: 'D3',
        kind: 'COMPLETION',
        actor: user._id,
        at: now,
      }).catch(() => {});
      await dispatchMovedToD4Notifications(complaint);
    }
  }

  return capa;
}

export async function assignErp(complaintId, capaId, { erpId, scheduleType, scheduleTimeline, scheduleFrequency }, { user, permissions, context }) {
  const { complaint, capa } = await loadVisibleCapa(complaintId, capaId, user, permissions);
  if (!isQualityHeadOrHandlerOrAdmin(complaint, user, permissions)) {
    throw AppError.forbidden('Only the Quality Head, Complaint Handler, or Admin can assign the Effectiveness Responsible Person (ERP).');
  }
  await ensureCapaRootCause(capa);

  capa.erp = erpId;
  capa.scheduleType = scheduleType;
  if (scheduleType === 'Timeline') {
    capa.scheduleTimeline = scheduleTimeline ? new Date(scheduleTimeline) : undefined;
    capa.scheduleFrequency = undefined;
  } else {
    capa.scheduleFrequency = scheduleFrequency;
    capa.scheduleTimeline = undefined;
  }
  await capa.save();

  if (erpId) {
    const erpUser = await User.findById(erpId).lean();
    if (erpUser) {
      await audit.record({
        actor: user,
        action: 'complaint.d4.erp.assign',
        entityType: 'Complaint',
        entityId: complaint._id,
        complaint: complaint._id,
        summary: `Assigned ${erpUser.name} as Effectiveness Responsible Person (ERP) for ${capa.capaNumber}`,
        after: { erp: erpUser.name, scheduleType },
        context,
      }).catch(() => { });

      await inApp.createNotification({
        recipient: erpUser._id,
        complaint: complaint._id,
        title: 'Effectiveness Review Assigned to You',
        message: `You have been assigned as Effectiveness Responsible Person for CAPA: ${capa.capaNumber} on complaint: ${complaint.complaintNumber}. Please review and action accordingly.`,
        link: `/complaints/${complaint._id}?tab=D4`,
      });

      // SOP Point 36: Send email notification to ERP
      if (erpUser.email) {
        const scheduleDetail = scheduleType === 'Timeline'
          ? (capa.scheduleTimeline ? capa.scheduleTimeline.toISOString().slice(0, 10) : 'Timeline')
          : (capa.scheduleFrequency || 'Frequency');

        await notifications.enqueue({
          type: 'ERP_ASSIGNMENT',
          complaint: complaint._id,
          recipient: erpUser.email,
          recipientUser: erpUser._id,
          dedupeKey: `ERP_ASSIGN:${capa._id}:${erpUser._id}:${Date.now()}`,
          message: erpAssignment(complaint, capa, {
            erpName: erpUser.name,
            scheduleType,
            scheduleDetail,
          }),
        });
        notifications.nudge();
      }
    }
  }
  return capa;
}

export async function closeCapa(complaintId, capaId, { effectivenessReview, isClosed }, { user, permissions }) {
  const { complaint, capa } = await loadVisibleCapa(complaintId, capaId, user, permissions);
  const isAssignedErp = Boolean(capa.erp && String(capa.erp) === String(user._id));
  if (!isAssignedErp && !isQualityHeadOrHandlerOrAdmin(complaint, user, permissions)) {
    throw AppError.forbidden('Only the assigned Effectiveness Responsible Person (ERP), Quality Head, or Admin can review and close this CAPA.');
  }
  await ensureCapaRootCause(capa);

  capa.effectivenessReview = effectivenessReview;
  const wasAlreadyClosed = Boolean(capa.isClosed);
  capa.isClosed = Boolean(isClosed);
  if (isClosed) {
    if (!wasAlreadyClosed) {
      capa.closedAt = new Date();
    }
    capa.actionStatus = 'VERIFIED';
  }
  await capa.save();

  // Notify Complaint Handler only if marking as closed for the first time (SOP Point 37)
  if (isClosed && !wasAlreadyClosed) {
    const handlers = await findComplaintHandlers(complaint);
    for (const h of handlers) {
      await inApp.createNotification({
        recipient: h._id,
        complaint: complaint._id,
        title: 'CAPA Process Completed',
        message: `CAPA ${capa.capaNumber} for complaint ${complaint.complaintNumber} has been marked closed by ERP.`,
        link: `/complaints/${complaint._id}?tab=D4`,
      });

      if (h.email) {
        await notifications.enqueue({
          type: 'CAPA_CLOSED',
          complaint: complaint._id,
          recipient: h.email,
          recipientUser: h._id,
          dedupeKey: `CAPA_CLOSED_HANDLER:${capa._id}:${h.email}`,
          message: capaClosedNotice(complaint, capa, {
            recipientName: h.name,
            closedByName: user.name,
            effectivenessReview,
          }),
        });
      }
    }
    notifications.nudge();
  }

  // Check if ALL active (non-rejected) CAPAs for this complaint are now closed -> Final Complaint Closure
  const allCapas = await CapaRecord.find({
    complaint: complaint._id,
    deletedAt: null,
    'frpManagerApproval.status': { $ne: 'REJECTED' },
    'handlerApproval.status': { $ne: 'REJECTED' },
  });
  const allClosed = allCapas.every((c) => c.isClosed);

  if (complaint.status !== S.CLOSED && allClosed && allCapas.length > 0) {
    complaint.stage = STAGES.CLOSED;
    complaint.status = S.CLOSED;
    complaint.stageDueAt = null;
    complaint.closedAt = new Date();
    complaint.set('d4.completedBy', user._id);
    complaint.set('d4.completedAt', new Date());
    await complaint.save();
    await dispatchClosureNotifications(complaint);
  }

  return capa;
}

/**
 * Dispatch SOP Step 32.q and 32.r notifications when complaint advances to D4 stage.
 * - Complaint Handler: gets email WITH official PDF report attachment + In-App notification
 * - First Responsible Person (FRP): gets email WITHOUT attachment + In-App notification
 * - Responsible Person(s): gets email + In-App notification
 */
export async function dispatchMovedToD4Notifications(complaint) {
  try {
    const cId = complaint._id;
    const now = Date.now();

    // 1. Generate SOP PDF Report buffer for attachment (with safe catch so failures never block emails)
    let attachments;
    try {
      const pdfBuf = await generateComplaintPdfBuffer(complaint);
      if (pdfBuf) {
        attachments = [{
          filename: `customerComplaintReport-${complaint.complaintNumber}.pdf`,
          content: pdfBuf,
          contentType: 'application/pdf',
        }];
      }
    } catch (pdfErr) {
      console.error('PDF buffer generation failed for D4 notice:', pdfErr);
    }

    // 2. Identify Complaint Handler
    const handlers = await findComplaintHandlers(complaint);

    for (const h of handlers) {
      if (h.email) {
        await notifications.enqueue({
          type: 'D4_NOTICE',
          complaint: cId,
          recipient: h.email,
          recipientUser: h._id,
          attachments,
          dedupeKey: `D4_NOTICE_HANDLER:${cId}:${h.email}:${now}`,
          message: movedToD4Stage(complaint, { recipientName: h.name }),
        });
      }
      await inApp.createNotification({
        recipient: h._id,
        complaint: cId,
        title: 'Complaint Moved to D4 Stage',
        message: `Complaint ${complaint.complaintNumber} has advanced to D4 (Effectiveness Review & Closure) stage.`,
        link: `/complaints/${cId}?tab=D4`,
      });
    }

    // 3. Identify First Responsible Person (FRP)
    const frpId = complaint.frp?._id || complaint.frp;
    const frp = frpId ? await User.findById(frpId, { _id: 1, email: 1, name: 1 }).lean() : null;
    if (frp) {
      if (frp.email) {
        await notifications.enqueue({
          type: 'D4_NOTICE',
          complaint: cId,
          recipient: frp.email,
          recipientUser: frp._id,
          dedupeKey: `D4_NOTICE_FRP:${cId}:${frp.email}:${now}`,
          message: movedToD4Stage(complaint, { recipientName: frp.name, frpName: frp.name, isFrp: true }),
        });
      }
      await inApp.createNotification({
        recipient: frp._id,
        complaint: cId,
        title: 'CAPA Implementation Completed',
        message: `CAPA Implementation for ${complaint.complaintNumber} is complete. Complaint is now in D4 stage.`,
        link: `/complaints/${cId}?tab=D4`,
      });
    }

    // 4. Identify Assigned Responsible Persons (RP - e.g. Natraj)
    const capas = await CapaRecord.find({
      complaint: cId,
      deletedAt: null,
      'frpManagerApproval.status': { $ne: 'REJECTED' },
      'handlerApproval.status': { $ne: 'REJECTED' },
    }).lean();
    for (const capa of capas) {
      if (capa.responsiblePerson) {
        const rp = await User.findById(capa.responsiblePerson, { _id: 1, email: 1, name: 1 }).lean();
        if (rp) {
          await inApp.createNotification({
            recipient: rp._id,
            complaint: cId,
            title: 'Complaint Moved to D4 Stage',
            message: `Complaint ${complaint.complaintNumber} has advanced to D4 Effectiveness Review.`,
            link: `/complaints/${cId}?tab=D4`,
          });
          if (rp.email) {
            await notifications.enqueue({
              type: 'D4_NOTICE',
              complaint: cId,
              recipient: rp.email,
              recipientUser: rp._id,
              dedupeKey: `D4_NOTICE_RP:${cId}:${rp._id}:${now}`,
              message: movedToD4Stage(complaint, { recipientName: rp.name }),
            });
          }
        }
      }
    }

    // 4.5 Identify Quality Head(s) — D3 complete & Complaint Handler approved -> open D4 to choose ERP
    const qualityHeads = await findQualityHeads();
    const handlerEmails = new Set(handlers.map((h) => h.email?.toLowerCase()).filter(Boolean));
    const primaryHandlerName = handlers[0]?.name || 'Complaint Handler';
    for (const qh of qualityHeads) {
      await inApp.createNotification({
        recipient: qh._id,
        complaint: cId,
        title: 'D4 Action Required — Choose ERP',
        message: `D3 is complete and ${primaryHandlerName} (Complaint Handler) approved complaint ${complaint.complaintNumber}. It is now in D4 — please choose the ERP.`,
        link: `/complaints/${cId}?tab=D4`,
      });
      if (qh.email && !handlerEmails.has(qh.email.toLowerCase())) {
        await notifications.enqueue({
          type: 'D4_NOTICE',
          complaint: cId,
          recipient: qh.email,
          recipientUser: qh._id,
          dedupeKey: `D4_NOTICE_QH:${cId}:${qh.email}:${now}`,
          message: movedToD4Stage(complaint, {
            recipientName: qh.name,
            handlerName: primaryHandlerName,
            isQualityHead: true,
          }),
        });
      }
    }

    // 5. Nudge notifications worker immediately
    notifications.nudge();
  } catch (err) {
    console.error('Failed to dispatch D4 notifications:', err);
  }
}

export async function startD4(complaintId, { user, permissions }) {
  const complaint = await findVisible(complaintId, user, permissions);
  if (complaint.stage !== STAGES.D4) {
    const capas = await CapaRecord.find({
      complaint: complaint._id,
      deletedAt: null,
      capaRequired: { $ne: false },
    }).lean();
    const isAssignedRp = capas.some(
      (c) => c.responsiblePerson && String(c.responsiblePerson) === String(user._id)
    );
    const isAdmin = user?.roles?.includes('admin') || permissions?.has('users.manage');
    if (!isAssignedRp && !isAdmin) {
      throw AppError.forbidden('Only the assigned Responsible Person can forward the complaint to D4.');
    }
    if (
      !capas.length ||
      capas.some(
        (c) =>
          c.frpImplementationApproval?.status !== 'APPROVED' ||
          c.handlerImplementationApproval?.status !== 'APPROVED'
      )
    ) {
      throw AppError.conflict(
        'Cannot proceed to D4 until all CAPA implementations are approved by FRP and Complaint Handler.'
      );
    }
    const now = new Date();
    complaint.stage = STAGES.D4;
    complaint.status = S.D4_IN_PROGRESS;
    complaint.stageDueAt = await computeStageDueAt(STAGES.D4, complaint, now);
    complaint.set('d3.completedBy', user._id);
    complaint.set('d3.completedAt', now);
    complaint.lastActivityAt = now;
    await complaint.save();
    await ComplaintStageRecord.create({
      complaint: complaint._id,
      stage: 'D3',
      kind: 'COMPLETION',
      actor: user._id,
      at: now,
    }).catch(() => {});

    // Dispatch D4 emails and notifications
    await dispatchMovedToD4Notifications(complaint);
  }

  return getDetail(complaintId, user, permissions);
}

export async function closeComplaint(complaintId, body, { user, permissions }) {
  const complaint = await findVisible(complaintId, user, permissions);
  if (!permissions?.has('complaint.close') && !isQualityHeadOrHandlerOrAdmin(complaint, user, permissions)) {
    throw AppError.forbidden('Only Quality Head, Complaint Handler, or Admin can close a complaint.');
  }
  const now = new Date();
  complaint.stage = STAGES.CLOSED;
  complaint.status = S.CLOSED;
  complaint.stageDueAt = null;
  complaint.closedAt = now;
  complaint.closedBy = user._id;
  if (!complaint.d4?.completedAt) {
    complaint.set('d4.completedBy', user._id);
    complaint.set('d4.completedAt', now);
  }
  complaint.lastActivityAt = now;
  await complaint.save();

  try {
    await dispatchClosureNotifications(complaint, { includeTimestampInDedupe: true });
  } catch (err) {
    console.error('Failed to dispatch close notifications:', err);
  }

  return getDetail(complaintId, user, permissions);
}
