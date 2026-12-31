const path = require('node:path');
const fs = require('node:fs');
const { hashPassword } = require('./auth');

const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const isPostgres = Boolean(DATABASE_URL);

function toPgSql(sql) {
  let idx = 0;
  let inSingle = false;
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingle && sql[i + 1] === "'") {
        out += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
    } else if (ch === '?' && !inSingle) {
      idx += 1;
      out += `$${idx}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function normalizeValue(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

function createSqliteAdapter(dbPath) {
  let rawDb;
  try {
    const { DatabaseSync } = require('node:sqlite');
    rawDb = new DatabaseSync(dbPath);
  } catch {
    const BetterSqlite3 = require('better-sqlite3');
    rawDb = new BetterSqlite3(dbPath);
  }

  rawDb.exec('PRAGMA journal_mode = WAL;');
  rawDb.exec('PRAGMA foreign_keys = ON;');

  const exec = async (sql) => {
    rawDb.exec(sql);
  };

  const get = async (sql, ...params) => {
    return rawDb.prepare(sql).get(...params.map(normalizeValue));
  };

  const all = async (sql, ...params) => {
    return rawDb.prepare(sql).all(...params.map(normalizeValue));
  };

  const run = async (sql, ...params) => {
    const res = rawDb.prepare(sql).run(...params.map(normalizeValue));
    return {
      changes: Number(res.changes || 0),
      lastInsertRowid: res.lastInsertRowid !== undefined ? Number(res.lastInsertRowid) : null,
    };
  };

  const insert = async (sql, ...params) => run(sql, ...params);

  const transaction = async (fn) => {
    rawDb.exec('BEGIN');
    try {
      const result = await fn({ exec, get, all, run, insert });
      rawDb.exec('COMMIT');
      return result;
    } catch (err) {
      rawDb.exec('ROLLBACK');
      throw err;
    }
  };

  const close = async () => {
    if (typeof rawDb.close === 'function') rawDb.close();
  };

  return { isPostgres: false, exec, get, all, run, insert, transaction, close };
}

function createPostgresAdapter(connectionString) {
  const { Pool, types } = require('pg');
  // Parse Postgres int8 (COUNT/BIGINT) and numeric as JS numbers
  types.setTypeParser(20, (val) => (val === null ? null : parseInt(val, 10)));
  types.setTypeParser(1700, (val) => (val === null ? null : parseFloat(val)));

  const useSsl = !/localhost|127\.0\.0\.1/i.test(connectionString);
  const pool = new Pool({
    connectionString,
    max: 10,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
  });

  const makeRunner = (clientOrPool) => {
    const exec = async (sql) => {
      await clientOrPool.query(sql);
    };

    const get = async (sql, ...params) => {
      const res = await clientOrPool.query(toPgSql(sql), params.map(normalizeValue));
      return res.rows[0];
    };

    const all = async (sql, ...params) => {
      const res = await clientOrPool.query(toPgSql(sql), params.map(normalizeValue));
      return res.rows;
    };

    const run = async (sql, ...params) => {
      const res = await clientOrPool.query(toPgSql(sql), params.map(normalizeValue));
      return {
        changes: Number(res.rowCount || 0),
        lastInsertRowid: res.rows?.[0]?.id !== undefined ? Number(res.rows[0].id) : null,
      };
    };

    const insert = async (sql, ...params) => {
      const trimmed = sql.trim().replace(/;$/, '');
      const hasReturning = /\bRETURNING\b/i.test(trimmed);
      const pgSql = hasReturning ? trimmed : `${trimmed} RETURNING id`;
      const res = await clientOrPool.query(toPgSql(pgSql), params.map(normalizeValue));
      return {
        changes: Number(res.rowCount || 0),
        lastInsertRowid: res.rows?.[0]?.id !== undefined ? Number(res.rows[0].id) : null,
      };
    };

    return { exec, get, all, run, insert };
  };

  const base = makeRunner(pool);

  const transaction = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tx = makeRunner(client);
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  };

  const close = async () => {
    await pool.end();
  };

  return { isPostgres: true, ...base, transaction, close };
}

const DATA_DIR = process.env.VERCEL
  ? path.join('/tmp', 'medtrack-data')
  : path.join(__dirname, '..', 'data');
if (!isPostgres && !fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'medtrack.db');
const db = isPostgres ? createPostgresAdapter(DATABASE_URL) : createSqliteAdapter(DB_PATH);

async function initSchema() {
  if (db.isPostgres) {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        email text UNIQUE NOT NULL,
        password_hash text NOT NULL,
        role text NOT NULL CHECK (role IN ('admin', 'doctor', 'patient')),
        full_name text NOT NULL,
        initials text NOT NULL,
        subtitle text DEFAULT '',
        department text DEFAULT '',
        license_no text DEFAULT '',
        phone text DEFAULT '',
        active_shift integer DEFAULT 1,
        preferences_json text DEFAULT '{}',
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS patients (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        mrn text UNIQUE NOT NULL,
        user_id bigint REFERENCES users(id) ON DELETE SET NULL,
        full_name text NOT NULL,
        age integer NOT NULL,
        gender text NOT NULL,
        blood_group text DEFAULT 'O Positive',
        allergies text DEFAULT 'None known',
        phone text DEFAULT '',
        email text DEFAULT '',
        emergency_contact text DEFAULT '',
        attending_doctor_id bigint REFERENCES users(id) ON DELETE SET NULL,
        ward_bed text DEFAULT 'Outpatient',
        admitted_at text DEFAULT '',
        status text DEFAULT 'Stable',
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS beds (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        bed_code text UNIQUE NOT NULL,
        ward text NOT NULL CHECK (ward IN ('ICU', 'General', 'Emergency')),
        status text NOT NULL CHECK (status IN ('Available', 'Occupied', 'Reserved')),
        patient_id bigint REFERENCES patients(id) ON DELETE SET NULL,
        patient_name text DEFAULT '',
        note text DEFAULT '',
        updated_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS appointments (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        patient_id bigint NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
        doctor_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        scheduled_date text NOT NULL,
        scheduled_time text NOT NULL,
        type text DEFAULT 'Consultation',
        reason text DEFAULT '',
        status text DEFAULT 'Scheduled',
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS medical_reports (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        patient_id bigint NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
        doctor_id bigint REFERENCES users(id) ON DELETE SET NULL,
        title text NOT NULL,
        category text DEFAULT 'Lab Panel',
        file_name text DEFAULT '',
        report_date text NOT NULL,
        status text DEFAULT 'Review',
        parameters_json text DEFAULT '[]',
        summary_notes text DEFAULT '',
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS consultations (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        patient_id bigint NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
        doctor_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        current_step integer DEFAULT 3,
        vitals_json text DEFAULT '{}',
        complaints text DEFAULT '',
        duration_days integer DEFAULT 5,
        severity text DEFAULT 'Moderate',
        ai_predictions_json text DEFAULT '[]',
        recommended_tests_json text DEFAULT '[]',
        uploaded_report_id bigint REFERENCES medical_reports(id) ON DELETE SET NULL,
        ai_report_analysis_json text DEFAULT '[]',
        final_diagnosis_code text DEFAULT '',
        final_diagnosis_name text DEFAULT '',
        clinical_notes text DEFAULT '',
        status text DEFAULT 'In Progress',
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS prescriptions (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        rx_code text UNIQUE NOT NULL,
        patient_id bigint NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
        doctor_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        consultation_id bigint REFERENCES consultations(id) ON DELETE SET NULL,
        diagnosis text DEFAULT '',
        medications_json text NOT NULL,
        issued_date text NOT NULL,
        status text DEFAULT 'Active',
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS invoices (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        invoice_code text UNIQUE NOT NULL,
        patient_id bigint NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
        doctor_name text DEFAULT 'Dr. Elena Vance',
        department text DEFAULT 'Internal Medicine',
        description text NOT NULL,
        line_items_json text DEFAULT '[]',
        subtotal double precision DEFAULT 0,
        tax_amount double precision DEFAULT 0,
        discount_amount double precision DEFAULT 0,
        amount double precision NOT NULL,
        due_date text NOT NULL,
        insurance_provider text DEFAULT 'Self-Pay',
        status text DEFAULT 'Pending',
        paid_at text DEFAULT '',
        notes text DEFAULT '',
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS alerts (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        title text NOT NULL,
        description text NOT NULL,
        severity text DEFAULT 'warning',
        time_label text DEFAULT 'Just now',
        resolved integer DEFAULT 0,
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        title text NOT NULL,
        subtitle text NOT NULL,
        action_label text DEFAULT 'Approve',
        status text DEFAULT 'Pending',
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        user_role text NOT NULL,
        title text NOT NULL,
        message text NOT NULL,
        is_read integer DEFAULT 0,
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        patient_id bigint NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
        sender text NOT NULL CHECK (sender IN ('patient', 'assistant')),
        message text NOT NULL,
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS revenue_history (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        month_label text NOT NULL,
        revenue integer NOT NULL,
        sort_order integer NOT NULL
      );

      CREATE TABLE IF NOT EXISTS patient_flow_weekly (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        day_label text NOT NULL,
        opd_visits integer NOT NULL,
        admissions integer NOT NULL,
        sort_order integer NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hospital_settings (
        key text PRIMARY KEY,
        value text NOT NULL
      );
    `);
    return;
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'doctor', 'patient')),
      full_name TEXT NOT NULL,
      initials TEXT NOT NULL,
      subtitle TEXT DEFAULT '',
      department TEXT DEFAULT '',
      license_no TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      active_shift INTEGER DEFAULT 1,
      preferences_json TEXT DEFAULT '{}',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS patients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mrn TEXT UNIQUE NOT NULL,
      user_id INTEGER,
      full_name TEXT NOT NULL,
      age INTEGER NOT NULL,
      gender TEXT NOT NULL,
      blood_group TEXT DEFAULT 'O Positive',
      allergies TEXT DEFAULT 'None known',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      emergency_contact TEXT DEFAULT '',
      attending_doctor_id INTEGER,
      ward_bed TEXT DEFAULT 'Outpatient',
      admitted_at TEXT DEFAULT '',
      status TEXT DEFAULT 'Stable',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY(attending_doctor_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS beds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bed_code TEXT UNIQUE NOT NULL,
      ward TEXT NOT NULL CHECK(ward IN ('ICU', 'General', 'Emergency')),
      status TEXT NOT NULL CHECK(status IN ('Available', 'Occupied', 'Reserved')),
      patient_id INTEGER,
      patient_name TEXT DEFAULT '',
      note TEXT DEFAULT '',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      scheduled_date TEXT NOT NULL,
      scheduled_time TEXT NOT NULL,
      type TEXT DEFAULT 'Consultation',
      reason TEXT DEFAULT '',
      status TEXT DEFAULT 'Scheduled',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY(doctor_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS medical_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER,
      title TEXT NOT NULL,
      category TEXT DEFAULT 'Lab Panel',
      file_name TEXT DEFAULT '',
      report_date TEXT NOT NULL,
      status TEXT DEFAULT 'Review',
      parameters_json TEXT DEFAULT '[]',
      summary_notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY(doctor_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS consultations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      current_step INTEGER DEFAULT 3,
      vitals_json TEXT DEFAULT '{}',
      complaints TEXT DEFAULT '',
      duration_days INTEGER DEFAULT 5,
      severity TEXT DEFAULT 'Moderate',
      ai_predictions_json TEXT DEFAULT '[]',
      recommended_tests_json TEXT DEFAULT '[]',
      uploaded_report_id INTEGER,
      ai_report_analysis_json TEXT DEFAULT '[]',
      final_diagnosis_code TEXT DEFAULT '',
      final_diagnosis_name TEXT DEFAULT '',
      clinical_notes TEXT DEFAULT '',
      status TEXT DEFAULT 'In Progress',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY(doctor_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS prescriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rx_code TEXT UNIQUE NOT NULL,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      consultation_id INTEGER,
      diagnosis TEXT DEFAULT '',
      medications_json TEXT NOT NULL,
      issued_date TEXT NOT NULL,
      status TEXT DEFAULT 'Active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE,
      FOREIGN KEY(doctor_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_code TEXT UNIQUE NOT NULL,
      patient_id INTEGER NOT NULL,
      doctor_name TEXT DEFAULT 'Dr. Elena Vance',
      department TEXT DEFAULT 'Internal Medicine',
      description TEXT NOT NULL,
      line_items_json TEXT DEFAULT '[]',
      subtotal REAL DEFAULT 0,
      tax_amount REAL DEFAULT 0,
      discount_amount REAL DEFAULT 0,
      amount REAL NOT NULL,
      due_date TEXT NOT NULL,
      insurance_provider TEXT DEFAULT 'Self-Pay',
      status TEXT DEFAULT 'Pending',
      paid_at TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      severity TEXT DEFAULT 'warning',
      time_label TEXT DEFAULT 'Just now',
      resolved INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      action_label TEXT DEFAULT 'Approve',
      status TEXT DEFAULT 'Pending',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_role TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL,
      sender TEXT NOT NULL CHECK(sender IN ('patient', 'assistant')),
      message TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS revenue_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month_label TEXT NOT NULL,
      revenue INTEGER NOT NULL,
      sort_order INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS patient_flow_weekly (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day_label TEXT NOT NULL,
      opd_visits INTEGER NOT NULL,
      admissions INTEGER NOT NULL,
      sort_order INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hospital_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Safe column migrations for existing SQLite medtrack.db
  const invCols = (await db.all('PRAGMA table_info(invoices)')).map((c) => c.name);
  const migrations = [
    ['doctor_name', "TEXT DEFAULT 'Dr. Elena Vance'"],
    ['department', "TEXT DEFAULT 'Internal Medicine'"],
    ['line_items_json', "TEXT DEFAULT '[]'"],
    ['subtotal', 'REAL DEFAULT 0'],
    ['tax_amount', 'REAL DEFAULT 0'],
    ['discount_amount', 'REAL DEFAULT 0'],
    ['insurance_provider', "TEXT DEFAULT 'Self-Pay'"],
    ['notes', "TEXT DEFAULT ''"],
  ];
  for (const [col, def] of migrations) {
    if (!invCols.includes(col)) {
      await db.exec(`ALTER TABLE invoices ADD COLUMN ${col} ${def};`);
    }
  }
}

async function seedIfEmpty() {
  const row = await db.get('SELECT COUNT(*) AS cnt FROM users');
  if (Number(row?.cnt || 0) > 0) return;

  const defaultPassHash = hashPassword('medtrack123');
  const insertUserSql = `
    INSERT INTO users (email, password_hash, role, full_name, initials, subtitle, department, license_no, phone, active_shift, preferences_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  await db.insert(
    insertUserSql,
    'admin@medtrack.org',
    defaultPassHash,
    'admin',
    'Marcus Reid',
    'MR',
    'Hospital Admin',
    'Executive Administration',
    'ADM-1001',
    '+1 (555) 201-4400',
    1,
    JSON.stringify({ emailAlerts: true, compactSidebar: false, autoRefresh: true })
  );

  const drVance = await db.insert(
    insertUserSql,
    'e.vance@medtrack.org',
    defaultPassHash,
    'doctor',
    'Dr. Elena Vance',
    'EV',
    'Internal Medicine',
    'Internal Medicine & Cardiology',
    'MD-77410',
    '+1 (555) 204-8821',
    1,
    JSON.stringify({ aiAssist: true, autoSignLabs: false })
  );

  const drPatel = await db.insert(
    insertUserSql,
    's.patel@medtrack.org',
    defaultPassHash,
    'doctor',
    'Dr. Samir Patel',
    'SP',
    'Critical Care & ICU',
    'Intensive Care Unit',
    'MD-65209',
    '+1 (555) 204-8822',
    1,
    JSON.stringify({ aiAssist: true })
  );

  const drCho = await db.insert(
    insertUserSql,
    'h.cho@medtrack.org',
    defaultPassHash,
    'doctor',
    'Dr. Hannah Cho',
    'HC',
    'General Medicine',
    'General Medical Ward',
    'MD-81934',
    '+1 (555) 204-8823',
    1,
    JSON.stringify({ aiAssist: true })
  );

  const claraUser = await db.insert(
    insertUserSql,
    'clara.henderson@mail.org',
    defaultPassHash,
    'patient',
    'Clara Henderson',
    'CH',
    'Patient #MT-4092',
    'Patient Portal',
    '',
    '+1 (555) 892-3310',
    0,
    JSON.stringify({ smsReminders: true, emailReports: true })
  );

  const insertPatientSql = `
    INSERT INTO patients (mrn, user_id, full_name, age, gender, blood_group, allergies, phone, email, emergency_contact, attending_doctor_id, ward_bed, admitted_at, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const pClara = await db.insert(
    insertPatientSql,
    '#MT-4092',
    claraUser.lastInsertRowid,
    'Clara Henderson',
    46,
    'Female',
    'O Positive',
    'Penicillin (Mild Rash)',
    '+1 (555) 892-3310',
    'clara.henderson@mail.org',
    'Thomas Henderson · +1 (555) 892-3311',
    drVance.lastInsertRowid,
    'Cardiology · B-14',
    '27 Nov, 09:15',
    'Stable'
  );

  const pDavid = await db.insert(
    insertPatientSql,
    '#MT-4093',
    null,
    'David Kowalski',
    62,
    'Male',
    'A Positive',
    'None known',
    '+1 (555) 432-1190',
    'd.kowalski@mail.org',
    'Marta Kowalski · +1 (555) 432-1191',
    drPatel.lastInsertRowid,
    'ICU Wing A · I-04',
    '27 Nov, 07:40',
    'Observation'
  );

  const pNadia = await db.insert(
    insertPatientSql,
    '#MT-4094',
    null,
    'Nadia Al-Mansoor',
    34,
    'Female',
    'B Positive',
    'Sulfa drugs',
    '+1 (555) 774-2201',
    'nadia.m@mail.org',
    'Tariq Al-Mansoor · +1 (555) 774-2202',
    drCho.lastInsertRowid,
    'General Ward · G-22',
    '26 Nov, 21:05',
    'Lab Pending'
  );

  const pRobert = await db.insert(
    insertPatientSql,
    '#MT-4095',
    null,
    'Robert Chen',
    58,
    'Male',
    'AB Positive',
    'Latex',
    '+1 (555) 665-9012',
    'r.chen@mail.org',
    'Mei Chen · +1 (555) 665-9013',
    drPatel.lastInsertRowid,
    'ICU Wing A · ICU-02',
    '26 Nov, 14:20',
    'Observation'
  );

  await db.transaction(async (tx) => {
    const bedRows = [];
    for (let i = 1; i <= 44; i++) {
      const code = `ICU-${String(i).padStart(2, '0')}`;
      let status = 'Occupied';
      let pid = null;
      let pname = `Patient #ICU-${i}`;
      let note = 'Occupied · Critical Care';
      if (i === 1) {
        pid = pDavid.lastInsertRowid;
        pname = 'D. Kowalski';
        note = 'Occupied · D. Kowalski';
      } else if (i === 2) {
        pid = pRobert.lastInsertRowid;
        pname = 'R. Chen';
        note = 'Occupied · R. Chen';
      } else if (i === 3) {
        status = 'Available';
        pname = '';
        note = 'Available · Sanitized';
      } else if (i === 4) {
        status = 'Reserved';
        pname = '';
        note = 'Reserved · OR Transfer';
      } else if (i >= 5 && i <= 9) {
        status = 'Available';
        pname = '';
        note = 'Available · Sanitized';
      } else if (i === 10) {
        status = 'Reserved';
        pname = '';
        note = 'Reserved · Step-up';
      }
      bedRows.push([code, 'ICU', status, pid, pname, note]);
    }

    for (let i = 1; i <= 220; i++) {
      const code = `GW-${100 + i}`;
      let status = 'Occupied';
      let pid = null;
      let pname = `Inpatient #GW-${i}`;
      let note = 'Occupied · General Care';
      if (i === 1) {
        pid = pClara.lastInsertRowid;
        pname = 'C. Henderson';
        note = 'Occupied · C. Henderson';
      } else if (i === 2 || i === 3) {
        status = 'Available';
        pname = '';
        note = 'Available · Ready';
      } else if (i === 4) {
        status = 'Reserved';
        pname = '';
        note = 'Reserved · OPD Admit';
      } else if (i >= 5 && i <= 46) {
        status = 'Available';
        pname = '';
        note = 'Available · Ready';
      } else if (i >= 47 && i <= 51) {
        status = 'Reserved';
        pname = '';
        note = 'Reserved · Scheduled Admit';
      }
      bedRows.push([code, 'General', status, pid, pname, note]);
    }

    for (let i = 1; i <= 56; i++) {
      const code = `ER-${String(i).padStart(2, '0')}`;
      let status = 'Occupied';
      let pname = `Triage Case #${i}`;
      let note = `Occupied · Triage ${((i - 1) % 3) + 1}`;
      if (i === 1) {
        note = 'Occupied · Triage 1';
      } else if (i === 2) {
        status = 'Available';
        pname = '';
        note = 'Available · Trauma';
      } else if (i === 3) {
        note = 'Occupied · Triage 2';
      } else if (i === 4) {
        status = 'Reserved';
        pname = '';
        note = 'Reserved · Ambulance';
      } else if (i >= 5 && i <= 17) {
        status = 'Available';
        pname = '';
        note = 'Available · Trauma';
      } else if (i >= 18 && i <= 20) {
        status = 'Reserved';
        pname = '';
        note = 'Reserved · Incoming EMS';
      }
      bedRows.push([code, 'Emergency', status, null, pname, note]);
    }

    for (const rowVals of bedRows) {
      await tx.run(
        'INSERT INTO beds (bed_code, ward, status, patient_id, patient_name, note) VALUES (?, ?, ?, ?, ?, ?)',
        ...rowVals
      );
    }
  });

  const insertApptSql = `
    INSERT INTO appointments (patient_id, doctor_id, scheduled_date, scheduled_time, type, reason, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `;
  await db.run(insertApptSql, pClara.lastInsertRowid, drVance.lastInsertRowid, '2026-11-30', '10:30 AM', 'Follow-up', 'Bronchitis & CRP follow-up review', 'Scheduled');
  await db.run(insertApptSql, pClara.lastInsertRowid, drPatel.lastInsertRowid, '2026-12-08', '02:00 PM', 'Consultation', 'Annual Cardiology ECG check', 'Scheduled');
  await db.run(insertApptSql, pDavid.lastInsertRowid, drPatel.lastInsertRowid, '2026-11-28', '11:00 AM', 'ICU Rounds', 'Post-op cardiac monitoring', 'In Progress');
  await db.run(insertApptSql, pNadia.lastInsertRowid, drCho.lastInsertRowid, '2026-11-28', '01:15 PM', 'OPD', 'Lab panel review & fever workup', 'Scheduled');
  await db.run(insertApptSql, pRobert.lastInsertRowid, drVance.lastInsertRowid, '2026-11-28', '03:30 PM', 'Consultation', 'Hypertension medication titration', 'Scheduled');

  const insertReportSql = `
    INSERT INTO medical_reports (patient_id, doctor_id, title, category, file_name, report_date, status, parameters_json, summary_notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const rep1 = await db.insert(
    insertReportSql,
    pClara.lastInsertRowid,
    drVance.lastInsertRowid,
    'CBC & CRP Blood Panel',
    'Hematology',
    'CBC_CRP_Panel_MT4092.pdf',
    '27 Nov 2026',
    'Review',
    JSON.stringify([
      { parameter: 'Hemoglobin (Hb)', result: '13.4 g/dL', reference: '12.0 – 15.5 g/dL', indicator: 'Normal', abnormal: false },
      { parameter: 'WBC Count', result: '12,400 /µL', reference: '4,500 – 11,000 /µL', indicator: 'Abnormal (High)', abnormal: true },
      { parameter: 'C-Reactive Protein (CRP)', result: '24.6 mg/L', reference: '< 5.0 mg/L', indicator: 'Abnormal (High)', abnormal: true }
    ]),
    'Verified by Central Diagnostics Lab · 27 Nov 2026, 10:12 AM'
  );
  await db.run(
    insertReportSql,
    pClara.lastInsertRowid,
    drVance.lastInsertRowid,
    'Lipid Profile & HbA1c',
    'Biochemistry',
    'Lipid_HbA1c_MT4092.pdf',
    '14 Oct 2026',
    'Normal',
    JSON.stringify([
      { parameter: 'Total Cholesterol', result: '178 mg/dL', reference: '< 200 mg/dL', indicator: 'Normal', abnormal: false },
      { parameter: 'LDL Cholesterol', result: '94 mg/dL', reference: '< 100 mg/dL', indicator: 'Normal', abnormal: false },
      { parameter: 'HbA1c', result: '5.4%', reference: '4.0 – 5.6%', indicator: 'Normal', abnormal: false }
    ]),
    'All metabolic markers within optimal reference range.'
  );
  await db.run(
    insertReportSql,
    pClara.lastInsertRowid,
    drPatel.lastInsertRowid,
    'Annual Cardiology ECG',
    'Cardiology',
    'ECG_Annual_MT4092.pdf',
    '02 Sep 2026',
    'Normal',
    JSON.stringify([
      { parameter: 'Heart Rate', result: '72 bpm', reference: '60 – 100 bpm', indicator: 'Normal', abnormal: false },
      { parameter: 'QTc Interval', result: '412 ms', reference: '< 450 ms', indicator: 'Normal', abnormal: false }
    ]),
    'Normal sinus rhythm; no ischemic changes.'
  );
  await db.run(
    insertReportSql,
    pDavid.lastInsertRowid,
    drPatel.lastInsertRowid,
    'Cardiac Troponin-I & Electrolytes',
    'Urgent Lab',
    'Troponin_MT4093.pdf',
    '27 Nov 2026',
    'Review',
    JSON.stringify([
      { parameter: 'Troponin-I', result: '0.18 ng/mL', reference: '< 0.04 ng/mL', indicator: 'Abnormal (High)', abnormal: true },
      { parameter: 'Potassium (K+)', result: '4.2 mEq/L', reference: '3.5 – 5.0 mEq/L', indicator: 'Normal', abnormal: false }
    ]),
    'Elevated Troponin-I flagged for immediate attending review.'
  );

  const consult1 = await db.insert(
    `INSERT INTO consultations (
      patient_id, doctor_id, current_step, vitals_json, complaints, duration_days, severity,
      ai_predictions_json, recommended_tests_json, uploaded_report_id, ai_report_analysis_json,
      final_diagnosis_code, final_diagnosis_name, clinical_notes, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    pClara.lastInsertRowid,
    drVance.lastInsertRowid,
    3,
    JSON.stringify({ bp: '138/86 mmHg', temp: '100.4 °F', spo2: '97%', hr: '88 bpm', rr: '19/min' }),
    'Persistent dry cough for 5 days, low-grade fever (100.4 °F), mild chest tightness on exertion.',
    5,
    'Moderate',
    JSON.stringify([
      { condition: 'Acute Bronchitis', confidence: 78, rationale: 'Matches 5-day dry cough, low-grade fever, and preserved SpO2.' },
      { condition: 'Community Pneumonia', confidence: 16, rationale: 'Recommend chest X-ray and CBC to rule out lower lobe infiltrate.' },
      { condition: 'Seasonal Viral URI', confidence: 6, rationale: 'Lower likelihood given persistent chest tightness.' }
    ]),
    JSON.stringify([
      { name: 'Complete Blood Count (CBC)', detail: 'Priority: Routine · Lab Wing 1', selected: true },
      { name: 'C-Reactive Protein (CRP)', detail: 'Priority: Stat · Inflammation marker', selected: true },
      { name: 'Chest X-Ray (PA View)', detail: 'Radiology · Optional', selected: false }
    ]),
    rep1.lastInsertRowid,
    JSON.stringify([
      { parameter: 'Hemoglobin (Hb)', result: '13.4 g/dL', reference: '12.0 – 15.5 g/dL', indicator: 'Normal', abnormal: false },
      { parameter: 'WBC Count', result: '12,400 /µL', reference: '4,500 – 11,000 /µL', indicator: 'Abnormal (High)', abnormal: true },
      { parameter: 'C-Reactive Protein (CRP)', result: '24.6 mg/L', reference: '< 5.0 mg/L', indicator: 'Abnormal (High)', abnormal: true }
    ]),
    'J20.9',
    'Acute Bronchitis, Unspecified',
    'Mild leukocytosis & elevated CRP; avoid penicillin-class antibiotics due to allergy.',
    'In Progress'
  );

  await db.run(
    `INSERT INTO prescriptions (rx_code, patient_id, doctor_id, consultation_id, diagnosis, medications_json, issued_date, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    '#RX-2026-8841',
    pClara.lastInsertRowid,
    drVance.lastInsertRowid,
    consult1.lastInsertRowid || 1,
    'J20.9 — Acute Bronchitis, Unspecified',
    JSON.stringify([
      { name: 'Azithromycin 500 mg Tablet', instructions: 'Take 1 tablet orally once daily · After meals', duration: '5 Days · Qty: 5' },
      { name: 'Dextromethorphan 15 mg Syrup', instructions: '10 mL orally every 8 hours as needed for dry cough', duration: '7 Days · 1 Bottle' }
    ]),
    '27 Nov 2026',
    'Active'
  );

  const insertInvoiceSql = `
    INSERT INTO invoices (invoice_code, patient_id, description, amount, due_date, status, paid_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `;
  await db.run(insertInvoiceSql, '#INV-2026-3041', pClara.lastInsertRowid, 'OPD Consultation + CBC & CRP Lab Panel', 145.0, '05 Dec 2026', 'Pending', '');
  await db.run(insertInvoiceSql, '#INV-2026-2910', pClara.lastInsertRowid, 'Lipid Profile & HbA1c Screening', 95.0, '20 Oct 2026', 'Paid', '16 Oct 2026');
  await db.run(insertInvoiceSql, '#INV-2026-3042', pDavid.lastInsertRowid, 'ICU Wing A Care & Troponin Panel', 1240.0, '10 Dec 2026', 'Pending', '');
  await db.run(insertInvoiceSql, '#INV-2026-3043', pNadia.lastInsertRowid, 'General Ward Admission & Diagnostics', 420.0, '08 Dec 2026', 'Paid', '27 Nov 2026');

  const insertAlertSql = 'INSERT INTO alerts (title, description, severity, time_label, resolved) VALUES (?, ?, ?, ?, ?)';
  await db.run(insertAlertSql, 'ICU Wing B nearing capacity (86%)', '6 ICU beds remaining.', 'error', '12m ago', 0);
  await db.run(insertAlertSql, 'Urgent Lab — Patient #MT-4092', 'Elevated Troponin-I flagged for Dr. Vance.', 'warning', '28m ago', 0);

  const insertApprovalSql = 'INSERT INTO approvals (title, subtitle, action_label, status) VALUES (?, ?, ?, ?)';
  await db.run(insertApprovalSql, 'ICU Transfer Request', 'Ward 2B → ICU-06 · Dr. Patel', 'Approve', 'Pending');
  await db.run(insertApprovalSql, 'Discharge Clearance', 'Bed G-11 · Billing verified', 'Approve', 'Pending');
  await db.run(insertApprovalSql, 'Shift Roster Update', 'Nursing Night Shift · 4 staff', 'Review', 'Pending');

  const insertNotifSql = 'INSERT INTO notifications (user_role, title, message, is_read) VALUES (?, ?, ?, ?)';
  await db.run(insertNotifSql, 'admin', 'ICU Capacity Threshold', 'ICU Wing B reached 86% occupancy (6 beds remaining).', 0);
  await db.run(insertNotifSql, 'admin', 'New Approval Pending', 'Dr. Patel submitted an ICU Transfer Request for Ward 2B.', 0);
  await db.run(insertNotifSql, 'doctor', 'Urgent Lab Result', 'CBC & CRP Blood Panel ready for Clara Henderson (#MT-4092).', 0);
  await db.run(insertNotifSql, 'doctor', 'Appointment Reminder', 'Next consultation with David Kowalski at 11:00 AM.', 0);
  await db.run(insertNotifSql, 'patient', 'Lab Report Ready', 'Your 27 Nov CBC & CRP Blood Panel has been uploaded.', 0);
  await db.run(insertNotifSql, 'patient', 'Upcoming Appointment', 'Follow-up with Dr. Elena Vance on 30 Nov at 10:30 AM.', 0);

  const insertChatSql = 'INSERT INTO chat_messages (patient_id, sender, message) VALUES (?, ?, ?)';
  await db.run(insertChatSql, pClara.lastInsertRowid, 'patient', 'Can you explain what the elevated CRP in my 27 Nov blood report means?');
  await db.run(
    insertChatSql,
    pClara.lastInsertRowid,
    'assistant',
    'Your **CRP is 24.6 mg/L** (reference < 5.0 mg/L) and WBC is mildly elevated (12,400 /µL), which indicates an active inflammatory response consistent with your acute bronchitis diagnosis. Your Hemoglobin (13.4 g/dL) is within the normal range. Continue your prescribed Azithromycin course and follow up with Dr. Vance on 30 Nov.'
  );

  const insertRevSql = 'INSERT INTO revenue_history (month_label, revenue, sort_order) VALUES (?, ?, ?)';
  await db.run(insertRevSql, 'Jun', 540200, 1);
  await db.run(insertRevSql, 'Jul', 618500, 2);
  await db.run(insertRevSql, 'Aug', 596100, 3);
  await db.run(insertRevSql, 'Sep', 715800, 4);
  await db.run(insertRevSql, 'Oct', 768900, 5);
  await db.run(insertRevSql, 'Nov', 842400, 6);

  const insertFlowSql = 'INSERT INTO patient_flow_weekly (day_label, opd_visits, admissions, sort_order) VALUES (?, ?, ?, ?)';
  await db.run(insertFlowSql, 'Mon', 340, 142, 1);
  await db.run(insertFlowSql, 'Tue', 392, 168, 2);
  await db.run(insertFlowSql, 'Wed', 318, 128, 3);
  await db.run(insertFlowSql, 'Thu', 412, 184, 4);
  await db.run(insertFlowSql, 'Fri', 368, 154, 5);
  await db.run(insertFlowSql, 'Sat', 254, 98, 6);

  const insertSettingSql = 'INSERT INTO hospital_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING';
  await db.run(insertSettingSql, 'hospitalName', 'MedTrack General Medical Center');
  await db.run(insertSettingSql, 'icuAlertThreshold', '85');
  await db.run(insertSettingSql, 'aiDiagnosticsEnabled', 'true');
  await db.run(insertSettingSql, 'hipaaAuditLogging', 'true');
  await db.run(insertSettingSql, 'basePatientCount', '14816');
  await db.run(insertSettingSql, 'baseDoctorCount', '183');
  await db.run(insertSettingSql, 'baseActiveShiftOffset', '139');
}

async function initDb() {
  await initSchema();
  if (db.isPostgres) {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS report_files (report_id bigint PRIMARY KEY, content text NOT NULL);
      CREATE TABLE IF NOT EXISTS revoked_sessions (session_id text PRIMARY KEY, expires_at bigint NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_targets (notification_id bigint PRIMARY KEY, user_id bigint NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_reads (notification_id bigint, user_id bigint, PRIMARY KEY (notification_id, user_id));
      ALTER TABLE report_files ENABLE ROW LEVEL SECURITY;
      ALTER TABLE revoked_sessions ENABLE ROW LEVEL SECURITY;
      ALTER TABLE notification_targets ENABLE ROW LEVEL SECURITY;
      ALTER TABLE notification_reads ENABLE ROW LEVEL SECURITY;
    `);
  } else {
    await db.exec(`CREATE TABLE IF NOT EXISTS report_files (report_id INTEGER PRIMARY KEY, content TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS revoked_sessions (session_id TEXT PRIMARY KEY, expires_at BIGINT NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_targets (notification_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_reads (notification_id INTEGER, user_id INTEGER, PRIMARY KEY(notification_id,user_id));`);
  }
  await seedIfEmpty();
}

module.exports = {
  db,
  isPostgres,
  initDb,
  initSchema,
  seedIfEmpty,
};
