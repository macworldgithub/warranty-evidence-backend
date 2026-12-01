# Warranty site access

Administrators retain group-wide management and data access. Every other role
is restricted to its assigned sites. Existing role permissions still apply:
site membership does not make a technician a clerk or administrator.

## Assignments and existing data

- The existing `users.authorizedSiteIds` array supports multiple sites per user.
- A nonempty assignment list is authoritative. An old `defaultSiteId` is not an
  additional grant when it is absent from that list.
- Legacy accounts without assignments can use their saved default site.
- Administrators can update assignments through Portal → Users → Edit. Clearing
  every checkbox removes both the assignments and the default site. New workshop
  accounts still require an initial site.
- Permissions are read from the database for every authenticated API request;
  an existing signed session does not retain a removed site's access.
- Existing site IDs, cases and hoist ownership are preserved. Site startup
  synchronization now only inserts missing sites, without deleting legacy sites
  or resetting configured brands, locations and active flags. Seed users are also
  inserted only when missing, so a restart cannot restore revoked assignments,
  change existing roles, or reactivate disabled accounts.
- Physical workshop/facility names do not grant access to other sites. To use a
  hoist, the user must be assigned to its stored `siteId`.

## Protected operations

Site directories and brand lists; case lists/counts, detail, creation, updates,
evidence, voice notes, review and submission; hoist lists/totals, history,
inspection, assignment/release and configuration; dashboard aggregates and
submission manifests/PDF/ZIP exports enforce site scope on the server.
Vehicle inspections, loan agreements, reservations, test drives and geofence
requests use the same assignment policy. Presence lists/totals follow the current
site rather than revealing another site's activity through overlapping staff
assignments. Case push recipients are checked against current site access. VIN/Rego identification remains a
shared authenticated identification service; saved inspection/case records are
site restricted.

Local attachment links require a valid session and their storage folder's site
permission. Incoming file references and exports are checked against the file's
owner, preventing cross-site copies through an authorized case. New inspection
upload ownership is recorded before returning its URL. Older inspection uploads
are resolved through their saved inspection record.

S3 attachments use the authenticated `/api/v1/media` endpoint, which checks the
configured bucket and site before generating a 60-second download URL. **The S3
bucket must block public reads**; application checks cannot restrict a public
object URL served directly by AWS. Existing stored URLs and object keys are
preserved. ZIP exports sign reads from the configured private bucket as well.

Historical archive records may include an explicit `siteId` in the archive index.
Eligible archive clerks see only mapped records in their assignments. Unmapped
records remain preserved and administrator-only; titles and email addresses are
not used to guess ownership.

## Deployment

Deploy the backend, portal and PWA together. The portal now refreshes its profile
from `/auth/me` on navigation, rather than trusting a stored role/site list. The
PWA refreshes its profile on focus/reconnection, scopes offline hoist records,
and separates API caches by the current role and site assignments. HTTP 401/403
responses must not restore previously cached hoist records. Offline devices can
only apply the permissions last received from the server; new revocations take
effect on the server immediately and on the device after reconnecting.

`GET /sites` now requires authentication. PIN enrollment receives only the small
active-site enrollment directory after successful rate-limited PIN verification.
The existing PIN, invitation and QR enrollment flows remain available.

No production database or cloud storage settings were modified during local
verification. Check S3 public-access settings in the deployment environment.

## Verification

Backend: `node node_modules/jest/bin/jest.js --runInBand`. The site and media HTTP
tests use signed sessions or isolated fixtures and never call paid providers.
PWA: `node node_modules/vitest/vitest.mjs run` and, after building,
`node scripts/run-e2e.mjs tests/site-access.spec.ts`.
Portal: after building, `node tests/site-access.mjs`.

Manual acceptance check:

1. As an admin, assign User A to Site A and User AB to Sites A and B.
2. User A must see only Site A's sites, bays, cases, inspection history and totals.
3. With User A's real session, request Site B's IDs through list filters and
   detail, update, inspection, submission and export URLs. Expect denial and no
   changes to Site B. Forging `x-user-role` or `x-user-id` must not help.
4. User AB must be able to switch between A and B. A saved unauthorized site ID
   or modified browser role must not grant another site.
5. Remove Site A from User AB. Its existing token must immediately fail against
   Site A. Return to/reload the client to refresh its site picker and offline view.
6. Remove every assignment. The user must see an empty authorized directory and
   no cases or hoists, while an administrator still sees all sites.
7. Repeat on the portal and PWA, including direct local/S3 attachment links and
   archive records with an explicit site mapping.
