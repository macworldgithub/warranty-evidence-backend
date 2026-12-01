# GWM Dandenong requirements - fixes and verification

Verified on 1 December 2026 against the supplied
`Good_Showroom_GWM_Dandenong_Dev_Update.md` requirements.

**Outcome: both issues identified in the earlier review are fixed. All current
PWA unit tests and the selected production-browser regressions pass.**

## Fixed: Three C's lost during offline synchronization

`warranty-pwa/web/replay.ts` now includes `technicianNotes` in the shared case
payload. Concern, Cause and Correction are retained when synchronizing:

- A newly created offline case.
- Offline edits to an existing server case.
- A resumed submission after an interrupted attempt.

The foreground synchronizer and production service worker both use this replay
code. The three audit regressions that previously failed now pass. The browser
service-worker test was also extended to verify the notes in the outgoing PATCH
request after all application windows close.

## Fixed: invisible BYD fault category on new GWM tickets

The wizard now uses one shared set of brand-specific category choices from
`warranty-pwa/src/services/faultCategories.ts`.

When a brand changes, the wizard retains a category if it is valid for that
brand. Otherwise it selects a valid visible default. GWM therefore defaults to
`Engine / Performance` instead of keeping the hidden BYD HV-battery category.
An explicit valid selection, such as Brakes, is preserved across brand changes.
BYD Annex categories remain available for BYD tickets.

The Concern step checks category membership rather than accepting any nonempty
string. New case submission also validates the category, covering navigation
that jumps directly to Review. An older draft with an invalid category must
receive a valid selection before it can be submitted.

Existing server tickets retain their recorded legacy category and show it in
the category list. These fixes do not silently rewrite stored historical cases.

## Current verification results

| Check | Result |
| --- | --- |
| Complete PWA unit suite | 147 passed, 0 failed |
| Previously failing offline Three C's regressions | All 3 passed |
| Brand/category transition and validation regressions | All 4 passed |
| Production browser tests | 22 passed, 0 failed |
| Previously failing new-GWM-category browser scenario | Passed |
| Service-worker sync with all app windows closed | Passed; request includes all Three C's |
| VIC default and editable registration state | Passed |
| Seven Vehicle Inspection photo zones in the requested order | Passed |
| GWM category choices, Three C's review and local draft persistence | Passed |
| Site isolation, switching and permission revocation | Passed |
| Rego/VIN auto-fill, retry, timeout and stale-response handling | Passed with mocked APIs |
| PWA TypeScript check | Passed |
| PWA production build and generated service worker | Passed |
| Whitespace/diff check | Passed |

The browser run included `gwm-requirements.spec.ts`,
`background-worker.spec.ts`, `site-access.spec.ts`, `rego-inspection.spec.ts`
and `warranty-rego.spec.ts`. The live InfoAgent scenario was explicitly excluded.

The earlier broader requirements review also verified the portal's VIN-photo
flow with mocked AI/decoder responses and the backend's GWM categories,
evidence validation and Three C's persistence/export behavior. These fixes are
in the PWA and do not require another backend implementation change.

## Files changed for the fixes

Application:

- `warranty-pwa/web/replay.ts`
- `warranty-pwa/src/services/faultCategories.ts`
- `warranty-pwa/src/context/CaseWizardContext.tsx`
- `warranty-pwa/src/screens/wizard/Step2_FaultConcern.tsx`

Regression coverage:

- `warranty-pwa/tests/gwm-offline-replay.audit.test.ts`
- `warranty-pwa/tests/fault-categories.test.ts`
- `warranty-pwa/tests/background-worker.spec.ts`
- `warranty-pwa/tests/gwm-requirements.spec.ts`

## Repeat verification

Run from `warranty-pwa`:

```text
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vitest/vitest.mjs run
npm run build
node scripts/run-e2e.mjs tests/gwm-requirements.spec.ts tests/background-worker.spec.ts tests/site-access.spec.ts tests/rego-inspection.spec.ts tests/warranty-rego.spec.ts --grep-invert "live InfoAgent"
```

The local unit JSON result is saved at
`warranty-pwa/.tmp/gwm-fixes-unit.json`.

## Deployment and limits

Deploy the updated PWA build, including its new service worker. Existing clients
must load the update to use the corrected offline replay code. Notes still
present in queued drafts can then synchronize; notes already discarded from a
server request cannot be reconstructed from the server alone.

No deployment, production data edits, live credential sign-ins, paid Rego
lookups or live AI calls were performed. API responses were mocked, and the
closed-window service-worker test used a local test HTTP server. Native device
camera behavior and real AI recognition accuracy were not re-tested.
