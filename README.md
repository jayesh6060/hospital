# MedTrack Clinical Suite

A full-stack hospital operations, AI-assisted diagnostic consultation, bed management, and patient portal platform built with **Node.js**, **SQLite (`node:sqlite`)**, **Python (`scikit-learn`)**, and **Tailwind CSS**.

---

## Key Features

### 1. Role-Based Portals & Authentication
- **Unified Sign-In (`public/index.html`)** with portal switching for **Admin**, **Doctor**, and **Patient** roles, `scrypt` password hashing, and HMAC-SHA256 JWT authentication.
- **Global Shell**: Live cross-entity search (patients, doctors, beds, invoices), role-scoped notifications popover, and profile/settings persistence.

### 2. Admin Dashboard (`public/admin.html`)
- **Operations Overview**: Real-time KPIs (Total Patients, Doctors & Active Shift count, OPD Visits, Available Beds, Hospital Revenue), interactive SVG charts (**Revenue Trend** & **Patient Flow**), Bed Occupancy bars, Critical Alerts resolution, Recent Admissions, and Pending Approvals workflow.
- **Full Tabbed Management**: Working **Analytics** (with ingested Kaggle hospital services & lab benchmarks), **Reports**, **Patients**, **Doctors & Staff** (shift toggles), **Appointments**, **Billing** (invoice creation & settlement), **Settings**, and **CSV Operations Export**.

### 3. Bed Management (`public/beds.html`)
- Live capacity tracking across **320 hospital beds** (**ICU**, **General Ward**, **Emergency**).
- Ward filter tabs, live search, and interactive bed tiles to allocate, reserve, or discharge beds in real time.

### 4. Doctor Workspace & 8-Step Guided Consultation (`public/doctor.html`)
- **Daily Clinical Desk**: Assigned patients, appointment queue, pending lab report sign-off, and issued e-prescriptions.
- **8-Step Consultation Workflow**:
  1. **Patient Information** (demographics, blood group, allergies)
  2. **Symptom Entry & Vitals**
  3. **ML Preliminary Prediction** (top-3 ranked diagnoses with WHO ICD-10 codes & confidence %)
  4. **Preliminary Diagnostic Test Recommendations** (disease-specific lab & imaging orders)
  5. **Medical Report Upload**
  6. **AI Report Analysis** (Normal / Abnormal parameter flagging)
  7. **Doctor Final Diagnosis** (ICD-10 & clinical notes)
  8. **Digital E-Prescription Generation** (medication suggestions requiring independent clinician review)

### 5. Patient Health Portal (`public/patient.html`)
- **Personal Summary**: Upcoming appointments, recent lab reports, active prescriptions, and pending payments.
- **Self-Service**: Book/cancel appointments, view detailed lab parameter breakdowns, record demo payments, update profile & allergies, and chat with the **AI Report Assistant** grounded in the patient's own SQLite records.

---

## Machine Learning & Kaggle Datasets

The diagnostic and prescription engine in `src/ml/train_model.py` and `src/ml/predict.py` is trained on **259,552 clinical records** from Kaggle datasets and covers **2,239 diseases** with **11,241 WHO ICD-10 codes**, **disease-specific preliminary tests**, and **prescription suggestions requiring clinician review**:

| Model / Artifact | Dataset Source | Records / Scope | Test Accuracy |
| :--- | :--- | :--- | :--- |
| **Structured Symptom Classifier** (`RandomForestClassifier`) | `noorsaeed/medicine-recommendation-system-dataset` | 4,920 samples · 132 symptoms · 41 diseases | **100.0%** |
| **Global Multi-Disease Classifier** (`MultinomialNB`) | `dhivyeshrk/diseases-and-symptoms-dataset` | 246,512 samples · 377 symptoms · 677 diseases | **85.95%** |
| **Clinical NLP Classifier** (`TF-IDF + LogisticRegression`) | `symtoms_df` + `disease_diagnosis` + `Symptom2Disease` | 8,120 samples · 53 classes | **97.23%** |
| **Unified Prescription & Test KB** | `drug_rx` (14,683) + `drugs_for_common_treatments` (3,959) + `drugs_side_effects` (2,931) + `icd-10-who-codes` (11,539) | 2,239 diseases · 11,241 WHO ICD-10 codes | — |
| **Hospital Operations & Lab Benchmarks** | `jaderz/hospital-beds-management` + `simaanjali/diabetes-classification-dataset` | 208 service weeks · 5,132 blood lab records | — |

