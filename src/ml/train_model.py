import ast
import json
import os
import pickle
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score
from sklearn.model_selection import train_test_split
from sklearn.naive_bayes import MultinomialNB
from sklearn.pipeline import Pipeline

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
KAGGLE_DIR = os.path.join(BASE_DIR, 'data', 'kaggle')
ML_DIR = os.path.join(BASE_DIR, 'data', 'ml')
os.makedirs(ML_DIR, exist_ok=True)


DISEASE_PRELIMINARY_TESTS = {
    'Fungal infection': [
        {'name': 'KOH Skin Scraping Microscopy', 'detail': 'Dermatology · Confirm fungal hyphae', 'selected': True},
        {'name': 'Fungal Culture & Sensitivity', 'detail': 'Microbiology · Species identification', 'selected': True},
        {'name': 'Complete Blood Count (CBC)', 'detail': 'Priority: Routine · Baseline screen', 'selected': False},
    ],
    'Allergy': [
        {'name': 'Serum Total IgE Level', 'detail': 'Immunology · Allergic reactivity marker', 'selected': True},
        {'name': 'Complete Blood Count (CBC) with Eosinophils', 'detail': 'Hematology · Eosinophil count', 'selected': True},
        {'name': 'Skin Prick / Allergen Panel', 'detail': 'Allergy Clinic · Trigger identification', 'selected': False},
    ],
    'GERD': [
        {'name': 'Upper GI Endoscopy (EGD) Referral', 'detail': 'Gastroenterology · Esophageal evaluation', 'selected': True},
        {'name': 'H. pylori Stool Antigen / Breath Test', 'detail': 'Microbiology · Rule out H. pylori', 'selected': True},
        {'name': '12-Lead ECG', 'detail': 'Stat · Rule out cardiac chest pain', 'selected': False},
    ],
    'Diabetes': [
        {'name': 'HbA1c (Glycated Hemoglobin)', 'detail': 'Biochemistry · 3-month glycemic average', 'selected': True},
        {'name': 'Fasting & Post-Prandial Blood Glucose', 'detail': 'Priority: Stat · Glycemic control', 'selected': True},
        {'name': 'Fasting Lipid Profile & Urine Microalbumin', 'detail': 'Cardiometabolic & renal screen', 'selected': True},
    ],
    'Gastroenteritis': [
        {'name': 'Stool Routine, Microscopy & Culture', 'detail': 'Microbiology · Bacterial/parasitic screen', 'selected': True},
        {'name': 'Serum Electrolytes & Renal Function (BMP)', 'detail': 'Priority: Stat · Assess dehydration', 'selected': True},
        {'name': 'Complete Blood Count (CBC)', 'detail': 'Assess leukocytosis', 'selected': False},
    ],
    'Bronchial Asthma': [
        {'name': 'Spirometry with Bronchodilator Reversibility', 'detail': 'Pulmonology · FEV1/FVC ratio', 'selected': True},
        {'name': 'Peak Expiratory Flow Rate (PEFR)', 'detail': 'Bedside · Airway obstruction check', 'selected': True},
        {'name': 'Chest X-Ray (PA View) & Pulse Oximetry', 'detail': 'Rule out infiltrate / pneumothorax', 'selected': False},
    ],
    'Hypertension': [
        {'name': '12-Lead Electrocardiogram (ECG)', 'detail': 'Cardiology · Screen for LVH / ischemia', 'selected': True},
        {'name': 'Basic Metabolic Panel (BMP) & eGFR', 'detail': 'Renal function & electrolytes', 'selected': True},
        {'name': 'Fasting Lipid Profile & Urinalysis', 'detail': 'Cardiovascular risk stratification', 'selected': True},
    ],
    'Migraine': [
        {'name': 'Focused Neurological & Fundoscopic Exam', 'detail': 'Clinical · Rule out papilledema', 'selected': True},
        {'name': 'Complete Blood Count (CBC) & ESR', 'detail': 'Rule out temporal arteritis / anemia', 'selected': True},
        {'name': 'Brain CT / MRI (if red-flag symptoms)', 'detail': 'Radiology · Optional neuro-imaging', 'selected': False},
    ],
    'Jaundice': [
        {'name': 'Liver Function Test (LFT) & Total/Direct Bilirubin', 'detail': 'Priority: Stat · Hepatocellular vs obstructive', 'selected': True},
        {'name': 'Hepatitis A, B, C Viral Serology Panel', 'detail': 'Virology · Infectious screen', 'selected': True},
        {'name': 'Abdominal Ultrasound', 'detail': 'Radiology · Liver & biliary duct evaluation', 'selected': True},
    ],
    'Malaria': [
        {'name': 'Peripheral Blood Smear (Thick & Thin Film)', 'detail': 'Priority: Stat · Gold standard parasitemia', 'selected': True},
        {'name': 'Rapid Malaria Antigen Test (RDT)', 'detail': 'Priority: Stat · P. falciparum / vivax', 'selected': True},
        {'name': 'Complete Blood Count (CBC) & LFT', 'detail': 'Monitor platelets & hemolysis', 'selected': True},
    ],
    'Dengue': [
        {'name': 'Dengue NS1 Antigen & IgM/IgG ELISA', 'detail': 'Priority: Stat · Early viral detection', 'selected': True},
        {'name': 'Complete Blood Count (CBC) with Hematocrit & Platelets', 'detail': 'Priority: Stat · Monitor thrombocytopenia', 'selected': True},
        {'name': 'Liver Function Test (AST/ALT)', 'detail': 'Assess hepatic transaminitis', 'selected': True},
    ],
    'Pneumonia': [
        {'name': 'Chest X-Ray (PA & Lateral)', 'detail': 'Priority: Stat · Confirm lobar/interstitial infiltrate', 'selected': True},
        {'name': 'Complete Blood Count (CBC) & CRP / Procalcitonin', 'detail': 'Priority: Stat · Bacterial severity marker', 'selected': True},
        {'name': 'Sputum Gram Stain & Blood Cultures', 'detail': 'Microbiology · Pathogen-directed therapy', 'selected': True},
    ],
    'Heart attack': [
        {'name': '12-Lead ECG (STAT within 10 mins)', 'detail': 'Priority: Emergency · STEMI / NSTEMI check', 'selected': True},
        {'name': 'Serial Cardiac Troponin-I & CK-MB', 'detail': 'Priority: Emergency · Myocardial necrosis', 'selected': True},
        {'name': 'Chest X-Ray & Transthoracic Echocardiogram', 'detail': 'Cardiology · Wall motion & EF%', 'selected': True},
    ],
    'Urinary tract infection': [
        {'name': 'Urinalysis (Dipstick & Microscopy)', 'detail': 'Priority: Stat · Leukocyte esterase & nitrites', 'selected': True},
        {'name': 'Urine Culture & Antibiotic Sensitivity', 'detail': 'Microbiology · Targeted antibiotic selection', 'selected': True},
        {'name': 'Renal Function Panel (if febrile/flank pain)', 'detail': 'Rule out pyelonephritis', 'selected': False},
    ],
    'Arthritis': [
        {'name': 'Rheumatoid Factor (RF), Anti-CCP & ESR/CRP', 'detail': 'Rheumatology · Autoimmune inflammatory panel', 'selected': True},
        {'name': 'Joint X-Ray & Serum Uric Acid', 'detail': 'Evaluate erosions / crystal arthropathy', 'selected': True},
    ],
    'Psoriasis': [
        {'name': 'Clinical Plaque & PASI Assessment', 'detail': 'Dermatology · Body surface area scoring', 'selected': True},
        {'name': 'ESR, CRP & Lipid/Glucose Screen', 'detail': 'Screen for psoriatic arthritis & metabolic syndrome', 'selected': False},
    ],
    'Bronchitis': [
        {'name': 'Pulse Oximetry & Clinical Chest Auscultation', 'detail': 'Priority: Routine · Confirm SpO2 & wheezing', 'selected': True},
        {'name': 'Complete Blood Count (CBC) & CRP', 'detail': 'Assess inflammatory / bacterial markers', 'selected': True},
        {'name': 'Chest X-Ray (PA View)', 'detail': 'Radiology · Rule out pneumonia', 'selected': False},
    ],
}


