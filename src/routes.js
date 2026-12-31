const { permitted, clock, slot, today, departments, payerMix } = require('./operations');
const invalid = (res, error) => sendJson(res,400,{error});
const forbidden = res => sendJson(res,403,{error:'Access denied'});
const patientExists = id => db.get('SELECT id FROM patients WHERE id = ?', Number(id));

const { db } = require('./db');
const { verifyPassword, signToken, verifyToken, extractBearerToken } = require('./auth');
const { predictPreliminaryDiagnosis, analyzeLabReport, answerPatientQuestion, getMlMetrics, recommendMedicationsForDiagnosis } = require('./ai');
const { checkKaggleConnection, searchMedicalDatasets, getCuratedKaggleDatasets } = require('./kaggle');
const { getKaggleIngestStats } = require('./kaggle_ingest');
const { searchIcd10 } = require('./icd10');

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function parseBody(req) {
  if (Object.prototype.hasOwnProperty.call(req, 'body')) {
    try {
      const b = req.body;
      if (b === undefined || b === null || b === '') {
        return Promise.resolve({});
      }
      if (typeof b === 'string') {
        const parsed = JSON.parse(b);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return Promise.reject(new Error('Invalid JSON body'));
        }
        return Promise.resolve(parsed);
      }
      if (typeof b === 'object' && !Array.isArray(b)) {
        return Promise.resolve(b);
      }
      return Promise.reject(new Error('Invalid JSON body'));
    } catch {
      return Promise.reject(new Error('Invalid JSON body'));
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        const body = JSON.parse(raw);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
        resolve(body);
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function getAuthUser(req) {
  const token = extractBearerToken(req);
  if (!token) return null;
  const decoded = verifyToken(token);
  if (!decoded?.id || !decoded.jti) return null;
  if (await db.get('SELECT 1 AS found FROM revoked_sessions WHERE session_id=?',decoded.jti)) return null;
  req.session = decoded;
  const user = await db.get('SELECT * FROM users WHERE id = ?', decoded.id);
  return user || null;
}

function sanitizeUser(user) {
  if (!user) return null;
  const { password_hash, ...safe } = user;
  try {
    safe.preferences = JSON.parse(safe.preferences_json || '{}');
  } catch {
    safe.preferences = {};
  }
  return safe;
}

async function getBedSummary() {
  const rows = await db.all(
    `SELECT ward, status, COUNT(*) AS cnt FROM beds GROUP BY ward, status`
  );

  const summary = {
    total: 0,
    available: 0,
    occupied: 0,
    reserved: 0,
    wards: {
      ICU: { total: 0, available: 0, occupied: 0, reserved: 0, occupancyPct: 0 },
      General: { total: 0, available: 0, occupied: 0, reserved: 0, occupancyPct: 0 },
      Emergency: { total: 0, available: 0, occupied: 0, reserved: 0, occupancyPct: 0 },
    },
  };

  for (const r of rows) {
    const cnt = Number(r.cnt);
    summary.total += cnt;
    if (r.status === 'Available') summary.available += cnt;
    else if (r.status === 'Occupied') summary.occupied += cnt;
    else if (r.status === 'Reserved') summary.reserved += cnt;

    if (summary.wards[r.ward]) {
      summary.wards[r.ward].total += cnt;
      if (r.status === 'Available') summary.wards[r.ward].available += cnt;
      else if (r.status === 'Occupied') summary.wards[r.ward].occupied += cnt;
      else if (r.status === 'Reserved') summary.wards[r.ward].reserved += cnt;
    }
  }

  for (const w of Object.keys(summary.wards)) {
    const wardObj = summary.wards[w];
    const used = wardObj.occupied + wardObj.reserved;
    wardObj.used = used;
    wardObj.occupancyPct = wardObj.total > 0 ? Math.round((used / wardObj.total) * 100) : 0;
  }

  summary.usedTotal = summary.occupied + summary.reserved;
  summary.occupancyPct = summary.total > 0 ? Math.round((summary.usedTotal / summary.total) * 100) : 0;
  summary.availablePct = summary.total > 0 ? Math.round((summary.available / summary.total) * 100) : 0;

  return summary;
}

async function getSetting(key, fallback = '') {
  const row = await db.get('SELECT value FROM hospital_settings WHERE key = ?', key);
  return row ? row.value : fallback;
}

async function syncIcuAlert() {
  const icu=(await getBedSummary()).wards.ICU;
  const threshold=Number(await getSetting('icuAlertThreshold','85'));
  const title='ICU utilization threshold reached';
  const description=icu.available+' beds available. '+icu.occupancyPct+'% in use. Threshold '+threshold+'%.';
  const active=await db.get('SELECT id FROM alerts WHERE title=? AND resolved=0',title);
  if (!icu.total || icu.occupancyPct < threshold) {
    if (active) await db.run('UPDATE alerts SET resolved=1 WHERE id=?', active.id);
  } else if (active) {
    await db.run('UPDATE alerts SET description=? WHERE id=?',description,active.id);
  } else {
    await db.insert("INSERT INTO alerts (title,description,severity,time_label,resolved) VALUES (?,?,'warning','Threshold',0)",title,description);
  }
}

async function handleApiRequest(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const method = req.method.toUpperCase();

  // CORS headers for convenience
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return true;
  }

  try {
    // 1. AUTH ROUTES
    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await parseBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = typeof body.password === 'string' ? body.password : '';
      const user = await db.get('SELECT * FROM users WHERE LOWER(email) = ?', email);
      if (!user || !verifyPassword(password, user.password_hash)) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }
      if (body.portalRole && String(body.portalRole).toLowerCase() !== user.role) return forbidden(res);
      const token = signToken({ id: user.id, role: user.role, email: user.email });
      let patient = null;
      if (user.role === 'patient') {
        patient = await db.get('SELECT * FROM patients WHERE user_id = ?', user.id);
      }
      return sendJson(res, 200, {
        token,
        user: sanitizeUser(user),
        patient,
      });
    }

    if (pathname === '/api/auth/reset-password' && method === 'POST') {
      const body = await parseBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) return invalid(res,'Enter a valid email.');
      return sendJson(res, 503, {error:'Password reset email is not configured. Contact your administrator.'});
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = await getAuthUser(req);
      if (!user) return sendJson(res,401,{error:'Unauthorized'});
      const patient = user.role === 'patient' ? await db.get('SELECT * FROM patients WHERE user_id=?',user.id) : null;
      return sendJson(res,200,{user:sanitizeUser(user),patient});
    }

    // Require auth for all other /api routes
    const user = await getAuthUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Authentication required' });
    }

    if (!permitted(user.role,pathname,method)) return forbidden(res);
    if (pathname === '/api/auth/logout' && method === 'POST') {
      await db.run('DELETE FROM revoked_sessions WHERE expires_at < ?', Math.floor(Date.now()/1000));
      await db.run('INSERT INTO revoked_sessions VALUES (?,?) ON CONFLICT DO NOTHING',req.session.jti,req.session.exp);
      return sendJson(res,200,{ok:true});
    }
    const own = user.role === 'patient' ? await db.get('SELECT id FROM patients WHERE user_id=?',user.id) : null;
    if (user.role === 'patient' && !own) return forbidden(res);

    if ((pathname.endsWith('/predict') || pathname.endsWith('/analyze-report') || pathname==='/api/prescriptions/recommend') &&
        await getSetting('aiDiagnosticsEnabled','true')==='false') return sendJson(res,403,{error:'AI diagnostics are disabled in hospital settings.'});
    const casePath = pathname.match(/^\/api\/consultations\/(\d+)(?:\/|$)/);
    if (casePath && method!=='GET' && user.role==='doctor') {
      const record = await db.get('SELECT doctor_id FROM consultations WHERE id=?',Number(casePath[1]));
      if (record && Number(record.doctor_id)!==Number(user.id)) return forbidden(res);
    }

    // 2. ADMIN ROUTES
    if (pathname === '/api/admin/overview' && method === 'GET') {
      const bedSummary = await getBedSummary();
      const totalPatients = Number((await db.get('SELECT COUNT(*) AS cnt FROM patients')).cnt);
      const doctorRows = await db.get("SELECT COUNT(*) AS total, COALESCE(SUM(active_shift),0) AS active FROM users WHERE role='doctor'");
      const totalDoctors = Number(doctorRows.total);
      const activeDoctors = Number(doctorRows.active);
      const revRows = await db.all('SELECT month_label, revenue FROM revenue_history ORDER BY sort_order ASC');
      const paidRevenue = Number((await db.get("SELECT COALESCE(SUM(amount),0) AS total FROM invoices WHERE status='Paid'")).total);
      const flowRows = await db.all('SELECT day_label, opd_visits, admissions FROM patient_flow_weekly ORDER BY sort_order ASC');
      const opdVisitsToday = Number((await db.get("SELECT COUNT(*) AS cnt FROM appointments WHERE scheduled_date=? AND status='Completed'",today())).cnt);

      const alerts = await db.all('SELECT * FROM alerts WHERE resolved = 0 ORDER BY id DESC');
      const recentAdmissions = await db.all(
        `SELECT p.id, p.mrn, p.full_name, p.ward_bed, p.admitted_at, p.status, u.full_name AS attending_name
         FROM patients p
         LEFT JOIN users u ON u.id = p.attending_doctor_id
         ORDER BY p.id DESC`
      );
      const approvals = await db.all("SELECT * FROM approvals WHERE status = 'Pending' ORDER BY id ASC");

      return sendJson(res, 200, {
        kpis: {
          totalPatients,
          totalDoctors,
          activeDoctors,
          opdVisits: opdVisitsToday,
          availableBeds: bedSummary.available,
          totalBeds: bedSummary.total,
          occupancyPct: bedSummary.occupancyPct,
          hospitalRevenue: paidRevenue,
        },
        revenueTrend: revRows,
        patientFlow: flowRows,
        bedSummary,
        alerts,
        recentAdmissions,
        approvals,
      });
    }

    if (pathname === '/api/admin/analytics' && method === 'GET') {
      const revRows = await db.all('SELECT month_label, revenue FROM revenue_history ORDER BY sort_order ASC');
      const flowRows = await db.all('SELECT day_label, opd_visits, admissions FROM patient_flow_weekly ORDER BY sort_order ASC');
      const bedSummary = await getBedSummary();
      const invoiceTotals = await db.get(
        `SELECT COUNT(*) AS total_count,
                COALESCE(SUM(CASE WHEN status = 'Paid' THEN amount ELSE 0 END), 0) AS paid_total,
                COALESCE(SUM(CASE WHEN status = 'Pending' THEN amount ELSE 0 END), 0) AS pending_total
         FROM invoices`
      );
      const reportCount = Number((await db.get('SELECT COUNT(*) AS cnt FROM medical_reports')).cnt || 0);
      const signedCount = Number((await db.get("SELECT COUNT(*) AS cnt FROM medical_reports WHERE status = 'Signed Off'")).cnt || 0);

      const deptStats = await departments();
      const kaggleServices = await db.all(
        `SELECT service,
                SUM(patients_request) AS total_requests,
                SUM(patients_admitted) AS total_admitted,
                SUM(patients_refused) AS total_refused,
                ROUND(CAST(AVG(patient_satisfaction) AS NUMERIC), 1) AS avg_satisfaction,
                ROUND(CAST(AVG(available_beds) AS NUMERIC), 1) AS avg_available_beds
         FROM kaggle_services_weekly
         GROUP BY service
         ORDER BY total_requests DESC`
      );
      const kaggleBenchmarks = await db.all('SELECT * FROM kaggle_lab_benchmarks');
      const kaggleStats = await getKaggleIngestStats();
      const avgSat = kaggleServices.length
        ? (kaggleServices.reduce((s, r) => s + Number(r.avg_satisfaction || 0), 0) / kaggleServices.length).toFixed(1)
        : null;

      return sendJson(res, 200, {
        revenueTrend: revRows,
        patientFlow: flowRows,
        bedSummary,
        deptStats,
        kaggleServices,
        kaggleBenchmarks,
        kaggleStats,
        operationsKpis: {
          alos: '—', readmissionRate: '—', labTurnaround: '—', erDoorToDoc: '—',
          satisfactionAvg: avgSat ? `${avgSat}%` : '—',
          signedOffRate: reportCount ? `${Math.round(signedCount/reportCount*100)}%` : '—',
          paidRevenue: Number(invoiceTotals.paid_total || 0),
          pendingReceivables: Number(invoiceTotals.pending_total || 0),
        },
        payerMix: await payerMix(),
      });
    }

    if (pathname === '/api/admin/export' && method === 'GET') {
      const bedSummary = await getBedSummary();
      const patients = await db.all('SELECT mrn, full_name, ward_bed, admitted_at, status FROM patients ORDER BY id ASC');
      const lines = [
        'Section,Metric,Value',
        `Capacity,Total Beds,${bedSummary.total}`,
        `Capacity,Available Beds,${bedSummary.available}`,
        `Capacity,Occupied Beds,${bedSummary.occupied}`,
        `Capacity,Reserved Beds,${bedSummary.reserved}`,
        `Capacity,Overall Occupancy,${bedSummary.occupancyPct}%`,
        '',
        'MRN,Patient Name,Ward / Bed,Admitted At,Status',
        ...patients.map((p) => `"${p.mrn}","${p.full_name}","${p.ward_bed}","${p.admitted_at}","${p.status}"`),
      ];
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="medtrack-operations-summary.csv"',
      });
      res.end(lines.join('\n'));
      return true;
    }

    const approvalMatch = pathname.match(/^\/api\/admin\/approvals\/(\d+)\/action$/);
    if (approvalMatch && method === 'POST') {
      const id = Number(approvalMatch[1]);
      const body = await parseBody(req);
      const nextStatus = body.status || 'Approved';
      if (!['Reviewed','Approved','Rejected'].includes(nextStatus)) return invalid(res,'Invalid approval action.');
      const existing = await db.get('SELECT * FROM approvals WHERE id = ?', id);
      if (!existing) return sendJson(res, 404, { error: 'Approval not found' });
      await db.run('UPDATE approvals SET status = ? WHERE id = ?', nextStatus, id);
      await db.run(
        'INSERT INTO notifications (user_role, title, message) VALUES (?, ?, ?)',
        'admin',
        `Approval ${nextStatus}`,
        `${existing.title} (${existing.subtitle}) was marked ${nextStatus}.`
      );
      return sendJson(res, 200, { ok: true, id, status: nextStatus });
    }

    const alertMatch = pathname.match(/^\/api\/admin\/alerts\/(\d+)\/resolve$/);
    if (alertMatch && method === 'POST') {
      const id = Number(alertMatch[1]);
      if (!await db.get('SELECT id FROM alerts WHERE id=?',id)) return sendJson(res,404,{error:'Alert not found'});
      await db.run('UPDATE alerts SET resolved = 1 WHERE id = ?', id);
      return sendJson(res, 200, { ok: true });
    }

    // 3. PATIENTS ROUTES
    if (pathname === '/api/patients' && method === 'GET') {
      const q = (urlObj.searchParams.get('q') || '').trim().toLowerCase();
      let rows = await db.all(
        `SELECT p.*, u.full_name AS attending_name
         FROM patients p
         LEFT JOIN users u ON u.id = p.attending_doctor_id
         ORDER BY p.id DESC`
      );
      if (q) {
        rows = rows.filter(
          (p) =>
            p.full_name.toLowerCase().includes(q) ||
            p.mrn.toLowerCase().includes(q) ||
            (p.ward_bed || '').toLowerCase().includes(q) ||
            (p.status || '').toLowerCase().includes(q)
        );
      }
      return sendJson(res, 200, { patients: rows });
    }

    if (pathname === '/api/patients' && method === 'POST') {
      const body = await parseBody(req);
      if (!String(body.full_name || '').trim() || !Number.isInteger(Number(body.age)) || !String(body.age ?? '').trim() || body.age < 0 || body.age > 130 || !body.gender) {
        return sendJson(res, 400, { error: 'full_name, age, and gender are required' });
      }
      const nextNum = Math.max(4091,...(await db.all('SELECT mrn FROM patients')).map(p=>Number(/^#MT-(\d+)$/.exec(p.mrn)?.[1]||0)))+1;
      if (body.mrn && !/^#?[a-zA-Z0-9_-]{1,64}$/.test(body.mrn)) return invalid(res,'Invalid medical record number.');
      const mrn = body.mrn || `#MT-${nextNum}`;
      const nowStr = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ', ' + new Date().toTimeString().slice(0, 5);
      const resInsert = await db.insert(
        `INSERT INTO patients (mrn, full_name, age, gender, blood_group, allergies, phone, email, emergency_contact, attending_doctor_id, ward_bed, admitted_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        mrn,
        body.full_name.trim(),
        Number(body.age),
        body.gender,
        body.blood_group || 'O Positive',
        body.allergies || 'None known',
        body.phone || '',
        body.email || '',
        body.emergency_contact || '',
        body.attending_doctor_id ? Number(body.attending_doctor_id) : 2,
        body.ward_bed || 'Outpatient',
        body.admitted_at || nowStr,
        body.status || 'Stable'
      );
      const created = await db.get('SELECT * FROM patients WHERE id = ?', resInsert.lastInsertRowid);
      return sendJson(res, 201, { patient: created });
    }

    const patientMatch = pathname.match(/^\/api\/patients\/(\d+)$/);
    if (patientMatch && method === 'GET') {
      const id = Number(patientMatch[1]);
      const patient = await db.get(
        `SELECT p.*, u.full_name AS attending_name
         FROM patients p
         LEFT JOIN users u ON u.id = p.attending_doctor_id
         WHERE p.id = ?`,
        id
      );
      if (!patient) return sendJson(res, 404, { error: 'Patient not found' });
      const [reports, prescriptions, appointments, consultations, invoices] = await Promise.all([
        db.all('SELECT * FROM medical_reports WHERE patient_id = ? ORDER BY id DESC', id),
        db.all(
          `SELECT pr.*, u.full_name AS doctor_name, u.license_no
           FROM prescriptions pr
           LEFT JOIN users u ON u.id = pr.doctor_id
           WHERE pr.patient_id = ? ORDER BY pr.id DESC`,
          id
        ),
        db.all(
          `SELECT a.*, u.full_name AS doctor_name
           FROM appointments a
           LEFT JOIN users u ON u.id = a.doctor_id
           WHERE a.patient_id = ? ORDER BY a.id DESC`,
          id
        ),
        db.all('SELECT * FROM consultations WHERE patient_id = ? ORDER BY id DESC', id),
        db.all('SELECT * FROM invoices WHERE patient_id = ? ORDER BY id DESC', id),
      ]);
      return sendJson(res, 200, { patient, reports, prescriptions, appointments, consultations, invoices });
    }

    if (patientMatch && method === 'PATCH') {
      const id = Number(patientMatch[1]);
      const body = await parseBody(req);
      const existing = await db.get('SELECT * FROM patients WHERE id = ?', id);
      if (!existing) return sendJson(res, 404, { error: 'Patient not found' });
      await db.run(
        `UPDATE patients SET status = ?, ward_bed = ?, allergies = ?, phone = ?, emergency_contact = ? WHERE id = ?`,
        body.status ?? existing.status,
        body.ward_bed ?? existing.ward_bed,
        body.allergies ?? existing.allergies,
        body.phone ?? existing.phone,
        body.emergency_contact ?? existing.emergency_contact,
        id
      );
      const updated = await db.get('SELECT * FROM patients WHERE id = ?', id);
      return sendJson(res, 200, { patient: updated });
    }

    // 4. DOCTORS & STAFF ROUTES
    if (pathname === '/api/doctors' && method === 'GET') {
      const rawDoctors = await db.all(
        `SELECT id, email, full_name, initials, subtitle, department, license_no, phone, active_shift
         FROM users WHERE role = 'doctor' ORDER BY id ASC`
      );

      if (own) return sendJson(res,200,{doctors:rawDoctors.map(({id,full_name,subtitle,department})=>({id,full_name,subtitle,department}))});
      const doctorDirectoryMeta = {
        'Dr. Elena Vance': {
          qualifications: 'MD, FACP · Johns Hopkins University',
          experience: '14 Years',
          board_certification: 'American Board of Internal Medicine',
          opd_room: 'Wing A · Suite 204',
          shift_hours: '08:00 AM – 04:00 PM',
          consultation_fee: '$150',
          languages: 'English, Spanish',
          on_call: 'Mon / Wed / Fri',
          rating: '4.9 / 5.0',
        },
        'Dr. Samir Patel': {
          qualifications: 'MD, FCCP · Stanford Medical Center',
          experience: '11 Years',
          board_certification: 'Critical Care Medicine (ABIM)',
          opd_room: 'ICU Wing B · Station 01',
          shift_hours: '07:00 AM – 07:00 PM',
          consultation_fee: '$220',
          languages: 'English, Hindi, Gujarati',
          on_call: 'Tue / Thu / Sat',
          rating: '4.8 / 5.0',
        },
        'Dr. Hannah Cho': {
          qualifications: 'MD, MPH · Columbia University',
          experience: '9 Years',
          board_certification: 'American Board of Family & General Medicine',
          opd_room: 'OPD Block C · Room 112',
          shift_hours: '09:00 AM – 05:00 PM',
          consultation_fee: '$130',
          languages: 'English, Korean',
          on_call: 'Wed / Fri',
          rating: '4.9 / 5.0',
        },
      };

      const doctors = await Promise.all(rawDoctors.map(async (d, idx) => {
        const [apRow, appRow, conRow, rxRow] = await Promise.all([
          db.get('SELECT COUNT(*) AS cnt FROM patients WHERE attending_doctor_id = ?', d.id),
          db.get('SELECT COUNT(*) AS cnt FROM appointments WHERE doctor_id = ?', d.id),
          db.get('SELECT COUNT(*) AS cnt FROM consultations WHERE doctor_id = ?', d.id),
          db.get('SELECT COUNT(*) AS cnt FROM prescriptions WHERE doctor_id = ?', d.id),
        ]);
        const assignedPatients = Number(apRow?.cnt || 0);
        const appointmentsCount = Number(appRow?.cnt || 0);
        const consultationsCount = Number(conRow?.cnt || 0);
        const prescriptionsCount = Number(rxRow?.cnt || 0);
        const meta = doctorDirectoryMeta[d.full_name] || {
          qualifications:'—',experience:'—',board_certification:'—',opd_room:'—',
          shift_hours:'—',consultation_fee:'—',languages:'—',on_call:'—',rating:'—',
        };
        return {
          ...d,
          ...meta,
          assigned_patients: assignedPatients,
          appointments_count: appointmentsCount,
          consultations_count: consultationsCount,
          prescriptions_count: prescriptionsCount,
        };
      }));
      return sendJson(res, 200, { doctors });
    }

    if (pathname === '/api/doctors' && method === 'POST') {
      const body = await parseBody(req);
      if (!body.full_name || !body.email) {
        return sendJson(res, 400, { error: 'full_name and email are required' });
      }
      if (!/^\S+@\S+\.\S+$/.test(body.email.trim()) || !body.full_name.trim()) return invalid(res,'Enter a name and valid email.');
      if (typeof body.password !== 'string' || body.password.length < 12) return invalid(res,'Choose at least 12 characters for the doctor password.');
      if (await db.get('SELECT id FROM users WHERE LOWER(email)=?', body.email.trim().toLowerCase())) return sendJson(res,409,{error:'Email already registered.'});
      const { hashPassword } = require('./auth');
      const parts = body.full_name.replace(/^Dr\.\s*/i, '').trim().split(/\s+/);
      const initials = parts.map((p) => p[0]).join('').toUpperCase().slice(0, 2) || 'DR';
      const ins = await db.insert(
        `INSERT INTO users (email, password_hash, role, full_name, initials, subtitle, department, license_no, phone, active_shift)
         VALUES (?, ?, 'doctor', ?, ?, ?, ?, ?, ?, 1)`,
        body.email.trim().toLowerCase(),
        hashPassword(body.password),
        body.full_name.trim(),
        initials,
        body.specialty || 'Internal Medicine',
        body.department || 'Clinical Medicine',
        body.license_no || '',
        body.phone || ''
      );
      const created = await db.get(
        'SELECT id, email, full_name, initials, subtitle, department, license_no, phone, active_shift FROM users WHERE id = ?',
        ins.lastInsertRowid
      );
      return sendJson(res, 201, { doctor: created });
    }

    const shiftMatch = pathname.match(/^\/api\/doctors\/(\d+)\/shift$/);
    if (shiftMatch && method === 'PATCH') {
      const id = Number(shiftMatch[1]);
      const doc = await db.get("SELECT id, active_shift FROM users WHERE id = ? AND role = 'doctor'", id);
      if (!doc) return sendJson(res, 404, { error: 'Doctor not found' });
      const next = doc.active_shift ? 0 : 1;
      await db.run('UPDATE users SET active_shift = ? WHERE id = ?', next, id);
      return sendJson(res, 200, { ok: true, id, active_shift: next });
    }

    // 5. APPOINTMENTS ROUTES
    if (pathname === '/api/appointments' && method === 'GET') {
      const doctorId = urlObj.searchParams.get('doctorId');
      const patientId = urlObj.searchParams.get('patientId');
      let sql = `
        SELECT a.*, p.full_name AS patient_name, p.mrn, u.full_name AS doctor_name, u.subtitle AS doctor_specialty
        FROM appointments a
        JOIN patients p ON p.id = a.patient_id
        JOIN users u ON u.id = a.doctor_id
      `;
      const conditions = [];
      const params = [];
      if (own) { conditions.push('a.patient_id = ?'); params.push(own.id); }
      if (doctorId) {
        conditions.push('a.doctor_id = ?');
        params.push(Number(doctorId));
      }
      if (patientId) {
        conditions.push('a.patient_id = ?');
        params.push(Number(patientId));
      }
      if (conditions.length > 0) sql += ' WHERE ' + conditions.join(' AND ');
      sql += ' ORDER BY a.id DESC';
      const appointments = await db.all(sql, ...params);
      return sendJson(res, 200, { appointments });
    }

    if (pathname === '/api/appointments' && method === 'POST') {
      const body = await parseBody(req);
      let patientId = body.patient_id ? Number(body.patient_id) : null;
      if (own && patientId && patientId !== Number(own.id)) return forbidden(res);
      if (!patientId && user.role === 'patient') {
        const pt = await db.get('SELECT id FROM patients WHERE user_id = ?', user.id);
        patientId = pt ? pt.id : null;
      }
      const doctorId = Number(body.doctor_id);
      if (!doctorId || !patientId || !body.scheduled_date || !body.scheduled_time) {
        return sendJson(res, 400, { error: 'patient_id, scheduled_date, and scheduled_time are required' });
      }
      const time = clock(body.scheduled_time);
      const date = body.scheduled_date;
      if (!time || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
          new Date(date).toISOString().slice(0,10) !== date || slot(body) <= new Date().toISOString().slice(0,16))
        return invalid(res,'Choose a valid future date and time (UTC).');
      if (!await patientExists(patientId) || !await db.get("SELECT id FROM users WHERE id=? AND role='doctor'",doctorId))
        return invalid(res,'Select an existing patient and doctor.');
      const booked = await db.all("SELECT scheduled_time FROM appointments WHERE scheduled_date=? AND (doctor_id=? OR patient_id=?) AND status!='Cancelled'",date,doctorId,patientId);
      if (booked.some(a => clock(a.scheduled_time) === time)) return sendJson(res,409,{error:'This appointment slot is already booked.'});
      const created = await db.transaction(async tx => {
        const ins = await tx.insert(
          `INSERT INTO appointments (patient_id, doctor_id, scheduled_date, scheduled_time, type, reason, status)
           VALUES (?, ?, ?, ?, ?, ?, 'Scheduled')`,
          patientId,
          doctorId,
          body.scheduled_date,
          body.scheduled_time,
          body.type || 'Consultation',
          body.reason || 'Clinical evaluation'
        );
        const bookingNotice = await tx.insert(
          'INSERT INTO notifications (user_role, title, message) VALUES (?, ?, ?)',
          'doctor',
          'New Appointment Booked',
          `Scheduled on ${body.scheduled_date} at ${body.scheduled_time} (${body.type || 'Consultation'}).`
        );
        await tx.run('INSERT INTO notification_targets VALUES (?,?)',bookingNotice.lastInsertRowid,doctorId);
        const created = await tx.get(
          `SELECT a.*, p.full_name AS patient_name, p.mrn, u.full_name AS doctor_name
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id
           JOIN users u ON u.id = a.doctor_id
           WHERE a.id = ?`,
          ins.lastInsertRowid
        );
        return created;
      });
      return sendJson(res, 201, { appointment: created });
    }

    const apptMatch = pathname.match(/^\/api\/appointments\/(\d+)$/);
    if (apptMatch && method === 'PATCH') {
      const id = Number(apptMatch[1]);
      const body = await parseBody(req);
      const existing = await db.get('SELECT * FROM appointments WHERE id = ?', id);
      if (!existing) return sendJson(res, 404, { error: 'Appointment not found' });
      if (own && (Number(existing.patient_id)!==Number(own.id) || body.status!=='Cancelled')) return forbidden(res);
      if (!['Scheduled','In Progress'].includes(existing.status) || !['Completed','Cancelled','In Progress'].includes(body.status)) return invalid(res,'Invalid appointment transition.');
      await db.run('UPDATE appointments SET status = ? WHERE id = ?', body.status || existing.status, id);
      return sendJson(res, 200, { ok: true, id, status: body.status || existing.status });
    }

    // 6. BEDS ROUTES
    if (pathname === '/api/beds' && method === 'GET') {
      const ward = urlObj.searchParams.get('ward') || 'all';
      const q = (urlObj.searchParams.get('q') || '').trim().toLowerCase();
      const limit = Number(urlObj.searchParams.get('limit') || '24');
      const page = Number(urlObj.searchParams.get('page') || '1');
      if (!Number.isInteger(page) || page<1 || !Number.isInteger(limit) || limit<1 || limit>500) return invalid(res,'Invalid page size or number.');
      const summary = await getBedSummary();
      const matches = (await db.all('SELECT * FROM beds ORDER BY id')).filter(b =>
        (ward==='all' || b.ward===ward) && [b.bed_code,b.ward,b.patient_name].some(v => String(v||'').toLowerCase().includes(q)));
      const beds = matches.slice((page-1)*limit,page*limit);
      return sendJson(res,200,{summary,beds,total:matches.length,page});
    }

    if (pathname === '/api/beds/allocate' && method === 'POST') {
      const body = await parseBody(req);
      const bedCode = (body.bed_code || '').trim().toUpperCase();
      const bed = body.bed_id
        ? await db.get('SELECT * FROM beds WHERE id = ?', Number(body.bed_id))
        : await db.get('SELECT * FROM beds WHERE bed_code = ?', bedCode);
      if (!bed) return sendJson(res, 404, { error: 'Bed not found' });

      const status = body.status || 'Occupied';
      if (!['Occupied','Reserved','Available'].includes(status)) return invalid(res,'Invalid bed status.');
      const patientName = status === 'Available' ? '' : (body.patient_name || '').trim();
      const note =
        body.note ||
        (status === 'Available'
          ? 'Available · Ready'
          : status === 'Reserved'
          ? `Reserved · ${patientName || 'Incoming Transfer'}`
          : `Occupied · ${patientName || 'Inpatient'}`);

      await db.run(
        `UPDATE beds SET status = ?, patient_id = ?, patient_name = ?, note = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        status,
        status !== 'Available' && body.patient_id ? Number(body.patient_id) : null,
        patientName,
        note,
        bed.id
      );

      if (bed.ward==='ICU') await syncIcuAlert();
      const updated = await db.get('SELECT * FROM beds WHERE id = ?', bed.id);
      return sendJson(res, 200, { bed: updated, summary: await getBedSummary() });
    }

    const bedMatch = pathname.match(/^\/api\/beds\/(\d+)$/);
    if (bedMatch && method === 'PATCH') {
      const id = Number(bedMatch[1]);
      const body = await parseBody(req);
      const bed = await db.get('SELECT * FROM beds WHERE id = ?', id);
      if (!bed) return sendJson(res, 404, { error: 'Bed not found' });
      const status = body.status || bed.status;
      if (!['Occupied','Reserved','Available'].includes(status)) return invalid(res,'Invalid bed status.');
      const patientName = status === 'Available' ? '' : body.patient_name ?? bed.patient_name;
      const note =
        body.note ||
        (status === 'Available'
          ? 'Available · Ready'
          : status === 'Reserved'
          ? `Reserved · ${patientName || 'Pending Admit'}`
          : `Occupied · ${patientName || 'Inpatient'}`);
      await db.run(
        `UPDATE beds SET status = ?, patient_id = ?, patient_name = ?, note = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        status,
        status === 'Available' || patientName !== bed.patient_name ? null : bed.patient_id,
        patientName,
        note,
        id
      );
      if (bed.ward==='ICU') await syncIcuAlert();
      const updated = await db.get('SELECT * FROM beds WHERE id = ?', id);
      return sendJson(res, 200, { bed: updated, summary: await getBedSummary() });
    }

    // 7. DOCTOR OVERVIEW & 8-STEP CONSULTATIONS
    if (pathname === '/api/doctor/overview' && method === 'GET') {
      const [bedSummary, pendingReportsRow, awaitingDxRow, patientCountRow, appointments, consultations] = await Promise.all([
        getBedSummary(),
        db.get("SELECT COUNT(*) AS cnt FROM medical_reports WHERE status = 'Review'"),
        db.get("SELECT COUNT(*) AS cnt FROM consultations WHERE status = 'In Progress'"),
        db.get('SELECT COUNT(*) AS cnt FROM patients'),
        db.all(
          `SELECT a.*, p.full_name AS patient_name, p.mrn, p.age, p.gender
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id
           ORDER BY a.id ASC`
        ),
        db.all(
          `SELECT c.*, (SELECT full_name FROM users WHERE id=c.doctor_id) AS prescriber_name, p.full_name AS patient_name, p.mrn, p.age, p.gender, p.blood_group, p.allergies
           FROM consultations c
           JOIN patients p ON p.id = c.patient_id
           ORDER BY c.id DESC`
        ),
      ]);
      const schedule = appointments.filter(a=>a.scheduled_date===today() && a.status!=='Cancelled' && (user.role==='admin' || Number(a.doctor_id)===Number(user.id))).sort((a,b)=>slot(a).localeCompare(slot(b)));
      const pendingReports = Number(pendingReportsRow?.cnt || 0);
      const awaitingDx = Number(awaitingDxRow?.cnt || 0);

      return sendJson(res, 200, {
        kpis: {
          totalPatients: Number(patientCountRow?.cnt || 0),
          todaysAppointments: schedule.length,
          completedToday: schedule.filter((a) => a.status === 'Completed').length,
          pendingReports,
          awaitingDiagnosis: awaitingDx,
          availableIcuBeds: bedSummary.wards.ICU.available,
        },
        schedule, appointments,
        consultations,
      });
    }

    if (pathname === '/api/consultations' && method === 'GET') {
      const rows = await db.all(
        `SELECT c.*, (SELECT full_name FROM users WHERE id=c.doctor_id) AS prescriber_name, p.full_name AS patient_name, p.mrn, p.age, p.gender, p.blood_group, p.allergies
         FROM consultations c
         JOIN patients p ON p.id = c.patient_id
         ORDER BY c.id DESC`
      );
      return sendJson(res, 200, { consultations: rows });
    }

    if (pathname === '/api/consultations' && method === 'POST') {
      const body = await parseBody(req);
      let patientId = body.patient_id ? Number(body.patient_id) : null;

      // Allow creating a brand-new walk-in patient inline when starting a consultation
      if (!patientId && body.patient_name && body.patient_name.trim()) {
        if (!Number.isInteger(body.age) || body.age<0 || body.age>130) return invalid(res,'Enter a valid age.');
        const nextNum = Math.max(4091,...(await db.all('SELECT mrn FROM patients')).map(p=>Number(/^#MT-(\d+)$/.exec(p.mrn)?.[1]||0)))+1;
        const mrn = `#MT-${nextNum}`;
        const nowStr = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ', ' + new Date().toTimeString().slice(0, 5);
        const pIns = await db.insert(
          `INSERT INTO patients (mrn, full_name, age, gender, blood_group, allergies, attending_doctor_id, ward_bed, admitted_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'Outpatient', ?, 'Evaluation')`,
          mrn,
          body.patient_name.trim(),
          Number(body.age),
          body.gender || 'Female',
          body.blood_group || 'O Positive',
          body.allergies || 'None known',
          user.role === 'doctor' ? user.id : 2,
          nowStr
        );
        patientId = pIns.lastInsertRowid;
      }

      if (!patientId) return sendJson(res, 400, { error: 'Select an existing patient or enter a new patient name.' });
      const patient = await db.get('SELECT * FROM patients WHERE id = ?', patientId);
      if (!patient) return sendJson(res, 404, { error: 'Patient not found' });

      const ins = await db.insert(
        `INSERT INTO consultations (patient_id, doctor_id, current_step, vitals_json, complaints, duration_days, severity, status)
         VALUES (?, ?, 1, ?, ?, ?, ?, 'In Progress')`,
        patientId,
        user.role === 'doctor' ? user.id : 2,
        JSON.stringify(body.vitals || {}),
        body.complaints || '',
        Number(body.duration_days || 1),
        body.severity || 'Mild'
      );
      const created = await db.get(
        `SELECT c.*, (SELECT full_name FROM users WHERE id=c.doctor_id) AS prescriber_name, p.full_name AS patient_name, p.mrn, p.age, p.gender, p.blood_group, p.allergies
         FROM consultations c
         JOIN patients p ON p.id = c.patient_id
         WHERE c.id = ?`,
        ins.lastInsertRowid
      );
      return sendJson(res, 201, { consultation: created, patient });
    }

    const consultMatch = pathname.match(/^\/api\/consultations\/(\d+)$/);
    if (consultMatch && method === 'GET') {
      const id = Number(consultMatch[1]);
      const c = await db.get(
        `SELECT c.*, (SELECT full_name FROM users WHERE id=c.doctor_id) AS prescriber_name, p.full_name AS patient_name, p.mrn, p.age, p.gender, p.blood_group, p.allergies
         FROM consultations c
         JOIN patients p ON p.id = c.patient_id
         WHERE c.id = ?`,
        id
      );
      if (!c) return sendJson(res, 404, { error: 'Consultation not found' });
      const report = c.uploaded_report_id
        ? await db.get('SELECT * FROM medical_reports WHERE id = ?', c.uploaded_report_id)
        : null;
      return sendJson(res, 200, { consultation: c, report });
    }

    if (consultMatch && method === 'PATCH') {
      const id = Number(consultMatch[1]);
      const body = await parseBody(req);
      const existing = await db.get('SELECT * FROM consultations WHERE id = ?', id);
      if (existing?.status==='Completed') return sendJson(res,409,{error:'Consultation already completed. Start a new visit.'});
      if (!existing) return sendJson(res, 404, { error: 'Consultation not found' });

      if (body.current_step != null && (!Number.isInteger(body.current_step) || body.current_step<1 || body.current_step>8)) return invalid(res,'Invalid consultation step.');
      if (body.uploaded_report_id && !await db.get('SELECT id FROM medical_reports WHERE id=? AND patient_id=?',body.uploaded_report_id,existing.patient_id)) return invalid(res,'Report does not match this patient.');
      await db.run(
        `UPDATE consultations SET
          current_step = ?,
          vitals_json = ?,
          complaints = ?,
          duration_days = ?,
          severity = ?,
          recommended_tests_json = ?,
          uploaded_report_id = ?,
          final_diagnosis_code = ?,
          final_diagnosis_name = ?,
          clinical_notes = ?,
          status = ?,
          updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        body.current_step ?? existing.current_step,
        body.vitals ? JSON.stringify(body.vitals) : existing.vitals_json,
        body.complaints ?? existing.complaints,
        body.duration_days ?? existing.duration_days,
        body.severity ?? existing.severity,
        body.recommended_tests ? JSON.stringify(body.recommended_tests) : existing.recommended_tests_json,
        body.uploaded_report_id ?? existing.uploaded_report_id,
        body.final_diagnosis_code ?? existing.final_diagnosis_code,
        body.final_diagnosis_name ?? existing.final_diagnosis_name,
        body.clinical_notes ?? existing.clinical_notes,
        body.status ?? existing.status,
        id
      );
      const updated = await db.get(
        `SELECT c.*, (SELECT full_name FROM users WHERE id=c.doctor_id) AS prescriber_name, p.full_name AS patient_name, p.mrn, p.age, p.gender, p.blood_group, p.allergies
         FROM consultations c
         JOIN patients p ON p.id = c.patient_id
         WHERE c.id = ?`,
        id
      );
      return sendJson(res, 200, { consultation: updated });
    }

    if (pathname==='/api/doctor/predict' && method==='POST') {
      const body=await parseBody(req);
      if (!body.complaints?.trim()) return invalid(res,'Enter symptoms first.');
      return sendJson(res,200,await predictPreliminaryDiagnosis(body.complaints,{},{}));
    }

    const predictMatch = pathname.match(/^\/api\/consultations\/(\d+)\/predict$/);
    if (predictMatch && method === 'POST') {
      const id = Number(predictMatch[1]);
      const body = await parseBody(req);
      const c = await db.get(
        `SELECT c.*, p.age, p.gender, p.allergies FROM consultations c JOIN patients p ON p.id = c.patient_id WHERE c.id = ?`,
        id
      );
      if (!c) return sendJson(res, 404, { error: 'Consultation not found' });

      if (c.status==='Completed') return sendJson(res,409,{error:'Start a new consultation first.'});
      const complaints = body.complaints ?? c.complaints;
      let vitals = {};
      try {
        vitals = body.vitals || JSON.parse(c.vitals_json || '{}');
      } catch {
        vitals = {};
      }
      if (!String(complaints).trim()) return invalid(res,'Enter symptoms before requesting a prediction.');
      const result = await predictPreliminaryDiagnosis(complaints, vitals, c);
      await db.run(
        `UPDATE consultations SET complaints = ?, vitals_json = ?, ai_predictions_json = ?, recommended_tests_json = ?, current_step = 3, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        complaints,
        JSON.stringify(vitals),
        JSON.stringify(result.predictions),
        JSON.stringify(result.recommendedTests),
        id
      );

      return sendJson(res, 200, result);
    }

    const analyzeMatch = pathname.match(/^\/api\/consultations\/(\d+)\/analyze-report$/);
    if (analyzeMatch && method === 'POST') {
      const id = Number(analyzeMatch[1]);
      const body = await parseBody(req);
      const c = await db.get(
        'SELECT c.*, p.age, p.gender, p.allergies FROM consultations c JOIN patients p ON p.id = c.patient_id WHERE c.id = ?',
        id
      );
      if (!c) return sendJson(res, 404, { error: 'Consultation not found' });

      if (c.status==='Completed') return sendJson(res,409,{error:'Start a new consultation first.'});
      const reportId = body.report_id || c.uploaded_report_id;
      const report = reportId ? await db.get('SELECT * FROM medical_reports WHERE id = ?', reportId) : null;
      if (reportId && (!report || Number(report.patient_id)!==Number(c.patient_id))) return invalid(res,'Report does not match this patient.');
      let params = Array.isArray(body.parameters) && body.parameters.length > 0 ? body.parameters : [];
      if (params.length === 0 && report && report.parameters_json) {
        try {
          params = JSON.parse(report.parameters_json);
        } catch {
          params = [];
        }
      }
      if (!params.length || params.some(p=>!p?.parameter?.trim() || !String(p.result ?? '').trim())) return invalid(res,'Enter the measured test results before analysis.');
      if (body.parameters?.length && report && report.status==='Review') {
        await db.run('UPDATE medical_reports SET parameters_json=? WHERE id=?',JSON.stringify(params),report.id);
      }
      let vitals = {};
      try { vitals = JSON.parse(c.vitals_json || '{}'); } catch { vitals = {}; }
      const analysis = await analyzeLabReport(params, report ? report.title : 'Diagnostic Panel', {
        complaints: body.complaints ?? c.complaints,
        vitals,
        patient: { age: c.age, gender: c.gender, allergies: c.allergies },
      });
      await db.run(
        `UPDATE consultations SET uploaded_report_id = ?, ai_report_analysis_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        report ? report.id : null,
        JSON.stringify(analysis.parameters),
        id
      );

      return sendJson(res, 200, { analysis });
    }

    const prescribeMatch = pathname.match(/^\/api\/consultations\/(\d+)\/prescribe$/);
    if (prescribeMatch && method === 'POST') {
      const id = Number(prescribeMatch[1]);
      const body = await parseBody(req);
      const c = await db.get('SELECT * FROM consultations WHERE id = ?', id);
      if (!c) return sendJson(res, 404, { error: 'Consultation not found' });

      if (c.status==='Completed' || await db.get('SELECT id FROM prescriptions WHERE consultation_id=?',id)) return sendJson(res,409,{error:'Prescription already issued.'});
      const medications = Array.isArray(body.medications) && body.medications.length > 0
        ? body.medications
        : [];
      if (medications.some(m=>!m?.name?.trim())) return invalid(res,'Medication name required.');
      if (medications.length === 0) {
        return sendJson(res, 400, { error: 'Add at least one medication before issuing a prescription.' });
      }

      if (!(body.final_diagnosis_name || c.final_diagnosis_name || body.diagnosis || '').trim()) return invalid(res,'Enter a clinical assessment before issuing.');
      const rxCode = `#RX-${today().slice(0,4)}-${require('node:crypto').randomUUID().slice(0,8).toUpperCase()}`;
      const issuedDate = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      const dxCode = (body.final_diagnosis_code || c.final_diagnosis_code || '').trim();
      const dxName = (body.final_diagnosis_name || c.final_diagnosis_name || '').trim();
      const diagnosisText =
        (body.diagnosis || '').trim() ||
        (dxCode && dxName ? `${dxCode} — ${dxName}` : dxName || 'Pending Further Clinical Evaluation');

      const rx = await db.transaction(async tx => {
        const claim = await tx.run("UPDATE consultations SET status='Completed' WHERE id=? AND status!='Completed'",id);
        if (!claim.changes) return null;
        const ins = await tx.insert(
          `INSERT INTO prescriptions (rx_code, patient_id, doctor_id, consultation_id, diagnosis, medications_json, issued_date, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'Active')`,
          rxCode,
          c.patient_id,
          c.doctor_id,
          id,
          diagnosisText,
          JSON.stringify(medications),
          issuedDate
        );

        await tx.run("UPDATE consultations SET status='Completed',final_diagnosis_code=?,final_diagnosis_name=?,current_step=8,updated_at=CURRENT_TIMESTAMP WHERE id=?",dxCode,dxName||diagnosisText,id);
        const recipient = await tx.get('SELECT user_id FROM patients WHERE id=?',c.patient_id);
        if (recipient.user_id) {
          const notice = await tx.insert(
          'INSERT INTO notifications (user_role, title, message) VALUES (?, ?, ?)',
          'patient',
          'New Digital Prescription Issued',
          `${rxCode} (${diagnosisText}) has been issued to your health portal.`
        );

          await tx.run('INSERT INTO notification_targets VALUES (?,?)',notice.lastInsertRowid,recipient.user_id);
        }
        const rx = await tx.get('SELECT * FROM prescriptions WHERE id = ?', ins.lastInsertRowid);
        return rx;
      });
      if (!rx) return sendJson(res,409,{error:'Already completed.'});
      return sendJson(res, 201, { prescription: rx });
    }

    const fileMatch = pathname.match(/^\/api\/reports\/(\d+)\/file$/);
    if (fileMatch && method==='GET') {
      const file = await db.get('SELECT r.patient_id,r.file_name,f.content FROM medical_reports r JOIN report_files f ON r.id=f.report_id WHERE r.id=?',Number(fileMatch[1]));
      if (!file || (own && Number(own.id)!==Number(file.patient_id))) return sendJson(res,404,{error:'File not found.'});
      return sendJson(res,200,{name:file.file_name,content:file.content});
    }

    // 8. REPORTS & PRESCRIPTIONS
    if (pathname === '/api/reports' && method === 'GET') {
      const patientId = urlObj.searchParams.get('patientId');
      let sql = `
        SELECT r.*, EXISTS(SELECT 1 FROM report_files f WHERE f.report_id=r.id) AS has_file, p.full_name AS patient_name, p.mrn, u.full_name AS doctor_name
        FROM medical_reports r
        JOIN patients p ON p.id = r.patient_id
        LEFT JOIN users u ON u.id = r.doctor_id
      `;
      const params = [];
      if (patientId) {
        sql += ' WHERE r.patient_id = ?';
        params.push(Number(patientId));
      }
      sql += ' ORDER BY r.id DESC';
      const reports = await db.all(sql, ...params);
      return sendJson(res, 200, { reports });
    }

    if (pathname === '/api/reports/upload' && method === 'POST') {
      const body = await parseBody(req);
      const patientId = Number(body.patient_id);
      if (!patientId || !await patientExists(patientId)) return invalid(res,'Select a patient.');
      const reportDate = today();
      const defaultParams = Array.isArray(body.parameters) ? body.parameters : [];
      if (!body.content && !defaultParams.length) return invalid(res,'Attach a file or enter results.');
      if (body.content && (!/\.(pdf|png|jpe?g|csv|txt)$/i.test(body.file_name) || body.content.length>4194304 ||
          Buffer.from(body.content,'base64').toString('base64')!==body.content)) return invalid(res,'Invalid attachment. Maximum size is 3 MiB.');
      const created = await db.transaction(async tx => {
        const ins = await tx.insert(
          `INSERT INTO medical_reports (patient_id, doctor_id, title, category, file_name, report_date, status, parameters_json, summary_notes)
           VALUES (?, ?, ?, ?, ?, ?, 'Review', ?, ?)`,
          patientId,
          user.role === 'doctor' ? user.id : 2,
          body.title || body.file_name || 'Uploaded Diagnostic Lab Report',
          body.category || 'Lab Panel',
          body.file_name || 'Manual entry',
          reportDate,
          JSON.stringify(defaultParams),
          body.summary_notes || `Uploaded on ${reportDate} · Pending clinician sign-off`
        );
        if (body.content) await tx.run('INSERT INTO report_files (report_id,content) VALUES (?,?)',ins.lastInsertRowid,body.content);
        const created = await tx.get('SELECT * FROM medical_reports WHERE id = ?', ins.lastInsertRowid);
        return created;
      });
      return sendJson(res, 201, { report: created });
    }

    const signoffMatch = pathname.match(/^\/api\/reports\/(\d+)\/signoff$/);
    if (signoffMatch && method === 'PATCH') {
      const id = Number(signoffMatch[1]);
      const report = await db.get('SELECT * FROM medical_reports WHERE id = ?', id);
      if (!report) return sendJson(res, 404, { error: 'Report not found' });
      await db.run("UPDATE medical_reports SET status = 'Signed Off' WHERE id = ?", id);
      return sendJson(res, 200, { ok: true, id, status: 'Signed Off' });
    }

    if (pathname === '/api/prescriptions/recommend' && method === 'GET') {
      const dx = urlObj.searchParams.get('diagnosis') || '';
      const allergies = urlObj.searchParams.get('allergies') || 'None known';
      return sendJson(res, 200, recommendMedicationsForDiagnosis(dx, allergies));
    }

    if (pathname === '/api/prescriptions' && method === 'GET') {
      const patientId = urlObj.searchParams.get('patientId');
      let sql = `
        SELECT pr.*,
               p.full_name AS patient_name, p.mrn, p.age AS patient_age, p.gender AS patient_gender,
               p.blood_group AS patient_blood_group, p.allergies AS patient_allergies,
               u.full_name AS doctor_name, u.license_no,
               c.complaints, c.vitals_json, c.ai_predictions_json, c.clinical_notes,
               c.recommended_tests_json, c.final_diagnosis_code, c.final_diagnosis_name
        FROM prescriptions pr
        JOIN patients p ON p.id = pr.patient_id
        JOIN users u ON u.id = pr.doctor_id
        LEFT JOIN consultations c ON c.id = pr.consultation_id
      `;
      const params = [];
      if (patientId) {
        sql += ' WHERE pr.patient_id = ?';
        params.push(Number(patientId));
      }
      sql += ' ORDER BY pr.id DESC';
      const prescriptions = await db.all(sql, ...params);
      return sendJson(res, 200, { prescriptions });
    }

    // 9. PATIENT PORTAL ROUTES
    if (pathname === '/api/patient/overview' && method === 'GET') {
      let patient = await db.get('SELECT * FROM patients WHERE user_id = ?', user.id);
      if (!patient) return forbidden(res);
      if (!patient) return sendJson(res, 404, { error: 'Patient profile not found' });

      const [appointments, reports, prescriptions, invoices, consultations, chatMessages] = await Promise.all([
        db.all(
          `SELECT a.*, u.full_name AS doctor_name, u.subtitle AS doctor_specialty
           FROM appointments a
           JOIN users u ON u.id = a.doctor_id
           WHERE a.patient_id = ? ORDER BY a.id DESC`,
          patient.id
        ),
        db.all(
          `SELECT r.*, EXISTS(SELECT 1 FROM report_files f WHERE f.report_id=r.id) AS has_file, u.full_name AS doctor_name
           FROM medical_reports r
           LEFT JOIN users u ON u.id = r.doctor_id
           WHERE r.patient_id = ? ORDER BY r.id DESC`,
          patient.id
        ),
        db.all(
          `SELECT pr.*, u.full_name AS doctor_name, u.license_no,
                  c.complaints, c.vitals_json, c.ai_predictions_json, c.clinical_notes,
                  c.final_diagnosis_code, c.final_diagnosis_name
           FROM prescriptions pr
           JOIN users u ON u.id = pr.doctor_id
           LEFT JOIN consultations c ON c.id = pr.consultation_id
           WHERE pr.patient_id = ? ORDER BY pr.id DESC`,
          patient.id
        ),
        db.all('SELECT * FROM invoices WHERE patient_id = ? ORDER BY id DESC', patient.id),
        db.all(
          `SELECT c.*, u.full_name AS doctor_name
           FROM consultations c
           JOIN users u ON u.id = c.doctor_id
           WHERE c.patient_id = ? ORDER BY c.id DESC`,
          patient.id
        ),
        db.all('SELECT * FROM chat_messages WHERE patient_id = ? ORDER BY id ASC', patient.id),
      ]);

      const upcoming = appointments.filter(a=>a.status==='Scheduled' && slot(a)>=new Date().toISOString().slice(0,16)).sort((a,b)=>slot(a).localeCompare(slot(b)));
      const pendingPayments = invoices
        .filter((i) => i.status === 'Pending')
        .reduce((sum, i) => sum + Number(i.amount), 0);

      return sendJson(res, 200, {
        patient, preferences:sanitizeUser(user).preferences,
        kpis: {
          upcomingAppointments: upcoming.length, nextAppointment: upcoming[0] || null,
          recentReports: reports.length,
          activePrescriptions: prescriptions.filter((p) => p.status === 'Active').length,
          pendingPayments,
        },
        appointments,
        reports,
        prescriptions,
        invoices,
        consultations,
        chatMessages,
      });
    }

    if (pathname === '/api/patient/profile' && method === 'PATCH') {
      const body = await parseBody(req);
      const patient = await db.get('SELECT * FROM patients WHERE user_id = ?', user.id);
      if (!patient) return sendJson(res, 404, { error: 'Patient profile not found' });
      if (body.email && !/^\S+@\S+\.\S+$/.test(body.email)) return invalid(res,'Enter a valid email.');
      await db.run(
        `UPDATE patients SET phone = ?, email = ?, emergency_contact = ?, allergies = ? WHERE id = ?`,
        body.phone ?? patient.phone,
        body.email ?? patient.email,
        body.emergency_contact ?? patient.emergency_contact,
        body.allergies ?? patient.allergies,
        patient.id
      );
      const updated = await db.get('SELECT * FROM patients WHERE id = ?', patient.id);
      return sendJson(res, 200, { patient: updated });
    }

    if (pathname === '/api/patient/ai-chat' && method === 'POST') {
      const body = await parseBody(req);
      const message = (body.message || '').trim();
      if (!message) return sendJson(res, 400, { error: 'Message is required' });

      let patient = await db.get('SELECT * FROM patients WHERE user_id = ?', user.id);
      if (!patient) return forbidden(res);

      const [reports, prescriptions, appointments, invoices] = await Promise.all([
        db.all('SELECT * FROM medical_reports WHERE patient_id = ? ORDER BY id DESC', patient.id),
        db.all('SELECT * FROM prescriptions WHERE patient_id = ? ORDER BY id DESC', patient.id),
        db.all(
          `SELECT a.*, u.full_name AS doctor_name FROM appointments a JOIN users u ON u.id = a.doctor_id WHERE a.patient_id = ? ORDER BY a.id DESC`,
          patient.id
        ),
        db.all('SELECT * FROM invoices WHERE patient_id = ? ORDER BY id DESC', patient.id),
      ]);

      await db.run('INSERT INTO chat_messages (patient_id, sender, message) VALUES (?, ?, ?)', patient.id, 'patient', message);
      const reply = answerPatientQuestion(message, { patient, reports, prescriptions, appointments, invoices });
      await db.run('INSERT INTO chat_messages (patient_id, sender, message) VALUES (?, ?, ?)', patient.id, 'assistant', reply);

      const chatMessages = await db.all('SELECT * FROM chat_messages WHERE patient_id = ? ORDER BY id ASC', patient.id);
      return sendJson(res, 200, { reply, chatMessages });
    }

    // 10. BILLING, NOTIFICATIONS, SEARCH & SETTINGS
    if (pathname === '/api/billing' && method === 'GET') {
      const patientId = urlObj.searchParams.get('patientId');
      let sql = `
        SELECT i.*, p.full_name AS patient_name, p.mrn
        FROM invoices i
        JOIN patients p ON p.id = i.patient_id
      `;
      const params = [];
      if (patientId) {
        sql += ' WHERE i.patient_id = ?';
        params.push(Number(patientId));
      }
      sql += ' ORDER BY i.id DESC';
      const invoices = await db.all(sql, ...params);
      return sendJson(res, 200, { invoices });
    }

    if (pathname === '/api/billing' && method === 'POST') {
      const body = await parseBody(req);
      if (!body.patient_id) {
        return sendJson(res, 400, { error: 'patient_id is required' });
      }
      if (!await patientExists(body.patient_id)) return invalid(res,'Patient not found.');
      if ([body.tax_amount ?? 0,body.discount_amount ?? 0,body.amount ?? 0].some(v=>!Number.isFinite(Number(v)) || v<0) ||
          body.line_items?.some(li=>!li || !Number.isInteger(Number(li.qty ?? 1)) || Number(li.qty ?? 1)<1 || !Number.isFinite(Number(li.unit_price)) || li.unit_price<0))
        return invalid(res,'Check quantities and invoice amounts.');
      const lineItems = Array.isArray(body.line_items) && body.line_items.length > 0
        ? body.line_items.map((li) => {
            const qty = Math.max(1, Number(li.qty || 1));
            const unitPrice = Math.max(0, Number(li.unit_price || 0));
            return {
              category: li.category || 'Clinical Service',
              item: (li.item || 'Hospital Service').trim(),
              qty,
              unit_price: unitPrice,
              total: Number((qty * unitPrice).toFixed(2)),
            };
          })
        : [
            {
              category: 'Clinical Service',
              item: (body.description || 'Hospital Consultation').trim(),
              qty: 1,
              unit_price: Number(body.amount || 0),
              total: Number(body.amount || 0),
            },
          ];

      const subtotal = Number(lineItems.reduce((s, li) => s + li.total, 0).toFixed(2));
      const taxAmount = body.tax_amount !== undefined ? Number(body.tax_amount) : Number((subtotal * 0.05).toFixed(2));
      const discountAmount = Number(body.discount_amount || 0);
      const totalAmount = Math.max(0, Number((subtotal + taxAmount - discountAmount).toFixed(2)));
      const description =
        (body.description || '').trim() ||
        lineItems.map((li) => li.item).slice(0, 3).join(' + ');

      if (totalAmount <= 0) {
        return sendJson(res, 400, { error: 'Invoice total must be greater than $0' });
      }

      const code = `#INV-${today().slice(0,4)}-${require('node:crypto').randomUUID().slice(0,8).toUpperCase()}`;
      const ins = await db.insert(
        `INSERT INTO invoices (invoice_code, patient_id, doctor_name, department, description, line_items_json, subtotal, tax_amount, discount_amount, amount, due_date, insurance_provider, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)`,
        code,
        Number(body.patient_id),
        body.doctor_name || 'Dr. Elena Vance',
        body.department || 'Internal Medicine',
        description,
        JSON.stringify(lineItems),
        subtotal,
        taxAmount,
        discountAmount,
        totalAmount,
        body.due_date || new Date(Date.now()+14*86400000).toISOString().slice(0,10),
        body.insurance_provider || 'Self-Pay',
        body.notes || ''
      );
      const created = await db.get(
        'SELECT i.*, p.full_name AS patient_name, p.mrn FROM invoices i JOIN patients p ON p.id = i.patient_id WHERE i.id = ?',
        ins.lastInsertRowid
      );
      return sendJson(res, 201, { invoice: created });
    }

    const payMatch = pathname.match(/^\/api\/billing\/(\d+)\/pay$/);
    if (payMatch && method === 'POST') {
      const id = Number(payMatch[1]);
      const inv = await db.get('SELECT * FROM invoices WHERE id = ?', id);
      if (!inv) return sendJson(res, 404, { error: 'Invoice not found' });
      if (own && Number(own.id)!==Number(inv.patient_id)) return forbidden(res);
      if (inv.status==='Paid') return sendJson(res,409,{error:'Already paid.'});
      const paidAt = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      await db.run("UPDATE invoices SET status = 'Paid', paid_at = ? WHERE id = ?", paidAt, id);
      return sendJson(res, 200, { ok: true, id, status: 'Paid', paid_at: paidAt });
    }

    if (pathname === '/api/notifications' && method === 'GET') {
      const notifications = await db.all(`SELECT n.id,n.title,n.message,n.created_at,
        CASE WHEN nr.user_id IS NULL THEN n.is_read ELSE 1 END AS is_read
        FROM notifications n LEFT JOIN notification_targets t ON t.notification_id=n.id
        LEFT JOIN notification_reads nr ON nr.notification_id=n.id AND nr.user_id=?
        WHERE n.user_role=? AND (t.user_id=? OR (t.user_id IS NULL AND n.user_role='admin')) ORDER BY n.id DESC`,
        user.id,user.role,user.id);
      return sendJson(res,200,{notifications:notifications.slice(0,15),unreadCount:notifications.filter(n=>!Number(n.is_read)).length});
    }

    if (pathname === '/api/notifications/read-all' && method === 'POST') {
      await db.run(`INSERT INTO notification_reads (notification_id,user_id)
        SELECT n.id,? FROM notifications n LEFT JOIN notification_targets t ON t.notification_id=n.id
        WHERE n.user_role=? AND (t.user_id=? OR (t.user_id IS NULL AND n.user_role='admin')) ON CONFLICT DO NOTHING`,user.id,user.role,user.id);
      return sendJson(res,200,{ok:true});
    }

    if (pathname === '/api/search' && method === 'GET') {
      const q = (urlObj.searchParams.get('q') || '').trim().toLowerCase();
      if (!q) return sendJson(res, 200, { results: [] });

      const [rawPatients, rawDoctors, rawBeds, rawInvoices] = await Promise.all([
        db.all('SELECT id, mrn, full_name, ward_bed, status FROM patients'),
        db.all("SELECT id, full_name, subtitle, department FROM users WHERE role = 'doctor'"),
        db.all('SELECT id, bed_code, ward, status, patient_name FROM beds'),
        db.all('SELECT id, invoice_code, description, amount, status FROM invoices'),
      ]);

      const patients = rawPatients
        .filter((p) => p.full_name.toLowerCase().includes(q) || p.mrn.toLowerCase().includes(q) || (p.ward_bed || '').toLowerCase().includes(q))
        .slice(0, 5)
        .map((p) => ({ type: 'Patient', title: p.full_name, subtitle: `${p.mrn} · ${p.ward_bed} (${p.status})`, id: p.id }));

      const doctors = user.role==='doctor' ? [] : rawDoctors
        .filter((d) => d.full_name.toLowerCase().includes(q) || (d.subtitle || '').toLowerCase().includes(q))
        .slice(0, 4)
        .map((d) => ({ type: 'Doctor', title: d.full_name, subtitle: d.subtitle, id: d.id }));

      const beds = rawBeds
        .filter((b) => b.bed_code.toLowerCase().includes(q) || b.ward.toLowerCase().includes(q) || (b.patient_name || '').toLowerCase().includes(q))
        .slice(0, 4)
        .map((b) => ({ type: 'Bed', title: `${b.bed_code} (${b.ward})`, subtitle: `${b.status}${b.patient_name ? ' · ' + b.patient_name : ''}`, id: b.id }));

      const invoices = user.role==='doctor' ? [] : rawInvoices
        .filter((i) => i.invoice_code.toLowerCase().includes(q) || i.description.toLowerCase().includes(q))
        .slice(0, 4)
        .map((i) => ({ type: 'Invoice', title: `${i.invoice_code} ($${i.amount})`, subtitle: `${i.description} · ${i.status}`, id: i.id }));

      const clinical=[];
      if (user.role==='doctor') {
        const pattern='%'+q+'%';
        const records=await db.all(`SELECT patient_id AS id, title FROM medical_reports WHERE LOWER(title) LIKE ? OR LOWER(file_name) LIKE ?
          UNION SELECT patient_id AS id, complaints AS title FROM consultations WHERE LOWER(complaints) LIKE ? LIMIT 8`,pattern,pattern,pattern);
        for (const record of records) {
          const patient=rawPatients.find(p=>Number(p.id)===Number(record.id));
          if (patient) clinical.push({type:'Patient',title:patient.full_name,subtitle:record.title,id:record.id});
        }
      }
      return sendJson(res, 200, { results: [...patients, ...clinical,...doctors, ...beds, ...invoices] });
    }

    if (pathname === '/api/settings' && method === 'GET') {
      const rows = await db.all('SELECT key, value FROM hospital_settings');
      const hospital = {};
      for (const r of rows) hospital[r.key] = r.value;
      return sendJson(res, 200, { user: sanitizeUser(user), hospital });
    }

    if (pathname === '/api/settings' && method === 'PATCH') {
      const body = await parseBody(req);
      const threshold = body.hospital?.icuAlertThreshold;
      if (threshold!=null && (!Number.isFinite(Number(threshold)) || Number(threshold)<=0 || Number(threshold)>100)) return invalid(res,'ICU threshold must be between 1 and 100.');
      if (body.hospital && user.role!=='admin') return forbidden(res);
      if (body.full_name || body.phone !== undefined || body.preferences) {
        const nextPrefs = body.preferences ? JSON.stringify({...sanitizeUser(user).preferences,...body.preferences}) : user.preferences_json;
        await db.run(
          'UPDATE users SET full_name = ?, phone = ?, preferences_json = ? WHERE id = ?',
          body.full_name ?? user.full_name,
          body.phone ?? user.phone,
          nextPrefs,
          user.id
        );
      }
      if (body.hospital && user.role === 'admin') {
        const upsertSql = 'INSERT INTO hospital_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value';
        for (const [k, v] of Object.entries(body.hospital)) {
          await db.run(upsertSql, k, String(v));
        }
      }
      if (threshold!=null) await syncIcuAlert();
      const updatedUser = await db.get('SELECT * FROM users WHERE id = ?', user.id);
      return sendJson(res, 200, { ok: true, user: sanitizeUser(updatedUser) });
    }

    // KAGGLE, ICD-10 & ML API ROUTES
    if (pathname === '/api/icd10/search' && method === 'GET') {
      const q = urlObj.searchParams.get('q') || '';
      return sendJson(res, 200, { results: searchIcd10(q, 20) });
    }

    if (pathname === '/api/ml/metrics' && method === 'GET') {
      return sendJson(res, 200, { metrics: getMlMetrics() });
    }

    if (pathname === '/api/kaggle/status' && method === 'GET') {
      const status = await checkKaggleConnection();
      return sendJson(res, 200, status);
    }

    if (pathname === '/api/kaggle/datasets' && method === 'GET') {
      const q = urlObj.searchParams.get('q') || 'hospital healthcare';
      const datasets = await searchMedicalDatasets(q);
      return sendJson(res, 200, { query: q, datasets });
    }

    if (pathname === '/api/kaggle/references' && method === 'GET') {
      const q = (urlObj.searchParams.get('q') || '').trim();
      const qLow = q.toLowerCase();
      const kbRows = await db.all('SELECT disease, symptoms_json, description, precautions_json FROM kaggle_disease_kb ORDER BY id');
      const tokens = qLow.split(/[^a-z0-9]+/).filter((t) => t.length > 2);
      const diseaseRefs = kbRows
        .filter((r) => {
          if (!qLow) return true;
          const hay = `${r.disease} ${r.symptoms_json} ${r.description}`.toLowerCase();
          return hay.includes(qLow) || tokens.some((t) => hay.includes(t));
        })
        .slice(0, 6)
        .map((r) => {
          let syms = [];
          let precs = [];
          try { syms = JSON.parse(r.symptoms_json || '[]'); } catch { syms = []; }
          try { precs = JSON.parse(r.precautions_json || '[]'); } catch { precs = []; }
          return {
            title: r.disease,
            subtitle: `Kaggle Disease KB · Symptoms: ${syms.slice(0, 5).join(', ')}`,
            description: r.description || '',
            precautions: precs,
            ref: 'noorsaeed/medicine-recommendation-system-dataset',
            url: 'https://www.kaggle.com/datasets/noorsaeed/medicine-recommendation-system-dataset',
            source: 'Kaggle Disease KB',
          };
        });
      const curated = getCuratedKaggleDatasets(q).map((d) => ({
        title: d.title,
        subtitle: d.subtitle,
        ref: d.ref,
        url: d.url,
        source: 'Ingested Kaggle Dataset',
      }));
      return sendJson(res, 200, { query: q, references: [...diseaseRefs, ...curated] });
    }

    return sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
  } catch (err) {
    if (err.message==='Invalid JSON body' || err instanceof TypeError) return invalid(res,'Invalid input.');
    if (err.message==='Payload too large') return sendJson(res,413,{error:err.message});
    if (err.code==='23505' || /UNIQUE constraint/.test(err.message)) return sendJson(res,409,{error:'Duplicate record.'});
    if (pathname==='/api/kaggle/datasets') return sendJson(res,503,{error:'Kaggle unavailable. Check the server configuration.'});
    console.error('API Error:', err);
    return sendJson(res, 500, { error: 'Internal server error' });
  }
}

module.exports = { handleApiRequest };

