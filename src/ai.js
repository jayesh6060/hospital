const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { db } = require('./db');

const PREDICT_SCRIPT = path.join(__dirname, 'ml', 'predict.py');
const METRICS_FILE = path.join(__dirname, '..', 'data', 'ml', 'model_metrics.json');
const KB_FILE = path.join(__dirname, '..', 'data', 'ml', 'prescription_kb.json');
let kbCache = null;

function getPrescriptionKb() {
  if (kbCache) return kbCache;
  try {
    if (fs.existsSync(KB_FILE)) {
      kbCache = JSON.parse(fs.readFileSync(KB_FILE, 'utf8'));
      return kbCache;
    }
  } catch {
    // ignore
  }
  return {};
}

function recommendMedicationsForDiagnosis(diagnosis = '', allergies = 'None known') {
  const dx = (diagnosis || '').trim();
  const low = dx.toLowerCase();
  const allergyLow = (allergies || '').toLowerCase();
  const penAllergic = allergyLow.includes('penicillin') || allergyLow.includes('amoxicillin');
  const sulfaAllergic = allergyLow.includes('sulfa');

  let meds = [];
  const warnings = [];

  if (low.includes('myocardial infarction') || low.includes('nstemi') || low.includes('stemi') || low.includes('acute coronary') || low.includes('heart attack')) {
    meds = [
      { name: 'Aspirin 325 mg Chewable Tablet', instructions: 'Chew 1 tablet STAT, then 81 mg daily', duration: 'Ongoing · Cardiology' },
      { name: 'Nitroglycerin 0.4 mg Sublingual', instructions: '1 tablet SL every 5 mins PRN chest pain (max 3)', duration: 'PRN · Emergency' },
      { name: 'Clopidogrel 75 mg Tablet', instructions: 'Take 1 tablet orally once daily (antiplatelet)', duration: '30 Days · Qty: 30' },
      { name: 'Atorvastatin 80 mg Tablet', instructions: 'Take 1 tablet orally once nightly', duration: '30 Days · Qty: 30' },
    ];
  } else if (low.includes('bacterial bronchitis') || low.includes('acute bronchitis') || low.includes('pneumonia')) {
    meds = [
      { name: penAllergic ? 'Azithromycin 500 mg Tablet' : 'Amoxicillin-Clavulanate 875/125 mg', instructions: penAllergic ? '1 tablet orally once daily · After meals' : '1 tablet orally every 12 hours with food', duration: '5 Days' },
      { name: 'Dextromethorphan 15 mg Syrup', instructions: '10 mL orally every 8 hours PRN cough', duration: '7 Days · 1 Bottle' },
      { name: 'Acetaminophen 500 mg Tablet', instructions: '1 tablet every 6 hours PRN fever > 100.4 °F', duration: '5 Days · PRN' },
    ];
    if (penAllergic) warnings.push('Penicillin allergy documented: selected Azithromycin (macrolide)');
  } else if (low.includes('urinary tract') || low.includes('cystitis') || low.includes('pyelonephritis')) {
    meds = [
      { name: sulfaAllergic ? 'Nitrofurantoin 100 mg Capsule' : 'Ciprofloxacin 500 mg Tablet', instructions: sulfaAllergic ? '1 capsule orally twice daily with food' : '1 tablet orally every 12 hours', duration: '5–7 Days' },
      { name: 'Phenazopyridine 200 mg Tablet', instructions: '1 tablet orally 3 times daily after meals for dysuria', duration: '2 Days · Qty: 6' },
    ];
  } else if (low.includes('diabetes')) {
    meds = [
      { name: 'Metformin 500 mg ER Tablet', instructions: '1 tablet orally once daily with evening meal', duration: '30 Days · Qty: 30' },
      { name: 'Blood Glucose Test Strips + Glucometer', instructions: 'Check fasting & 2-hr post-prandial glucose daily', duration: '30 Days' },
    ];
  } else if (low.includes('hypothyroid')) {
    meds = [
      { name: 'Levothyroxine 50 mcg Tablet', instructions: '1 tablet orally once daily on an empty stomach (30–60 mins before breakfast)', duration: '30 Days · Qty: 30' },
      { name: 'Repeat TSH & Free T4 Panel', instructions: 'Recheck thyroid function in 6–8 weeks for dose titration', duration: '6 Weeks' },
    ];
  } else if (low.includes('anemia')) {
    meds = [
      { name: 'Ferrous Sulfate 325 mg Tablet', instructions: '1 tablet orally once daily with Vitamin C (avoid taking with tea/milk)', duration: '30 Days · Qty: 30' },
      { name: 'Vitamin C (Ascorbic Acid) 500 mg', instructions: '1 tablet with iron supplement to enhance absorption', duration: '30 Days' },
    ];
  } else if (low.includes('deep vein thrombosis') || low.includes('dvt')) {
    meds = [
      { name: 'Apixaban 10 mg Tablet', instructions: '10 mg orally twice daily for 7 days, then 5 mg twice daily', duration: '30 Days' },
      { name: 'Graduated Compression Stockings', instructions: 'Wear during daytime hours to reduce edema', duration: 'Ongoing' },
    ];
  } else if (low.includes('parkinson')) {
    meds = [
      { name: 'Carbidopa-Levodopa 25/100 mg Tablet', instructions: 'Take 1 tablet orally 3 times daily · Titrate per neurology', duration: '30 Days · Qty: 90' },
      { name: 'Pramipexole 0.125 mg Tablet', instructions: 'Take 1 tablet orally 3 times daily · Dopamine agonist option', duration: '30 Days · Qty: 90' },
      { name: 'Rasagiline 1 mg Tablet', instructions: 'Take 1 tablet orally once daily · MAO-B inhibitor', duration: '30 Days · Qty: 30' },
      { name: 'Physical & Gait Therapy Referral', instructions: 'Balance, bradykinesia & fall-prevention rehabilitation', duration: 'Ongoing · Rehab' },
    ];
  } else if (low.includes('hypertension')) {
    meds = [
      { name: 'Lisinopril 10 mg Tablet', instructions: '1 tablet orally once daily in the morning', duration: '30 Days · Qty: 30' },
      { name: 'Amlodipine 5 mg Tablet', instructions: '1 tablet orally once daily if BP > 140/90', duration: '30 Days · Qty: 30' },
    ];
  } else if (dx) {
    const kb = getPrescriptionKb();
    let entry = kb[dx];
    if (!entry) {
      for (const [k, v] of Object.entries(kb)) {
        const kLow = k.toLowerCase();
        if (kLow === low || low.includes(kLow) || kLow.includes(low)) {
          entry = v;
          break;
        }
      }
    }
    if (entry && Array.isArray(entry.medications) && entry.medications.length > 0) {
      for (const rawName of entry.medications.slice(0, 4)) {
        const mLow = rawName.toLowerCase();
        if (penAllergic && (mLow.includes('penicillin') || mLow.includes('amoxicillin') || mLow.includes('ampicillin'))) {
          warnings.push(`Excluded ${rawName} due to Penicillin allergy`);
          meds.push({ name: 'Azithromycin 500 mg Tablet (Penicillin-safe)', instructions: 'Take as directed by attending physician', duration: '5 Days' });
        } else if (sulfaAllergic && (mLow.includes('sulfa') || mLow.includes('sulfamethoxazole'))) {
          warnings.push(`Excluded ${rawName} due to Sulfa allergy`);
        } else {
          meds.push({ name: rawName, instructions: 'Take as directed by attending physician · Follow clinical dosing', duration: '5–7 Days' });
        }
      }
    }
  }

  return { medications: meds, allergyWarnings: warnings };
}