def infer_preliminary_tests(disease_name, description=''):
    for k, v in DISEASE_PRELIMINARY_TESTS.items():
        if k.lower() == disease_name.lower():
            return v
    low = (disease_name + ' ' + description).lower()
    if any(k in low for k in ['heart', 'cardiac', 'angina', 'arrhythmia', 'coronary', 'myocardial', 'infarction']):
        return DISEASE_PRELIMINARY_TESTS['Heart attack']
    if any(k in low for k in ['hypertension', 'cholesterol', 'vascular', 'stroke', 'thrombosis', 'anemia']):
        return DISEASE_PRELIMINARY_TESTS['Hypertension']
    if any(k in low for k in ['lung', 'asthma', 'copd', 'bronch', 'respiratory', 'cough', 'pneumonia', 'pulmonary', 'sinus', 'pharyng', 'laryng', 'tonsill']):
        return DISEASE_PRELIMINARY_TESTS['Pneumonia']
    if any(k in low for k in ['skin', 'acne', 'eczema', 'psoriasis', 'rash', 'dermat', 'fungal', 'cellulitis', 'herpes', 'impetigo']):
        return DISEASE_PRELIMINARY_TESTS['Psoriasis']
    if any(k in low for k in ['diabet', 'glucose', 'insulin', 'thyroid', 'hormone', 'metabolic', 'obesity']):
        return DISEASE_PRELIMINARY_TESTS['Diabetes']
    if any(k in low for k in ['liver', 'hepat', 'jaundice', 'biliary', 'gallbladder', 'pancrea']):
        return DISEASE_PRELIMINARY_TESTS['Jaundice']
    if any(k in low for k in ['urin', 'kidney', 'renal', 'bladder', 'cystitis', 'nephrit', 'prostat']):
        return DISEASE_PRELIMINARY_TESTS['Urinary tract infection']
    if any(k in low for k in ['stomach', 'ulcer', 'gerd', 'gastr', 'bowel', 'diarrhea', 'colitis', 'appendic', 'esophag']):
        return DISEASE_PRELIMINARY_TESTS['Gastroenteritis']
    if any(k in low for k in ['joint', 'arthritis', 'bone', 'osteo', 'gout', 'spondyl', 'fracture', 'muscle']):
        return DISEASE_PRELIMINARY_TESTS['Arthritis']
    if 'parkinson' in low:
        return [
            {'name': 'Neurology Movement Disorder Exam (MDS-UPDRS)', 'detail': 'Priority: Routine · Motor, rigidity & gait staging', 'selected': True},
            {'name': 'Brain MRI (Non-Contrast)', 'detail': 'Radiology · Rule out vascular or structural parkinsonism', 'selected': True},
            {'name': 'Comprehensive Metabolic Panel (CMP) & TSH', 'detail': 'Lab · Rule out metabolic & thyroid mimics', 'selected': True},
            {'name': 'DaTscan (Ioflupane I-123 SPECT)', 'detail': 'Nuclear Medicine · Optional if clinically equivocal', 'selected': False},
        ]
    if any(k in low for k in ['brain', 'migraine', 'headache', 'seizure', 'epilep', 'neuro', 'panic', 'anxiety', 'depress', 'vertigo']):
        return DISEASE_PRELIMINARY_TESTS['Migraine']
    if any(k in low for k in ['eye', 'conjunctiv', 'glaucoma', 'cataract', 'ear', 'otitis']):
        return [
            {'name': 'Targeted Ophthalmic / ENT Examination', 'detail': 'Specialist · Visual acuity / otoscopy', 'selected': True},
            {'name': 'Complete Blood Count (CBC) & CRP', 'detail': 'Rule out systemic infection', 'selected': False},
        ]
    return [
        {'name': 'Complete Blood Count (CBC)', 'detail': 'Priority: Routine · Baseline hematology', 'selected': True},
        {'name': 'Comprehensive Metabolic Panel (CMP)', 'detail': 'Renal, hepatic & electrolyte screen', 'selected': True},
        {'name': 'C-Reactive Protein (CRP)', 'detail': 'Systemic inflammation marker', 'selected': False},
    ]


