# F-10 private improvement note verification

The implementation starts from the reviewed Deliverable 2 contract in PR #79 and staging commit `39dccc2`, which contains F-09 Trends. Migration `202611290001_improvement_notes` adds one table and one status enum. Existing surveys and answers need no data backfill.

| Evidence | Actual result |
| --- | --- |
| RED `4d60162` | Focused API run on PostgreSQL 17. Both new F-10 cases failed with HTTP 404 because the note routes were missing. |
| TEST-F10-I01/I02 | Own Closed result read/write and reload passed. Guest, student, foreign owner, missing CSRF, Published state and fully suppressed anonymous cases were denied. A Closed anonymous survey with released data permitted a note. No note content appeared in respondent, survey, CSV or trends responses. |
| TEST-F10-I03/I04 and TEST-F10-U01 | Exact Unicode boundaries and invalid inputs passed. Concurrent creates and updates committed once each. Stale revisions returned 409. Applying, editing an Applied note and returning to Planned preserved the expected timestamp rules. |
| Database and build | 54 API/PostgreSQL feature cases, 9 foundation/migration cases and 72 unit cases passed. Typecheck and production build passed. |
| TEST-F10-E01 | Browser coverage authors a note with the keyboard, reloads it, changes status to Applied and verifies the student role cannot read it. |

The final GCP deployment, signed-in production acceptance and independent UAT are recorded against the assessed release after integration.
