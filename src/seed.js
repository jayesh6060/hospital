const fs = require('node:fs');
const path = require('node:path');

// Load .env if executed directly
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

const { db, isPostgres, initDb } = require('./db');
const { ingestKaggleDatasets } = require('./kaggle_ingest');

async function main() {
  if (isPostgres) {
    await initDb();
    await db.exec(`
      TRUNCATE TABLE
        report_files,
        revoked_sessions,
        notification_targets,
        notification_reads,
        chat_messages,
        prescriptions,
        consultations,
        medical_reports,
        appointments,
        invoices,
        beds,
        patients,
        alerts,
        approvals,
        notifications,
        revenue_history,
        patient_flow_weekly,
        hospital_settings,
        users
      RESTART IDENTITY CASCADE;
    `);
    await initDb();
    await ingestKaggleDatasets(true);
    console.log('MedTrack Supabase Postgres database re-seeded successfully.');
  } else {
    await db.close();
    const dbFile = path.join(__dirname, '..', 'data', 'medtrack.db');
    if (fs.existsSync(dbFile)) {
      fs.unlinkSync(dbFile);
    }
    await initDb();
    await ingestKaggleDatasets(true);
    console.log('MedTrack SQLite database re-seeded successfully.');
  }
  await db.close();
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