def train_symptom_classifier():
    train_path = os.path.join(KAGGLE_DIR, 'medicine_rec', 'Training.csv')
    df = pd.read_csv(train_path)
    df = df.loc[:, ~df.columns.str.contains('^Unnamed')]
    feature_cols = [c for c in df.columns if c != 'prognosis']
    X = df[feature_cols].fillna(0).astype(int)
    y = df['prognosis'].astype(str).str.strip()

    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)
    rf = RandomForestClassifier(n_estimators=150, random_state=42, n_jobs=-1)
    rf.fit(X_train, y_train)
    rf_acc = float(accuracy_score(y_test, rf.predict(X_test)))

    rf.fit(X, y)
    with open(os.path.join(ML_DIR, 'symptom_model.pkl'), 'wb') as f:
        pickle.dump({'model': rf, 'feature_cols': feature_cols, 'classes': list(rf.classes_), 'model_name': 'RandomForestClassifier'}, f)

    return {
        'dataset': 'noorsaeed/medicine-recommendation-system-dataset',
        'samples': int(len(df)),
        'features': int(len(feature_cols)),
        'classes': int(len(rf.classes_)),
        'model_name': 'RandomForestClassifier',
        'test_accuracy': round(rf_acc * 100, 2),
    }


def train_global_symptom_classifier():
    g_path = os.path.join(KAGGLE_DIR, 'global_ds', 'Final_Augmented_dataset_Diseases_and_Symptoms.csv')
    df = pd.read_csv(g_path)
    target_col = 'diseases'
    feature_cols = [c for c in df.columns if c != target_col]

    # Filter diseases with >= 10 samples so stratified split is valid
    counts = df[target_col].value_counts()
    valid = counts[counts >= 10].index
    df = df[df[target_col].isin(valid)]

    X = df[feature_cols].fillna(0).astype(np.uint8)
    y = df[target_col].astype(str).str.strip()

    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)
    nb = MultinomialNB(alpha=0.1)
    nb.fit(X_train, y_train)
    acc = float(accuracy_score(y_test, nb.predict(X_test)))

    nb.fit(X, y)
    with open(os.path.join(ML_DIR, 'global_symptom_model.pkl'), 'wb') as f:
        pickle.dump({'model': nb, 'feature_cols': feature_cols, 'classes': list(nb.classes_), 'model_name': 'MultinomialNB (Global 700+ Diseases)'}, f)

    return {
        'dataset': 'dhivyeshrk/diseases-and-symptoms-dataset',
        'samples': int(len(df)),
        'features': int(len(feature_cols)),
        'classes': int(len(nb.classes_)),
        'model_name': 'MultinomialNB',
        'test_accuracy': round(acc * 100, 2),
        'global_diseases': list(nb.classes_),
    }


