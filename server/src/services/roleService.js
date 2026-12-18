import { Role, User } from '../models/index.js';
import { DEFAULT_ROLES, ALL_PERMISSIONS } from '../auth/permissions.js';
import { AppError } from '../utils/AppError.js';
import * as audit from './auditService.js';

/**
 * Role permissions are read on every authenticated request, so they are
 * cached briefly in memory. Any change through this service clears the cache.
 * With several server instances, a change takes effect within CACHE_MS.
 */
const CACHE_MS = 30_000;
let cache = { at: 0, map: new Map() };

export function clearRoleCache() {
  cache = { at: 0, map: new Map() };
}

async function roleMap() {
  if (Date.now() - cache.at < CACHE_MS && cache.map.size) return cache.map;
  const roles = await Role.find({}, { key: 1, permissions: 1 }).lean();
  cache = { at: Date.now(), map: new Map(roles.map((r) => [r.key, r.permissions])) };
  return cache.map;
}

export async function permissionsFor(roleKeys = []) {
  if (roleKeys.includes('admin')) {
    return [...ALL_PERMISSIONS].sort();
  }
  const map = await roleMap();
  const set = new Set();
  for (const key of roleKeys) for (const p of map.get(key) || []) set.add(p);
  return [...set].sort();
}

export async function listRoles() {
  return Role.find().sort({ isSystem: -1, name: 1 }).lean();
}

export async function existingRoleKeys(keys) {
  const found = await Role.find({ key: { $in: keys } }, { key: 1 }).lean();
  return found.map((r) => r.key);
}

export async function updateRolePermissions(key, permissions, actor, context) {
  const role = await Role.findOne({ key });
  if (!role) throw AppError.notFound('Role');
  if (key === 'admin' && !permissions.includes('roles.manage')) {
    throw AppError.badRequest('The Administrator role must keep "Manage role permissions" so access can always be recovered.');
  }
  const before = { permissions: [...role.permissions] };
  role.permissions = [...new Set(permissions)];
  role.updatedBy = actor._id;
  await role.save();
  clearRoleCache();
  await audit.record({
    actor,
    action: 'role.permissions.update',
    entityType: 'Role',
    entityId: role._id,
    summary: `Changed permissions of the ${role.name} role`,
    before,
    after: { permissions: role.permissions },
    context,
  });
  return role.toJSON();
}

/**
 * Create any missing default roles. Never overwrites edited permissions,
 * except that the Administrator role always receives permissions added in
 * newer releases, so a new feature is never unreachable after an upgrade.
 */
function slugRoleKey(name) {
  const base = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (!base || !/^[a-z]/.test(base)) return `role_${base || Date.now().toString(36)}`.slice(0, 40);
  return base.length >= 2 ? base : `${base}_role`;
}

