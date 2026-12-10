import * as roleService from '../services/roleService.js';
import * as departmentService from '../services/departmentService.js';
import { PERMISSION_LABELS } from '../auth/permissions.js';
import { STATUSES, STATUS_LABELS, STATUS_STAGE, STAGES, ORIGINS, REPORTER_TYPES } from '../config/workflow.js';
import { FISHBONE_CATEGORIES } from '../models/index.js';
import { AuditLog } from '../models/index.js';
import { ok, created, pagination, pageMeta, requestContext } from '../utils/http.js';

export async function listRoles(_req, res) {
  return ok(res, await roleService.listRoles(), { permissionLabels: PERMISSION_LABELS });
}

export async function createRole(req, res) {
  return created(res, await roleService.createRole(req.body, req.user, requestContext(req)));
}

export async function updateRole(req, res) {
  return ok(res, await roleService.updateRolePermissions(req.params.key, req.body.permissions, req.user, requestContext(req)));
}

export async function updateRoleDetails(req, res) {
  return ok(res, await roleService.updateRole(req.params.key, req.body, req.user, requestContext(req)));
}

export async function deleteRole(req, res) {
  return ok(res, await roleService.deleteRole(req.params.key, req.user, requestContext(req)));
}

export async function listDepartments(req, res) {
  const includeInactive = req.query.includeInactive === 'true';
  return ok(res, await departmentService.listDepartments({ includeInactive }));
}

export async function createDepartment(req, res) {
  return created(res, await departmentService.createDepartment(req.body, req.user, requestContext(req)));
}

export async function updateDepartment(req, res) {
  return ok(res, await departmentService.updateDepartment(req.params.id, req.body, req.user, requestContext(req)));
}

/** System-wide audit log (non-complaint entities in Phase 2). */
export async function listAudit(req, res) {
  const page = pagination(req.query, { defaultLimit: 50 });
  const filter = {};
  if (req.query.entityType) filter.entityType = String(req.query.entityType);
  if (req.query.action) filter.action = String(req.query.action);
  const [items, total] = await Promise.all([
    AuditLog.find(filter).sort({ at: -1 }).skip(page.skip).limit(page.limit).lean(),
    AuditLog.countDocuments(filter),
  ]);
  return ok(res, items, pageMeta(page, total));
}

/** Reference data the UI needs: workflow vocabulary and option lists. */
export async function meta(_req, res) {
  return ok(res, {
    stages: Object.values(STAGES),
    statuses: Object.values(STATUSES).map((key) => ({ key, label: STATUS_LABELS[key], stage: STATUS_STAGE[key] })),
    origins: ORIGINS,
    reporterTypes: REPORTER_TYPES,
    fishboneCategories: FISHBONE_CATEGORIES,
  });
}

/** Get system-wide eQMS settings (SLA, Risk Matrix, Notification templates). */
export async function getSystemSettings(_req, res) {
  const { SystemSetting, DEFAULT_SETTINGS } = await import('../models/index.js');
  const docs = await SystemSetting.find({}).lean();
  const settings = { ...DEFAULT_SETTINGS };
  for (const doc of docs) {
    settings[doc.key] = { ...(DEFAULT_SETTINGS[doc.key] || {}), ...doc.value };
  }
  return ok(res, settings);
}

/** Update a category of system settings with audit logging. */
export async function updateSystemSettings(req, res) {
  const { SystemSetting, DEFAULT_SETTINGS } = await import('../models/index.js');
  const audit = await import('../services/auditService.js');
  const { key } = req.params;
  if (!['sla', 'riskMatrix', 'emailTemplates'].includes(key)) {
    return res.status(400).json({ error: { message: `Unknown settings category: ${key}` } });
  }
  const existing = await SystemSetting.findOne({ key });
  const before = existing ? existing.value : DEFAULT_SETTINGS[key];
  const next = { ...(DEFAULT_SETTINGS[key] || {}), ...(existing?.value || {}), ...req.body };
  const updated = await SystemSetting.findOneAndUpdate(
    { key },
    { key, value: next, updatedBy: req.user?._id },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  const changes = audit.diff(before, next);
  await audit.record({
    actor: req.user,
    action: 'settings.update',
    entityType: 'SystemSetting',
    entityId: updated._id,
    summary: `Updated ${key} settings`,
    ...changes,
    context: requestContext(req),
  });
  return ok(res, updated.value);
}

/** Test email diagnostic for administrators. */
export async function testEmail(req, res) {
  const { mailer } = await import('../mail/mailer.js');
  const env = (await import('../config/env.js')).default;
  const targetEmail = req.body?.to || req.user?.email;
  if (!targetEmail) {
    return res.status(400).json({ error: { message: 'Provide a recipient email address to send a test email.' } });
  }

  try {
    const info = await mailer().send({
      to: targetEmail,
      subject: 'SMTP Diagnostics Test Email',
      text: `This is an SMTP diagnostic email from VetAura CMS.\nDriver: ${env.MAIL_DRIVER}\nMailer Name: ${mailer().name}\nHost: ${env.SMTP_HOST || 'none'}\nUser: ${env.SMTP_USER || 'none'}\nTimestamp: ${new Date().toISOString()}`,
    });
    return ok(res, { success: true, driver: env.MAIL_DRIVER, mailer: mailer().name, info });
  } catch (err) {
    return res.status(500).json({ error: { message: err.message, stack: err.stack, driver: env.MAIL_DRIVER, mailer: mailer().name } });
  }
}