---

## Project Structure

```text
├── server.js                 # Node.js HTTP server, .env loader, static & API router
├── package.json              # Scripts (start, seed)
├── .env.example              # Environment variable template
├── src/
│   ├── db.js                 # SQLite schema & clinical seed data (data/medtrack.db)
│   ├── auth.js               # scrypt password hashing & HMAC-SHA256 JWT auth
│   ├── ai.js                 # AI diagnosis, lab analysis & patient chat orchestration
│   ├── routes.js             # REST API endpoints (/api/*)
│   ├── kaggle.js             # Live Kaggle API v1 client
│   ├── kaggle_ingest.js      # Ingests Kaggle hospital & lab CSVs into SQLite
│   ├── seed.js               # Resets and re-seeds the SQLite database
│   └── ml/
│       ├── train_model.py    # Trains scikit-learn models & builds unified KB
│       └── predict.py        # Runs ML inference & allergy-safe Rx filtering
├── public/
│   ├── index.html            # Login portal
│   ├── admin.html            # Admin Dashboard
│   ├── doctor.html           # Doctor Dashboard & 8-Step Consultation
│   ├── beds.html             # Bed Management
│   ├── patient.html          # Patient Health Portal
│   └── js/api.js             # Shared authenticated API client & shell utilities
└── data/                     # SQLite DB, downloaded Kaggle datasets & trained .pkl models
```

---

## Getting Started

### Prerequisites
- **Node.js** `>= 22.0.0` (uses built-in `node:sqlite`)
- **Python 3** with `scikit-learn`, `pandas`, and `numpy`

### Setup & Run

Use Node 24 and Python 3.12 for the bundled SQLite demo. Run `npm ci` and `python -m pip install -r src/ml/requirements.txt` in your active Python environment. Run the app with that environment on PATH so the server can invoke Python. See [QA report](QA-REPORT.md) for what was tested and release limitations.

Set a private, random `MEDTRACK_SECRET` for persistent sessions. If unset, sessions expire on restart. The server adds attachment, notification and session tables on first startup. Existing tokens require a fresh sign-in. Appointment times use UTC. Uploads support PDF, PNG, JPEG, CSV and plain text files up to 3 MiB. Enter measured values separately for clinical analysis.
The browser loads styles and fonts locally. After changing Tailwind classes in HTML or JavaScript, run `npm run build:css`. Edit shared components in `public/js/interface.js` and `public/css/medtrack.css`. The generated `utilities.css` is included.

Demo accounts are prefilled. Password reset is simulated by the existing server. Disable demo access and configure authentication, email delivery and secrets before any real clinical use.

1. **Configure Environment** (optional — copy `.env.example` to `.env` and add your `KAGGLE_API_TOKEN` for live Kaggle dataset search):
   ```bash
   cp .env.example .env
   ```
2. **Train ML Models** (if `data/ml/*.pkl` are not yet generated):
   ```bash
   python src/ml/train_model.py
   ```
3. **Start the Server**:
   ```bash
   npm start
   ```
4. Open **`http://localhost:3000`** in your browser.

### Demo Credentials
All demo accounts use the password **`medtrack123`**:
- **Admin**: `admin@medtrack.org`
- **Doctor**: `e.vance@medtrack.org`
- **Patient**: `clara.henderson@mail.org`

### Re-seed Database
To reset the SQLite database (`data/medtrack.db`) back to its initial state:
```bash
npm run seed
```

