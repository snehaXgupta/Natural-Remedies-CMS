import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const { connectDatabase, disconnectDatabase } = await import('../config/db.js');
const {
  User,
  Department,
  Complaint,
  ComplaintAssignment,
  CapaRecord,
  RootCause,
  RootCauseAnalysis,
} = await import('../models/index.js');
const { ensureDefaultRoles } = await import('../services/roleService.js');

const PASSWORD = 'Password123';

async function upsertUser({ name, email, designation, roles, department, manager = null }) {
  const normalizedEmail = email.toLowerCase().trim();
  let user = await User.findOne({ email: normalizedEmail });
  if (!user) {
    user = new User({
      name,
      email: normalizedEmail,
      designation,
      roles,
      department,
      manager,
      isActive: true,
      mustChangePassword: false,
    });
    await user.setPassword(PASSWORD);
    await user.save();
    console.log(`Created: ${name} (${normalizedEmail})`);
  } else {
    user.name = name;
    user.email = normalizedEmail;
    user.designation = designation;
    user.roles = roles;
    user.department = department;
    user.manager = manager;
    user.isActive = true;
    user.mustChangePassword = false;
    await user.setPassword(PASSWORD);
    await user.save();
    console.log(`Updated: ${name} (${normalizedEmail})`);
  }
  return user;
}

async function remapUserReferences(oldId, newId) {
  if (!oldId || !newId || String(oldId) === String(newId)) return;
  await Promise.all([
    Complaint.updateMany({ coordinator: oldId }, { $set: { coordinator: newId } }),
    Complaint.updateMany({ frp: oldId }, { $set: { frp: newId } }),
    Complaint.updateMany({ createdBy: oldId }, { $set: { createdBy: newId } }),
    Complaint.updateMany({ closedBy: oldId }, { $set: { closedBy: newId } }),
    Complaint.updateMany({ 'acknowledgement.approvedBy': oldId }, { $set: { 'acknowledgement.approvedBy': newId } }),
    Complaint.updateMany({ 'd2.completedBy': oldId }, { $set: { 'd2.completedBy': newId } }),
    Complaint.updateMany({ 'd3.completedBy': oldId }, { $set: { 'd3.completedBy': newId } }),
    Complaint.updateMany({ 'd4.completedBy': oldId }, { $set: { 'd4.completedBy': newId } }),
    ComplaintAssignment.updateMany({ assignee: oldId }, { $set: { assignee: newId } }),
    ComplaintAssignment.updateMany({ assignedBy: oldId }, { $set: { assignedBy: newId } }),
    CapaRecord.updateMany({ responsiblePerson: oldId }, { $set: { responsiblePerson: newId } }),
    CapaRecord.updateMany({ erp: oldId }, { $set: { erp: newId } }),
    RootCause.updateMany({ responsiblePerson: oldId }, { $set: { responsiblePerson: newId } }),
    RootCauseAnalysis.updateMany({ lastSubmittedBy: oldId }, { $set: { lastSubmittedBy: newId } }),
    RootCauseAnalysis.updateMany({ reviewedBy: oldId }, { $set: { reviewedBy: newId } }),
  ]);
}