function getMlMetrics() {
  try {
    if (fs.existsSync(METRICS_FILE)) {
      return JSON.parse(fs.readFileSync(METRICS_FILE, 'utf8'));
    }
  } catch {
    // ignore
  }
  return null;
}

function runPythonMlPredict(complaints, vitals = {}, patient = {}) {
  try {
    const payload = JSON.stringify({
      complaints: complaints || '',
      vitals,
      allergies: patient.allergies || 'None known',
      age: patient.age || 40,
      gender: patient.gender || 'Female',
    });
    const out = execFileSync('python', [PREDICT_SCRIPT], {
      input: payload,
      encoding: 'utf8',
      timeout: 30000,
    });
    return JSON.parse(out);
  } catch (err) {
    console.error('ML predict fallback:', err.message);
    return null;
  }
}

async function scoreKaggleDiseases(text) {
  let diseases = [];
  let weights = [];
  try {
    diseases = await db.all('SELECT * FROM kaggle_disease_kb');
    weights = await db.all('SELECT * FROM kaggle_symptom_weights');
  } catch {
    return [];
  }
  if (!diseases.length) return [];

  const weightMap = new Map();
  for (const w of weights) {
    weightMap.set(w.symptom.toLowerCase(), Number(w.weight || 1));
  }

  const normalized = text.toLowerCase().replace(/[_-]/g, ' ');
  const tokens = normalized.split(/[^a-z0-9]+/).filter((t) => t.length > 2);

  const scored = [];
  for (const d of diseases) {
    let syms = [];
    try { syms = JSON.parse(d.symptoms_json || '[]'); } catch { syms = []; }
    let score = 0;
    const matched = [];
    for (const s of syms) {
      const sClean = s.toLowerCase();
      if (normalized.includes(sClean)) {
        const w = weightMap.get(sClean) || 2;
        score += w * 3;
        matched.push(sClean);
      } else {
        const sWords = sClean.split(/\s+/).filter((w) => w.length > 3);
        const overlap = sWords.filter((w) => tokens.includes(w));
        if (overlap.length > 0) {
          score += overlap.length * 1.5;
          matched.push(sClean);
        }
      }
    }
    if (score > 0) {
      let precs = [];
      try { precs = JSON.parse(d.precautions_json || '[]'); } catch { precs = []; }
      scored.push({
        disease: d.disease,
        score,
        matched: Array.from(new Set(matched)).slice(0, 4),
        description: d.description,
        precautions: precs,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 3);
}

function predictPreliminaryDiagnosis(complaints = '', vitals = {}, patient = {}) {
  const text = (complaints || '').toLowerCase();
  const predictions = [];
  let recommendedMedications = [];
  let allergyWarnings = [];
  let modelUsed = 'Clinical Rules';

  const mlResult = runPythonMlPredict(complaints, vitals, patient);
  let recommendedTests = [];
  let requiresEvaluation = false;
  let evaluationReason = '';

  if (mlResult) {
    requiresEvaluation = Boolean(mlResult.requiresEvaluation);
    evaluationReason = mlResult.evaluationReason || '';
    predictions.push(...(mlResult.predictions || []).map((p) => {
      if (!p.icd10 && String(p.condition || '').toLowerCase().includes('parkinson')) {
        return { ...p, icd10: 'G20' };
      }
      return p;
    }));
    recommendedMedications = mlResult.recommendedMedications || [];
    recommendedTests = mlResult.recommendedTests || [];
    allergyWarnings = mlResult.allergyWarnings || [];
    modelUsed = mlResult.modelUsed || 'RandomForestClassifier';
  } else if (
    text.includes('parkinson') ||
    text.includes('tremor') ||
    text.includes('pill-rolling') ||
    text.includes('pill rolling') ||
    text.includes('bradykinesia') ||
    text.includes('rigidity') ||
    text.includes('cogwheel') ||
    text.includes('shuffling') ||
    text.includes('postural instability') ||
    text.includes('micrographia') ||
    text.includes('masked face') ||
    text.includes('masked facies') ||
    text.includes('slowness of movement') ||
    text.includes('hypokinesia')
  ) {
    predictions.push(
      {
        condition: "Parkinson's Disease",
        icd10: 'G20',
        confidence: 79,
        rationale: 'Cardinal motor features (resting tremor, bradykinesia, rigidity, or shuffling gait) align with idiopathic Parkinson disease.',
      },
      {
        condition: 'Essential Tremor',
        icd10: 'G25.0',
        confidence: 14,
        rationale: 'Differentiate symmetric action/postural tremor from asymmetric resting tremor without bradykinesia.',
      },
      {
        condition: 'Drug-Induced / Secondary Parkinsonism',
        icd10: 'G21.1',
        confidence: 7,
        rationale: 'Review dopamine-receptor blocking medications, vascular risk factors, and metabolic mimics.',
      }
    );
    recommendedTests = [
      { name: 'Neurology Movement Disorder Exam (MDS-UPDRS)', detail: 'Priority: Routine · Motor, rigidity & gait staging', selected: true },
      { name: 'Brain MRI (Non-Contrast)', detail: 'Radiology · Rule out vascular or structural parkinsonism', selected: true },
      { name: 'Comprehensive Metabolic Panel (CMP) & TSH', detail: 'Lab · Rule out metabolic, hepatic & thyroid mimics', selected: true },
      { name: 'DaTscan (Ioflupane I-123 SPECT)', detail: 'Nuclear Medicine · Optional if clinically equivocal', selected: false },
    ];
    const rx = recommendMedicationsForDiagnosis("Parkinson's Disease", patient.allergies || 'None known');
    recommendedMedications = rx.medications;
    allergyWarnings = rx.allergyWarnings;
  } else if (text.includes('cough') || text.includes('fever') || text.includes('chest') || text.includes('bronch')) {
    predictions.push(
      {
        condition: 'Acute Bronchitis',
        confidence: 78,
        rationale: `Matches ${vitals.temp ? `temp ${vitals.temp}` : 'low-grade fever'}, persistent cough, and ${vitals.spo2 ? `preserved SpO2 (${vitals.spo2})` : 'stable oxygenation'}.`,
      },
      {
        condition: 'Community Pneumonia',
        confidence: 16,
        rationale: 'Recommend chest X-ray and CBC/CRP to rule out lower lobe infiltrate.',
      },
      {
        condition: 'Seasonal Viral URI',
        confidence: 6,
        rationale: 'Lower likelihood given persistent lower respiratory symptoms.',
      }
    );
  } else if (text.includes('chest pain') || text.includes('palpitation') || text.includes('pressure') || text.includes('shortness of breath')) {
    predictions.push(
      {
        condition: 'Acute Coronary Syndrome (Rule Out)',
        confidence: 52,
        rationale: 'Requires immediate ECG and serial Troponin-I given exertional chest symptoms.',
      },
      {
        condition: 'Hypertensive Urgency',
        confidence: 31,
        rationale: `Evaluate blood pressure (${vitals.bp || 'elevated'}) and end-organ markers.`,
      },
      {
        condition: 'Gastroesophageal Reflux (GERD)',
        confidence: 17,
        rationale: 'Consider if cardiac markers and ECG return normal.',
      }
    );
  } else if (text.includes('headache') || text.includes('migraine') || text.includes('dizzy') || text.includes('nausea')) {
    predictions.push(
      {
        condition: 'Acute Migraine / Tension Headache',
        confidence: 68,
        rationale: 'Consistent with photophobia/headache pattern without focal neurological deficit.',
      },
      {
        condition: 'Hypertensive Cephalalgia',
        confidence: 22,
        rationale: `Monitor BP (${vitals.bp || 'check reading'}) and fundoscopic exam.`,
      },
      {
        condition: 'Vestibular / Viral Syndrome',
        confidence: 10,
        rationale: 'Supportive hydration and symptom monitoring advised.',
      }
    );
  } else if (text.includes('abdominal') || text.includes('stomach') || text.includes('vomit') || text.includes('diarrhea')) {
    predictions.push(
      {
        condition: 'Acute Viral Gastroenteritis',
        confidence: 64,
        rationale: 'Acute GI presentation; assess hydration and serum electrolytes.',
      },
      {
        condition: 'Acute Gastritis / Peptic Disease',
        confidence: 24,
        rationale: 'Evaluate epigastric tenderness and medication history.',
      },
      {
        condition: 'Biliary Colic / Appendicitis (Rule Out)',
        confidence: 12,
        rationale: 'Order CBC, CMP, and abdominal ultrasound if localized tenderness persists.',
      }
    );
  } else {
    predictions.push(
      {
        condition: 'Acute Viral / Inflammatory Syndrome',
        confidence: 62,
        rationale: `Non-specific systemic presentation (${patient.age ? `${patient.age}y ${patient.gender}` : 'adult'}).`,
      },
      {
        condition: 'Upper Respiratory / Infectious Etiology',
        confidence: 25,
        rationale: 'Recommend baseline CBC and CRP to quantify inflammatory response.',
      },
      {
        condition: 'Metabolic / Stress-Related Fatigue',
        confidence: 13,
        rationale: 'Consider basic metabolic panel and thyroid screening.',
      }
    );
  }

  if (!recommendedTests || recommendedTests.length === 0) {
    recommendedTests = [];
    recommendedTests.push({ name: 'Complete Blood Count (CBC)', detail: 'Priority: Routine · Lab Wing 1', selected: true });
    recommendedTests.push({ name: 'C-Reactive Protein (CRP)', detail: 'Priority: Stat · Inflammation marker', selected: true });

    if (text.includes('chest') || text.includes('cough') || text.includes('breath')) {
      recommendedTests.push({ name: 'Chest X-Ray (PA View)', detail: 'Radiology · Pulmonary rule-out', selected: text.includes('breath') });
    }
    if (text.includes('chest pain') || text.includes('palpitation') || text.includes('pressure')) {
      recommendedTests.push({ name: '12-Lead ECG & Troponin-I', detail: 'Priority: Stat · Cardiac panel', selected: true });
    } else {
      recommendedTests.push({ name: 'Comprehensive Metabolic Panel (CMP)', detail: 'Electrolytes, renal & liver function', selected: false });
    }
  }

  return {
    requiresEvaluation,
    evaluationReason,
    predictions,
    recommendedTests,
    recommendedMedications,
    allergyWarnings,
    modelUsed,
  };
}

function analyzeLabReport(parameters = [], title = 'Diagnostic Panel', context = {}) {
  const analyzed = parameters.map((p) => ({
    parameter: p.parameter,
    result: p.result,
    reference: p.reference,
    indicator: p.indicator || (p.abnormal ? 'Abnormal' : 'Normal'),
    abnormal: Boolean(p.abnormal || (p.indicator && p.indicator.toLowerCase().includes('abnormal'))),
  }));

  const abnormalItems = analyzed.filter((item) => item.abnormal);
  const summary =
    abnormalItems.length > 0
      ? `${title}: ${abnormalItems.length} abnormal parameter(s) detected (${abnormalItems.map((i) => i.parameter).join(', ')}). Clinical correlation advised.`
      : `${title}: All ${analyzed.length} evaluated parameters are within normal reference intervals.`;

  // Combine symptoms + test results to produce refined diagnosis & ranked possibilities
  const complaints = (context.complaints || '').trim();
  const vitals = context.vitals || {};
  const patient = context.patient || {};
  const baseMl = predictPreliminaryDiagnosis(complaints, vitals, patient);

  const labText = analyzed.map((a) => `${a.parameter} ${a.result} ${a.indicator}`).join(' ').toLowerCase();
  const abnNames = abnormalItems.map((a) => a.parameter.toLowerCase()).join(' ');
  const possibilities = [];

  if (abnNames.includes('troponin')) {
    possibilities.push(
      { condition: 'Acute Myocardial Infarction (NSTEMI / ACS)', icd10: 'I21.4', confidence: 84, rationale: 'Elevated Troponin-I combined with clinical presentation strongly supports acute myocardial injury.' },
      { condition: 'Unstable Angina / Myocarditis', icd10: 'I20.0', confidence: 11, rationale: 'Consider if serial ECGs lack ST-elevation or inflammatory etiology is present.' },
      { condition: 'Demand Ischemia (Type 2 MI)', icd10: 'I21.A1', confidence: 5, rationale: 'Secondary to tachycardia, hypoxia, or severe hypertension.' }
    );
  } else if (abnNames.includes('wbc') && abnNames.includes('crp')) {
    if (complaints.toLowerCase().includes('cough') || complaints.toLowerCase().includes('chest') || labText.includes('infiltrate')) {
      possibilities.push(
        { condition: 'Acute Bacterial Bronchitis', icd10: 'J20.8', confidence: 76, rationale: 'Elevated WBC and CRP with persistent cough/fever support acute lower airway infection.' },
        { condition: 'Community-Acquired Pneumonia', icd10: 'J18.9', confidence: 18, rationale: 'Elevated inflammatory markers warrant Chest X-Ray correlation to rule out lobar consolidation.' },
        { condition: 'Viral Lower Respiratory Infection', icd10: 'J22', confidence: 6, rationale: 'Less likely given degree of CRP elevation.' }
      );
    } else {
      possibilities.push(
        { condition: 'Acute Bacterial Infection / Inflammatory Process', icd10: 'A49.9', confidence: 72, rationale: 'Concomitant leukocytosis (WBC) and elevated CRP confirm active systemic inflammation.' },
        ...(baseMl.predictions || []).slice(0, 2).map((p, idx) => ({
          condition: p.condition,
          icd10: p.icd10 || '',
          confidence: idx === 0 ? 18 : 10,
          rationale: p.rationale,
        }))
      );
    }
  } else if (abnNames.includes('glucose') || abnNames.includes('hba1c')) {
    possibilities.push(
      { condition: 'Type 2 Diabetes Mellitus', icd10: 'E11.9', confidence: 82, rationale: 'Elevated glycemic markers (HbA1c / Fasting Glucose) confirm impaired glucose metabolism.' },
      { condition: 'Prediabetes / Stress Hyperglycemia', icd10: 'R73.03', confidence: 13, rationale: 'Repeat fasting confirmation recommended if acute illness is present.' },
      { condition: 'Metabolic Syndrome', icd10: 'E88.81', confidence: 5, rationale: 'Assess lipid panel and blood pressure.' }
    );
  } else if (abnNames.includes('tsh') || labText.includes('hypothyroid')) {
    possibilities.push(
      { condition: 'Primary Hypothyroidism', icd10: 'E03.9', confidence: 86, rationale: 'Elevated TSH confirms primary thyroid hypofunction.' },
      { condition: 'Subclinical Hypothyroidism', icd10: 'E02', confidence: 10, rationale: 'Check Free T4 to distinguish overt vs subclinical.' },
      { condition: 'Hashimoto Thyroiditis', icd10: 'E06.3', confidence: 4, rationale: 'Consider Anti-TPO antibody confirmation.' }
    );
  } else if (abnNames.includes('d-dimer') || abnNames.includes('doppler') || labText.includes('thrombosis') || labText.includes('dvt')) {
    possibilities.push(
      { condition: 'Deep Vein Thrombosis (DVT)', icd10: 'I82.40', confidence: 82, rationale: 'Elevated D-Dimer / venous Doppler finding supports deep venous thrombosis.' },
      { condition: 'Pulmonary Embolism (Rule Out)', icd10: 'I26.99', confidence: 12, rationale: 'Correlate with SpO2 and CT pulmonary angiography if dyspneic.' },
      { condition: 'Venous Insufficiency / Cellulitis', icd10: 'I87.2', confidence: 6, rationale: 'Alternative if Doppler is negative.' }
    );
  } else if (abnNames.includes('bilirubin') || abnNames.includes('alt') || abnNames.includes('ast') || abnNames.includes('lft')) {
    possibilities.push(
      { condition: 'Acute Viral Hepatitis / Hepatocellular Injury', icd10: 'B19.9', confidence: 76, rationale: 'Elevated bilirubin and hepatic transaminases indicate hepatocellular dysfunction.' },
      { condition: 'Obstructive Cholestasis / Cholelithiasis', icd10: 'K80.20', confidence: 18, rationale: 'Correlate with right upper quadrant ultrasound.' },
      { condition: 'Drug-Induced Liver Injury', icd10: 'K71.9', confidence: 6, rationale: 'Review recent medication exposures.' }
    );
  } else if (abnNames.includes('hemoglobin') || abnNames.includes('hb') || abnNames.includes('ferritin')) {
    possibilities.push(
      { condition: 'Iron Deficiency Anemia', icd10: 'D50.9', confidence: 81, rationale: 'Low Hemoglobin/Ferritin confirms microcytic anemia explaining fatigue.' },
      { condition: 'Anemia of Chronic Disease', icd10: 'D63.8', confidence: 13, rationale: 'Correlate with CRP and transferrin saturation.' },
      { condition: 'Vitamin B12 / Folate Deficiency', icd10: 'D51.9', confidence: 6, rationale: 'Check MCV and serum B12 if macrocytic.' }
    );
  } else if (abnNames.includes('x-ray') || labText.includes('infiltrate') || labText.includes('consolidation')) {
    possibilities.push(
      { condition: 'Community-Acquired Pneumonia', icd10: 'J18.1', confidence: 85, rationale: 'Pulmonary infiltrate on Chest X-Ray confirms pneumonia.' },
      { condition: 'Acute Bacterial Bronchitis', icd10: 'J20.8', confidence: 10, rationale: 'Consider if airway-predominant without consolidation.' },
      { condition: 'Pleural Effusion', icd10: 'J90', confidence: 5, rationale: 'Assess costophrenic blunting.' }
    );
  } else if (
    abnNames.includes('datscan') ||
    abnNames.includes('dopamine') ||
    abnNames.includes('ioflupane') ||
    abnNames.includes('updrs') ||
    labText.includes('parkinson') ||
    labText.includes('striatal') ||
    labText.includes('substantia nigra')
  ) {
    possibilities.push(
      { condition: "Parkinson's Disease", icd10: 'G20', confidence: 86, rationale: 'Nigrostriatal dopaminergic deficit / MDS-UPDRS clinical findings support idiopathic Parkinson disease.' },
      { condition: 'Secondary Parkinsonism', icd10: 'G21.9', confidence: 9, rationale: 'Correlate with medication history and structural brain MRI.' },
      { condition: 'Essential Tremor', icd10: 'G25.0', confidence: 5, rationale: 'Consider if DaTscan uptake is preserved and tremor is predominantly postural.' }
    );
  } else if (abnNames.includes('nitrite') || abnNames.includes('leukocyte') || abnNames.includes('urine')) {
    possibilities.push(
      { condition: 'Acute Urinary Tract Infection (Cystitis)', icd10: 'N30.00', confidence: 80, rationale: 'Abnormal urinalysis markers with urinary symptoms confirm lower UTI.' },
      { condition: 'Acute Pyelonephritis', icd10: 'N10', confidence: 14, rationale: 'Evaluate for flank pain, fever, or systemic leukocytosis.' },
      { condition: 'Urethritis / Asymptomatic Bacteriuria', icd10: 'N34.2', confidence: 6, rationale: 'Await urine culture & sensitivity.' }
    );
  } else if (baseMl.predictions && baseMl.predictions.length > 0) {
    for (const p of baseMl.predictions) {
      possibilities.push({
        condition: p.condition,
        icd10: p.icd10 || '',
        confidence: p.confidence,
        rationale: `${p.rationale} Correlated with ${analyzed.length} lab parameters (${abnormalItems.length} abnormal).`,
      });
    }
  }

  const refined = possibilities.length > 0 ? possibilities[0] : null;
  let recMeds = baseMl.recommendedMedications || [];
  let allergyWarnings = baseMl.allergyWarnings || [];
  if (refined && refined.condition) {
    const rx = recommendMedicationsForDiagnosis(refined.condition, patient.allergies || 'None known');
    if (rx.medications.length > 0) {
      recMeds = rx.medications;
      allergyWarnings = rx.allergyWarnings;
    }
  }

  return {
    parameters: analyzed,
    summary,
    possibilities,
    refinedDiagnosis: refined,
    requiresEvaluation: possibilities.length === 0,
    recommendedMedications: recMeds,
    allergyWarnings,
  };
}

function answerPatientQuestion(question = '', context = {}) {
  const q = question.toLowerCase();
  const { patient, reports = [], prescriptions = [], appointments = [], invoices = [] } = context;

  const latestReport = reports[0];
  let latestParams = [];
  if (latestReport && latestReport.parameters_json) {
    try {
      latestParams = JSON.parse(latestReport.parameters_json);
    } catch {
      latestParams = [];
    }
  }

  if (q.includes('crp') || q.includes('wbc') || q.includes('blood') || q.includes('report') || q.includes('lab') || q.includes('hemoglobin') || q.includes('hb')) {
    if (!latestReport) {
      return 'You do not have any uploaded lab reports on file yet. Once your care team uploads results, I can explain every value in plain language.';
    }
    const abnormal = latestParams.filter((p) => p.abnormal);
    const normal = latestParams.filter((p) => !p.abnormal);
    const parts = [];
    if (abnormal.length > 0) {
      parts.push(
        `In your **${latestReport.title}** (${latestReport.report_date}), the elevated/flagged values are: ${abnormal
          .map((a) => `**${a.parameter}: ${a.result}** (reference ${a.reference})`)
          .join('; ')}. This typically reflects an active inflammatory or immune response.`
      );
    }
    if (normal.length > 0) {
      parts.push(
        `Your normal markers include ${normal.map((n) => `${n.parameter} (${n.result})`).join(', ')}.`
      );
    }
    if (prescriptions.length > 0) {
      parts.push(`Continue following your active prescription (${prescriptions[0].rx_code}) and discuss any new symptoms at your next visit.`);
    }
    return parts.join(' ');
  }

  if (q.includes('prescription') || q.includes('medicine') || q.includes('medication') || q.includes('azithromycin') || q.includes('syrup') || q.includes('dose')) {
    if (prescriptions.length === 0) {
      return 'You currently have no active prescriptions on file.';
    }
    const rx = prescriptions[0];
    let meds = [];
    try {
      meds = JSON.parse(rx.medications_json);
    } catch {
      meds = [];
    }
    const medList = meds.map((m) => `**${m.name}** (${m.instructions} · ${m.duration})`).join('; ');
    return `Your active prescription **${rx.rx_code}** for *${rx.diagnosis}* includes: ${medList}. ${
      patient && patient.allergies && patient.allergies !== 'None known'
        ? `Note: Your chart lists an allergy to **${patient.allergies}**, which your doctor accounted for.`
        : ''
    }`;
  }

  if (q.includes('appointment') || q.includes('visit') || q.includes('doctor') || q.includes('when')) {
    const upcoming = appointments.filter((a) => a.status === 'Scheduled' || a.status === 'In Progress');
    if (upcoming.length === 0) {
      return 'You have no upcoming appointments scheduled. You can book one anytime using the "Book Appointment" button.';
    }
    const next = upcoming[0];
    return `Your next appointment is on **${next.scheduled_date} at ${next.scheduled_time}** with **${next.doctor_name}** (${next.type}: ${next.reason}).`;
  }

  if (q.includes('bill') || q.includes('invoice') || q.includes('pay') || q.includes('cost') || q.includes('due')) {
    const pending = invoices.filter((i) => i.status === 'Pending');
    if (pending.length === 0) {
      return 'All your hospital invoices are currently paid in full.';
    }
    const total = pending.reduce((sum, i) => sum + Number(i.amount), 0);
    return `You have **${pending.length} pending invoice(s)** totaling **$${total.toFixed(2)}** (next due ${pending[0].due_date} for ${pending[0].description}). You can settle this directly from the Billing tab.`;
  }

  return `Hello ${patient ? patient.full_name.split(' ')[0] : 'there'}! I have access to your ${reports.length} lab report(s), ${prescriptions.length} active prescription(s), and ${appointments.length} appointment(s). Ask me about your **CRP/WBC lab values**, **medications**, **upcoming appointments**, or **pending billing**.`;
}

module.exports = {
  predictPreliminaryDiagnosis,
  analyzeLabReport,
  answerPatientQuestion,
  getMlMetrics,
  recommendMedicationsForDiagnosis,
};

