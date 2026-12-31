const fs = require('node:fs');
const path = require('node:path');

const ICD10_CSV = path.join(__dirname, '..', 'data', 'kaggle', 'icd10_who', 'icd10_2019_en_codes.csv');
let icdCache = null;

function parseCsvLine(line) {
  const res = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
    } else if (ch === ',' && !inQ) {
      res.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  res.push(cur.trim());
  return res;
}

const CORE_ICD10_CODES = [
  { code: 'G20', kind: 'category', title: 'Parkinson disease' },
  { code: 'F02.3', kind: 'category', title: 'Dementia in Parkinson disease' },
  { code: 'G21.1', kind: 'category', title: 'Other drug-induced secondary parkinsonism' },
  { code: 'G21.4', kind: 'category', title: 'Vascular parkinsonism' },
  { code: 'G21.9', kind: 'category', title: 'Secondary parkinsonism, unspecified' },
  { code: 'G25.0', kind: 'category', title: 'Essential tremor' },
  { code: 'G43.9', kind: 'category', title: 'Migraine, unspecified' },
  { code: 'J20.9', kind: 'category', title: 'Acute bronchitis, unspecified' },
  { code: 'J18.9', kind: 'category', title: 'Pneumonia, unspecified' },
  { code: 'I21.4', kind: 'category', title: 'Non-ST elevation (NSTEMI) myocardial infarction' },
  { code: 'I10', kind: 'category', title: 'Essential (primary) hypertension' },
  { code: 'E11.9', kind: 'category', title: 'Type 2 diabetes mellitus without complications' },
  { code: 'E03.9', kind: 'category', title: 'Hypothyroidism, unspecified' },
  { code: 'D50.9', kind: 'category', title: 'Iron deficiency anemia, unspecified' },
  { code: 'N39.0', kind: 'category', title: 'Urinary tract infection, site not specified' },
  { code: 'I82.40', kind: 'category', title: 'Acute embolism and thrombosis of unspecified deep veins of lower extremity' },
  { code: 'A49.9', kind: 'category', title: 'Bacterial infection, unspecified' },
  { code: 'B19.9', kind: 'category', title: 'Unspecified viral hepatitis without hepatic coma' },
];

function loadIcd10Codes() {
  if (icdCache) return icdCache;
  if (!fs.existsSync(ICD10_CSV)) {
    icdCache = CORE_ICD10_CODES;
    return icdCache;
  }
  const lines = fs.readFileSync(ICD10_CSV, 'utf8').split(/\r?\n/);
  const list = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cols = parseCsvLine(lines[i]);
    const code = cols[0] || '';
    const kind = cols[1] || '';
    const title = cols[2] || '';
    if (code && title && (kind === 'category' || kind === 'subcategory' || code.includes('.'))) {
      list.push({ code, kind, title });
    }
  }
  icdCache = list;
  return icdCache;
}

function searchIcd10(query = '', limit = 20) {
  const q = query.trim().toLowerCase();
  const all = loadIcd10Codes();
  if (!q) return all.slice(0, limit);

  const matches = [];
  for (const item of all) {
    const cLow = item.code.toLowerCase();
    const tLow = item.title.toLowerCase();
    if (cLow.includes(q) || tLow.includes(q)) {
      let score = 0;
      if (cLow === q || tLow === q) score += 100;
      if (tLow.startsWith(q)) score += 40;
      if (item.code.includes('.')) score += 15; // Prefer specific subcategories over broad chapters
      if (!tLow.includes('unspecified')) score += 10; // Prefer specific titles when supported
      matches.push({ ...item, score });
    }
  }
  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, limit).map(({ score, ...rest }) => rest);
}

module.exports = { searchIcd10, loadIcd10Codes };

