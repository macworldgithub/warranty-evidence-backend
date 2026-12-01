# TDL imports and site access

Administrators can read every imported record and import/replace datasets. Technicians and clerks can read records from **all their assigned sites**, regardless of the issuing staff member. The authenticated backend profile supplies permissions. URL parameters and client role headers cannot grant access.

TDL imports are read-only snapshots, separate from signed loan agreements and the live reservation calendar. They do not create signatures, fabricate VINs/licence details, change existing loans, or invent vehicle returns. A re-import atomically replaces only the selected dataset in MongoDB's `tdl_snapshots` collection. No collection is created at application startup; the first authorized import creates it.

## Deployment and import

1. Deploy the backend, portal and PWA changes together. Keep the existing backend URL configuration.
2. Sign in to the portal as an administrator and open **Loaners → Show TDL loan records**.
3. Select the matching dataset, open **Import or replace this dataset**, choose the CSV, and enter its actual export date. The date defaults to 1 December 2026 for this batch; verify it before importing.
4. Click **Preview CSV** and review the count and each department-to-site mapping. Suggestions use exact active dealership names; they are not imported until the administrator clicks **Import verified dataset**.
5. Assign each department to its correct site. Leave unclear departments unmapped: these records remain visible to administrators only. In particular, `Used` does not uniquely identify a dealership, so there is no automatic assignment.
6. Import and repeat for each dataset. The portal and PWA both read the same scoped backend API.

| Dataset | File | Expected source rows |
| --- | --- | ---: |
| Loan history | `dandenong_loan_history_all_5511.csv` | 5,511 |
| All loan vehicles | `dandenong_loan_fleet_all_777.csv` | 777 |
| Recent-use fleet (120 days) | `dandenong_loan_fleet.csv` | 145 |
| Cars out at export | `dandenong_loans_currently_out.csv` | 27 |
| Future bookings at export | `dandenong_future_bookings.csv` | 80 |

The 15,557 total TDL records and 10,046 excluded sales test drives have no supplied file; neither number is an import dataset. Do not add the five source counts together as a count of unique loans or cars. Fleet and cars-out exports overlap the history; the 145-car recent-use list is an estimate rather than a confirmed current fleet register.

## Authorization and data handling

- History and cars-out records use their own `tdl_department`. Fleet records use `latest_tdl_department`; historical `all_departments_used` never grants access.
- Booking vehicle labels are individually mapped to sites. GWM/Kia service labels have site-name suggestions; unnamed or unknown labels require admin mapping.
- The backend applies site access before search, pagination, totals and detail retrieval. Requests for an unauthorized site receive 403; inaccessible record IDs receive 404.
- Non-admin fleet responses omit cross-department lifetime fields (`all_departments_used`, `total_loans`, `first_loan_date`), including search against those fields.
- List/detail responses are private and not cacheable. PWA TDL data is not persisted for offline use. An error clears displayed records and exposes retry.
- Existing offline loan records and pending records are filtered against current site assignments. An HTTP 401/403/404 cannot fall back to an old local loan detail. Existing issuer identity is preserved when an agreement is edited.
- CSV/customer contents and TDL credentials must remain out of source control, static bundles, public assets and test fixtures. The importer accepts UTF-8 CSV only, validates the selected dataset headers, limits upload size and rejects malformed or duplicate fleet records.
- The source PDF's staff invitations, credentials and hoist-count notes are reference material. This change does not send invitations, log in to TDL or change workshop inventory.

## Verification

- Backend: `node node_modules/jest/bin/jest.js --runInBand --silent` and `node node_modules/@nestjs/cli/bin/nest.js build`.
- PWA: `npm test`, `npm run check`, `npm run build`, then `node scripts/run-e2e.mjs tests/tdl-access.spec.ts tests/site-access.spec.ts tests/loan-reservations.spec.ts`.
- Portal: `npm run build`, then `node tests/tdl-access.mjs` and `node tests/loan-handover.mjs`.

Tests use synthetic data and local mocked APIs/database adapters. The five actual supplied CSVs were separately validated with the production parser and reconciled to the expected counts. These checks do not prove a live MongoDB import or deployment has occurred.

Latest complete verification: 279 backend tests, 164 PWA unit tests and 70 PWA browser tests passed. Two live paid-provider checks were explicitly disabled and skipped. The backend, portal and PWA production builds and the PWA TypeScript check passed. Portal administrator/clerk TDL checks and all seven loan handover scenarios passed.

Static analysis found synchronous loading-state updates in the new portal panel. Loading and visible records now derive from the current request key, so switching or reopening the panel cannot display an older request's results. The affected portal component and TDL types pass ESLint, and administrator/clerk browser checks verify reopening with a delayed response, import/retry handling and revoked-site access. Earlier outdated login/signature/submission fixtures and the bundled-image URL bug were also corrected; the complete browser suite now passes with those fixes. Protected media URL tests still verify authentication after the asset fix.

For manual acceptance, assign one technician and one clerk to Site A, a second account to Site B, and an admin to all sites. Check all five datasets in both clients. Search for another site's customer, change `siteId` in a direct request, and request a foreign record ID; none should disclose the foreign record or its totals. Add a second site and then revoke the first while signed in. Verify that cached loans and visible TDL rows follow the refreshed assignments. Re-import the same file twice and verify source counts remain unchanged. Verify an unmapped row is admin-only.
