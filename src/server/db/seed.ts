import { bootstrapInitialAdmin, getAuthStatus } from '../auth/service.ts';
import { serverConfig } from '../config.ts';
import { createConfiguredDatabase } from './factory.ts';

async function runSeed() {
  const db = await createConfiguredDatabase();
  try {
    const status = await getAuthStatus(db);
    if (status.initialized) {
      console.log('Database already initialized with an administrator account. Skipping seed.');
      return;
    }

    const seedPassword = process.env.SEED_DEFAULT_PASSWORD || 'ExamLockDev#2026';
    await bootstrapInitialAdmin(
      db,
      {
        fullName: 'Dr.Tariq Mahmood (Admin)',
        email: 'admin@examlock.local',
        password: seedPassword,
        bootstrapPasscode: serverConfig.adminBootstrapPasscode || undefined,
        createSampleAccounts: true,
        samplePassword: seedPassword,
      },
      serverConfig.sessionSecret
    );

    console.log('Seeded initial development accounts:');
    console.log('  Admin:   admin@examlock.local');
    console.log('  Teacher: teacher@examlock.local');
    console.log('  Student: student@examlock.local');
  } finally {
    await db.close();
  }
}

runSeed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
