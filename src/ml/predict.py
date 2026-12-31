import json
import os
import pickle
import re
import sys
import numpy as np
import pandas as pd

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
ML_DIR = os.path.join(BASE_DIR, 'data', 'ml')


def load_artifacts():
    with open(os.path.join(ML_DIR, 'symptom_model.pkl'), 'rb') as f:
        sym_art = pickle.load(f)
    with open(os.path.join(ML_DIR, 'global_symptom_model.pkl'), 'rb') as f:
        glob_art = pickle.load(f)
    with open(os.path.join(ML_DIR, 'clinical_text_model.pkl'), 'rb') as f:
        txt_model = pickle.load(f)
    with open(os.path.join(ML_DIR, 'prescription_kb.json'), 'r', encoding='utf-8') as f:
        kb = json.load(f)
    return sym_art, glob_art, txt_model, kb


def build_symptom_vector(text, feature_cols):
    norm_text = text.lower().replace('_', ' ').replace('-', ' ')
    vec = np.zeros((1, len(feature_cols)), dtype=int)
    matched = []
    for idx, col in enumerate(feature_cols):
        col_clean = col.lower().replace('_', ' ').strip()
        if col_clean in norm_text:
            vec[0, idx] = 1
            matched.append(col_clean)
        else:
            words = [w for w in col_clean.split() if len(w) > 3]
            if len(words) >= 2 and all(w in norm_text for w in words):
                vec[0, idx] = 1
                matched.append(col_clean)
    return vec, matched


def lookup_kb(kb, disease_name):
    if disease_name in kb:
        return kb[disease_name]
    low = disease_name.lower().strip()
    for k, v in kb.items():
        if k.lower().strip() == low or low in k.lower() or k.lower() in low:
            return v
    return {}


def filter_allergies(medications, drug_details, allergies_str):
    allergy_low = (allergies_str or '').lower()
    penicillin_allergic = 'penicillin' in allergy_low or 'amoxicillin' in allergy_low
    sulfa_allergic = 'sulfa' in allergy_low

    class_map = {d.get('name', '').lower(): d.get('drug_class', '').lower() for d in (drug_details or [])}
    safe_meds = []
    warnings = []
    for med in medications:
        m_low = med.lower()
        d_class = class_map.get(m_low, '')
        if penicillin_allergic and ('penicillin' in m_low or 'amoxicillin' in m_low or 'ampicillin' in m_low or 'penicillin' in d_class):
            warnings.append(f"Excluded {med} due to Penicillin allergy")
            safe_meds.append('Azithromycin 500 mg Tablet (Penicillin-safe)')
        elif sulfa_allergic and ('sulfa' in m_low or 'sulfamethoxazole' in m_low or 'sulfonamide' in d_class):
            warnings.append(f"Excluded {med} due to Sulfa allergy")
        else:
            safe_meds.append(med)
    return safe_meds, warnings


