import { Complaint, User } from '../models/index.js';
import { STAGES, STATUSES as S } from '../config/workflow.js';
import * as notifications from './notificationService.js';
import * as inApp from './inAppNotificationService.js';
import { slaOverdueNotice } from '../mail/templates.js';
import { getFrpManager } from './d3Service.js';
import { getSlaConfig } from './slaService.js';

/**
 * Scan open complaints whose `stageDueAt` has passed and queue one deduplicated
 * overdue SLA alert per complaint + stage + deadline when `autoEscalateOverdue` is enabled.
 */
export async function checkOverdueSlas() {
  const cfg = await getSlaConfig();
  if (!cfg.autoEscalateOverdue) return { checked: 0, alerted: 0 };

  const now = new Date();
  const overdueList = await Complaint.find({
    status: { $ne: S.CLOSED },
    stageDueAt: { $lt: now },
  })
    .limit(100)
    .lean();

  let alerted = 0;
  for (const c of overdueList) {
    const dueIso = c.stageDueAt.toISOString();
    const recipients = new Map();

    const addUser = (u) => {
      if (u?._id && u.isActive !== false && u.email?.includes('@')) {
        recipients.set(String(u._id), u);
      }
    };

    if (c.coordinator) {
      addUser(await User.findById(c.coordinator, { name: 1, email: 1, isActive: 1 }).lean());
    }
    if ([STAGES.D2, STAGES.D3].includes(c.stage)) {
      if (c.frp) addUser(await User.findById(c.frp, { name: 1, email: 1, isActive: 1 }).lean());
      addUser(await getFrpManager(c));
    }
    if (c.stage === STAGES.D4) {
      const qhs = await User.find({ roles: 'quality_head', isActive: true }, { name: 1, email: 1, isActive: 1 }).lean();
      qhs.forEach(addUser);
    }

    for (const r of recipients.values()) {
      const dedupeKey = `SLA_OVERDUE:${c._id}:${c.stage}:${dueIso}:${r._id}`;
      const res = await notifications.enqueue({
        type: 'SLA_OVERDUE',
        complaint: c._id,
        recipient: r.email,
        recipientUser: r._id,
        dedupeKey,
        message: slaOverdueNotice(c, { recipientName: r.name, dueAt: c.stageDueAt }),
      });
      if (res?.created) {
        alerted += 1;
        await inApp.createNotification({
          recipient: r._id,
          complaint: c._id,
          title: `SLA Overdue (${c.stage})`,
          message: `Complaint ${c.complaintNumber} passed its ${c.stage} SLA deadline (${c.stageDueAt.toLocaleString()}).`,
          link: `/complaints/${c._id}?tab=sla`,
        });
      }
    }
  }
  return { checked: overdueList.length, alerted };
}
