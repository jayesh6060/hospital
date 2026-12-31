# MedTrack functionality audit

**Release decision — suitable for controlled demo testing only.** The three automated suites passed on Node 24, SQLite, Python 3.12 and headless Chromium. These runs establish software behavior on the supplied dataset. They do not establish clinical safety, compliance or production readiness.

## Evidence and scope

| Suite | Result | What was checked |
| --- | --- | --- |
| [API and database](tests/audit.py) | [Pass](tests/evidence/api.log) | 129 HTTP requests across 52 distinct method and route combinations, including a separate malformed JSON assertion. The log shows 94 successful responses and 34 expected error responses. The additional malformed body returned 400. |
| [Browser workflows](tests/journeys.py) | [Pass](tests/evidence/journeys.log) | Three roles, real frontend controls, database readback, uploads, downloads, sign-out and access redirects. Unexpected HTTP errors, browser warnings, console errors and page exceptions failed this suite. |
| [Navigation and layout](tests/screens.py) | [Pass](tests/evidence/screens.log) | 28 views at 320, 375, 768, 1024 and 1360 CSS pixels, giving 140 page-width checks. No document-level horizontal overflow or captured JavaScript errors. Mobile menu and drawer actions were also tested. |

Each suite starts its own server on a temporary port with a separate copy of the existing SQLite database, files and models. Tests do not load the project’s private environment file or connect to a production database. Synthetic test records and edits to demo accounts exist only in temporary copies. The SQLite main file, WAL and shared-memory file in the working project were compared byte for byte with the upload and matched. SQLite integrity check returned `ok` after the API workflow. No production or original records were deleted.

## Dashboard coverage

| Area | Executed checks and repairs |
| --- | --- |
| Public landing and sign-in | Loaded home and login, followed the mobile workflow link, changed portal, toggled password display, opened and closed reset, and signed in with all three demo roles. Unauthenticated visits to all four protected pages redirected. |
| Administration | Opened overview, analytics, reports, patient directory, staff, appointments, billing and settings. Switched between revenue and patient flow, downloaded CSV, searched for a newly registered patient by name, opened the chart and downloaded it. Created a doctor, exercised a shift change, created an appointment, created and opened an invoice, and saved settings. Resolved a test alert and approved a test request via API. |
| Doctor | Opened dashboard, patients, appointments, consultation, AI diagnosis, reports, prescriptions and settings. Ran Quick AI, verified it left complaints unchanged, started a consultation, saved test orders, uploaded a file, entered a result, ran analysis, saved an assessment and issued a test prescription. Opened patient, report and prescription detail dialogs. Downloaded a chart, original report, text summary and prescription. Signed off a report and saved preferences. Tested walk-in creation and appointment completion using the API. |
| Patient | Opened dashboard, profile, appointments, reports, prescriptions, assistant, history, billing and settings. Updated phone, booked and cancelled, downloaded the attached report, opened the assistant from a report, submitted a question, found the issued prescription, recorded a demo payment and verified the preference after reload. Marked notifications read. |
| Beds | Checked total against SQL. Switched pages, filtered General, searched by code, reserved an available bed with an apostrophe in the name, reopened it and released it. Verified availability changed and returned to baseline. Tested invalid status and pagination parameters, an empty search, and ICU threshold changes. |

## Findings and fixes

