const { db } = require('./db');

function permitted(role, path, method) {
  if (path.startsWith('/api/patient/')) return role === 'patient';
  if (role === 'admin') return true;
  if (path.startsWith('/api/notifications') || path === '/api/settings' || path === '/api/auth/logout') return true;
  if (path === '/api/doctors' && method === 'GET') return true;
  if (path.startsWith('/api/appointments')) return true;
  if (role === 'patient' && method === 'GET' && /^\/api\/reports\/\d+\/file$/.test(path)) return true;
  if (role === 'patient') return method === 'POST' && /^\/api\/billing\/\d+\/pay$/.test(path);
  return role === 'doctor' && !/^\/api\/(admin|billing|doctors)\b/.test(path);
}

function clock(value) {
  const m = /^(\d{1,2}):([0-5]\d)(?:\s*(AM|PM))?$/i.exec(String(value).trim());
  if (!m) return null;
  let h = Number(m[1]);
  if (m[3]) {
    if (!h || h > 12) return null;
    h = h % 12 + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  }
  return h < 24 ? String(h).padStart(2,'0') + ':' + m[2] : null;
}
function slot(a) {
  return a.scheduled_date + 'T' + clock(a.scheduled_time);
}
function today() { return new Date().toISOString().slice(0,10); }

async function departments() {
  return db.all(`SELECT u.department, COUNT(DISTINCT p.id) AS patients,
    COALESCE(SUM(CASE WHEN i.status='Paid' THEN i.amount ELSE 0 END),0) AS revenue
    FROM users u LEFT JOIN patients p ON p.attending_doctor_id=u.id
    LEFT JOIN invoices i ON p.id=i.patient_id WHERE u.role='doctor'
    GROUP BY u.department ORDER BY u.department`);
}
async function payerMix() {
  const rows = await db.all(`SELECT COALESCE(NULLIF(insurance_provider,''),'Unspecified') AS payer,
    COUNT(*) AS claims, SUM(amount) AS revenue FROM invoices GROUP BY COALESCE(NULLIF(insurance_provider,''),'Unspecified')`);
  const total = rows.reduce((sum,row) => sum + Number(row.revenue),0);
  return rows.map(row => ({...row,share:total ? (100*row.revenue/total).toFixed(1)+'%' : '—'}));
}
module.exports = {permitted,clock,slot,today,departments,payerMix};
