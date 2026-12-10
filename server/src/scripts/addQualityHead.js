import '../config/env.js';
import bcrypt from 'bcryptjs';
import { connectDb, disconnectDb } from '../config/db.js';
import { User } from '../models/index.js';
import { ensureDefaultRoles } from '../services/roleService.js';

/**
 * Non-destructive standalone script to ensure the `quality_head` role and
 * Shubhi Gupta (Quality Head + Admin) user exist in the configured MongoDB.
 */
async function main() {
  const email = (process.argv[2] || 'shubhigupta1078@gmail.com').trim().toLowerCase();
  const password = process.argv[3] || 'Password123';
  const name = process.argv[4] || 'Shubhi Gupta';

  await connectDb();
  await ensureDefaultRoles();

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await User.findOneAndUpdate(
    { email },
    {
      $set: {
        name,
        email,
        designation: 'Quality Head',
        roles: ['quality_head', 'admin'],
        isActive: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
        passwordHash,
      },
    },
    { upsert: true, returnDocument: 'after' },
  ).lean();

  console.log(`Quality Head ready: ${user.name} <${user.email}> | roles: ${user.roles.join(', ')}`);
  await disconnectDb();
}

main().catch((err) => {
  console.error('Failed to add Quality Head:', err);
  process.exit(1);
});