export async function createRole({ key, name, description, permissions = [] }, actor, context) {
  const normalizedKey = (key ? key.trim().toLowerCase() : slugRoleKey(name));
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(normalizedKey)) {
    throw AppError.validation([{ field: 'key', message: 'Role key must be 2-40 lowercase letters, numbers, or underscores starting with a letter.' }]);
  }
  const existing = await Role.findOne({ $or: [{ key: normalizedKey }, { name: new RegExp(`^${name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }] }).lean();
  if (existing) {
    throw AppError.conflict(existing.key === normalizedKey ? `A role with key "${normalizedKey}" already exists.` : `A role named "${existing.name}" already exists.`);
  }
  const role = await Role.create({
    key: normalizedKey,
    name: name.trim(),
    description: description?.trim() || '',
    permissions: [...new Set(permissions)],
    isSystem: false,
    updatedBy: actor._id,
  });
  clearRoleCache();
  await audit.record({
    actor,
    action: 'role.create',
    entityType: 'Role',
    entityId: role._id,
    summary: `Created custom role ${role.name} (${role.key})`,
    after: { key: role.key, name: role.name, permissions: role.permissions },
    context,
  });
  return role.toJSON();
}

export async function updateRole(key, { name, description, permissions }, actor, context) {
  const role = await Role.findOne({ key });
  if (!role) throw AppError.notFound('Role');
  if (role.isSystem && name !== undefined && name.trim() !== role.name) {
    throw AppError.badRequest('Built-in system roles cannot be renamed.');
  }
  if (key === 'admin' && permissions !== undefined && !permissions.includes('roles.manage')) {
    throw AppError.badRequest('The Administrator role must keep "Manage role permissions" so access can always be recovered.');
  }
  const before = { name: role.name, description: role.description, permissions: [...role.permissions] };
  if (name !== undefined && !role.isSystem) role.name = name.trim();
  if (description !== undefined) role.description = description.trim();
  if (permissions !== undefined) role.permissions = [...new Set(permissions)];
  role.updatedBy = actor._id;
  await role.save();
  clearRoleCache();
  await audit.record({
    actor,
    action: 'role.update',
    entityType: 'Role',
    entityId: role._id,
    summary: `Updated role ${role.name}`,
    before,
    after: { name: role.name, description: role.description, permissions: role.permissions },
    context,
  });
  return role.toJSON();
}

export async function deleteRole(key, actor, context) {
  const role = await Role.findOne({ key });
  if (!role) throw AppError.notFound('Role');
  if (role.isSystem) {
    throw AppError.badRequest('Built-in system roles cannot be deleted.');
  }
  const activeCount = await User.countDocuments({ roles: key, isActive: true });
  if (activeCount > 0) {
    throw AppError.conflict(`Cannot delete "${role.name}" while it is assigned to ${activeCount} active user${activeCount > 1 ? 's' : ''}. Unassign it from those users first.`);
  }
  await User.updateMany({ roles: key }, { $pull: { roles: key } });
  await Role.deleteOne({ _id: role._id });
  clearRoleCache();
  await audit.record({
    actor,
    action: 'role.delete',
    entityType: 'Role',
    entityId: role._id,
    summary: `Deleted custom role ${role.name} (${role.key})`,
    before: { key: role.key, name: role.name, permissions: role.permissions },
    context,
  });
  return { deleted: true, key };
}

export async function ensureDefaultRoles() {
  for (const def of DEFAULT_ROLES) {
    await Role.updateOne({ key: def.key }, { $setOnInsert: { ...def, isSystem: true } }, { upsert: true });
  }
  await Role.updateOne({ key: 'admin' }, { $addToSet: { permissions: { $each: [...ALL_PERMISSIONS] } } });
  await Role.updateOne({ key: 'quality_coordinator' }, { $addToSet: { permissions: { $each: ['complaint.d3.review', 'complaint.d4.edit', 'complaint.close'] } } });
  await Role.updateOne({ key: 'quality_head' }, { $addToSet: { permissions: { $each: ['complaint.view.all', 'complaint.d4.edit', 'complaint.d4.approve', 'complaint.close', 'reports.view', 'audit.view'] } } });
  await Role.updateOne(
    { key: 'employee' },
    {
      $addToSet: {
        permissions: {
          $each: [
            'complaint.view.assigned',
            'complaint.create.manual',
            'complaint.d2.edit',
            'complaint.d3.edit',
            'complaint.d3.review',
            'complaint.d4.edit',
            'attachment.upload',
          ],
        },
      },
    },
  );

  // Migrate users off deprecated built-in frp / reviewer roles onto employee if needed, then remove those roles
  const legacyUsers = await User.find({ roles: { $in: ['frp', 'reviewer'] } }, { _id: 1, roles: 1 }).lean();
  for (const u of legacyUsers) {
    const remaining = (u.roles || []).filter((r) => r !== 'frp' && r !== 'reviewer');
    const nextRoles = remaining.length > 0 ? remaining : ['employee'];
    await User.updateOne({ _id: u._id }, { $set: { roles: nextRoles } });
  }
  await Role.deleteMany({ key: { $in: ['frp', 'reviewer'] } });
  clearRoleCache();
}