def train_clinical_nlp_classifier():
    sym_path = os.path.join(KAGGLE_DIR, 'medicine_rec', 'symtoms_df.csv')
    dx_path = os.path.join(KAGGLE_DIR, 'disease_dx', 'disease_diagnosis.csv')
    s2d_path = os.path.join(KAGGLE_DIR, 'sym2dis', 'Symptom2Disease.csv')

    sym_df = pd.read_csv(sym_path)
    dx_df = pd.read_csv(dx_path)
    s2d_df = pd.read_csv(s2d_path)

    records = []
    for _, r in sym_df.iterrows():
        syms = [str(r.get(f'Symptom_{i}', '')).replace('_', ' ').strip() for i in range(1, 5)]
        txt = ' '.join([s for s in syms if s and s != 'nan']).lower()
        dis = str(r.get('Disease', '')).strip()
        if txt and dis:
            records.append({'text': txt, 'disease': dis})

    treatment_map = {}
    for _, r in dx_df.iterrows():
        sym = ' '.join([str(r.get('Symptom_1', '')), str(r.get('Symptom_2', '')), str(r.get('Symptom_3', '')), str(r.get('Severity', ''))]).strip().lower()
        dis = str(r.get('Diagnosis', '')).strip()
        if sym and dis:
            records.append({'text': sym, 'disease': dis})
            treatment_map.setdefault(dis, []).append(str(r.get('Treatment_Plan', '')).strip())

    for _, r in s2d_df.iterrows():
        txt = str(r.get('text', '')).strip().lower()
        dis = str(r.get('label', '')).strip()
        if txt and dis:
            records.append({'text': txt, 'disease': dis})

    comb_df = pd.DataFrame(records)
    counts = comb_df['disease'].value_counts()
    comb_df = comb_df[comb_df['disease'].isin(counts[counts >= 10].index)]

    X = comb_df['text']
    y = comb_df['disease']
    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)

    pipe = Pipeline([
        ('tfidf', TfidfVectorizer(ngram_range=(1, 2), min_df=1, max_features=8000)),
        ('clf', LogisticRegression(max_iter=1000, C=4.0, random_state=42)),
    ])
    pipe.fit(X_train, y_train)
    acc = float(accuracy_score(y_test, pipe.predict(X_test)))

    pipe.fit(X, y)
    with open(os.path.join(ML_DIR, 'clinical_text_model.pkl'), 'wb') as f:
        pickle.dump(pipe, f)

    clean_treatments = {}
    for dis, plans in treatment_map.items():
        s = pd.Series([p for p in plans if p])
        if not s.empty:
            clean_treatments[dis] = s.value_counts().head(3).index.tolist()

    return {
        'dataset': 'symtoms_df + disease_diagnosis + Symptom2Disease',
        'samples': int(len(comb_df)),
        'classes': int(y.nunique()),
        'model_name': 'TF-IDF + LogisticRegression',
        'test_accuracy': round(acc * 100, 2),
        'treatment_map': clean_treatments,
    }