- **Access and sessions.** Previously, signing in alone was sufficient for many routes. The API now checks the role, selected sign-in portal and patient ownership. An unlinked account cannot default to the first patient. Doctors cannot update another clinician’s consultation. Tests covered wrong portal, missing credentials, denied admin pages and data, another patient's cancellation and payment, another doctor's consultation update, and rejected hospital settings changes. Logout now revokes the server session. Reusing it for the identity endpoint returned 401 for each role. New doctor accounts require an explicit password of at least 12 characters. A duplicate email returned 409.
- **Notifications.** Appointment and prescription alerts are addressed to individual accounts, with per-user read state. The API tests verified a zero unread count after marking read for each role. Older clinical notifications without a verifiable recipient are retained in storage and excluded from the feed. Review and migrate these before deployment.
- **Dashboard integrity.** Removed fixed patient, doctor, shift and appointment offsets, fictitious growth percentages, static doctor volume bars and hard-coded prescription and due-date summaries. Compared patient totals, doctor counts, active shifts, today's schedule, available beds and paid revenue with database values or before/after deltas. Doctor queue counts use today's appointments. Visit mix uses consultation counts. Departments use attending assignments and paid invoices. Payer shares use invoice amounts. Historical charts use the stored history tables. The archive has no reliable discharge or laboratory turnaround timestamps, so unavailable measures show a dash. The switch between admin charts was exercised. Every individual plot coordinate was not independently reconciled.
- **Scheduling and finance.** Fixed stale booking defaults, inconsistent 12/24-hour slot matching, invalid dates, repeated payments and inappropriate appointment status changes. The API test calculated 2 × 12.50 plus 5% tax less 1.00 as 25.25. The browser created a separate 87.25 invoice. Tested patient and admin payment paths. The patient button now states that payment is simulated. No funds move.
- **Clinical records.** The previous upload sent only a filename and generated lab results. Original file bytes now persist in a separate database table. The API test compared downloaded content with the submitted data. Missing measurements and mismatched patient reports were rejected. Files require manual transcription for analysis. Quick AI now has a separate endpoint. Consultation changes, report attachment, sign-off, duplicate prescription rejection and cross-portal prescription visibility were exercised. A trained MultinomialNB model ran with scikit-learn 1.9.0. The suite checks that inference did not silently fall back to clinical rules. The prescriptions, file and appointment writes use database transactions for related records.
- **Usability.** Connected previously inactive global search results, added bed pagination, fixed apostrophe handling, restored patient settings on reload, and added empty and error feedback. Checked patient detail navigation from admin search and clinical report filename search via API. The dashboard width suite verifies tab visibility and document overflow. It does not prove every nested chart, control or modal is visually perfect.

## API inventory

All paths below use the `/api` prefix. IDs vary by test database. See the evidence log for status codes. A route appearing here means it was exercised, including expected denials or service-unavailable responses.

| Method | Routes |
| --- | --- |
| GET | auth/me, admin/overview, admin/analytics, admin/export, doctor/overview, patient/overview, patients, patients/:id, doctors, appointments, beds, consultations, consultations/:id, reports, reports/:id/file, prescriptions, prescriptions/recommend, billing, notifications, search, settings, icd10/search, ml/metrics, kaggle/status, kaggle/datasets |
| POST | auth/login, auth/logout, auth/reset-password, admin/approvals/:id/action, admin/alerts/:id/resolve, patients, doctors, appointments, beds/allocate, consultations, consultations/:id/predict, consultations/:id/analyze-report, consultations/:id/prescribe, doctor/predict, reports/upload, patient/ai-chat, billing, billing/:id/pay, notifications/read-all |
| PATCH | patients/:id, doctors/:id/shift, appointments/:id, beds/:id, consultations/:id, reports/:id/signoff, patient/profile, settings |

## Open release blockers and limits

1. **Identity and privacy.** Demo credentials and seeded data remain. Remove public demo credentials and rotate secrets before real use. Review the existing broad clinical staff read access and admin clinical permissions against hospital policy. This was functional role testing. Independent security and privacy review is outstanding.
2. **Email, SMS, payments and external services.** Password reset has no mail provider. It returns 503 for a valid request instead of claiming delivery. Notification preferences persist, but external delivery is unverified. Live Kaggle credentials were not used. The disconnected status and 503 dataset response were tested. Payment status is bookkeeping only. Real settlement requires a payment provider and server-side confirmation.
3. **Clinical use.** Model outputs, confidence scores, lab interpretations, patient chat, clinical defaults, dosage and allergy handling need independent clinical validation. Legacy demo data may include synthetic results. No automated document extraction, malware screening or production retention policy was verified. Do not use for patient care.
4. **Available operations.** Registration creates a patient record or a doctor account. No public self-registration, patient account onboarding or general hard-delete workflow was found. Cancellation, resolution and release were exercised. No destructive endpoint was added. Most tables lack independent sorting, arbitrary date ranges and pagination. Historical charts do not automatically accumulate new history rows.
5. **Further QA.** PostgreSQL/Supabase, live external integrations, print dialogs, exhaustive input combinations, every dynamically generated control, long-running session expiry, physical devices, Safari, Firefox, concurrent writes, large datasets and load behavior remain unverified. Synchronous model inference may delay other requests. Browser testing covered the major paths and all portal tabs, not every possible interaction.

## Reproduce

Use Node 24, Python 3.12 and Chromium at `/usr/bin/chromium` on Linux. Create an isolated Python environment and keep it active so Node uses the same Python executable. Install the dependencies and run each suite from the project root.

```sh
npm ci
python -m pip install -r tests/requirements.txt
python tests/audit.py
python tests/screens.py
python tests/journeys.py
```

Each run expects the supplied demo database and models under `data/`. Tests create new temporary copies. Do not point them at a working hospital deployment.