def predict(payload):
    complaints = (payload.get('complaints') or '').strip()
    allergies = payload.get('allergies', 'None known')
    tokens = [t for t in re.split(r'[^a-zA-Z0-9]+', complaints.lower()) if len(t) >= 3]

    # Never return empty "No diagnosis found" — even brief inputs get tentative possibilities + confirmatory tests
    if len(complaints) < 2:
        return {
            'requiresEvaluation': True,
            'evaluationReason': 'No symptoms entered yet. Enter at least one symptom or clinical finding and order confirmatory tests.',
            'predictions': [
                {'condition': 'General Clinical Evaluation Needed', 'raw_condition': '', 'icd10': 'R69', 'confidence': 100, 'rationale': 'Awaiting initial symptom or exam input.'}
            ],
            'recommendedTests': [
                {'name': 'Complete Blood Count (CBC)', 'detail': 'Baseline hematology screen', 'selected': True},
                {'name': 'Comprehensive Metabolic Panel (CMP)', 'detail': 'Baseline renal, hepatic & electrolyte screen', 'selected': True},
            ],
            'recommendedMedications': [],
            'precautions': [],
            'diets': [],
            'allergyWarnings': [],
            'matchedSymptoms': [],
            'modelUsed': 'Clinical Triage',
        }

    sym_art, glob_art, txt_model, kb = load_artifacts()
    vec41, matched41 = build_symptom_vector(complaints, sym_art['feature_cols'])
    vec_glob, matched_glob = build_symptom_vector(complaints, glob_art['feature_cols'])
    predictions = []
    requires_eval = False
    eval_reason = ''

    if len(matched41) >= 2 and len(matched41) >= len(matched_glob):
        model = sym_art['model']
        if hasattr(model, 'feature_names_in_'):
            vec41 = pd.DataFrame(vec41, columns=sym_art['feature_cols'])
        probs = model.predict_proba(vec41)[0]
        top_idx = np.argsort(probs)[::-1][:3]
        raw_probs = [float(probs[i]) for i in top_idx]
        s = sum(raw_probs) or 1.0
        for rank, idx in enumerate(top_idx):
            disease = sym_art['classes'][idx]
            conf = max(5, round((raw_probs[rank] / s) * 100))
            info = lookup_kb(kb, disease)
            icd_code = info.get('icd10', '')
            precs = info.get('precautions', [])
            predictions.append({
                'condition': disease,
                'raw_condition': disease,
                'icd10': icd_code,
                'confidence': conf,
                'rationale': f"ML ({sym_art['model_name']}) matched [{', '.join(matched41[:4])}]. " + (f"Precautions: {', '.join(precs[:2])}." if precs else ''),
            })
        model_used = sym_art['model_name']
        matched = matched41
    elif len(matched_glob) >= 1:
        model = glob_art['model']
        if hasattr(model, 'feature_names_in_'):
            vec_glob = pd.DataFrame(vec_glob, columns=glob_art['feature_cols'])
        probs = model.predict_proba(vec_glob)[0]
        top_idx = np.argsort(probs)[::-1][:3]
        raw_probs = [float(probs[i]) for i in top_idx]
        s = sum(raw_probs) or 1.0
        for rank, idx in enumerate(top_idx):
            disease = glob_art['classes'][idx]
            conf = max(5, round((raw_probs[rank] / s) * 100))
            info = lookup_kb(kb, disease)
            icd_code = info.get('icd10', '')
            predictions.append({
                'condition': disease.title(),
                'raw_condition': disease,
                'icd10': icd_code,
                'confidence': conf,
                'rationale': f"Global 677-Disease ML matched [{', '.join(matched_glob[:4])}].",
            })
        model_used = glob_art['model_name']
        matched = matched_glob
    else:
        probs = txt_model.predict_proba([complaints.lower()])[0]
        classes = list(txt_model.classes_)
        top_idx = np.argsort(probs)[::-1][:3]
        max_raw_prob = float(probs[top_idx[0]]) if len(top_idx) > 0 else 0.0

        if max_raw_prob < 0.35:
            requires_eval = True
            eval_reason = 'Available clinical text does not strongly match a specific condition (low model confidence). Further clinical evaluation and targeted lab/imaging workup are required.'

        raw_probs = [float(probs[i]) for i in top_idx]
        s = sum(raw_probs) or 1.0
        for rank, idx in enumerate(top_idx):
            disease = classes[idx]
            conf = max(5, round((raw_probs[rank] / s) * 100))
            info = lookup_kb(kb, disease)
            icd_code = info.get('icd10', '')
            predictions.append({
                'condition': disease,
                'raw_condition': disease,
                'icd10': icd_code,
                'confidence': conf,
                'rationale': ('Tentative differential (requires clinical evaluation): ' if requires_eval else 'Clinical NLP (8,120 records): ') + info.get('description', '')[:90],
            })
        model_used = 'TF-IDF + LogisticRegression'
        matched = []

    diff = 100 - sum(p['confidence'] for p in predictions)
    if predictions:
        predictions[0]['confidence'] += diff

    if requires_eval:
        top_dis = predictions[0]['raw_condition'] if predictions else ''
        top_kb = lookup_kb(kb, top_dis) if top_dis else {}
        confirmatory_tests = top_kb.get('preliminary_tests', [
            {'name': 'Complete Blood Count (CBC)', 'detail': 'Baseline hematology & infection screen', 'selected': True},
            {'name': 'Comprehensive Metabolic Panel (CMP)', 'detail': 'Renal, hepatic & electrolyte screen', 'selected': True},
            {'name': 'C-Reactive Protein (CRP)', 'detail': 'Inflammatory marker', 'selected': True},
        ])
        return {
            'requiresEvaluation': True,
            'evaluationReason': eval_reason + ' Order the confirmatory tests in Step 4 and enter their results in Step 5 to confirm the final diagnosis.',
            'predictions': predictions,
            'recommendedTests': confirmatory_tests,
            'recommendedMedications': [],
            'precautions': ['Confirm diagnosis with Step 4/5 diagnostic test results before finalizing treatment'],
            'diets': [],
            'allergyWarnings': [],
            'matchedSymptoms': matched,
            'modelUsed': model_used,
        }

    top_disease = predictions[0]['raw_condition'] if predictions else ''
    top_info = lookup_kb(kb, top_disease)

    raw_meds = top_info.get('medications', [])
    safe_meds, allergy_warnings = filter_allergies(raw_meds, top_info.get('drug_details', []), allergies)

    recommended_medications = [
        {
            'name': m,
            'instructions': 'Take as directed by attending physician · Follow clinical dosing',
            'duration': '5–7 Days',
        }
        for m in safe_meds[:4]
    ]

    preliminary_tests = top_info.get('preliminary_tests', [
        {'name': 'Complete Blood Count (CBC)', 'detail': 'Priority: Routine · Baseline hematology', 'selected': True},
        {'name': 'C-Reactive Protein (CRP)', 'detail': 'Priority: Stat · Inflammation marker', 'selected': True},
    ])

    return {
        'requiresEvaluation': False,
        'evaluationReason': '',
        'predictions': predictions,
        'recommendedTests': preliminary_tests,
        'recommendedMedications': recommended_medications,
        'precautions': top_info.get('precautions', []),
        'diets': top_info.get('diets', []),
        'allergyWarnings': allergy_warnings,
        'matchedSymptoms': matched,
        'modelUsed': model_used,
    }


if __name__ == '__main__':
    if '--server' in sys.argv:
        # Pre-load models once for <20ms inference per request
        _CACHE = load_artifacts()
        def load_artifacts_cached():
            return _CACHE
        load_artifacts = load_artifacts_cached
        sys.stdout.write('READY\n')
        sys.stdout.flush()
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                payload = json.loads(line)
                sys.stdout.write(json.dumps(predict(payload)) + '\n')
            except Exception as e:
                sys.stdout.write(json.dumps({'error': str(e)}) + '\n')
            sys.stdout.flush()
    else:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
        print(json.dumps(predict(payload)))