def build_unified_kb(treatment_map, global_diseases):
    meds_df = pd.read_csv(os.path.join(KAGGLE_DIR, 'medicine_rec', 'medications.csv'))
    desc_df = pd.read_csv(os.path.join(KAGGLE_DIR, 'medicine_rec', 'description.csv'))
    prec_df = pd.read_csv(os.path.join(KAGGLE_DIR, 'medicine_rec', 'precautions_df.csv'))
    diet_df = pd.read_csv(os.path.join(KAGGLE_DIR, 'medicine_rec', 'diets.csv'))

    drugs_treat_df = pd.read_csv(os.path.join(KAGGLE_DIR, 'drugs_treatments', 'drugs_for_common_treatments.csv'))
    drugs_cond_df = pd.read_csv(os.path.join(KAGGLE_DIR, 'drugs_conditions', 'drugs_side_effects_drugs_com.csv'))
    drug_rx_df = pd.read_csv(os.path.join(KAGGLE_DIR, 'drug_rx', 'final.csv'))
    icd10_df = pd.read_csv(os.path.join(KAGGLE_DIR, 'icd10_who', 'icd10_2019_en_codes.csv'))

    # Build WHO ICD-10 lookup by lowercase title keywords
    icd_lookup = {}
    for _, row in icd10_df.iterrows():
        code = str(row.get('code', '')).strip()
        title = str(row.get('title', '')).strip()
        if code and title and len(code) <= 7:
            icd_lookup[title.lower()] = code

    kb = {}

    def ensure_entry(dis):
        if dis not in kb:
            kb[dis] = {
                'icd10': '',
                'description': '',
                'medications': [],
                'drug_details': [],
                'precautions': [],
                'diets': [],
                'preliminary_tests': [],
            }
        return kb[dis]

    def safe_list(val):
        if pd.isna(val):
            return []
        try:
            parsed = ast.literal_eval(str(val))
            return [str(x).strip() for x in parsed if str(x).strip()]
        except Exception:
            return [str(val).strip()]

    for _, row in desc_df.iterrows():
        ensure_entry(str(row['Disease']).strip())['description'] = str(row['Description']).strip()

    for _, row in meds_df.iterrows():
        ensure_entry(str(row['Disease']).strip())['medications'] = safe_list(row['Medication'])

    for _, row in prec_df.iterrows():
        ensure_entry(str(row['Disease']).strip())['precautions'] = [
            str(row[c]).strip()
            for c in ['Precaution_1', 'Precaution_2', 'Precaution_3', 'Precaution_4']
            if c in row and pd.notna(row[c]) and str(row[c]).strip()
        ]

    for _, row in diet_df.iterrows():
        ensure_entry(str(row['Disease']).strip())['diets'] = safe_list(row['Diet'])

    # Merge 14,683 drug prescriptions from drug_rx/final.csv
    for _, row in drug_rx_df.iterrows():
        cond = str(row.get('disease', '')).strip()
        drug = str(row.get('drug', '')).strip()
        if not cond or not drug:
            continue
        e = ensure_entry(cond)
        if drug not in e['medications'] and len(e['medications']) < 8:
            e['medications'].append(drug)

    # Merge 3,959 drugs from drugs_for_common_treatments.csv
    for _, row in drugs_treat_df.iterrows():
        cond = str(row.get('medical_condition', '')).strip()
        drug = str(row.get('drug_name', '')).strip()
        if not cond or not drug:
            continue
        e = ensure_entry(cond)
        if not e['description'] and pd.notna(row.get('medical_condition_description')):
            e['description'] = str(row['medical_condition_description'])[:240].strip()
        if drug not in e['medications'] and len(e['medications']) < 8:
            e['medications'].append(drug)

    # Merge 2,931 drug classes from drugs_side_effects_drugs_com.csv
    for _, row in drugs_cond_df.iterrows():
        cond = str(row.get('medical_condition', '')).strip()
        drug = str(row.get('drug_name', '')).strip()
        dclass = str(row.get('drug_classes', '')).strip()
        if not cond or not drug:
            continue
        e = ensure_entry(cond)
        if drug not in e['medications'] and len(e['medications']) < 8:
            e['medications'].append(drug)
        if len(e['drug_details']) < 8:
            e['drug_details'].append({'name': drug, 'drug_class': dclass})

    for dis, plans in treatment_map.items():
        e = ensure_entry(dis)
        for p in plans:
            if p and p not in e['medications']:
                e['medications'].append(p)

    for dis in global_diseases:
        ensure_entry(dis)

    if 'Bronchitis' in kb:
        kb['Acute Bronchitis'] = dict(kb['Bronchitis'])
    if 'Heart attack' in kb:
        kb['Heart attack']['medications'] = [
            'Aspirin 325 mg (Chewable STAT)',
            'Nitroglycerin 0.4 mg Sublingual',
            'Clopidogrel 75 mg / Ticagrelor',
            'Atorvastatin 80 mg & Beta-Blocker',
        ]

    # Build lowercase index for cross-linking drugs from drug_rx to global diseases
    low_med_index = {k.lower(): v['medications'] for k, v in kb.items() if v['medications']}

    for dis, entry in kb.items():
        low_d = dis.lower()
        # Attach WHO ICD-10 code if matched
        if low_d in icd_lookup:
            entry['icd10'] = icd_lookup[low_d]
        else:
            for ititle, icode in icd_lookup.items():
                if low_d in ititle:
                    entry['icd10'] = icode
                    break

        if not entry['medications']:
            for lk, meds in low_med_index.items():
                if low_d in lk or lk in low_d:
                    entry['medications'] = meds[:6]
                    break
        if not entry['medications']:
            entry['medications'] = ['Supportive Care & Hydration', 'Targeted Symptomatic Therapy (Physician Review)']
        if not entry['precautions']:
            entry['precautions'] = ['Monitor vital signs', 'Complete prescribed regimen', 'Schedule clinical follow-up']
        entry['preliminary_tests'] = infer_preliminary_tests(dis, entry.get('description', ''))

    with open(os.path.join(ML_DIR, 'prescription_kb.json'), 'w', encoding='utf-8') as f:
        json.dump(kb, f)

    return len(kb), len(icd_lookup)


if __name__ == '__main__':
    s_metrics = train_symptom_classifier()
    g_metrics = train_global_symptom_classifier()
    global_dis = g_metrics.pop('global_diseases', [])
    c_metrics = train_clinical_nlp_classifier()
    t_map = c_metrics.pop('treatment_map', {})
    kb_count, icd_count = build_unified_kb(t_map, global_dis)

    summary = {
        'symptom_classifier': s_metrics,
        'global_classifier': g_metrics,
        'clinical_text_classifier': c_metrics,
        'prescription_kb_diseases': kb_count,
        'who_icd10_codes': icd_count,
        'total_training_records': s_metrics['samples'] + g_metrics['samples'] + c_metrics['samples'],
    }
    with open(os.path.join(ML_DIR, 'model_metrics.json'), 'w', encoding='utf-8') as f:
        json.dump(summary, f, indent=2)

    print(json.dumps(summary, indent=2))