async function setup() {
  await connectDatabase();
  console.log('Connected to MongoDB.');

  await ensureDefaultRoles();

  // Ensure Departments
  const qaDept = await Department.findOneAndUpdate(
    { code: 'QA' },
    { $setOnInsert: { name: 'Quality Assurance', code: 'QA' } },
    { upsert: true, returnDocument: 'after' }
  );

  const prodDept = await Department.findOneAndUpdate(
    { code: 'PROD' },
    { $setOnInsert: { name: 'Production & Manufacturing', code: 'PROD' } },
    { upsert: true, returnDocument: 'after' }
  );

  // Locate previous mapped users before deleting so existing complaint references stay intact
  const oldAdmin = await User.findOne({ email: 'admin@naturalremedies.com' }).lean();
  const oldThippeswamy = await User.findOne({ email: 'thippeswamy@naturalremedies.com' }).lean();
  const oldChandan = await User.findOne({ email: 'chandan@naturalremedies.com' }).lean();
  const oldShaikh = await User.findOne({ email: 'shaikh.abdul.k@naturalremedies.com' }).lean();
  const oldDeepak = await User.findOne({ email: 'deepak@naturalremedies.com' }).lean();

  // 1. Admin - Sneha
  const sneha = await upsertUser({
    name: 'Sneha',
    email: 'sneha@simpel.ai',
    designation: 'Admin',
    roles: ['admin'],
    department: qaDept._id,
    manager: null,
  });

  // 2. QA Head - Narayan
  const narayan = await upsertUser({
    name: 'Narayan',
    email: 'narayan.v@naturalremedy.com',
    designation: 'QA Head (FRP Manager & Handler Manager)',
    roles: ['reviewer', 'employee'],
    department: qaDept._id,
    manager: null,
  });

  // Set Narayan as Department Manager for all departments
  await Department.updateMany({}, { $set: { manager: narayan._id } });

  // 3. Complaint Handler - Pooja (Manager: Narayan)
  const pooja = await upsertUser({
    name: 'Pooja',
    email: 'pooja.v@naturalremedy.com',
    designation: 'Complaint Handler / Quality Coordinator',
    roles: ['quality_coordinator', 'employee'],
    department: qaDept._id,
    manager: narayan._id,
  });

  // 4. FRP - Shiva (Manager: Narayan)
  const shiva = await upsertUser({
    name: 'Shiva',
    email: 'shivu@naturalremedy.com',
    designation: 'First Responsible Person (FRP)',
    roles: ['frp', 'employee'],
    department: prodDept._id,
    manager: narayan._id,
  });

  // 5. Responsible Person - Natraj (Manager: Narayan)
  const natraj = await upsertUser({
    name: 'Natraj',
    email: 'nataraj.s@naturalremedy.com',
    designation: 'Responsible Person',
    roles: ['employee'],
    department: prodDept._id,
    manager: narayan._id,
  });

  // 6. FRP - Sridhar (Manager: Narayan)
  const sridhar = await upsertUser({
    name: 'Sridhar',
    email: 'sridhar.m@naturalremedy.com',
    designation: 'First Responsible Person (FRP)',
    roles: ['frp', 'employee'],
    department: prodDept._id,
    manager: narayan._id,
  });

  // Remap existing complaint/CAPA references from old users to new users
  await remapUserReferences(oldAdmin?._id, sneha._id);
  await remapUserReferences(oldThippeswamy?._id, narayan._id);
  await remapUserReferences(oldChandan?._id, pooja._id);
  await remapUserReferences(oldShaikh?._id, shiva._id);
  await remapUserReferences(oldDeepak?._id, natraj._id);

  // Remove old user mappings (keep only the 6 configured users)
  const keepEmails = [
    'narayan.v@naturalremedy.com',
    'pooja.v@naturalremedy.com',
    'shivu@naturalremedy.com',
    'nataraj.s@naturalremedy.com',
    'sridhar.m@naturalremedy.com',
    'sneha@simpel.ai',
  ];
  const removed = await User.deleteMany({ email: { $nin: keepEmails } });
  console.log(`Removed ${removed.deletedCount} previous user(s).`);

  const finalUsers = await User.find({}, { name: 1, email: 1, designation: 1, roles: 1, manager: 1 })
    .populate('manager', 'name email')
    .sort({ name: 1 })
    .lean();

  console.log('\n=== ACTIVE USER MAPPING SUMMARY ===');
  for (const u of finalUsers) {
    console.log(
      `- ${u.name} | ${u.email} | ${u.designation} | roles: [${u.roles.join(', ')}] | manager: ${
        u.manager ? `${u.manager.name} (${u.manager.email})` : 'None'
      }`
    );
  }
  console.log(`Password for all accounts: ${PASSWORD}`);

  await disconnectDatabase();
}

setup().catch((err) => {
  console.error('Setup failed:', err);
  process.exit(1);
});
